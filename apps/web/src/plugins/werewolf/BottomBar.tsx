// 移植自定稿原型 components/BottomBar.tsx：底栏「当前阶段唯一动作」。
// 本人私密记忆已移到舞台上方的身份焦点条（IdentityFocus.tsx），底栏只留动作，避免两处重复显示。
import { NIGHT_PHASE_TO_ROLE, type NightActionPayload, type NightPhaseId, type PlayerSeatId, type RoleId, type SeatId } from '@online/shared';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Check, EyeOff, Lock, Play, SkipForward, SlidersHorizontal, Vote, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { AutoMarquee } from '../../components/AutoMarquee';
import { cn } from '../../lib/utils';
import { WaxSeal } from './Marks';
import { RoleToken } from './RoleToken';
import { roleName, stagePhaseName, type Interaction, type SeatInfo, type StagePhase } from './view-model';

// ------------------------------------------------------------------ 身份色小圆点

function Dot({ seat }: { seat: SeatInfo | undefined }) {
  if (!seat) return null;
  return (
    <span className="grid size-[18px] shrink-0 place-items-center rounded-full text-[10px] font-bold text-base-950" style={{ background: seat.color }}>
      {seat.initial}
    </span>
  );
}

// ------------------------------------------------------------------ 当前阶段唯一动作

/** 进度：5 人及以下逐人显示身份色圆点，更多人只显示计数，保证手机底栏不被撑宽。 */
function Progress({ seats, flags }: { seats: readonly SeatInfo[]; flags: (s: SeatInfo) => boolean }) {
  const occupied = seats.filter((s) => s.playerId);
  const n = occupied.filter(flags).length;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {seats.length <= 5 &&
        seats.map((s) => {
          const on = s.playerId !== null && flags(s);
          return (
            <span
              key={s.seatId}
              className={cn('size-2 rounded-full transition', !on && 'border border-current opacity-40')}
              style={on ? { background: s.color } : undefined}
            />
          );
        })}
      <span className="tabular ml-0.5 font-mono text-[12px]">
        {n}/{seats.length}
      </span>
    </span>
  );
}

export interface ActionCenterProps {
  stage: StagePhase;
  nightPhaseId: NightPhaseId | null;
  seats: readonly SeatInfo[];
  isHost: boolean;
  myInitialRole: RoleId | null;
  hasWindow: boolean;
  /** 身份池数量与当前人数匹配（人数 + 3），否则房主需先调整身份池。 */
  deckReady: boolean;
  interaction: Interaction;
  draft: readonly SeatId[];
  aim: PlayerSeatId | null;
  myVoted: boolean;
  voted: ReadonlySet<string>;
  readyToVote: ReadonlySet<string>;
  myFinal: { initial: RoleId; final: RoleId } | null;
  busy: boolean;
  onReady: () => void;
  onStart: () => void;
  onSkip: () => void;
  onConfirm: (action: NightActionPayload) => void;
  onOpenRoleConfig: () => void;
  onDayReady: () => void;
  onLock: () => void;
  onClearAim: () => void;
}

export function ActionCenter(p: ActionCenterProps) {
  const me = p.seats.find((s) => s.isMe) ?? null;
  const night = p.stage.startsWith('PHASE_');
  let content: ReactNode = null;
  const meReady = me?.member?.isReady ?? false;
  const meDayReady = me?.playerId ? p.readyToVote.has(me.playerId) : false;
  const key = `${p.stage}-${p.hasWindow}-${p.draft.length}-${p.aim}-${p.myVoted}-${meReady}-${meDayReady}`;

  if (p.stage === 'ready') {
    // 服务端开局校验人数（3–10 人）与身份池（人数 + 3），准备状态仅作提示
    const full = p.seats.every((s) => s.playerId !== null);
    content = p.isHost ? (
      full && !p.deckReady ? (
        <PrimaryButton testId="start-game-btn" onClick={p.onOpenRoleConfig} tone="quiet" icon={<SlidersHorizontal className="size-4" />}>
          先调整身份池
        </PrimaryButton>
      ) : (
        <PrimaryButton
          testId="start-game-btn"
          onClick={p.onStart}
          disabled={!full || p.busy}
          icon={<Play className="size-4 fill-current" />}
        >
          {full ? '开局' : '等待玩家'}
          <Progress seats={p.seats} flags={(s) => Boolean(s.member?.isReady)} />
        </PrimaryButton>
      )
    ) : (
      <PrimaryButton
        testId="toggle-ready-btn"
        onClick={p.onReady}
        tone={meReady ? 'quiet' : 'gold'}
        icon={meReady ? <X className="size-4" /> : <Check className="size-4" strokeWidth={3} />}
      >
        {meReady ? '取消准备' : '准备'}
        <Progress seats={p.seats} flags={(s) => Boolean(s.member?.isReady)} />
      </PrimaryButton>
    );
  } else if (night && p.hasWindow) {
    const role = p.nightPhaseId ? NIGHT_PHASE_TO_ROLE[p.nightPhaseId] : null;
    content = (
      <div className="flex min-w-0 items-center gap-1.5">
        <Pill tone="act">
          {role && <RoleToken role={role} size={32} />}
          {role && (
            <span className="shrink-0 rounded-full bg-gold/15 px-1.5 py-0.5 text-[11px] font-bold leading-none text-gold ring-1 ring-gold/45">{roleName(role)}</span>
          )}
          <AutoMarquee>{p.interaction.promptZh}</AutoMarquee>
          {p.interaction.need > 1 && (
            <span className="tabular shrink-0 font-mono text-[12px] text-gold">
              {p.draft.length}/{p.interaction.need}
            </span>
          )}
        </Pill>
        {p.interaction.confirm && (
          <button
            type="button"
            data-testid="confirm-night-action-btn"
            onClick={() => p.interaction.confirm && p.onConfirm(p.interaction.confirm.action)}
            className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-gold px-3 text-[13px] font-bold text-base-950"
          >
            <Check className="size-4" strokeWidth={3} />
            {p.interaction.confirm.label}
          </button>
        )}
        <button
          type="button"
          data-testid="skip-night-action-btn"
          onClick={p.onSkip}
          aria-label="跳过本回合"
          className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-base-950/70 px-3 text-[13px] text-ivory-200/85 ring-1 ring-ivory-200/15 hover:text-ivory-50"
        >
          <SkipForward className="size-4" />
          <span className="hidden sm:inline">跳过</span>
        </button>
      </div>
    );
  } else if (night) {
    const mine = p.nightPhaseId && p.myInitialRole === NIGHT_PHASE_TO_ROLE[p.nightPhaseId];
    content = mine ? (
      <Pill tone="done">
        <Check className="size-4 shrink-0 text-speak" strokeWidth={3} />
        <AutoMarquee>已完成 · 闭眼等天亮</AutoMarquee>
      </Pill>
    ) : (
      <Pill tone="sleep">
        <EyeOff className="size-4 shrink-0" />
        <AutoMarquee>闭眼 · {stagePhaseName(p.stage)}行动中</AutoMarquee>
      </Pill>
    );
  } else if (p.stage === 'discuss') {
    content = (
      <PrimaryButton
        testId="ready-to-vote-btn"
        onClick={p.onDayReady}
        tone={meDayReady ? 'quiet' : 'gold'}
        icon={<Vote className="size-4" strokeWidth={2.5} />}
      >
        {meDayReady ? '取消' : '准备投票'}
        <Progress seats={p.seats} flags={(s) => s.playerId !== null && p.readyToVote.has(s.playerId)} />
      </PrimaryButton>
    );
  } else if (p.stage === 'vote') {
    const waiting = p.seats.filter((s) => s.playerId !== null && !p.voted.has(s.playerId)).length;
    if (p.myVoted) {
      content = (
        <Pill tone="done">
          <WaxSeal />
          <AutoMarquee>已锁票 · 等 {waiting} 人</AutoMarquee>
        </Pill>
      );
    } else {
      const target = p.aim ? p.seats.find((s) => s.seatId === p.aim) : undefined;
      content = (
        <div className="flex min-w-0 items-center gap-1.5">
          <PrimaryButton
            testId="confirm-vote-btn"
            onClick={p.onLock}
            disabled={!target || p.busy}
            icon={<Lock className="size-4" strokeWidth={2.6} />}
          >
            {target ? (
              <>
                锁定投给
                <span className="flex min-w-0 items-center gap-1">
                  <Dot seat={target} />
                  <AutoMarquee>{target.name}</AutoMarquee>
                </span>
              </>
            ) : (
              '先点一位对手'
            )}
          </PrimaryButton>
          {target && (
            <button
              type="button"
              onClick={p.onClearAim}
              aria-label="重新选择"
              className="grid size-10 shrink-0 place-items-center rounded-full bg-base-950/70 text-ivory-200/80 ring-1 ring-ivory-200/15 hover:text-ivory-50"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      );
    }
  } else if (p.stage === 'result' && p.myFinal) {
    content = (
      <Pill tone="done">
        <span className="hidden shrink-0 text-[12px] text-ivory-200/60 sm:inline">我的身份</span>
        <RoleToken role={p.myFinal.initial} size={24} />
        <span className="shrink-0">{roleName(p.myFinal.initial)}</span>
        {p.myFinal.initial === p.myFinal.final ? (
          <span className="shrink-0 text-[12px] text-ivory-200/60">（未变）</span>
        ) : (
          <>
            <ArrowRight className="size-4 shrink-0 text-gold" strokeWidth={3} />
            <RoleToken role={p.myFinal.final} size={24} />
            <span className="truncate text-gold">{roleName(p.myFinal.final)}</span>
          </>
        )}
      </Pill>
    );
  }

  return (
    <AnimatePresence mode="wait">
      <motion.div
        key={key}
        initial={{ y: 10, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: -8, opacity: 0 }}
        transition={{ duration: 0.18 }}
        className="flex min-w-0 justify-center"
      >
        {content}
      </motion.div>
    </AnimatePresence>
  );
}

function PrimaryButton({
  onClick,
  icon,
  children,
  tone = 'gold',
  disabled,
  testId,
}: {
  onClick: () => void;
  icon: ReactNode;
  children: ReactNode;
  tone?: 'gold' | 'quiet';
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-11 min-w-0 items-center gap-2 rounded-full px-4 text-[14px] font-bold shadow-md transition active:scale-95 disabled:opacity-50 disabled:active:scale-100',
        tone === 'gold' ? 'bg-gold text-base-950 hover:brightness-110' : 'bg-base-950/70 text-ivory-100 ring-1 ring-ivory-200/20 hover:bg-base-800',
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function Pill({ tone, children }: { tone: 'act' | 'done' | 'sleep'; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex h-11 min-w-0 items-center gap-2 rounded-full pl-1.5 pr-4 text-[13px] font-semibold md:text-[14px]',
        tone === 'act' && 'bg-amber/12 text-ivory-50 ring-1 ring-amber/60 shadow-[0_0_18px_rgba(226,167,62,0.25)]',
        tone === 'done' && 'bg-base-950/60 pl-3 text-ivory-100 ring-1 ring-ivory-200/15',
        tone === 'sleep' && 'bg-[#2b2f5c]/50 pl-3 text-[#c9cff7] ring-1 ring-[#7d86d6]/30',
      )}
    >
      {children}
    </div>
  );
}
