// 舞台特效总线：各游戏舞台只描述「这一刻发生了什么」（StageBeat），由这里统一分发到
// 法官语音 / 剧场字幕（game-audio）、程序化音效（game-audio）与全局非阻塞特效层（StageEffects 订阅）。
// 每款游戏的「快照前后对比 → StageBeat[]」写成纯函数（plugins/*/narration.ts），便于单测且不牵动舞台渲染。
import { useEffect, useRef } from 'react';
import { getGameAudio, type CueId, type NarrationTone } from './game-audio';
import type { VoiceClipId, VoicePersona } from './voice-catalog';

export type BannerTheme = 'night' | 'dawn' | 'vote' | 'danger' | 'quest_ok' | 'victory';
export type FxTone = 'red' | 'gold' | 'blue';
export type ConfettiLevel = 'full' | 'light';

export interface BannerSpec {
  readonly theme: BannerTheme;
  readonly title: string;
  readonly subtitle?: string | null;
}

export interface ImpactSpec {
  readonly tone: FxTone;
  /** 轻微屏震（减少动态偏好下自动取消）。 */
  readonly shake?: boolean;
}

export interface PopSpec {
  readonly text: string;
  readonly tone: FxTone;
}

export type StageFxEvent =
  | { readonly kind: 'banner'; readonly id: number; readonly banner: BannerSpec }
  | { readonly kind: 'impact'; readonly id: number; readonly impact: ImpactSpec }
  | { readonly kind: 'confetti'; readonly id: number; readonly level: ConfettiLevel }
  | { readonly kind: 'pop'; readonly id: number; readonly pop: PopSpec };

const listeners = new Set<(e: StageFxEvent) => void>();
let fxSeq = 0;

export function subscribeStageFx(fn: (e: StageFxEvent) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function dispatch(e: StageFxEvent) {
  for (const fn of [...listeners]) {
    try {
      fn(e);
    } catch {
      /* 特效层异常不影响对局 */
    }
  }
}

export const showBanner = (banner: BannerSpec) => dispatch({ kind: 'banner', id: ++fxSeq, banner });
export const flashImpact = (impact: ImpactSpec) => dispatch({ kind: 'impact', id: ++fxSeq, impact });
export const burstConfetti = (level: ConfettiLevel) => dispatch({ kind: 'confetti', id: ++fxSeq, level });
export const popText = (pop: PopSpec) => dispatch({ kind: 'pop', id: ++fxSeq, pop });

// ------------------------------------------------------------------ 节拍

/** 一个舞台节拍：可同时带播报、音效、幕布、冲击闪光、礼花与浮字。 */
export interface StageBeat {
  readonly speak?: string;
  /** 第一层离线预烘焙 AI 语音片段（可按序拼接播放）。 */
  readonly clips?: readonly VoiceClipId[];
  /** 是否含玩家昵称等动态信息（优先走第二层端侧推理或 Edge 神经声线，再回退 clips 通用主句）。 */
  readonly dynamic?: boolean;
  /** 端侧推理声线角色。 */
  readonly persona?: VoicePersona;
  /** 打断旧播报（同一批节拍里只有第一句会打断，其余顺序排队）。 */
  readonly interrupt?: boolean;
  readonly tone?: NarrationTone;
  readonly cue?: CueId;
  readonly cueStrength?: number;
  readonly banner?: BannerSpec;
  readonly impact?: ImpactSpec;
  readonly confetti?: ConfettiLevel;
  readonly pop?: PopSpec;
  /** 延后执行（例如入夜钟声之后再唤醒第一个角色）。 */
  readonly delayMs?: number;
}

function performBeat(b: StageBeat, interrupt: boolean) {
  const audio = getGameAudio();
  if (b.cue) audio.playCue(b.cue, b.cueStrength === undefined ? undefined : { strength: b.cueStrength });
  if (b.speak) {
    audio.speakNarrator(b.speak, {
      interrupt,
      tone: b.tone,
      clips: b.clips,
      dynamic: b.dynamic,
      persona: b.persona,
    });
  }
  if (b.banner) showBanner(b.banner);
  if (b.impact) flashImpact(b.impact);
  if (b.confetti) burstConfetti(b.confetti);
  if (b.pop) popText(b.pop);
}

const pendingBeatTimers = new Set<ReturnType<typeof setTimeout>>();

/** 取消所有尚未触发的延迟节拍（离房、返回大厅或新阶段打断时调用，防止旧音效/旧播报串入）。 */
export function cancelPendingBeats(): void {
  for (const timer of pendingBeatTimers) clearTimeout(timer);
  pendingBeatTimers.clear();
}

export function performBeats(beats: readonly StageBeat[]): void {
  if (beats.some((b) => b.interrupt)) cancelPendingBeats();
  let interruptUsed = false;
  for (const b of beats) {
    // 同一时刻的多句台词是连续叙事（先报结果、再报下一阶段），只允许第一句打断更早的旧台词
    const interrupt = Boolean(b.interrupt) && !interruptUsed;
    if (b.speak && b.interrupt) interruptUsed = true;
    if (b.delayMs && b.delayMs > 0) {
      const timer = setTimeout(() => {
        pendingBeatTimers.delete(timer);
        performBeat(b, false);
      }, b.delayMs);
      pendingBeatTimers.add(timer);
    } else {
      performBeat(b, interrupt);
    }
  }
}

/**
 * 快照变化 → 节拍：首个快照（进房、刷新、重连）只记录不回放，之后每次快照与上一次对比。
 * derive 必须是纯函数；它变化（例如本人 id 变化）时只更新对比基准，不会重复触发。
 */
export function useSnapshotBeats<T>(snapshot: T, derive: (prev: T, next: T) => readonly StageBeat[]): void {
  const prev = useRef<T | null>(null);
  useEffect(() => {
    const before = prev.current;
    prev.current = snapshot;
    if (before === null || before === snapshot) return;
    performBeats(derive(before, snapshot));
  }, [snapshot, derive]);
  useEffect(() => () => cancelPendingBeats(), []);
}

/** 阶段最后几秒的心跳倒计时（按服务端时钟换算，每整秒一拍）。 */
export function useCountdownTicks(endsAt: number | null, clockOffsetMs: number, active: boolean, seconds = 5): void {
  useEffect(() => {
    if (!active || endsAt === null) return;
    const remaining = endsAt - (Date.now() + clockOffsetMs);
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let s = seconds; s >= 1; s--) {
      const delay = remaining - s * 1000;
      if (delay >= 0) timers.push(setTimeout(() => getGameAudio().playCue('countdown_tick'), delay));
    }
    return () => timers.forEach(clearTimeout);
  }, [endsAt, clockOffsetMs, active, seconds]);
}

// ------------------------------------------------------------------ 通用结算节拍

/** 阵营类游戏的胜负揭晓：won 为 null 表示观战者。 */
export function verdictBeat(o: {
  readonly title: string;
  readonly speak: string;
  readonly clips?: readonly VoiceClipId[];
  readonly dynamic?: boolean;
  readonly persona?: VoicePersona;
  readonly subtitle?: string | null;
  readonly won: boolean | null;
}): StageBeat {
  const subtitle = o.subtitle ?? (o.won === null ? '对局结束' : o.won ? '你所在的阵营获胜' : '你所在的阵营落败');
  return {
    speak: o.speak,
    ...(o.clips ? { clips: o.clips } : {}),
    ...(o.dynamic ? { dynamic: true } : {}),
    ...(o.persona ? { persona: o.persona } : {}),
    interrupt: true,
    tone: 'victory',
    cue: o.won === false ? 'defeat_toll' : 'victory_fanfare',
    banner: { theme: 'victory', title: o.title, subtitle },
    ...(o.won === false ? {} : { confetti: o.won ? ('full' as const) : ('light' as const) }),
  };
}

/** 竞技类游戏的冠军揭晓（扫雷 / 泡泡龙 / 你画我猜）。 */
export function championBeat(winners: readonly { readonly playerId: string; readonly nickname: string }[], myPlayerId: string): StageBeat {
  if (winners.length === 0) {
    return {
      speak: '对局结束',
      clips: ['draw_game'],
      persona: 'party',
      interrupt: true,
      cue: 'ui_confirm',
      banner: { theme: 'victory', title: '对局结束', subtitle: '本局没有冠军' },
    };
  }
  const names = winners.map((w) => w.nickname).join('、');
  const mine = winners.some((w) => w.playerId === myPlayerId);
  return {
    speak: winners.length > 1 ? `对局结束，${names}并列冠军！` : `对局结束，冠军是${names}！`,
    clips: [mine ? 'win_self' : 'win_other'],
    dynamic: true,
    persona: 'party',
    interrupt: true,
    tone: 'victory',
    cue: 'victory_fanfare',
    banner: { theme: 'victory', title: mine ? '你是冠军！' : `${names} 夺冠`, subtitle: mine ? (winners.length > 1 ? '并列第一' : '全场最佳') : '冠军诞生' },
    confetti: mine ? 'full' : 'light',
  };
}
