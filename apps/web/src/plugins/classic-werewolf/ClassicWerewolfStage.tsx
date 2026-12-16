// 插件：经典多夜狼人杀（6–12 人）。血月观象台圆台：6–12 个圆形席位环绕台心星盘，
// 黑夜狼人袭击 / 守卫守护 / 预言家查验 / 女巫用药，首日警长竞选，天亮公布、猎人开枪、警徽移交、
// 白天发言与公投（含平票对决），出局亡灵观战，终局复盘——全部由服务端 ClassicWerewolfSnapshot 驱动。
// 对局中阶段条下方是「我的身份焦点条」（身份 / 阵营 / 存活 / 私密信息，点开看说明）；席位角标都是可点的中文短词。
// 法官播报与血月转场、枪响、破晓等特效由 narration.ts 按快照变化给出；各投票阶段最后 5 秒心跳倒计时。
import * as Dialog from '@radix-ui/react-dialog';
import {
  CLASSIC_ROLE_DICTIONARY,
  CLASSIC_ROLE_IDS,
  CLASSIC_WEREWOLF_META,
  CLASSIC_WEREWOLF_PRESETS,
  getRecommendedClassicDeck,
  validateClassicDeckConfig,
  type ClassicRoleId,
  type ClassicWerewolfSnapshot,
  type ClassicWolfChatMessage,
  type PublicMemberView,
} from '@online/shared';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  Flag,
  FlaskConical,
  Ghost,
  Hourglass,
  Moon,
  RotateCcw,
  ScrollText,
  Send,
  Shield,
  SlidersHorizontal,
  Star,
  Sun,
  Trophy,
  Vote,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AstrolabeBackdrop } from '../../components/AstrolabeBackdrop';
import { AutoMarquee } from '../../components/AutoMarquee';
import { DeckConfigSheet, type DeckPreset, type DeckRoleOption } from '../../components/DeckConfigSheet';
import { BadgeItem, BadgeRow, FocusShell } from '../../components/FocusBar';
import { ExplainBadge, InfoPopover, type InfoTone } from '../../components/InfoPopover';
import { GoldButton, LobbyReadyStart } from '../../components/LobbyControls';
import { MemberSeat, RingSeatAnchor } from '../../components/MemberSeat';
import { PhaseTimerBar } from '../../components/PhaseTimerBar';
import type { SeatVoice } from '../../components/SeatMarks';
import { getGameAudio } from '../../lib/game-audio';
import { guideRoleOf } from '../../lib/game-guides';
import { placeRing } from '../../lib/geometry';
import { mergeById } from '../../lib/merge-by-id';
import { useCountdownTicks, useSnapshotBeats } from '../../lib/stage-fx';
import { computePhaseClock, useServerNow } from '../../lib/time';
import { useElementSize } from '../../lib/use-element-size';
import { cn } from '../../lib/utils';
import { presentServerText } from '../../net/server-text';
import type { GameStageProps } from '../types';
import { RoleNameTag, tagFontFor } from '../werewolf/RoleToken';
import { ClassicRoleToken } from './ClassicRoleToken';
import { CLASSIC_SUBMIT_CUE, classicBeats } from './narration';
import {
  categoryZh,
  classicActionFor,
  classicFocusView,
  classicRoleName,
  isGhost,
  layoutClassicSeats,
  myOutcome,
  parseWolfChatEvent,
  phaseHeadline,
  readyThreshold,
  reviewRows,
  seatName,
  seerMarks,
  timelineRows,
  WINNER_ZH,
  witchPanel,
  wolfIntents,
  type ClassicAction,
  type ClassicCamp,
  type ClassicFocusFact,
  type ClassicFocusView,
  type ClassicSeat,
  type PhaseHeadline,
} from './view-model';

const WOLF_CHAT_MAX = 200;
/** 台心星盘的最小直径；圆环内径放不下时整块隐藏，台心信息由顶部状态条与底栏提示承担。 */
const MIN_CENTER_DISC = 96;
/** 本人身份名签一行的高度（与一夜议事台的 CAPTION_RESERVE 一致）。 */
const CAPTION_RESERVE = 24;

// ------------------------------------------------------------------ 身份池配置（复用通用 DeckConfigSheet）

const ROLE_OPTIONS: readonly DeckRoleOption<ClassicRoleId>[] = CLASSIC_ROLE_IDS.map((r) => ({
  id: r,
  name: CLASSIC_ROLE_DICTIONARY[r].nameZh,
  campLabel: categoryZh(r),
  skill: guideRoleOf('classic-werewolf', r)?.skill ?? '',
  maxCopies: CLASSIC_ROLE_DICTIONARY[r].maxCopies,
  token: <ClassicRoleToken role={r} size={36} />,
}));

const PRESETS: readonly DeckPreset<ClassicRoleId>[] = [6, 7, 8, 9, 10, 11, 12].flatMap((n) => {
  const roleIds = CLASSIC_WEREWOLF_PRESETS[n];
  return roleIds ? [{ key: String(n), label: `${n} 人`, roleIds, featured: n === 6 || n === 9 || n === 12 }] : [];
});

// ------------------------------------------------------------------ 主组件

export function ClassicWerewolfStage({ snapshot: s, room, client, voice, clockOffsetMs, busy, footerDock }: GameStageProps<ClassicWerewolfSnapshot>) {
  const seats = useMemo(() => layoutClassicSeats(s, room), [s, room]);
  const action = useMemo(() => classicActionFor(s), [s]);
  const focus = useMemo(() => classicFocusView(s), [s]);
  const headline = phaseHeadline(s);
  const ghost = isGhost(s);
  const isHost = room.hostPlayerId === s.myPlayerId;
  const roundId = s.roundId;
  const me = s.myPlayerId;

  // 选中的目标：换阶段 / 换步骤即清空；不在当前可选目标里的不算数
  const [aim, setAim] = useState<string | null>(null);
  const stepKey = `${roundId}|${s.phase}|${s.nightStep}|${s.sheriffStep}|${s.dayNumber}`;
  useEffect(() => setAim(null), [stepKey]);
  const aimed = aim && action.targets.has(aim) ? aim : null;

  const [timelineOpen, setTimelineOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  useEffect(() => {
    if (s.phase !== 'LOBBY') setConfigOpen(false);
  }, [s.phase]);

  const wolfChat = useWolfChat(s, client);

  const now = useServerNow(clockOffsetMs);
  const clock = computePhaseClock(s.phaseStartedAt, s.phaseEndsAt, now);

  useSnapshotBeats(s, classicBeats);
  const votePhase =
    s.phase === 'DAY_VOTE' || s.phase === 'PK_VOTE' || s.phase === 'SHERIFF_TRANSFER' || (s.phase === 'SHERIFF_ELECTION' && s.sheriffStep === 'VOTE');
  useCountdownTicks(s.phaseEndsAt, clockOffsetMs, votePhase);

  // ---------------------------------------------------------------- 命令

  const cmd = (name: string, payload: Record<string, unknown>) => client.gameCommand(name, payload);
  const inRound = (name: string, payload: Record<string, unknown>) => (roundId ? cmd(name, { roundId, ...payload }) : null);

  const submitTarget = (target: string | null) => {
    const cue = CLASSIC_SUBMIT_CUE[action.kind];
    if (submitFor(target) !== null && cue) getGameAudio().playCue(cue);
    setAim(null);
  };
  const submitFor = (target: string | null): string | null => {
    switch (action.kind) {
      case 'wolf_kill':
        return inRound('wolf_kill', { targetPlayerId: target });
      case 'guard_protect':
        return inRound('guard_protect', { targetPlayerId: target });
      case 'seer_check':
        return target ? inRound('seer_check', { targetPlayerId: target }) : null;
      case 'witch':
        return inRound('witch_action', { useAntidote: false, poisonTargetId: target });
      case 'sheriff_vote':
        return inRound('sheriff_vote', { candidatePlayerId: target });
      case 'hunter_shoot':
        return inRound('hunter_shoot', { targetPlayerId: target });
      case 'transfer_sheriff':
        return inRound('transfer_sheriff', { targetPlayerId: target });
      case 'day_vote':
        return inRound('submit_vote', { targetPlayerId: target });
      default:
        return null;
    }
  };

  const meMember = room.members.find((m) => m.playerId === me);
  const toggleReady = () => client.send({ event: 'toggle_ready', ready: !(meMember?.isReady ?? false) });
  const lobbyCount = Math.max(6, Math.min(12, s.players.length));
  const deckMismatch = s.phase === 'LOBBY' && s.players.length >= 6 && s.players.length <= 12 && s.deck.length !== s.players.length;

  // 只认房间策略的夜晚禁言原因；亡灵自身的 DEAD_SPECTATOR_MUTE 不能把白天存活席位标成夜晚锁麦
  const nightLock = s.phase === 'NIGHT' || room.voicePolicy.reason === 'NIGHT_MUTE';
  const voiceOf = (seat: ClassicSeat): SeatVoice => ({
    speaking:
      (seat.alive || (s.phase === 'LAST_WORDS' && s.lastWordsPlayerId === seat.playerId)) &&
      voice.activeSpeakerIds.has(seat.playerId) &&
      !nightLock,
    selfMuted: seat.member?.voiceMutedByUser ?? false,
    nightLock,
  });

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <PhaseBar s={s} headline={headline} clock={clock} onTimeline={() => setTimelineOpen(true)} />

      {focus && s.phase !== 'LOBBY' && s.phase !== 'GAME_OVER' && <ClassicIdentityFocus focus={focus} />}

      {ghost && !(s.phase === 'LAST_WORDS' && s.lastWordsPlayerId === me) && (
        <div data-testid="classic-ghost-banner" className="flex shrink-0 items-center gap-2 border-b bg-[#262a33]/95 px-3 py-1.5 text-[12px] text-ivory-200/85 md:px-5">
          <Ghost className="size-4 shrink-0 text-ivory-200/70" />
          <span className="min-w-0">
            {s.myRole ? '你已出局 · 亡灵观战：可以收听语音，不能发言、聊天或投票' : '你未参与本局 · 正在观战'}
          </span>
        </div>
      )}

      <main className="relative min-h-0 flex-1">
        {s.phase === 'GAME_OVER' ? (
          <GameOverReview s={s} />
        ) : (
          <ClassicRing
            s={s}
            seats={seats}
            action={action}
            aim={aimed}
            night={headline.night}
            voiceOf={voiceOf}
            onSeat={(pid) => setAim((a) => (a === pid ? null : pid))}
            center={(diameter) => <CenterDisc s={s} seats={seats} headline={headline} diameter={diameter} lobbyTarget={lobbyCount} isHost={isHost} onConfig={() => setConfigOpen(true)} />}
          />
        )}
      </main>

      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="mx-auto flex max-w-[980px] flex-col gap-2">
          {s.phase === 'NIGHT' && s.myRole === 'WEREWOLF' && s.myAlive && roundId && (
            <WolfChatBox s={s} seats={seats} messages={wolfChat} busy={busy} onSend={(content) => inRound('wolf_chat', { content })} />
          )}
          {s.phase === 'DAY_DISCUSS' && <TimelineMini s={s} />}

          <div className="flex min-w-0 items-center gap-2">
            <p data-testid="classic-action-prompt" className={cn('line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-snug', action.done ? 'text-speak' : 'text-ivory-200/85')}>
              {action.done && <Check className="mr-1 inline size-3.5 align-[-2px]" strokeWidth={3} />}
              {s.phase === 'LOBBY' ? lobbyPrompt(s, lobbyCount) : action.promptZh}
            </p>
            <div className="shrink-0">{footerDock}</div>
          </div>

          {s.phase === 'LOBBY' ? (
            <div className="flex min-w-0 flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                data-testid="classic-config-open"
                onClick={() => setConfigOpen(true)}
                className="flex h-11 shrink-0 items-center gap-1 rounded-full bg-base-950/70 px-3 text-[13px] text-ivory-100 ring-1 ring-ivory-200/20 hover:bg-base-800"
              >
                <SlidersHorizontal className="size-4" />
                {isHost ? '身份配置' : '查看身份'}
              </button>
              <SheriffToggle enabled={s.enableSheriff} isHost={isHost} busy={busy} onToggle={() => cmd('update_config', { enableSheriff: !s.enableSheriff })} />
              <LobbyReadyStart
                room={room}
                myPlayerId={me}
                minPlayers={CLASSIC_WEREWOLF_META.minPlayers}
                maxPlayers={CLASSIC_WEREWOLF_META.maxPlayers}
                busy={busy}
                onToggleReady={toggleReady}
                onStart={() => cmd('start_round', {})}
                blockedReason={deckMismatch ? '先调整身份' : null}
              />
            </div>
          ) : s.phase === 'GAME_OVER' ? (
            <div className="flex justify-center">
              {isHost ? (
                <GoldButton testId="return-lobby-btn" onClick={() => inRound('return_to_lobby', {})} disabled={busy} icon={<RotateCcw className="size-4" strokeWidth={2.5} />}>
                  再来一局
                </GoldButton>
              ) : (
                <span className="flex h-11 items-center gap-1 rounded-full px-3 text-[12px] text-ivory-200/65 ring-1 ring-ivory-200/15">
                  <Hourglass className="size-3.5" />
                  等房主开局
                </span>
              )}
            </div>
          ) : (
            <ActionButtons
              s={s}
              seats={seats}
              action={action}
              aim={aimed}
              busy={busy}
              onSubmit={submitTarget}
              onWitchSave={() => {
                if (inRound('witch_action', { useAntidote: true, poisonTargetId: null }) !== null) getGameAudio().playCue('potion_bubble');
              }}
              onWitchSkip={() => inRound('witch_action', { useAntidote: false, poisonTargetId: null })}
              onSignup={(run) => inRound('sheriff_signup', { run })}
              onReadyToVote={() => inRound('ready_to_vote', { ready: !s.readyToVotePlayerIds.includes(me) })}
              onFinishLastWords={() => inRound('finish_last_words', {})}
            />
          )}
        </div>
      </footer>

      <TimelineSheet open={timelineOpen} onOpenChange={setTimelineOpen} s={s} />
      <DeckConfigSheet
        open={configOpen && s.phase === 'LOBBY'}
        onOpenChange={setConfigOpen}
        title="经典板子与身份配置"
        description={`${lobbyCount} 人局需要 ${lobbyCount} 个身份；狼人必须少于好人，推荐 6 / 9 / 12 人标准板子。人没到齐时也可以先选好目标人数的板子。`}
        roles={ROLE_OPTIONS}
        presets={PRESETS}
        recommended={getRecommendedClassicDeck(lobbyCount)}
        deck={s.deck}
        target={lobbyCount}
        playersOf={(size) => size}
        validate={(draft) => validateClassicDeckConfig(draft, draft.length)}
        isHost={isHost}
        busy={busy}
        onSave={(roleIds) => {
          cmd('update_config', { roleIds });
          setConfigOpen(false);
        }}
      />
    </div>
  );
}

function lobbyPrompt(s: ClassicWerewolfSnapshot, target: number): string {
  if (s.players.length < 6) return `经典狼人杀需要 6–12 人，当前 ${s.players.length} 人，邀请好友加入房间`;
  if (s.players.length > 12) return '人数超过 12 人，无法开局';
  if (s.deck.length > target) return `已预配置为 ${s.deck.length} 人板子，当前 ${target} 人，满 ${s.deck.length} 人即可开局`;
  if (s.deck.length !== target) return `身份数（${s.deck.length}）与人数（${target}）不一致，请房主调整身份配置`;
  return '人齐后全员准备，房主开局；夜里全员静音，狼人可在狼队私聊里打字商量';
}

// ------------------------------------------------------------------ 狼队私聊状态

/** 快照里的历史 + plugin_event 增量，按 id 合并；按轮次隔离，新一局清空。 */
function useWolfChat(s: ClassicWerewolfSnapshot, client: GameStageProps<ClassicWerewolfSnapshot>['client']): readonly ClassicWolfChatMessage[] {
  const [live, setLive] = useState<{ roundId: string | null; list: readonly ClassicWolfChatMessage[] }>({ roundId: null, list: [] });
  useEffect(
    () =>
      client.onPluginEvent((e) => {
        const parsed = parseWolfChatEvent(e);
        if (!parsed) return;
        setLive((prev) =>
          prev.roundId === parsed.roundId
            ? { roundId: prev.roundId, list: mergeById(prev.list, [parsed.message], WOLF_CHAT_MAX) }
            : { roundId: parsed.roundId, list: [parsed.message] },
        );
      }),
    [client],
  );
  return useMemo(
    () => mergeById(s.wolfChatMessages, live.roundId !== null && live.roundId === s.roundId ? live.list : [], WOLF_CHAT_MAX),
    [s.wolfChatMessages, s.roundId, live],
  );
}

// ------------------------------------------------------------------ 状态条

function PhaseBar({
  s,
  headline,
  clock,
  onTimeline,
}: {
  s: ClassicWerewolfSnapshot;
  headline: PhaseHeadline;
  clock: ReturnType<typeof computePhaseClock>;
  onTimeline: () => void;
}) {
  return (
    <div
      data-testid="classic-werewolf-phase"
      data-phase={s.phase}
      data-night-step={s.nightStep ?? ''}
      data-sheriff-step={s.sheriffStep ?? ''}
      data-day={s.dayNumber}
      className="shrink-0 border-b bg-base-950/80 px-3 py-2 md:px-5"
    >
      <div className="mx-auto flex max-w-[1060px] items-center gap-2.5">
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-full ring-1', headline.night ? 'bg-[#3a1e22] text-[#f0b9a8] ring-[#d77a63]/40' : 'bg-gold/15 text-gold ring-gold/40')}>
          {headline.night ? <Moon className="size-4 fill-current" /> : <Sun className="size-4" />}
        </span>
        <div className="min-w-0 shrink">
          <AutoMarquee as="div" className="text-[14px] font-bold leading-tight text-ivory-50">{headline.title}</AutoMarquee>
          {headline.subtitle && <AutoMarquee as="div" className="text-[11px] leading-tight text-ivory-200/65">{headline.subtitle}</AutoMarquee>}
        </div>
        <PhaseTimerBar clock={clock} accentClass={headline.night ? 'bg-[#d77a63]' : 'bg-gold'} />
        <button
          type="button"
          data-testid="classic-timeline-btn"
          onClick={onTimeline}
          aria-label="公开记录"
          title="公开记录"
          className="grid size-8 shrink-0 place-items-center rounded-full bg-base-950/70 text-ivory-200/80 ring-1 ring-ivory-200/15 hover:text-ivory-50"
        >
          <ScrollText className="size-4" />
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 我的身份焦点条

const CAMP_TONE: Record<ClassicCamp, InfoTone> = { WEREWOLF: 'wolf', GOOD: 'good' };
const WIN_RULE: Record<ClassicCamp, string> = {
  WEREWOLF: '狼人阵营：杀光所有神职、或杀光所有平民、或存活狼人数不少于存活好人数时获胜。',
  GOOD: '好人阵营：所有狼人出局时获胜。',
};
const FACT_GLYPH: Record<ClassicFocusFact['kind'], ReactNode> = {
  sheriff: <Star className="size-3.5 fill-current" />,
  ally: <ClassicRoleToken role="WEREWOLF" size={16} />,
  check: <Eye className="size-3.5" />,
  antidote: <FlaskConical className="size-3.5" />,
  poison: <FlaskConical className="size-3.5" />,
  guard: <Shield className="size-3.5" />,
};

/** 对局中贴在阶段条下方：本人身份（点开看技能与胜负条件）、阵营、存活状态、关键私密信息。 */
function ClassicIdentityFocus({ focus }: { focus: ClassicFocusView }) {
  const guide = guideRoleOf('classic-werewolf', focus.role);
  const tone = CAMP_TONE[focus.camp];
  return (
    <FocusShell testId="classic-identity-focus">
      <div className="flex min-w-0 items-center gap-2.5 md:flex-1">
        <InfoPopover
          title={focus.roleName}
          tag={focus.campZh}
          tone={tone}
          icon={<ClassicRoleToken role={focus.role} size={34} />}
          body={guide?.skill}
          points={[`当前状态：${focus.statusZh}`, `关键信息：${focus.summary}`, WIN_RULE[focus.camp]]}
          side="bottom"
          align="start"
        >
          <button
            type="button"
            data-testid="classic-my-role"
            data-role={focus.role}
            aria-label={`我的身份：${focus.roleName}（${focus.campZh}），点击查看说明`}
            className="relative grid size-11 shrink-0 place-items-center rounded-full transition active:scale-95"
          >
            <ClassicRoleToken role={focus.role} size={40} showLabel className={cn(!focus.alive && 'grayscale-[0.6]')} />
          </button>
        </InfoPopover>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ivory-200/75">
            <AutoMarquee className="min-w-0">
              我的身份：<span className="font-bold text-ivory-50">{focus.roleName}</span>（{focus.campZh}）
            </AutoMarquee>
            <span
              className={cn(
                'shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-bold ring-1',
                focus.alive ? 'bg-speak/15 text-speak ring-speak/50' : 'bg-base-950/60 text-ivory-200/70 ring-ivory-200/25',
              )}
            >
              {focus.alive ? '存活' : '已出局'}
            </span>
          </div>
          <AutoMarquee as="div" className="text-[13.5px] font-bold text-ivory-50" title={focus.summary}>
            {focus.summary}
          </AutoMarquee>
        </div>
      </div>
      {focus.facts.length > 0 && (
        <BadgeRow label="我的私密信息">
          {focus.facts.map((f) => (
            <BadgeItem key={f.key}>
              <ExplainBadge label={f.label} glyph={FACT_GLYPH[f.kind]} tone={f.tone} title={f.title} tag={f.kind === 'sheriff' ? '全员可见' : '仅你可见'} body={f.detail} />
            </BadgeItem>
          ))}
        </BadgeRow>
      )}
    </FocusShell>
  );
}

// ------------------------------------------------------------------ 圆台

function ClassicRing({
  s,
  seats,
  action,
  aim,
  night,
  voiceOf,
  onSeat,
  center,
}: {
  s: ClassicWerewolfSnapshot;
  seats: readonly ClassicSeat[];
  action: ClassicAction;
  aim: string | null;
  night: boolean;
  voiceOf: (seat: ClassicSeat) => SeatVoice;
  onSeat: (playerId: string) => void;
  center: (diameter: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useElementSize(ref);
  // 对局中本人席位在圆盘与名字之间多一行身份名签：圆环为它预留高度
  const myRole = s.phase === 'LOBBY' ? null : s.myRole;
  const ring = useMemo(
    () =>
      placeRing(
        size.w,
        size.h,
        seats.map((x) => x.slot),
        seats.map((x) => x.isMe),
        { label: 30 + (myRole ? CAPTION_RESERVE : 0) },
      ),
    [size.w, size.h, seats, myRole],
  );
  const measured = size.w > 0 && size.h > 0;
  // 台心直径按圆环真实内径计算（不设硬下限）；内径过小（如 390×664 竖屏）时不画台心，避免盖住上下席位
  const disc = Math.round(Math.max(0, Math.min(260, (Math.min(ring.frame.rx, ring.frame.ry) - ring.size.seat / 2 - 10) * 2)));
  const intents = useMemo(() => wolfIntents(s), [s]);
  const marks = useMemo(() => seerMarks(s), [s]);
  const me = s.myPlayerId;
  const myWolfVote = s.wolfKillVotes[me];
  const chosen = (pid: string) =>
    (action.kind === 'wolf_kill' && myWolfVote === pid) || ((s.phase === 'DAY_VOTE' || s.phase === 'PK_VOTE') && s.myVoteTargetId === pid);

  return (
    <div ref={ref} className={cn('relative h-full w-full overflow-hidden', night ? 'council-night' : 'council-day')}>
      <AstrolabeBackdrop night={night} bloodMoon w={size.w} h={size.h} cx={ring.frame.cx} cy={ring.frame.cy} frame={measured ? ring.frame : null} />
      {measured && (
        <>
          {disc >= MIN_CENTER_DISC && (
            <div className="absolute z-[5] -translate-x-1/2 -translate-y-1/2" style={{ left: ring.frame.cx, top: ring.frame.cy, width: disc, height: disc }}>
              {center(disc)}
            </div>
          )}
          {seats.map((seat, i) => {
            const place = ring.places[i];
            if (!place) return null;
            const pid = seat.playerId;
            const targetable = action.targets.has(pid) && !action.done;
            const dead = s.phase !== 'LOBBY' && !seat.alive;
            const member: PublicMemberView = seat.member ?? {
              playerId: pid,
              nickname: seat.nickname,
              isHost: false,
              isConnected: false,
              isReady: false,
              joinedAt: 0,
              voiceMutedByUser: false,
              colorIndex: 0,
            };
            const wolvesHere = (intents.get(pid) ?? []).map((id) => {
              const w = seats.find((x) => x.playerId === id);
              return w ? `${w.seatNo}号${w.isMe ? '（你）' : ''}` : '';
            });
            const ally = s.wolfAllyIds.includes(pid);
            const camp = marks.get(pid);
            return (
              <RingSeatAnchor key={pid} anchorId={pid} x={place.x} y={place.y} diameter={place.diameter} labelAbove={place.above}>
                <MemberSeat
                  member={member}
                  isMe={seat.isMe}
                  voice={voiceOf(seat)}
                  diameter={place.diameter}
                  seatNo={seat.seatNo}
                  ghost={dead}
                  labelAbove={place.above}
                  labelMaxWidth={place.labelWidth}
                  ready={s.phase === 'LOBBY' ? (seat.member?.isReady ?? false) : null}
                  aimable={targetable && aim !== pid}
                  selected={aim === pid || chosen(pid)}
                  testId={`classic-seat-${seat.seatNo}`}
                  ariaLabel={`${seat.seatNo} 号${seat.nickname}${seat.isMe ? `（你${myRole ? `，${classicRoleName(myRole)}` : ''}）` : ''}${dead ? '，已出局' : ''}${targetable ? '，可选择' : ''}`}
                  onClick={targetable ? () => onSeat(pid) : undefined}
                  face={seat.isMe && s.myRole ? <ClassicRoleToken role={s.myRole} size={place.diameter} className="size-full" /> : undefined}
                  faceCaption={seat.isMe && myRole ? <MyRoleCaption role={myRole} maxWidth={place.labelWidth} /> : undefined}
                  crest={<SeatCrest s={s} seat={seat} />}
                  badge={<SeatBadge s={s} seat={seat} wolves={wolvesHere} />}
                  mark={ally || camp ? <SeatMark seat={seat} ally={ally} camp={camp ?? null} /> : undefined}
                />
              </RingSeatAnchor>
            );
          })}
        </>
      )}
    </div>
  );
}

/** 本人席位圆盘下的中文身份名签（圆盘本身已换成身份纹章）。 */
function MyRoleCaption({ role, maxWidth }: { role: ClassicRoleId; maxWidth: number }) {
  const name = classicRoleName(role);
  return (
    <RoleNameTag fontPx={tagFontFor(name, maxWidth)} style={{ maxWidth }}>
      {name}
    </RoleNameTag>
  );
}

// 席位边缘角标：实心短词（警长 / 上警 / 对决 / 狼友 / 验狼 …），是席位按钮的兄弟节点，点开即看说明。

function SeatCrest({ s, seat }: { s: ClassicWerewolfSnapshot; seat: ClassicSeat }) {
  if (seat.isSheriff) {
    return (
      <ExplainBadge
        variant="rim"
        tone="gold"
        label="警长"
        title={`${seat.seatNo}号是警长`}
        body="放逐投票时警长的一票计 1.5 票；警长出局时可以把警徽移交给一名存活玩家，或撕毁警徽。"
      />
    );
  }
  if (s.phase === 'SHERIFF_ELECTION' && s.sheriffCandidateIds.includes(seat.playerId)) {
    return (
      <ExplainBadge
        variant="rim"
        tone="amber"
        label="上警"
        title="警长候选人"
        body={`${seat.seatNo}号报名竞选警长。没上警的玩家投票，得票最高者当选；只有一人上警时直接当选，平票则警徽流失。`}
      />
    );
  }
  if (s.phase === 'PK_VOTE' && s.pkCandidateIds.includes(seat.playerId)) {
    return (
      <ExplainBadge
        variant="rim"
        tone="blood"
        label="对决"
        title="平票对决"
        body={`${seat.seatNo}号在放逐投票中平票。对决的玩家本轮不能投票，其余存活玩家只在平票者中再投一次；再平则当天无人出局。`}
      />
    );
  }
  return null;
}

/** 左下角私密印记：狼同伴（只有狼人可见）优先，其次是预言家的查验结果。 */
function SeatMark({ seat, ally, camp }: { seat: ClassicSeat; ally: boolean; camp: ClassicCamp | null }) {
  const who = `${seat.seatNo}号「${seat.nickname}」`;
  if (ally) {
    return <ExplainBadge variant="rim" tone="wolf" label="狼友" title="狼同伴" tag="仅你可见" body={`${who}是你的狼同伴，夜里一起商量袭击目标。只有狼人能看到这个标记。`} />;
  }
  if (camp) {
    const wolf = camp === 'WEREWOLF';
    return (
      <ExplainBadge
        variant="rim"
        tone={wolf ? 'wolf' : 'good'}
        label={wolf ? '验狼' : '验好'}
        title={`查验结果：${wolf ? '狼人' : '好人'}`}
        tag="仅你可见"
        body={wolf ? `你查验过${who}：属于狼人阵营。` : `你查验过${who}：不是狼人（神职或平民）。`}
      />
    );
  }
  return null;
}

function SeatBadge({ s, seat, wolves }: { s: ClassicWerewolfSnapshot; seat: ClassicSeat; wolves: readonly string[] }) {
  const pid = seat.playerId;
  if (s.phase === 'NIGHT' && wolves.length > 0) {
    return (
      <ExplainBadge
        variant="rim"
        tone="blood"
        label={`${wolves.length}狼`}
        title="狼队意向"
        tag="仅狼人可见"
        body={`${wolves.join('、')}选择今晚袭击${seat.seatNo}号「${seat.nickname}」。得票最多的目标会被袭击（并列时随机），可以在狼队私聊里商量后改选。`}
      />
    );
  }
  const locked =
    ((s.phase === 'DAY_VOTE' || s.phase === 'PK_VOTE') && s.votedPlayerIds.includes(pid)) ||
    (s.phase === 'SHERIFF_ELECTION' && s.sheriffStep === 'VOTE' && s.sheriffVotedPlayerIds.includes(pid));
  if (locked) {
    return <ExplainBadge variant="rim" tone="blood" label="已投" title="已投票" body={`${seat.seatNo}号已经投出本轮的票，结果在全员投完后公布。`} />;
  }
  if (s.phase === 'DAY_DISCUSS' && s.readyToVotePlayerIds.includes(pid)) {
    return (
      <ExplainBadge
        variant="rim"
        tone="gold"
        label="准备"
        title="准备投票"
        body={`${seat.seatNo}号觉得讨论够了，准备进入投票。过半存活玩家准备后进入放逐投票。`}
      />
    );
  }
  return null;
}

// ------------------------------------------------------------------ 台心星盘

function CenterDisc({
  s,
  seats,
  headline,
  diameter,
  lobbyTarget,
  isHost,
  onConfig,
}: {
  s: ClassicWerewolfSnapshot;
  seats: readonly ClassicSeat[];
  headline: PhaseHeadline;
  diameter: number;
  lobbyTarget: number;
  isHost: boolean;
  onConfig: () => void;
}) {
  const alive = s.players.filter((p) => p.alive).length;
  let note: string | null = null;
  switch (s.phase) {
    case 'NIGHT':
      note = '天黑请闭眼，全员静音';
      break;
    case 'SHERIFF_ELECTION':
      note = s.sheriffCandidateIds.length > 0 ? `上警：${s.sheriffCandidateIds.map((id) => seatName(seats, id)).join('、')}` : '等待报名上警';
      break;
    case 'DAWN_ANNOUNCE':
      note = s.dawnSummaryZh ? presentServerText(s.dawnSummaryZh) : '天亮了';
      break;
    case 'HUNTER_SHOOT':
    case 'SHERIFF_TRANSFER':
      note = s.lastVoteSummaryZh ? presentServerText(s.lastVoteSummaryZh) : s.dawnSummaryZh ? presentServerText(s.dawnSummaryZh) : null;
      break;
    case 'DAY_DISCUSS':
      note = `准备投票 ${s.readyToVotePlayerIds.length} / ${readyThreshold(alive)}`;
      break;
    case 'DAY_VOTE':
    case 'PK_VOTE':
      note = `已投票 ${s.votedPlayerIds.length} 人 · 存活 ${alive} 人`;
      break;
    case 'VOTE_RESULT':
      note = s.lastVoteSummaryZh ? presentServerText(s.lastVoteSummaryZh) : '公投结果已揭晓';
      break;
    case 'LAST_WORDS':
      note = `「${seatName(seats, s.lastWordsPlayerId)}」正在发表遗言`;
      break;
    default:
      note = null;
  }

  if (s.phase === 'LOBBY') {
    const groups = CLASSIC_ROLE_IDS.map((r) => ({ r, n: s.deck.filter((x) => x === r).length })).filter((g) => g.n > 0);
    const token = diameter >= 200 ? 30 : 24;
    return (
      <div className="grid size-full place-items-center rounded-full bg-base-950/60 shadow-[0_0_40px_rgba(196,85,58,0.15)] ring-1 ring-gold/30">
        <div className="flex max-w-[82%] flex-col items-center gap-1.5 text-center">
          <span className="text-[10px] tracking-[0.2em] text-ivory-200/55">本局身份</span>
          <div className="flex flex-wrap justify-center gap-1.5">
            {groups.map((g) => (
              <span key={g.r} className="relative" title={`${classicRoleName(g.r)} × ${g.n}`}>
                <ClassicRoleToken role={g.r} size={token} />
                {g.n > 1 && (
                  <span className="tabular absolute -right-1.5 -top-1 grid h-[14px] min-w-[14px] place-items-center rounded-full bg-gold px-0.5 font-mono text-[9px] font-bold text-base-950">
                    {g.n}
                  </span>
                )}
              </span>
            ))}
          </div>
          <span className={cn('tabular font-mono text-[12px]', s.deck.length === lobbyTarget ? 'text-ivory-100' : 'text-warn')}>
            {s.deck.length} / {lobbyTarget}
          </span>
          <span className="text-[10px] text-ivory-200/60">{s.enableSheriff ? '首日竞选警长' : '不设警长'}</span>
          <button
            type="button"
            onClick={onConfig}
            className="flex h-6 items-center gap-1 rounded-full bg-base-950/80 px-2 text-[11px] font-semibold text-gold ring-1 ring-gold/45 transition hover:bg-base-800"
          >
            <SlidersHorizontal className="size-3" />
            {isHost ? '调整' : '查看'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'grid size-full place-items-center rounded-full ring-1',
        headline.night ? 'bg-[#1a0f14]/70 shadow-[0_0_48px_rgba(196,85,58,0.28)] ring-[#d77a63]/35' : 'bg-base-950/55 shadow-[0_0_40px_rgba(208,173,102,0.18)] ring-gold/30',
      )}
    >
      <div className="flex max-w-[78%] flex-col items-center gap-1 text-center">
        {headline.night ? <Moon className="size-6 fill-[#c4553a] text-[#e08f7a]" /> : <Sun className="size-6 text-gold" />}
        <span className="font-serif text-[15px] font-bold tracking-wider text-ivory-50">{headline.title}</span>
        {headline.subtitle && <span className="text-[11px] text-ivory-200/70">{headline.subtitle}</span>}
        {note && <p className="line-clamp-4 text-[11px] leading-snug text-ivory-200/80">{note}</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 底栏：狼队私聊

function WolfChatBox({
  s,
  seats,
  messages,
  busy,
  onSend,
}: {
  s: ClassicWerewolfSnapshot;
  seats: readonly ClassicSeat[];
  messages: readonly ClassicWolfChatMessage[];
  busy: boolean;
  /** 命令入队返回 commandId；连接未就绪时返回 null，保留输入。 */
  onSend: (content: string) => string | null;
}) {
  const [text, setText] = useState('');
  // 窄屏（< md）默认收成一行，点开才占用底栏高度；md 及以上始终展开
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, expanded]);
  const intents = Object.entries(s.wolfKillVotes).map(([wolf, target]) => `${seatName(seats, wolf)}→${target ? seatName(seats, target) : '空刀'}`);
  const latest = messages[messages.length - 1];
  const summary = expanded
    ? intents.length > 0
      ? `意向：${intents.join('；')}`
      : '仅狼同伴可见'
    : latest
      ? `${latest.nickname}：${latest.content}`
      : intents.length > 0
        ? `意向：${intents.join('；')}`
        : '点开和狼同伴商量今晚的目标';
  const send = () => {
    const content = text.trim();
    if (!content) return;
    if (onSend(content) !== null) setText('');
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls="classic-wolf-chat-panel"
        onClick={() => setExpanded((v) => !v)}
        className="flex h-9 min-w-0 items-center gap-2 rounded-full bg-[#2a1215]/80 px-3 text-[12px] ring-1 ring-[#c4553a]/40 md:hidden"
      >
        <span className="shrink-0 font-semibold text-[#f3c2b4]">狼队私聊</span>
        <AutoMarquee className="min-w-0 flex-1 text-left text-ivory-200/70">{summary}</AutoMarquee>
        {messages.length > 0 && (
          <span className="tabular grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full bg-[#c4553a] px-1 font-mono text-[10px] font-bold text-ivory-50">
            {messages.length}
          </span>
        )}
        {expanded ? <ChevronUp className="size-4 shrink-0 text-[#f3c2b4]" /> : <ChevronDown className="size-4 shrink-0 text-[#f3c2b4]" />}
      </button>
      <section
        id="classic-wolf-chat-panel"
        data-testid="classic-wolf-chat"
        aria-label="狼队私聊"
        className={cn('rounded-xl bg-[#2a1215]/70 p-2 ring-1 ring-[#c4553a]/35 md:block', expanded ? 'block' : 'hidden')}
      >
        <div className="mb-1 hidden items-center justify-between gap-2 text-[11px] text-[#f3c2b4] md:flex">
          <span className="shrink-0 font-semibold">狼队私聊 · 仅狼同伴可见</span>
          {intents.length > 0 && <span className="min-w-0 truncate text-ivory-200/65">意向：{intents.join('；')}</span>}
        </div>
        <div ref={listRef} className="max-h-[84px] overflow-y-auto overflow-x-hidden pr-1 text-[12px] leading-snug">
          {messages.length === 0 ? (
            <p className="text-ivory-200/45">还没有消息，和狼同伴商量今晚的目标吧</p>
          ) : (
            messages.map((m) => (
              <p key={m.id} className="break-words">
                <span className="font-semibold text-[#f3c2b4]">{m.nickname}：</span>
                <span className="text-ivory-100">{m.content}</span>
              </p>
            ))
          )}
        </div>
        <form
          className="mt-1.5 flex min-w-0 items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <input
            data-testid="classic-wolf-chat-input"
            value={text}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
            placeholder="只有狼同伴能看到"
            aria-label="狼队私聊输入"
            className="h-9 min-w-0 flex-1 rounded-full bg-base-950/80 px-3 text-[13px] text-ivory-50 outline-none ring-1 ring-[#c4553a]/40 placeholder:text-ivory-200/40 focus:ring-[#c4553a]"
          />
          <button
            type="submit"
            data-testid="classic-wolf-chat-send"
            disabled={busy || text.trim().length === 0}
            aria-label="发送"
            className="grid size-9 shrink-0 place-items-center rounded-full bg-[#c4553a] text-ivory-50 transition hover:brightness-110 disabled:opacity-40"
          >
            <Send className="size-4" />
          </button>
        </form>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ 底栏：公开记录（白天讨论时内嵌最近几条）

function TimelineMini({ s }: { s: ClassicWerewolfSnapshot }) {
  const rows = timelineRows(s.publicTimeline).slice(-4);
  if (rows.length === 0) return null;
  return (
    <ol aria-label="公开记录" className="max-h-[72px] overflow-y-auto overflow-x-hidden rounded-xl bg-base-950/50 px-2.5 py-1.5 text-[11px] leading-snug ring-1 ring-ivory-200/10">
      {rows.map((r) => (
        <li key={r.id} className="break-words text-ivory-200/80">
          <span className="text-gold/80">{r.label}</span> {r.text}
        </li>
      ))}
    </ol>
  );
}

function TimelineSheet({ open, onOpenChange, s }: { open: boolean; onOpenChange: (open: boolean) => void; s: ClassicWerewolfSnapshot }) {
  const rows = timelineRows(s.publicTimeline);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
        <Dialog.Content
          data-testid="classic-timeline-sheet"
          className="glass fixed inset-x-0 bottom-0 z-[71] flex max-h-[80dvh] w-full flex-col overflow-hidden rounded-t-2xl text-ivory-100 shadow-[var(--shadow-float)] md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:w-[520px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl"
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-ivory-200/10 px-4 py-3">
            <Dialog.Title className="min-w-0 flex-1 font-serif text-[17px] font-bold tracking-wider">公开记录</Dialog.Title>
            <Dialog.Description className="sr-only">本局所有公开发生的事件，按时间顺序排列</Dialog.Description>
            <Dialog.Close asChild>
              <button type="button" aria-label="关闭" className="grid size-9 shrink-0 place-items-center rounded-full text-ivory-200/70 ring-1 ring-ivory-200/15 hover:text-ivory-50">
                <X className="size-4" />
              </button>
            </Dialog.Close>
          </header>
          <ol className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3 text-[13px] leading-relaxed">
            {rows.length === 0 ? (
              <li className="text-ivory-200/55">暂无公开事件</li>
            ) : (
              rows.map((r) => (
                <li key={r.id} className="border-b border-ivory-200/5 py-1.5 last:border-0">
                  <div className="text-[11px] text-gold/80">{r.label}</div>
                  <div className="break-words text-ivory-100">{r.text}</div>
                </li>
              ))
            )}
          </ol>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ------------------------------------------------------------------ 底栏：动作按钮

function ActionButtons({
  s,
  seats,
  action,
  aim,
  busy,
  onSubmit,
  onWitchSave,
  onWitchSkip,
  onSignup,
  onReadyToVote,
  onFinishLastWords,
}: {
  s: ClassicWerewolfSnapshot;
  seats: readonly ClassicSeat[];
  action: ClassicAction;
  aim: string | null;
  busy: boolean;
  onSubmit: (target: string | null) => void;
  onWitchSave: () => void;
  onWitchSkip: () => void;
  onSignup: (run: boolean) => void;
  onReadyToVote: () => void;
  onFinishLastWords: () => void;
}) {
  const me = s.myPlayerId;
  const aimName = seatName(seats, aim);
  switch (action.kind) {
    case 'none':
      return null;
    case 'finish_last_words':
      return (
        <div className="flex justify-center">
          <GoldButton testId="classic-finish-last-words-btn" onClick={onFinishLastWords} disabled={busy} icon={<Check className="size-4" />}>
            发表完毕 · 结束遗言
          </GoldButton>
        </div>
      );
    case 'sheriff_signup': {
      const running = s.sheriffCandidateIds.includes(me);
      return (
        <div className="flex flex-wrap justify-center gap-2">
          <GoldButton testId="classic-sheriff-run-btn" onClick={() => onSignup(true)} disabled={busy || running} icon={<Flag className="size-4" />}>
            {running ? '已上警' : '上警'}
          </GoldButton>
          <GoldButton testId="classic-sheriff-pass-btn" tone="quiet" onClick={() => onSignup(false)} disabled={busy} icon={<X className="size-4" />}>
            {running ? '退水' : '不上警'}
          </GoldButton>
        </div>
      );
    }
    case 'ready_to_vote': {
      const mine = s.readyToVotePlayerIds.includes(me);
      const alive = s.players.filter((p) => p.alive).length;
      return (
        <div className="flex justify-center">
          <GoldButton testId="classic-ready-vote-btn" tone={mine ? 'quiet' : 'gold'} onClick={onReadyToVote} disabled={busy} icon={<Vote className="size-4" strokeWidth={2.5} />}>
            {mine ? '取消准备' : '准备投票'}
            <span className="tabular font-mono text-[12px]">
              {s.readyToVotePlayerIds.length}/{readyThreshold(alive)}
            </span>
          </GoldButton>
        </div>
      );
    }
    case 'witch': {
      const w = witchPanel(s);
      if (!w) return null;
      const attacked = w.attackedName
        ? `今晚遇袭：${w.attackedName}`
        : w.hasAntidote
          ? '今晚无人遇袭'
          : '解药已用完，看不到今晚遇袭者';
      return (
        <div className="flex flex-col items-center gap-2">
          <span data-testid="classic-witch-attacked" className="rounded-full bg-[#c4553a]/15 px-3 py-1 text-[12px] text-[#f3c2b4] ring-1 ring-[#c4553a]/40">
            {attacked}
          </span>
          <div className="flex flex-wrap justify-center gap-2">
            {w.canSave && (
              <GoldButton testId="classic-witch-save-btn" onClick={onWitchSave} disabled={busy} icon={<FlaskConical className="size-4" />}>
                救下 {w.attackedName}
              </GoldButton>
            )}
            {w.canPoison && (
              <GoldButton testId="classic-witch-poison-btn" onClick={() => aim && onSubmit(aim)} disabled={!aim || busy} icon={<FlaskConical className="size-4" />} className="bg-[#7d4fa8] text-ivory-50">
                {aim ? `毒杀 ${aimName}` : '点选毒杀目标'}
              </GoldButton>
            )}
            <GoldButton testId="classic-witch-skip-btn" tone="quiet" onClick={onWitchSkip} disabled={busy}>
              不用药
            </GoldButton>
          </div>
        </div>
      );
    }
    default:
      return (
        <div className="flex flex-wrap justify-center gap-2">
          <GoldButton testId="classic-confirm-btn" onClick={() => aim && onSubmit(aim)} disabled={!aim || busy} icon={<Check className="size-4" strokeWidth={3} />}>
            {aim ? `${action.confirmZh ?? '确认'} · ${aimName}` : '先点选一名玩家'}
          </GoldButton>
          {action.skipZh && (
            <GoldButton testId="classic-skip-btn" tone="quiet" onClick={() => onSubmit(null)} disabled={busy}>
              {action.skipZh}
            </GoldButton>
          )}
        </div>
      );
  }
}

function SheriffToggle({ enabled, isHost, busy, onToggle }: { enabled: boolean; isHost: boolean; busy: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      data-testid="classic-sheriff-toggle"
      disabled={!isHost || busy}
      onClick={onToggle}
      className="flex h-11 shrink-0 items-center gap-2 rounded-full bg-base-950/70 px-3 text-[13px] text-ivory-100 ring-1 ring-ivory-200/20 transition enabled:hover:bg-base-800 disabled:cursor-default"
    >
      <Star className={cn('size-4', enabled ? 'fill-gold text-gold' : 'text-ivory-200/50')} />
      警长竞选
      <span className={cn('relative h-5 w-9 rounded-full transition', enabled ? 'bg-gold' : 'bg-base-800 ring-1 ring-ivory-200/20')}>
        <span className={cn('absolute top-0.5 size-4 rounded-full bg-ivory-50 shadow transition-all', enabled ? 'left-[18px]' : 'left-0.5')} />
      </span>
    </button>
  );
}

// ------------------------------------------------------------------ 终局复盘

function GameOverReview({ s }: { s: ClassicWerewolfSnapshot }) {
  const over = s.gameOver;
  const rows = useMemo(() => reviewRows(s), [s]);
  const chronicle = useMemo(() => timelineRows(over?.timeline ?? s.publicTimeline), [over, s.publicTimeline]);
  const outcome = myOutcome(s);
  if (!over) return null;
  return (
    <div className="h-full overflow-y-auto overflow-x-hidden px-3 py-4 md:px-5">
      <div className="mx-auto flex max-w-[860px] flex-col gap-4">
        <section data-testid="classic-game-over" data-winner={over.winner} className="glass flex items-center gap-3 rounded-2xl p-3 shadow-[var(--shadow-float)]">
          <ClassicRoleToken role={over.winner === 'WEREWOLF' ? 'WEREWOLF' : 'SEER'} size={52} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-serif text-[19px] font-bold tracking-wider text-ivory-50">{WINNER_ZH[over.winner]}</span>
              {outcome !== null && (
                <span className={cn('flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-bold', outcome ? 'bg-gold text-base-950' : 'bg-[#4b545d] text-ivory-100')}>
                  {outcome ? <Trophy className="size-3" /> : <X className="size-3" />}
                  {outcome ? '你赢了' : '你输了'}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12px] leading-snug text-ivory-200/75">{presentServerText(over.winReasonZh)}</p>
          </div>
        </section>

        <section aria-label="身份揭晓">
          <h3 className="mb-2 text-[12px] font-semibold tracking-wider text-ivory-200/60">身份揭晓</h3>
          <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {rows.map((r) => (
              <li
                key={r.playerId}
                data-testid={`classic-review-${r.seatNo}`}
                className={cn('flex min-w-0 items-center gap-2.5 rounded-xl px-2 py-1.5 ring-1', r.won ? 'bg-gold/10 ring-gold/35' : 'bg-base-950/50 ring-ivory-200/10')}
              >
                <span className="tabular w-5 shrink-0 text-center font-mono text-[12px] text-ivory-200/60">{r.seatNo}</span>
                <ClassicRoleToken role={r.roleId} size={38} showLabel className={cn(!r.alive && 'grayscale-[0.6]')} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[13px] font-semibold text-ivory-50">{r.nickname}</span>
                    <span className={cn('shrink-0 text-[11px]', r.camp === 'WEREWOLF' ? 'text-[#f3a895]' : 'text-[#aebfe6]')}>{r.roleName}</span>
                  </div>
                  <div className={cn('text-[11px]', r.alive ? 'text-speak' : 'text-ivory-200/55')}>{r.fateZh}</div>
                </div>
                {r.won && <Trophy className="size-4 shrink-0 text-gold" />}
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="完整战报">
          <h3 className="mb-2 text-[12px] font-semibold tracking-wider text-ivory-200/60">完整战报</h3>
          <ol className="rounded-xl bg-base-950/50 px-3 py-2 text-[12.5px] leading-relaxed ring-1 ring-ivory-200/10">
            {chronicle.map((r) => (
              <li key={r.id} className="border-b border-ivory-200/5 py-1 last:border-0">
                <span className="mr-1.5 text-[11px] text-gold/80">{r.label}</span>
                <span className="break-words text-ivory-100">{r.text}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
