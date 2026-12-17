// 插件：阿瓦隆（5–10 人）。圆桌席位复用经典狼人杀的 placeRing / 星盘背景 / MemberSeat：
// 队长组队 → 全员表决 → 出车成员秘密执行任务 →（7 人及以上可选）湖中仙女查验 → 蓝方三胜后刺客刺杀梅林 → 终局揭晓。
// 私密信息只来自服务端为本人裁剪的快照：我的角色、可见的红方 / 两位人影、湖中查验结果。
// 对局中顶栏下方是「我的身份焦点条」（身份 / 阵营 / 视野总结 / 查验徽标，点开看说明）；席位角标都是可点的中文短词。
import {
  AVALON_MAX_PLAYERS,
  AVALON_MIN_PLAYERS,
  validateAvalonConfig,
  type AvalonAlignment,
  type AvalonRoleId,
  type AvalonSnapshot,
  type AvalonVoteRecord,
  type PublicMemberView,
  type PublicRoomMeta,
} from '@online/shared';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Eye, Gem, Hourglass, Lock, RotateCcw, ScrollText, Sparkles, Swords, ThumbsDown, ThumbsUp, Trophy, Users, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AstrolabeBackdrop } from '../../components/AstrolabeBackdrop';
import { AutoMarquee } from '../../components/AutoMarquee';
import { BadgeItem, BadgeRow, FocusShell } from '../../components/FocusBar';
import { ExplainBadge, InfoPopover, type InfoTone } from '../../components/InfoPopover';
import { GoldButton, LobbyReadyStart } from '../../components/LobbyControls';
import { MemberSeat, RingSeatAnchor, seatVoiceOf } from '../../components/MemberSeat';
import { PhaseTimerBar } from '../../components/PhaseTimerBar';
import { getGameAudio, type CueId } from '../../lib/game-audio';
import { guideRoleOf } from '../../lib/game-guides';
import { placeRing } from '../../lib/geometry';
import { useCountdownTicks, useSnapshotBeats } from '../../lib/stage-fx';
import { tintOf } from '../../lib/player-colors';
import { computePhaseClock, useServerNow, type PhaseClock } from '../../lib/time';
import { useElementSize } from '../../lib/use-element-size';
import { cn } from '../../lib/utils';
import type { PlatformClient } from '../../net/platform-client';
import type { LiveKitVoice } from '../../voice/useLiveKitVoice';
import type { GameStageProps } from '../types';
import { RoleNameTag, tagFontFor } from '../werewolf/RoleToken';
import { AvalonRoleGlyph, AvalonRoleToken } from './AvalonRoleToken';
import { avalonBeats } from './narration';
import {
  AVALON_PHASE_ZH,
  AVALON_WIN_REASON_ZH,
  CAMP_COLOR,
  CAMP_ZH,
  REJECTION_LIMIT,
  attemptNumber,
  avalonActionFor,
  canSubmitTeam,
  configToggles,
  didIWin,
  isInRound,
  ladyFindingViews,
  layoutAvalonSeats,
  nicknameOf,
  questTrack,
  recentVote,
  revealRows,
  roleCounts,
  roleDef,
  roleName,
  roleShortName,
  visionBadgeViews,
  visionMarks,
  visionSummary,
  voteMatrix,
  type AvalonAction,
  type AvalonSeat,
  type AvalonToggleKey,
  type VisionMark,
} from './view-model';

/** 台心面板的最小直径；圆环内径不够时不画，避免盖住席位。 */
const MIN_CENTER_DISC = 96;
/** 本人身份名签一行的高度（与一夜议事台、经典圆台一致）。 */
const CAPTION_RESERVE = 24;

export function AvalonStage({ snapshot: s, room, myPlayerId: me, client, voice, clockOffsetMs, busy, footerDock }: GameStageProps<AvalonSnapshot>) {
  const isHost = room.hostPlayerId === me;
  const seats = useMemo(() => layoutAvalonSeats(s, room, me), [s, room, me]);
  const action = useMemo(() => avalonActionFor(s, me), [s, me]);
  const marks = useMemo(() => visionMarks(s), [s]);
  const now = useServerNow(clockOffsetMs);
  const clock = computePhaseClock(s.phaseStartedAt, s.phaseEndsAt, now);
  const roundId = s.roundId;
  const inRound = isInRound(s, me);
  const [historyOpen, setHistoryOpen] = useState(false);

  // 法官播报：组队 / 表决 / 任务成败 / 湖中仙女 / 刺杀 / 终局；圆桌表决最后 5 秒心跳倒计时
  useSnapshotBeats(s, avalonBeats);
  useCountdownTicks(s.phaseEndsAt, clockOffsetMs, s.phase === 'TEAM_VOTE');

  // 本地选择：组队名单 / 查验或刺杀目标，换阶段、换轮次、换队长即清空
  const stepKey = `${roundId}|${s.phase}|${s.currentQuestNumber}|${s.rejectedCount}`;
  const [picks, setPicks] = useState<string[]>([]);
  const [aim, setAim] = useState<string | null>(null);
  useEffect(() => {
    setPicks([]);
    setAim(null);
  }, [stepKey]);
  const aimed = aim && action.targets.has(aim) ? aim : null;

  const inRoundCmd = (name: string, payload: Record<string, unknown>, cue?: CueId) => {
    const sent = roundId ? client.gameCommand(name, { roundId, ...payload }) : null;
    if (sent !== null && cue) getGameAudio().playCue(cue);
    return sent;
  };

  const onSeat = (pid: string) => {
    if (action.kind === 'propose') {
      setPicks((cur) => (cur.includes(pid) ? cur.filter((x) => x !== pid) : cur.length >= action.need ? cur : [...cur, pid]));
    } else if (action.kind === 'lady' || action.kind === 'assassinate') {
      setAim((a) => (a === pid ? null : pid));
    }
  };

  const meMember = room.members.find((m) => m.playerId === me);
  const toggleReady = () => client.send({ event: 'toggle_ready', ready: !(meMember?.isReady ?? false) });

  return (
    <div data-testid="avalon-phase" data-phase={s.phase} data-quest={s.currentQuestNumber} className="relative flex h-full min-h-0 flex-col">
      <AvalonHeader s={s} clock={clock} onHistory={() => setHistoryOpen(true)} />

      {inRound && s.myRole && s.phase !== 'LOBBY' && s.phase !== 'GAME_OVER' && <AvalonIdentityFocus s={s} role={s.myRole} />}

      {s.phase !== 'LOBBY' && !inRound && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-[#262a33]/95 px-3 py-1.5 text-[12px] text-ivory-200/85 md:px-5">
          <Eye className="size-4 shrink-0 text-ivory-200/70" />
          你未参与本局，正在观战
        </div>
      )}

      <main className="relative min-h-0 flex-1">
        {s.phase === 'GAME_OVER' ? (
          <GameOverView s={s} me={me} />
        ) : (
          <AvalonRing
            s={s}
            seats={seats}
            action={action}
            picks={picks}
            aim={aimed}
            marks={marks}
            voice={voice}
            onSeat={onSeat}
            center={(d) => <CenterDisc s={s} diameter={d} picks={picks} action={action} />}
          />
        )}
      </main>

      <footer className="relative z-30 shrink-0 border-t bg-base-950/95 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 md:px-5 md:py-3">
        <div className="mx-auto flex max-w-[980px] flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <p data-testid="avalon-action-prompt" className="line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-snug text-ivory-200/85">
              {s.phase === 'LOBBY' ? lobbyPrompt(s, room, isHost) : action.prompt}
            </p>
            <div className="shrink-0">{footerDock}</div>
          </div>
          {s.phase === 'LOBBY' ? (
            <LobbyControls s={s} room={room} me={me} client={client} busy={busy} isHost={isHost} onToggleReady={toggleReady} />
          ) : s.phase === 'GAME_OVER' ? (
            <div className="flex min-w-0 justify-center">
              {isHost ? (
                <GoldButton testId="return-lobby-btn" onClick={() => client.gameCommand('return_to_lobby', roundId ? { roundId } : {})} disabled={busy} icon={<RotateCcw className="size-4" strokeWidth={2.5} />}>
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
              action={action}
              picks={picks}
              aim={aimed}
              busy={busy}
              onPropose={() => inRoundCmd('propose_team', { teamPlayerIds: picks }, 'ui_confirm')}
              onTeamVote={(approve) => inRoundCmd('vote_team', { approve }, 'vote_lock')}
              onQuestVote={(success) => inRoundCmd('vote_quest', { success }, 'ui_confirm')}
              onLady={() => aimed && inRoundCmd('lady_check', { targetPlayerId: aimed }, 'role_wake')}
              onAssassinate={() => aimed && inRoundCmd('assassinate', { targetPlayerId: aimed }, 'vote_lock')}
            />
          )}
        </div>
      </footer>

      <HistorySheet open={historyOpen} onOpenChange={setHistoryOpen} s={s} />
    </div>
  );
}

function lobbyPrompt(s: AvalonSnapshot, room: PublicRoomMeta, isHost: boolean): string {
  const n = room.members.length;
  if (n < AVALON_MIN_PLAYERS) return `阿瓦隆需要 ${AVALON_MIN_PLAYERS}–${AVALON_MAX_PLAYERS} 人，还差 ${AVALON_MIN_PLAYERS - n} 人`;
  if (n > AVALON_MAX_PLAYERS) return `阿瓦隆最多 ${AVALON_MAX_PLAYERS} 人同桌`;
  const check = validateAvalonConfig(n, s.config);
  if (!check.valid) return check.messageZh ?? '当前角色配置不可用';
  return isHost ? '确认本局身份配置，等大家准备后开局' : '准备好就点「准备」，房主开局后各自查看身份';
}

// ------------------------------------------------------------------ 顶栏：阶段 + 任务轨 + 否决计数 + 记录

function AvalonHeader({ s, clock, onHistory }: { s: AvalonSnapshot; clock: PhaseClock; onHistory: () => void }) {
  const track = questTrack(s);
  const inGame = s.phase !== 'LOBBY' && s.phase !== 'GAME_OVER';
  return (
    <header className="shrink-0 border-b bg-base-950/80 px-3 py-1.5 md:px-5 md:py-2">
      <div className="mx-auto flex max-w-[980px] flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 shrink-0 items-center gap-1 rounded-full bg-gold/15 px-2.5 text-[12px] font-bold text-gold ring-1 ring-gold/40">
            <Swords className="size-3.5" />
            {AVALON_PHASE_ZH[s.phase]}
          </span>
          {inGame && (
            <span className="shrink-0 text-[12px] text-ivory-200/70">
              第 {s.currentQuestNumber} 轮 · 第 {attemptNumber(s)} 次组队
            </span>
          )}
          {clock.remainingMs !== null ? <PhaseTimerBar clock={clock} accentClass="bg-gold" /> : <div className="min-w-0 flex-1" />}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <div data-testid="avalon-quest-track" aria-label="任务轨" className="flex min-w-0 flex-1 items-start gap-1.5 md:gap-2.5">
            {track.map((q) => (
              <span
                key={q.questNumber}
                data-testid={`avalon-quest-${q.questNumber}`}
                data-result={q.result ?? ''}
                title={`第 ${q.questNumber} 轮：${q.teamSize} 人出车${q.twoFails ? '，本轮需 2 张失败票才算任务失败' : '，1 张失败票即失败'}`}
                className="flex shrink-0 flex-col items-center gap-0.5"
              >
                <span
                  className={cn(
                    'grid size-8 place-items-center rounded-full text-[12px] font-black ring-2 md:size-10 md:text-[13px]',
                    q.result === 'success' && 'bg-[#5b7fc0] text-ivory-50 ring-[#8fb0ea]',
                    q.result === 'fail' && 'bg-[#c4553a] text-ivory-50 ring-[#e58a72]',
                    q.result === null && (q.current ? 'bg-gold/20 text-gold ring-gold' : 'bg-base-900 text-ivory-200/80 ring-ivory-200/20'),
                  )}
                >
                  {q.result === 'success' ? (
                    <Check className="size-4" strokeWidth={3} />
                  ) : q.result === 'fail' ? (
                    <X className="size-4" strokeWidth={3} />
                  ) : (
                    <span className="leading-none">
                      {q.teamSize}
                      <span className="text-[9px] font-semibold opacity-80">人</span>
                    </span>
                  )}
                </span>
                {q.twoFails && (
                  <span
                    className="rounded bg-[#c4553a]/90 px-1 py-px text-[9px] font-bold leading-none text-ivory-50"
                    aria-label="需两张失败票"
                  >
                    需2败
                  </span>
                )}
              </span>
            ))}
            <span
              data-testid="avalon-reject-counter"
              data-count={s.rejectedCount}
              aria-label={`连续否决 ${s.rejectedCount}/${REJECTION_LIMIT}`}
              className="ml-1 flex shrink-0 items-center gap-1 self-center text-[11px] text-ivory-200/65 md:ml-3"
            >
              否决
              <span className="flex gap-0.5">
                {Array.from({ length: REJECTION_LIMIT }, (_, i) => (
                  <span key={i} className={cn('size-2 rounded-full', i < s.rejectedCount ? (i === REJECTION_LIMIT - 1 ? 'bg-[#ff5a3c]' : 'bg-[#c4553a]') : 'bg-ivory-200/15')} />
                ))}
              </span>
              <span className="tabular font-mono">
                {s.rejectedCount}/{REJECTION_LIMIT}
              </span>
            </span>
          </div>
          <button
            type="button"
            data-testid="avalon-history-btn"
            onClick={onHistory}
            aria-label="查看投票与任务记录"
            className="grid size-11 shrink-0 place-items-center rounded-full bg-base-900 text-ivory-100 ring-1 ring-ivory-200/20 transition active:scale-95"
          >
            <ScrollText className="size-5" />
          </button>
        </div>
      </div>
    </header>
  );
}

// ------------------------------------------------------------------ 圆桌

function AvalonRing({
  s,
  seats,
  action,
  picks,
  aim,
  marks,
  voice,
  onSeat,
  center,
}: {
  s: AvalonSnapshot;
  seats: readonly AvalonSeat[];
  action: AvalonAction;
  picks: readonly string[];
  aim: string | null;
  marks: ReadonlyMap<string, VisionMark>;
  voice: LiveKitVoice;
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
  const disc = Math.round(Math.max(0, Math.min(250, (Math.min(ring.frame.rx, ring.frame.ry) - ring.size.seat / 2 - 10) * 2)));
  const night = s.phase === 'ASSASSINATE';
  const teamPhase = s.phase === 'TEAM_VOTE' || s.phase === 'QUEST_VOTE';
  const lastVote = recentVote(s);

  return (
    <div ref={ref} className={cn('relative h-full w-full overflow-hidden', night ? 'council-night' : 'council-day')}>
      <AstrolabeBackdrop night={night} bloodMoon={night} w={size.w} h={size.h} cx={ring.frame.cx} cy={ring.frame.cy} frame={measured ? ring.frame : null} />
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
            const picked = picks.includes(pid);
            const targetable = action.targets.has(pid);
            const member: PublicMemberView = seat.member ?? {
              playerId: pid,
              nickname: seat.nickname,
              isHost: false,
              isConnected: false,
              isReady: false,
              joinedAt: 0,
              voiceMutedByUser: false,
              colorIndex: seat.colorIndex,
            };
            const mark = marks.get(pid);
            return (
              <RingSeatAnchor key={pid} anchorId={pid} x={place.x} y={place.y} diameter={place.diameter} labelAbove={place.above}>
                <MemberSeat
                  member={member}
                  isMe={seat.isMe}
                  voice={seatVoiceOf(member, voice.activeSpeakerIds)}
                  diameter={place.diameter}
                  seatNo={seat.seatNo}
                  labelAbove={place.above}
                  labelMaxWidth={place.labelWidth}
                  ready={s.phase === 'LOBBY' ? member.isReady : null}
                  selected={picked || aim === pid || (teamPhase && seat.onTeam)}
                  aimable={targetable && !picked && aim !== pid}
                  testId={`avalon-seat-${seat.seatNo}`}
                  ariaLabel={seatAria(s, seat, targetable, picked || aim === pid, mark)}
                  onClick={targetable ? () => onSeat(pid) : undefined}
                  face={seat.isMe && s.myRole ? <AvalonRoleToken role={s.myRole} size={place.diameter} className="size-full" /> : undefined}
                  faceCaption={seat.isMe && myRole ? <MyRoleCaption role={myRole} maxWidth={place.labelWidth} /> : undefined}
                  crest={<SeatCrest seat={seat} />}
                  badge={<SeatBadge s={s} seat={seat} lastVote={lastVote} />}
                  mark={mark ? <VisionBadge mark={mark} /> : undefined}
                />
              </RingSeatAnchor>
            );
          })}
        </>
      )}
    </div>
  );
}

function seatAria(s: AvalonSnapshot, seat: AvalonSeat, targetable: boolean, chosen: boolean, mark: VisionMark | undefined): string {
  const bits = [`${seat.seatNo} 号${seat.nickname}${seat.isMe ? `（你${s.myRole ? `，${roleName(s.myRole)}` : ''}）` : ''}`];
  if (seat.isLeader) bits.push('队长');
  if (seat.isLadyHolder) bits.push('持有湖中仙女');
  if (seat.onTeam && s.phase !== 'TEAM_PROPOSE') bits.push('在车上');
  if (mark) bits.push(mark.label);
  if (chosen) bits.push('已选中');
  else if (targetable) bits.push('可选择');
  return bits.join('，');
}

// 席位边缘角标：实心短词（队长 / 仙女 / 赞成 / 反对 / 红方 / 人影 / 验红 …），是席位按钮的兄弟节点，点开即看说明。

function SeatCrest({ seat }: { seat: AvalonSeat }) {
  if (!seat.isLeader && !seat.isLadyHolder) return null;
  return (
    <span className="flex items-center gap-0.5">
      {seat.isLeader && (
        <ExplainBadge
          variant="rim"
          tone="amber"
          label="队长"
          testId={`avalon-leader-${seat.seatNo}`}
          title={`${seat.seatNo}号是本次队长`}
          body="队长提名出车成员，全员公开表决；赞成票严格过半才出车，否决后队长顺延给下一位重新组队。"
        />
      )}
      {seat.isLadyHolder && (
        <ExplainBadge
          variant="rim"
          tone="teal"
          label="仙女"
          title="湖中仙女"
          body={`${seat.seatNo}号持有湖中仙女：第 2、3、4 轮任务结束后秘密查验一名玩家的阵营，随后把仙女交给被查验者。曾经持有过的人不能被查验。`}
        />
      )}
    </span>
  );
}

function SeatBadge({ s, seat, lastVote }: { s: AvalonSnapshot; seat: AvalonSeat; lastVote: AvalonVoteRecord | null }) {
  const pid = seat.playerId;
  if (s.phase === 'TEAM_VOTE') {
    return s.teamVoteSubmittedIds.includes(pid) ? (
      <ExplainBadge variant="rim" tone="speak" label="已投" title="已表决" body={`${seat.seatNo}号已提交本次组队表决；全员投完后公开每个人的赞成或反对。`} />
    ) : null;
  }
  if (s.phase === 'QUEST_VOTE' && seat.onTeam) {
    if (pid === s.myPlayerId && s.myQuestVote !== null) {
      return (
        <ExplainBadge
          variant="rim"
          tone="speak"
          label="已密封"
          title="你已提交任务票"
          body="你的任务票已密封投入，系统会在全员提交后随机打乱再统一公布成功/失败张数。"
        />
      );
    }
    return (
      <ExplainBadge
        variant="rim"
        tone="off"
        label="执行中"
        title="秘密执行任务"
        body={`${seat.seatNo}号正在秘密执行任务；为防止通过提交快慢暴露阵营，不公开谁先提交，全员密封打乱后再统一揭晓。`}
      />
    );
  }
  const v = lastVote?.votes[pid];
  if (v === undefined || !lastVote) return null;
  return (
    <ExplainBadge
      variant="rim"
      tone={v ? 'good' : 'wolf'}
      label={v ? '赞成' : '反对'}
      title={`上次表决：${v ? '赞成' : '反对'}`}
      body={`第 ${lastVote.questNumber} 轮第 ${lastVote.attemptNumber} 次组队表决中，${seat.seatNo}号投了${v ? '赞成' : '反对'}（该次${lastVote.approved ? '通过' : '被否决'}）。完整记录见右上角的圆桌记录。`}
    />
  );
}

const VISION_TONE: Record<VisionMark['kind'], InfoTone> = { evil: 'wolf', shadow: 'violet', lady_good: 'good', lady_evil: 'wolf' };

function VisionBadge({ mark }: { mark: VisionMark }) {
  return <ExplainBadge variant="rim" tone={VISION_TONE[mark.kind]} label={mark.short} title={mark.label} tag="仅你可见" body={mark.detail} />;
}

/** 本人席位圆盘下的中文身份名签（圆盘本身已换成身份纹章）。 */
function MyRoleCaption({ role, maxWidth }: { role: AvalonRoleId; maxWidth: number }) {
  const name = roleShortName(role);
  return (
    <RoleNameTag fontPx={tagFontFor(name, maxWidth)} style={{ maxWidth }}>
      {name}
    </RoleNameTag>
  );
}

/** 台心：大厅展示本局身份池；对局中展示本轮任务要求与进度。 */
function CenterDisc({ s, diameter, picks, action }: { s: AvalonSnapshot; diameter: number; picks: readonly string[]; action: AvalonAction }) {
  const compact = diameter < 150;
  const body = (() => {
    if (s.phase === 'LOBBY') {
      const counts = roleCounts(s.plannedRoles);
      return (
        <>
          <div className="text-[11px] tracking-[0.2em] text-ivory-200/60">本局身份</div>
          {counts.length === 0 ? (
            <div className="text-[12px] text-ivory-200/70">
              {AVALON_MIN_PLAYERS}–{AVALON_MAX_PLAYERS} 人开局
            </div>
          ) : (
            <div className="flex max-w-full flex-wrap justify-center gap-1">
              {counts.map(({ role, count }) => (
                <span key={role} className="relative" title={`${roleName(role)} ×${count}`}>
                  <AvalonRoleToken role={role} size={compact ? 22 : 30} />
                  {count > 1 && <span className="absolute -bottom-1 -right-1 rounded-full bg-base-950 px-1 text-[9px] font-bold text-ivory-100">×{count}</span>}
                </span>
              ))}
            </div>
          )}
        </>
      );
    }
    const size = s.teamSizeRequired;
    return (
      <>
        <div className="text-[11px] tracking-[0.2em] text-ivory-200/60">第 {s.currentQuestNumber} 轮任务</div>
        <div className={cn('font-serif font-black text-ivory-50', compact ? 'text-[18px]' : 'text-[24px]')}>{size} 人出车</div>
        {s.twoFailsRequired && <div className="text-[11px] font-semibold text-[#e58a72]">需 2 张失败票才失败</div>}
        {action.kind === 'propose' && (
          <div className="tabular text-[12px] text-gold">
            已选 {picks.length}/{action.need}
          </div>
        )}
        {s.phase === 'TEAM_VOTE' && (
          <div className="tabular text-[12px] text-ivory-200/75">
            已表决 {s.teamVoteSubmittedIds.length}/{s.players.length}
          </div>
        )}
        {s.phase === 'QUEST_VOTE' && (
          <div className="tabular text-[12px] text-ivory-200/75">
            {s.questVoteSubmittedIds.length >= s.proposedTeam.length
              ? '全员已密封，正在随机打乱任务票…'
              : `已密封 ${s.questVoteSubmittedIds.length}/${s.proposedTeam.length}`}
          </div>
        )}
        {s.phase === 'ASSASSINATE' && <div className="text-[12px] font-semibold text-[#e58a72]">刺客正在寻找梅林</div>}
      </>
    );
  })();
  return (
    <div className="glass grid size-full place-items-center rounded-full p-3 text-center">
      <div className="flex flex-col items-center gap-1">{body}</div>
    </div>
  );
}

// ------------------------------------------------------------------ 我的身份焦点条

const CAMP_TONE: Record<AvalonAlignment, InfoTone> = { good: 'good', evil: 'wolf' };
const CAMP_GOAL: Record<AvalonAlignment, string> = {
  good: '蓝方：完成三轮任务，并在最后的刺杀中保护好梅林。',
  evil: `红方：破坏三轮任务，或让组队连续被否决 ${REJECTION_LIMIT} 次，或在最后刺中梅林。`,
};

/** 对局中贴在顶栏下方：本人身份与阵营（点开看技能）、一句话视野总结、看到的每一位与湖中查验结果。 */
function AvalonIdentityFocus({ s, role }: { s: AvalonSnapshot; role: AvalonRoleId }) {
  const def = roleDef(role);
  const camp = def.alignment;
  const summary = visionSummary(s);
  const seen = visionBadgeViews(s);
  const lady = ladyFindingViews(s);
  return (
    <FocusShell testId="avalon-identity-focus">
      <div className="flex min-w-0 items-center gap-2.5 md:flex-1">
        <InfoPopover
          title={def.nameZh}
          tag={def.campLabelZh || CAMP_ZH[camp]}
          tone={CAMP_TONE[camp]}
          icon={<AvalonRoleToken role={role} size={34} />}
          body={guideRoleOf('avalon', role)?.skill}
          points={[`你的视野：${summary}`, CAMP_GOAL[camp]]}
          side="bottom"
          align="start"
        >
          <button
            type="button"
            data-testid="avalon-my-role"
            data-role={role}
            aria-label={`我的身份：${def.nameZh}（${CAMP_ZH[camp]}），点击查看说明`}
            className="relative grid size-11 shrink-0 place-items-center rounded-full transition active:scale-95"
          >
            <AvalonRoleToken role={role} size={40} showLabel />
          </button>
        </InfoPopover>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-ivory-200/75">
            <AutoMarquee className="min-w-0">
              我的身份：<span className="font-bold text-ivory-50">{def.nameZh}</span>
            </AutoMarquee>
            <span className="shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-bold text-ivory-50" style={{ background: CAMP_COLOR[camp] }}>
              {CAMP_ZH[camp]}
            </span>
          </div>
          <AutoMarquee as="div" className="text-[13.5px] font-bold text-ivory-50" title={summary}>
            {summary}
          </AutoMarquee>
        </div>
      </div>
      {seen.length + lady.length > 0 && (
        <BadgeRow label="我的私密视野">
          {seen.map((v) => (
            <BadgeItem key={v.key}>
              <ExplainBadge label={v.badge} glyph={<Eye className="size-3.5" />} tone={VISION_TONE[v.kind]} title={v.label} tag="仅你可见" body={v.detail} />
            </BadgeItem>
          ))}
          {lady.length > 0 && (
            <span data-testid="avalon-lady-findings" role="presentation" className="contents">
              {lady.map((f) => (
                <BadgeItem key={f.key}>
                  <ExplainBadge label={f.label} glyph={<Gem className="size-3.5" />} tone={CAMP_TONE[f.alignment]} title={f.title} tag="仅你可见" body={f.detail} />
                </BadgeItem>
              ))}
            </span>
          )}
        </BadgeRow>
      )}
    </FocusShell>
  );
}

// ------------------------------------------------------------------ 底栏动作

function ActionButtons({
  s,
  action,
  picks,
  aim,
  busy,
  onPropose,
  onTeamVote,
  onQuestVote,
  onLady,
  onAssassinate,
}: {
  s: AvalonSnapshot;
  action: AvalonAction;
  picks: readonly string[];
  aim: string | null;
  busy: boolean;
  onPropose: () => void;
  onTeamVote: (approve: boolean) => void;
  onQuestVote: (success: boolean) => void;
  onLady: () => void;
  onAssassinate: () => void;
}) {
  switch (action.kind) {
    case 'propose':
      return (
        <div className="flex min-w-0 justify-center">
          <GoldButton testId="avalon-propose-btn" onClick={onPropose} disabled={busy || !canSubmitTeam(s, picks)} icon={<Users className="size-4" />}>
            提名出车（{picks.length}/{action.need}）
          </GoldButton>
        </div>
      );
    case 'team_vote': {
      const voted = action.myVote !== null;
      return (
        <div className="grid grid-cols-2 gap-2">
          <VoteButton
            testId="avalon-vote-approve"
            tone="good"
            chosen={action.myVote === true}
            disabled={busy || voted || !s.canIMakeDecision}
            onClick={() => onTeamVote(true)}
            icon={<ThumbsUp className="size-5" />}
          >
            赞成
          </VoteButton>
          <VoteButton
            testId="avalon-vote-reject"
            tone="evil"
            chosen={action.myVote === false}
            disabled={busy || voted || !s.canIMakeDecision}
            onClick={() => onTeamVote(false)}
            icon={<ThumbsDown className="size-5" />}
          >
            反对
          </VoteButton>
        </div>
      );
    }
    case 'quest_vote': {
      const voted = action.myVote !== null;
      return (
        <div className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-2">
            <VoteButton
              testId="avalon-quest-success"
              tone="good"
              chosen={voted && action.myVote === true}
              disabled={busy || voted || !s.canIMakeDecision}
              onClick={() => onQuestVote(true)}
              icon={<Sparkles className="size-5" />}
            >
              任务成功
            </VoteButton>
            <VoteButton
              testId="avalon-quest-fail"
              tone="evil"
              chosen={voted && action.myVote === false}
              disabled={busy || voted || !s.canIMakeDecision || !action.canFail}
              onClick={() => onQuestVote(false)}
              icon={action.canFail ? <X className="size-5" strokeWidth={3} /> : <Lock className="size-4" />}
            >
              任务失败
            </VoteButton>
          </div>
          {!action.canFail && (
            <p data-testid="avalon-quest-fail-reason" className="text-center text-[11.5px] text-ivory-200/65">
              蓝方骑士忠于亚瑟，执行任务只能投成功；失败票只有红方能投。
            </p>
          )}
          {voted && (
            <p className="text-center text-[11.5px] text-ivory-200/65">
              {s.questVoteSubmittedIds.length >= s.proposedTeam.length
                ? '全员已密封，正在随机打乱任务票后统一公布张数…'
                : '选择已密封，全员提交后随机打乱再公布成功与失败的张数。'}
            </p>
          )}
        </div>
      );
    }
    case 'lady':
      return (
        <div className="flex min-w-0 justify-center">
          <GoldButton testId="avalon-lady-confirm-btn" onClick={onLady} disabled={busy || !aim} icon={<Gem className="size-4" />}>
            {aim ? `查验「${nicknameOf(s, aim)}」` : '先点选一名玩家'}
          </GoldButton>
        </div>
      );
    case 'assassinate':
      return (
        <div className="flex min-w-0 justify-center">
          <button
            type="button"
            data-testid="avalon-assassinate-btn"
            onClick={onAssassinate}
            disabled={busy || !aim}
            className="flex h-12 min-w-0 items-center justify-center gap-2 rounded-full bg-[#a8321f] px-5 text-[14px] font-black text-ivory-50 shadow-[0_0_20px_rgba(196,85,58,0.5)] ring-1 ring-[#e58a72]/60 transition active:scale-95 disabled:opacity-50"
          >
            <Swords className="size-4 shrink-0" />
            <AutoMarquee>{aim ? `刺杀「${nicknameOf(s, aim)}」` : '先点选你认为的梅林'}</AutoMarquee>
          </button>
        </div>
      );
    case 'none':
      return null;
  }
}

function VoteButton({
  testId,
  tone,
  chosen,
  disabled,
  onClick,
  icon,
  children,
}: {
  testId: string;
  tone: 'good' | 'evil';
  chosen: boolean;
  disabled: boolean;
  onClick: () => void;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={chosen}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex h-12 min-w-0 items-center justify-center gap-2 rounded-2xl text-[15px] font-black text-ivory-50 ring-1 transition active:scale-95 disabled:active:scale-100',
        tone === 'good' ? 'bg-[#3f63a6] ring-[#8fb0ea]/60' : 'bg-[#a8321f] ring-[#e58a72]/60',
        chosen && 'ring-4 ring-gold',
        disabled && !chosen && 'opacity-45',
      )}
    >
      {icon}
      {children}
      {chosen && <Check className="size-4" strokeWidth={3} />}
    </button>
  );
}

// ------------------------------------------------------------------ 大厅：推荐配置与角色开关

function LobbyControls({
  s,
  room,
  me,
  client,
  busy,
  isHost,
  onToggleReady,
}: {
  s: AvalonSnapshot;
  room: PublicRoomMeta;
  me: string;
  client: PlatformClient;
  busy: boolean;
  isHost: boolean;
  onToggleReady: () => void;
}) {
  const count = room.members.length;
  const toggles = configToggles(s.config, count);
  const inRange = count >= AVALON_MIN_PLAYERS && count <= AVALON_MAX_PLAYERS;
  const current = inRange ? validateAvalonConfig(count, s.config) : null;
  const hints = [...new Set(toggles.filter((t) => !t.on && t.blockedReason).map((t) => t.blockedReason!))];
  const testIdOf: Record<AvalonToggleKey, string> = {
    usePercivalMorgana: 'avalon-role-toggle-percival',
    useMordred: 'avalon-role-toggle-mordred',
    useOberon: 'avalon-role-toggle-oberon',
    enableLadyOfLake: 'avalon-lady-toggle',
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        {isHost && (
          <button
            type="button"
            data-testid="avalon-preset-btn"
            onClick={() => client.gameCommand('configure_game', { useRecommendedPreset: true })}
            disabled={busy}
            className="flex h-11 shrink-0 items-center gap-1 rounded-full bg-gold/15 px-3 text-[13px] font-semibold text-gold ring-1 ring-gold/50 transition active:scale-95 disabled:opacity-50"
          >
            <Sparkles className="size-4" />
            推荐配置
          </button>
        )}
        {toggles.map((t) => {
          const blocked = !t.on && t.blockedReason !== null;
          return (
            <button
              key={t.key}
              type="button"
              role="switch"
              aria-checked={t.on}
              data-testid={testIdOf[t.key]}
              title={blocked ? (t.blockedReason ?? undefined) : t.detail}
              disabled={!isHost || busy || blocked}
              onClick={() => client.gameCommand('configure_game', { [t.key]: !t.on })}
              className={cn(
                'flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold ring-1 transition active:scale-95 disabled:active:scale-100',
                t.on ? 'bg-[#2c3f66] text-ivory-50 ring-[#8fb0ea]/60' : 'bg-base-900 text-ivory-200/75 ring-ivory-200/15',
                (!isHost || blocked) && 'cursor-default',
                blocked && 'opacity-50',
              )}
            >
              <span className={cn('grid size-4 place-items-center rounded-full ring-1', t.on ? 'bg-gold text-base-950 ring-gold' : 'ring-ivory-200/40')}>
                {t.on && <Check className="size-3" strokeWidth={3.2} />}
              </span>
              {t.label}
            </button>
          );
        })}
      </div>
      {isHost && hints.length > 0 && <p className="line-clamp-2 text-center text-[11px] text-ivory-200/55">{hints.join('；')}</p>}
      <LobbyReadyStart
        room={room}
        myPlayerId={me}
        minPlayers={AVALON_MIN_PLAYERS}
        maxPlayers={AVALON_MAX_PLAYERS}
        busy={busy}
        onToggleReady={onToggleReady}
        onStart={() => client.gameCommand('start_round', {})}
        blockedReason={current && !current.valid ? '配置不可用' : null}
      />
    </div>
  );
}

// ------------------------------------------------------------------ 记录面板：任务结果 + 投票矩阵 + 湖中仙女

function HistorySheet({ open, onOpenChange, s }: { open: boolean; onOpenChange: (open: boolean) => void; s: AvalonSnapshot }) {
  const matrix = voteMatrix(s);
  const track = questTrack(s);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
        <Dialog.Content
          data-testid="avalon-history-sheet"
          className="glass fixed inset-x-0 bottom-0 z-[71] flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-2xl text-ivory-100 shadow-[var(--shadow-float)] md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:w-[min(760px,92vw)] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl"
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-ivory-200/10 px-4 py-2">
            <Dialog.Title className="min-w-0 flex-1 font-serif text-[17px] font-bold tracking-wider">圆桌记录</Dialog.Title>
            <Dialog.Description className="sr-only">每轮任务结果、每次组队的投票矩阵与湖中仙女查验记录</Dialog.Description>
            <Dialog.Close asChild>
              <button type="button" aria-label="关闭" className="grid size-11 shrink-0 place-items-center rounded-full text-ivory-200/70 ring-1 ring-ivory-200/15 hover:text-ivory-50">
                <X className="size-4" />
              </button>
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3">
            <section aria-label="任务结果" className="mb-4">
              <h3 className="mb-2 text-[12px] font-semibold tracking-wider text-ivory-200/60">任务结果</h3>
              <ol className="flex flex-col gap-1.5">
                {track.map((q) => (
                  <li key={q.questNumber} className="flex min-w-0 items-center gap-2 rounded-xl bg-base-950/50 px-2.5 py-1.5 text-[12.5px] ring-1 ring-ivory-200/8">
                    <span
                      className={cn(
                        'grid size-7 shrink-0 place-items-center rounded-full text-[12px] font-black',
                        q.result === 'success' ? 'bg-[#5b7fc0] text-ivory-50' : q.result === 'fail' ? 'bg-[#c4553a] text-ivory-50' : 'bg-base-800 text-ivory-200/70',
                      )}
                    >
                      {q.questNumber}
                    </span>
                    <span className="shrink-0 text-ivory-200/70">
                      {q.teamSize} 人{q.twoFails ? ' · 需 2 败' : ''}
                    </span>
                    {q.record ? (
                      <AutoMarquee className="min-w-0 flex-1">
                        <span className={q.record.outcome === 'success' ? 'text-[#8fb0ea]' : 'text-[#e58a72]'}>{q.record.outcome === 'success' ? '成功' : '失败'}</span>
                        <span className="text-ivory-200/60">
                          {' '}
                          · 失败票 {q.record.failCount} · {q.record.teamPlayerIds.map((id) => nicknameOf(s, id)).join('、')}
                        </span>
                      </AutoMarquee>
                    ) : (
                      <span className="text-ivory-200/45">{q.current ? '进行中' : '未开始'}</span>
                    )}
                  </li>
                ))}
              </ol>
            </section>

            <section aria-label="投票矩阵" className="mb-4">
              <h3 className="mb-2 text-[12px] font-semibold tracking-wider text-ivory-200/60">投票矩阵（列：轮次·第几次组队；金框为车上成员）</h3>
              {matrix.columns.length === 0 ? (
                <p className="text-[12px] text-ivory-200/55">还没有任何组队表决</p>
              ) : (
                <div data-testid="avalon-vote-matrix" className="max-w-full overflow-x-auto overscroll-x-contain rounded-xl ring-1 ring-ivory-200/10">
                  <table className="min-w-max border-collapse text-[12px]">
                    <thead>
                      <tr className="bg-base-950/70">
                        <th className="sticky left-0 z-10 bg-base-950 px-2 py-1.5 text-left font-semibold text-ivory-200/70">玩家</th>
                        {matrix.columns.map((c) => (
                          <th key={c.key} className="px-1.5 py-1 text-center font-semibold">
                            <div className="tabular font-mono text-ivory-100">{c.label}</div>
                            <div className={cn('text-[10px]', c.approved ? 'text-[#8fb0ea]' : 'text-[#e58a72]')}>{c.approved ? '通过' : '否决'}</div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {matrix.rows.map((r) => (
                        <tr key={r.playerId} className="border-t border-ivory-200/5">
                          <th scope="row" className="sticky left-0 z-10 max-w-[96px] truncate bg-base-950 px-2 py-1 text-left font-medium text-ivory-100">
                            <span className="mr-1 inline-block size-2 rounded-full align-middle" style={{ background: tintOf(r.colorIndex).color }} />
                            {r.seatNo} {r.nickname}
                          </th>
                          {matrix.columns.map((c) => {
                            const v = c.votes[r.playerId];
                            const onTeam = c.team.has(r.playerId);
                            const leader = c.leaderPlayerId === r.playerId;
                            return (
                              <td key={c.key} className="px-1 py-1 text-center">
                                <span
                                  className={cn(
                                    'relative mx-auto grid size-7 place-items-center rounded-lg',
                                    v === true && 'bg-[#3f63a6]/70 text-ivory-50',
                                    v === false && 'bg-[#a8321f]/70 text-ivory-50',
                                    v === undefined && 'text-ivory-200/30',
                                    onTeam && 'ring-2 ring-gold',
                                  )}
                                  aria-label={`${r.nickname}${v === true ? '赞成' : v === false ? '反对' : '未投'}${onTeam ? '，在车上' : ''}${leader ? '，队长' : ''}`}
                                >
                                  {v === true ? <Check className="size-3.5" strokeWidth={3} /> : v === false ? <X className="size-3.5" strokeWidth={3} /> : '—'}
                                  {leader && <span className="absolute -right-1 -top-1 size-2.5 rounded-full bg-amber ring-1 ring-base-950" />}
                                </span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="mt-1.5 text-[11px] text-ivory-200/50">琥珀圆点为当次队长；横向滑动查看更多组队。</p>
            </section>

            {s.ladyHistory.length > 0 && (
              <section aria-label="湖中仙女">
                <h3 className="mb-2 text-[12px] font-semibold tracking-wider text-ivory-200/60">湖中仙女</h3>
                <ol className="flex flex-col gap-1 text-[12.5px]">
                  {s.ladyHistory.map((l) => (
                    <li key={`${l.questNumber}-${l.targetPlayerId}`} className="flex items-center gap-1.5">
                      <Gem className="size-3.5 shrink-0 text-[#7dd3fc]" />
                      第 {l.questNumber} 轮后：{l.inspectorNickname} 查验了 {l.targetNickname}
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ------------------------------------------------------------------ 终局揭晓

function GameOverView({ s, me }: { s: AvalonSnapshot; me: string }) {
  const over = s.gameOver;
  const rows = revealRows(s, me);
  const mine = didIWin(s);
  const winner = over?.winner ?? null;
  return (
    <div className="h-full overflow-y-auto overflow-x-hidden px-3 py-4 md:px-6">
      <div className="mx-auto flex max-w-[860px] flex-col gap-4">
        <section
          data-testid="avalon-game-over"
          data-winner={winner ?? ''}
          className="glass relative flex items-center gap-3 overflow-hidden rounded-2xl p-4 shadow-[var(--shadow-float)]"
          style={winner ? { boxShadow: `inset 0 0 0 2px ${CAMP_COLOR[winner]}` } : undefined}
        >
          <span className="grid size-14 shrink-0 place-items-center rounded-full ring-2" style={winner ? { background: `${CAMP_COLOR[winner]}33`, color: CAMP_COLOR[winner] } : undefined}>
            <Trophy className="size-7" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-serif text-[22px] font-bold tracking-wider text-ivory-50">{over ? over.winnerLabelZh || `${CAMP_ZH[over.winner]}获胜` : '对局结束'}</div>
            {over && <div className="text-[13px] text-ivory-200/80">{AVALON_WIN_REASON_ZH[over.winReason]}</div>}
            {over?.summaryZh && <div className="mt-0.5 text-[12px] text-ivory-200/65">{over.summaryZh}</div>}
          </div>
          {mine !== null && (
            <span className={cn('shrink-0 rounded-full px-2.5 py-1 text-[12px] font-black', mine ? 'bg-gold text-base-950' : 'bg-base-800 text-ivory-200/80')}>{mine ? '你赢了' : '你输了'}</span>
          )}
        </section>

        <section aria-label="身份揭晓" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {rows.map((r) => (
            <div
              key={r.playerId}
              data-testid={`avalon-reveal-${r.seatNo}`}
              data-role={r.role ?? ''}
              className={cn('flex min-w-0 items-center gap-2.5 rounded-2xl bg-base-950/60 p-2 ring-1', r.won ? 'ring-gold/45' : 'ring-ivory-200/10')}
            >
              {r.role ? <AvalonRoleToken role={r.role} size={44} showLabel /> : <span className="size-11 shrink-0 rounded-full bg-base-800" />}
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="tabular grid size-4 shrink-0 place-items-center rounded-full font-mono text-[10px] font-bold text-base-950" style={{ background: tintOf(r.colorIndex).color }}>
                    {r.seatNo}
                  </span>
                  <span className="truncate text-[13.5px] font-semibold text-ivory-50">{r.nickname}</span>
                  {r.isMe && <span className="shrink-0 rounded-full bg-gold px-1 text-[10px] font-bold text-base-950">你</span>}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[12px]">
                  {r.role && (
                    <>
                      <span className="text-ivory-100">{roleName(r.role)}</span>
                      {r.camp && (
                        <span className="rounded-full px-1.5 text-[10px] font-bold text-ivory-50" style={{ background: CAMP_COLOR[r.camp] }}>
                          {CAMP_ZH[r.camp]}
                        </span>
                      )}
                    </>
                  )}
                  {r.isAssassin && over?.assassinTargetPlayerId && (
                    <span className="flex items-center gap-0.5 text-[#e58a72]">
                      <Swords className="size-3" />
                      刺杀了 {nicknameOf(s, over.assassinTargetPlayerId)}
                    </span>
                  )}
                  {r.wasAssassinTarget && (
                    <span className="flex items-center gap-0.5 text-[#e58a72]">
                      <AvalonRoleGlyph role="ASSASSIN" size={14} />
                      被刺杀
                    </span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
