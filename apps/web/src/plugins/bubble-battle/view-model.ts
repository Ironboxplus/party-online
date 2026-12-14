/**
 * 火拼泡泡龙：服务端权威 BubbleBattleSnapshot / plugin_event → 舞台视图模型（纯函数，单测覆盖）。
 *
 * 物理（轨迹、吸附、结算）一律直接用 @online/shared 的同一套纯函数，这里只做展示派生：
 * 难度 / 泡泡中文名与配色、实时排行、发射冷却、危险度、特效飘字，以及 plugin_event 载荷校验。
 */
import {
  BUBBLE_BATTLE_GAME_ID,
  BUBBLE_BATTLE_PHASE_LABELS,
  BUBBLE_DIFFICULTY_CONFIGS,
  BUBBLE_GRID_ROWS,
  isBubbleNormalColor,
  isBubbleSpecialKind,
  type BubbleAimUpdatedPayload,
  type BubbleBattleDifficulty,
  type BubbleBattlePhase,
  type BubbleBattlePlayerView,
  type BubbleBattleSnapshot,
  type BubbleKind,
  type BubblePressureWavePayload,
  type BubbleShotFxPayload,
  type BubbleSpecialKind,
  type PublicRoomMeta,
  type ReadonlyBubbleGrid,
} from '@online/shared';

// ------------------------------------------------------------------ 快照守卫

/** 平台壳层据此选择舞台；放在视图模型里，壳层无需静态导入（懒加载的）舞台组件。 */
export function isBubbleBattleSnapshot(game: { phase: string }, room: PublicRoomMeta): game is BubbleBattleSnapshot {
  const g = game as Partial<BubbleBattleSnapshot>;
  return room.gameId === BUBBLE_BATTLE_GAME_ID && Array.isArray(g.players) && typeof g.difficulty === 'string' && typeof g.fireCooldownMs === 'number';
}

// ------------------------------------------------------------------ 名称与配色

export const BUBBLE_PHASE_ZH: Record<BubbleBattlePhase, string> = BUBBLE_BATTLE_PHASE_LABELS;

export function difficultyLabel(d: BubbleBattleDifficulty): string {
  return BUBBLE_DIFFICULTY_CONFIGS[d].labelZh;
}

export function difficultyDescription(d: BubbleBattleDifficulty): string {
  return BUBBLE_DIFFICULTY_CONFIGS[d].descriptionZh;
}

/** 特殊泡泡触发时的中文飘字（泡泡本身的名称取共享表 BUBBLE_VISUAL_META，作用说明见玩法教程）。 */
export const SPECIAL_EFFECT_ZH: Record<BubbleSpecialKind, string> = {
  bomb: '炸弹爆破',
  rainbow: '彩虹万能消',
  ice: '冰霜冻结',
};

// ------------------------------------------------------------------ 玩家与排行

export function myBubblePlayer(s: BubbleBattleSnapshot): BubbleBattlePlayerView | null {
  return s.players.find((p) => p.playerId === s.myPlayerId) ?? null;
}

export function bubbleOpponents(s: BubbleBattleSnapshot): BubbleBattlePlayerView[] {
  return s.players.filter((p) => p.playerId !== s.myPlayerId);
}

export interface BubbleStanding {
  readonly rank: number;
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly alive: boolean;
  readonly score: number;
  readonly maxCombo: number;
  /** 消除总数 = 同色消除 + 悬空坠落。 */
  readonly cleared: number;
  readonly isMe: boolean;
}

/**
 * 排行：结算阶段直接用服务端 rankings（淘汰顺序 + 分数的权威排名）；
 * 对战中按「存活优先、再比分数、再比消除数」实时排序（仅供观感，最终名次以结算为准）。
 */
export function bubbleStandings(s: BubbleBattleSnapshot): BubbleStanding[] {
  if (s.phase === 'RESULT' && s.rankings.length > 0) {
    return s.rankings.map((r) => ({
      rank: r.rank,
      playerId: r.playerId,
      nickname: r.nickname,
      colorIndex: r.colorIndex,
      alive: r.alive,
      score: r.score,
      maxCombo: r.maxCombo,
      cleared: r.poppedTotal + r.droppedTotal,
      isMe: r.playerId === s.myPlayerId,
    }));
  }
  const order = s.players.map((p, seat) => ({ p, seat }));
  order.sort((a, b) => {
    if (a.p.alive !== b.p.alive) return a.p.alive ? -1 : 1;
    if (a.p.score !== b.p.score) return b.p.score - a.p.score;
    const ca = a.p.poppedTotal + a.p.droppedTotal;
    const cb = b.p.poppedTotal + b.p.droppedTotal;
    if (ca !== cb) return cb - ca;
    return a.seat - b.seat;
  });
  return order.map(({ p }, i) => ({
    rank: i + 1,
    playerId: p.playerId,
    nickname: p.nickname,
    colorIndex: p.colorIndex,
    alive: p.alive,
    score: p.score,
    maxCombo: p.maxCombo,
    cleared: p.poppedTotal + p.droppedTotal,
    isMe: p.playerId === s.myPlayerId,
  }));
}

export function championOf(s: BubbleBattleSnapshot): BubbleStanding | null {
  const standings = bubbleStandings(s);
  if (s.winnerPlayerId) return standings.find((r) => r.playerId === s.winnerPlayerId) ?? standings[0] ?? null;
  return standings[0] ?? null;
}

// ------------------------------------------------------------------ 时间、冷却与危险度

export function isFrozen(p: Pick<BubbleBattlePlayerView, 'frozenUntil'>, serverNow: number): boolean {
  return p.frozenUntil > serverNow;
}

export function frozenRemainingMs(p: Pick<BubbleBattlePlayerView, 'frozenUntil'>, serverNow: number): number {
  return Math.max(0, p.frozenUntil - serverNow);
}

/** 本人当前适用的发射冷却（冰冻减速期间延长，与服务端 fireBubble 同一判定）。 */
export function fireCooldownFor(s: Pick<BubbleBattleSnapshot, 'fireCooldownMs' | 'frozenFireCooldownMs'>, p: Pick<BubbleBattlePlayerView, 'frozenUntil'>, serverNow: number): number {
  return isFrozen(p, serverNow) ? s.frozenFireCooldownMs : s.fireCooldownMs;
}

export function pressureRemainingMs(s: Pick<BubbleBattleSnapshot, 'nextPressureAt'>, serverNow: number): number | null {
  return s.nextPressureAt === null ? null : Math.max(0, s.nextPressureAt - serverNow);
}

/** 最低一颗泡泡所在行（0 起）；空盘返回 -1。 */
export function lowestBubbleRow(grid: ReadonlyBubbleGrid): number {
  for (let row = Math.min(grid.length, BUBBLE_GRID_ROWS) - 1; row >= 0; row--) {
    const r = grid[row];
    if (r && r.some((c) => c !== null && c !== undefined)) return row;
  }
  return -1;
}

/** 血线压力 0..1：最低泡泡距越界行越近越高（12 行可玩区，第 12 行越界淘汰）。 */
export function dangerLevel(grid: ReadonlyBubbleGrid): number {
  const low = lowestBubbleRow(grid);
  return low < 0 ? 0 : Math.min(1, (low + 1) / BUBBLE_GRID_ROWS);
}

// ------------------------------------------------------------------ 特效飘字

const DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

/** 1–99 的中文数字（「十一」「二十」「九十九」）。 */
export function chineseCount(n: number): string {
  const v = Math.max(0, Math.min(99, Math.floor(n)));
  if (v < 10) return DIGITS[v]!;
  const tens = Math.floor(v / 10);
  const ones = v % 10;
  return `${tens === 1 ? '' : DIGITS[tens]}十${ones === 0 ? '' : DIGITS[ones]}`;
}

/** 连击飘字：2 连击为「双连击！」，3 以上为「三连击！」「十连击！」。 */
export function comboCallout(combo: number): string | null {
  if (combo < 2) return null;
  return combo === 2 ? '双连击！' : `${chineseCount(combo)}连击！`;
}

/** 悬空坠落多少颗算一次「全屏塌方」。 */
export const AVALANCHE_DROP_COUNT = 8;

export interface ShotCallout {
  readonly text: string;
  readonly tone: 'combo' | 'drop' | 'special' | 'attack' | 'defend' | 'out';
}

/** 一次发射结算后的飘字列表（按显示顺序）。 */
export function shotCallouts(fx: BubbleShotFxPayload): ShotCallout[] {
  const out: ShotCallout[] = [];
  const combo = comboCallout(fx.combo);
  if (combo) out.push({ text: combo, tone: 'combo' });
  if (fx.droppedCells.length >= AVALANCHE_DROP_COUNT) out.push({ text: '全屏塌方！', tone: 'drop' });
  else if (fx.droppedCells.length >= 3) out.push({ text: `悬空塌方 ${fx.droppedCells.length} 颗`, tone: 'drop' });
  if (fx.specialTriggered) out.push({ text: `${SPECIAL_EFFECT_ZH[fx.specialTriggered]}！`, tone: 'special' });
  if (fx.offsetCount > 0) out.push({ text: `抵消 ${fx.offsetCount} 行`, tone: 'defend' });
  if (fx.attackCount > 0) out.push({ text: `反击 ${fx.attackCount} 行`, tone: 'attack' });
  if (fx.eliminated) out.push({ text: '越界出局', tone: 'out' });
  return out;
}

// ------------------------------------------------------------------ plugin_event 解析

export type BubbleEvent =
  | { readonly type: 'shot'; readonly payload: BubbleShotFxPayload }
  | { readonly type: 'aim'; readonly payload: BubbleAimUpdatedPayload }
  | { readonly type: 'pressure'; readonly payload: BubblePressureWavePayload };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isKind = (v: unknown): v is BubbleKind => isBubbleNormalColor(v) || isBubbleSpecialKind(v);
const isPoint = (v: unknown) => isObj(v) && isNum(v.x) && isNum(v.y);
const isCoord = (v: unknown) => isObj(v) && isNum(v.row) && isNum(v.col);
const isCellEvent = (v: unknown) => isCoord(v) && isKind((v as Record<string, unknown>).kind);

/** 校验并识别火拼泡泡龙的 plugin_event；其它游戏或结构不符的事件返回 null。 */
export function parseBubbleEvent(e: { readonly gameId?: string; readonly kind: string; readonly payload: unknown }): BubbleEvent | null {
  if (e.gameId !== undefined && e.gameId !== BUBBLE_BATTLE_GAME_ID) return null;
  const p = e.payload;
  if (!isObj(p) || !isStr(p.roundId)) return null;
  switch (e.kind) {
    case 'bubble_aim_updated':
      return isStr(p.playerId) && isNum(p.angleRad) ? { type: 'aim', payload: p as unknown as BubbleAimUpdatedPayload } : null;
    case 'bubble_shot_fx':
      if (
        !isStr(p.playerId) ||
        !isKind(p.firedBubble) ||
        !Array.isArray(p.trajectoryPoints) ||
        !p.trajectoryPoints.every(isPoint) ||
        !isCoord(p.landingCell) ||
        !isPoint(p.landingPos) ||
        !Array.isArray(p.poppedCells) ||
        !p.poppedCells.every(isCellEvent) ||
        !Array.isArray(p.droppedCells) ||
        !p.droppedCells.every(isCellEvent) ||
        !isNum(p.combo)
      ) {
        return null;
      }
      return {
        type: 'shot',
        payload: {
          ...(p as unknown as BubbleShotFxPayload),
          specialTriggered: isBubbleSpecialKind(p.specialTriggered) ? p.specialTriggered : null,
          scoreDelta: isNum(p.scoreDelta) ? p.scoreDelta : 0,
          offsetCount: isNum(p.offsetCount) ? p.offsetCount : 0,
          attackTargetId: isStr(p.attackTargetId) ? p.attackTargetId : null,
          attackCount: isNum(p.attackCount) ? p.attackCount : 0,
          freezeAppliedMs: isNum(p.freezeAppliedMs) ? p.freezeAppliedMs : 0,
          garbageDroppedSelf: isNum(p.garbageDroppedSelf) ? p.garbageDroppedSelf : 0,
          eliminated: p.eliminated === true,
          timestamp: isNum(p.timestamp) ? p.timestamp : 0,
        },
      };
    case 'bubble_pressure_wave':
      if (!isNum(p.pressureLevel) || !Array.isArray(p.affectedPlayerIds) || !Array.isArray(p.eliminatedPlayerIds)) return null;
      return {
        type: 'pressure',
        payload: {
          roundId: p.roundId,
          pressureLevel: p.pressureLevel,
          affectedPlayerIds: p.affectedPlayerIds.filter(isStr),
          eliminatedPlayerIds: p.eliminatedPlayerIds.filter(isStr),
          nextPressureAt: isNum(p.nextPressureAt) ? p.nextPressureAt : null,
        },
      };
    default:
      return null;
  }
}
