// 移植自定稿原型 components/BottomBar.tsx：左侧本人私密记忆胶囊 + 中间「当前阶段唯一动作」。
import * as Tooltip from '@radix-ui/react-tooltip';
import { isCenterSeatId, NIGHT_PHASE_TO_ROLE, type NightActionPayload, type NightPhaseId, type PlayerSeatId, type RoleId, type SeatId } from '@online/shared';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeftRight, ArrowRight, Check, Eye, EyeOff, Lock, Play, SkipForward, SlidersHorizontal, TriangleAlert, Vote, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { WaxSeal } from './Marks';
import { RoleToken } from './RoleToken';
import { CENTER_LABEL, roleName, stagePhaseName, type Interaction, type MemoryChip, type SeatInfo, type StagePhase } from './view-model';

// ------------------------------------------------------------------ 记忆胶囊

function Dot({ seat }: { seat: SeatInfo | undefined }) {
  if (!seat) return null;
  return (
    <span className="grid size-[18px] shrink-0 place-items-center rounded-full text-[10px] font-bold text-base-950" style={{ background: seat.color }}>
      {seat.initial}
    </span>
  );
}

function SlotTag({ s, seats }: { s: SeatId; seats: readonly SeatInfo[] }) {
  return isCenterSeatId(s) ? (
    <span className="shrink-0 text-[11px] font-semibold text-ivory-200/80">{CENTER_LABEL[s]}</span>
  ) : (
    <Dot seat={seats.find((x) => x.seatId === s)} />
  );
}

function ChipShell({ tip, warn, children, testId, dataRole }: { tip: string; warn?: boolean; children: ReactNode; testId?: string; dataRole?: string }) {
  return (
    <Tooltip.Root delayDuration={120}>
      <Tooltip.Trigger asChild>
        <motion.span
          layout
          data-testid={testId}
          data-role={dataRole}
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className="flex h-[30px] shrink-0 items-center gap-1 rounded-full border border-dashed border-[#e2a73e]/70 bg-base-950/60 pl-1 pr-2"
        >
          {children}
          {warn && <TriangleAlert className="size-3 shrink-0 text-warn" />}
        </motion.span>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={6} className="z-50 max-w-[260px] rounded-md bg-base-900 px-2 py-1 text-xs text-ivory-100 shadow-[var(--shadow-float)] ring-1 ring-ivory-200/15">
          {tip}
          <Tooltip.Arrow className="fill-base-900" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function Chip({ chip, seats }: { chip: MemoryChip; seats: readonly SeatInfo[] }) {
  const seatOf = (s: SeatId) => seats.find((x) => x.seatId === s);
  switch (chip.kind) {
    case 'allies':
      return (
        <ChipShell tip={chip.tip}>
          <RoleToken role={chip.role} size={22} />
          {chip.allies.map((pid) => (
            <Dot key={pid} seat={seats.find((s) => s.playerId === pid)} />
          ))}
          {chip.allies.length === 0 && <span className="text-[11px] text-ivory-200/70">无同伴</span>}
        </ChipShell>
      );
    case 'drunk':
      return (
        <ChipShell tip={chip.tip} warn>
          <RoleToken role="DRUNK" size={22} />
          <ArrowLeftRight className="size-3 shrink-0 text-ivory-200/50" />
          <SlotTag s={chip.center} seats={seats} />
        </ChipShell>
      );
    case 'seen':
      return (
        <ChipShell tip={chip.tip} warn={chip.mayChange}>
          <Eye className="size-3.5 shrink-0 text-[#e2a73e]" />
          {chip.seats.map((s, i) => (
            <span key={s} className="flex items-center gap-0.5">
              <SlotTag s={s} seats={seats} />
              {chip.roles[i] && <RoleToken role={chip.roles[i]} size={22} />}
            </span>
          ))}
        </ChipShell>
      );
    case 'robbed':
      return (
        <ChipShell tip={chip.tip} warn={chip.mayChange}>
          <ArrowLeftRight className="size-3.5 shrink-0 text-[#e2a73e]" />
          {chip.from && <Dot seat={seatOf(chip.from)} />}
          <ArrowRight className="size-3 shrink-0 text-ivory-200/50" />
          <RoleToken role={chip.got} size={22} />
        </ChipShell>
      );
    case 'troubled':
      return (
        <ChipShell tip={chip.tip}>
          <ArrowLeftRight className="size-3.5 shrink-0 text-[#e2a73e]" />
          <Dot seat={seatOf(chip.a)} />
          <ArrowLeftRight className="size-3 shrink-0 text-ivory-200/50" />
          <Dot seat={seatOf(chip.b)} />
        </ChipShell>
      );
    case 'skipped':
      return (
        <ChipShell tip={chip.tip}>
          <SkipForward className="size-3.5 shrink-0 text-ivory-200/60" />
          <span className="text-[11px] text-ivory-200/70">跳过</span>
        </ChipShell>
      );
  }
}

export function MemoryStrip({
  myInitialRole,
  covered,
  chips,
  seats,
  showChips,
}: {
  myInitialRole: RoleId | null;
  covered: boolean;
  chips: readonly MemoryChip[];
  seats: readonly SeatInfo[];
  showChips: boolean;
}) {
  if (!myInitialRole && chips.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="我的夜晚记忆">
      <EyeOff className="size-3.5 shrink-0 text-ivory-200/40" aria-label="仅自己可见" />
      {myInitialRole && (
        <ChipShell tip={`初始身份：${roleName(myInitialRole)}`} testId="my-initial-role" dataRole={myInitialRole}>
          {covered ? <EyeOff className="m-[3px] size-4 text-ivory-200/60" /> : <RoleToken role={myInitialRole} size={22} />}
          <span className="text-[11px] text-ivory-200/70">{covered ? '已遮住' : `初始 · ${roleName(myInitialRole)}`}</span>
        </ChipShell>
      )}
      {showChips && chips.map((c) => <Chip key={c.key} chip={c} seats={seats} />)}
    </div>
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
          <span className="truncate">{p.interaction.promptZh}</span>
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
        <span className="truncate">已完成 · 闭眼等天亮</span>
      </Pill>
    ) : (
      <Pill tone="sleep">
        <EyeOff className="size-4 shrink-0" />
        <span className="truncate">闭眼 · {stagePhaseName(p.stage)}行动中</span>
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
          <span className="truncate">已锁票 · 等 {waiting} 人</span>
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
                  <span className="truncate">{target.name}</span>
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
        <span className="text-[12px] text-ivory-200/60">我的身份</span>
        <RoleToken role={p.myFinal.initial} size={26} />
        <ArrowRight className="size-3.5 text-ivory-200/50" />
        <RoleToken role={p.myFinal.final} size={26} />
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
