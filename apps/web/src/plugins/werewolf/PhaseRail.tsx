// 移植自定稿原型 components/PhaseRail.tsx：固定公开日程节点轨。
// 夜晚各段包在一条月色底带里；倒计时是当前节点后的细条。日程取自服务端快照 publicNightSchedule。
import { NIGHT_PHASE_TO_ROLE, type GamePhase, type NightPhaseId } from '@online/shared';
import { motion } from 'motion/react';
import { Check, Flag, MessagesSquare, Moon, Sun, Users, Vote } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatCountdown } from '../../lib/time';
import { cn } from '../../lib/utils';
import { RoleGlyph } from './RoleToken';
import { isNightStage, railPhases, stagePhaseName, type StagePhase } from './view-model';

const ICON: Record<'ready' | 'discuss' | 'vote' | 'result', ReactNode> = {
  ready: <Users className="size-3.5" strokeWidth={2.4} />,
  discuss: <MessagesSquare className="size-3.5" strokeWidth={2.4} />,
  vote: <Vote className="size-3.5" strokeWidth={2.4} />,
  result: <Flag className="size-3.5" strokeWidth={2.4} />,
};

export interface PhaseRailProps {
  phase: GamePhase;
  nightPhaseId: NightPhaseId | null;
  stage: StagePhase;
  schedule: readonly NightPhaseId[];
  remainingMs: number | null;
  durationMs: number | null;
}

export function PhaseRail({ phase, nightPhaseId, stage, schedule, remainingMs, durationMs }: PhaseRailProps) {
  const phases = railPhases(schedule);
  const cur = phases.indexOf(stage);
  const frac = remainingMs !== null && durationMs ? Math.max(0, Math.min(1, remainingMs / durationMs)) : null;
  const nightStart = 1;
  const nightCount = schedule.length;
  const low = remainingMs !== null && remainingMs < 5000;
  /** 夜晚段较多（最多 8 段，共 12 个节点）时手机端缩小节点，保证 390px 宽不挤出屏幕。 */
  const dense = phases.length > 8;
  return (
    <div
      className="flex w-full items-center gap-2 md:gap-3"
      data-testid="werewolf-phase"
      data-phase={phase}
      data-night-phase={nightPhaseId ?? ''}
    >
      <div className="relative flex min-w-0 flex-1 items-start" role="list" aria-label="阶段">
        {nightCount > 0 && (
          <div
            className={cn(
              'pointer-events-none absolute top-[-3px] rounded-full bg-[#2b2f5c]/55 ring-1 ring-[#7d86d6]/20 md:h-[36px]',
              dense ? 'h-[28px]' : 'h-[34px]',
            )}
            style={{
              left: `calc(${(nightStart / phases.length) * 100}% + 2px)`,
              width: `calc(${(nightCount / phases.length) * 100}% - 4px)`,
            }}
          >
            <Moon className="absolute -left-1 -top-1 size-3 fill-[#c9cff7] text-[#c9cff7]" />
          </div>
        )}
        {phases.map((p, i) => {
          const state = i < cur ? 'done' : i === cur ? 'now' : 'todo';
          return (
            <div key={p} role="listitem" aria-current={state === 'now' ? 'step' : undefined} className="relative flex min-w-0 flex-1 flex-col items-center">
              {i < phases.length - 1 && (
                <div
                  className={cn(
                    'absolute left-1/2 h-[3px] w-full -translate-y-1/2 overflow-hidden rounded-full bg-ivory-200/12 md:top-[15px]',
                    dense ? 'top-[11px]' : 'top-[14px]',
                  )}
                >
                  {state === 'done' && <div className="h-full w-full bg-gold/55" />}
                  {state === 'now' && frac !== null && (
                    <motion.div
                      className={cn('h-full origin-left', low ? 'bg-bad' : 'bg-gold')}
                      animate={{ scaleX: frac }}
                      transition={{ duration: 0.25, ease: 'linear' }}
                    />
                  )}
                </div>
              )}
              <div
                className={cn(
                  'relative z-10 grid place-items-center rounded-full transition-colors md:size-[30px]',
                  dense ? 'size-[22px]' : 'size-[28px]',
                  state === 'done' && 'bg-gold/80 text-base-950',
                  state === 'now' && 'bg-ivory-50 text-base-950 shadow-[0_0_0_3px_rgba(201,165,92,0.55),0_0_16px_rgba(201,165,92,0.6)]',
                  state === 'todo' && 'border-[1.5px] border-ivory-200/30 bg-base-900 text-ivory-200/60',
                )}
              >
                {state === 'now' && (
                  <motion.span
                    className="absolute inset-0 rounded-full border-2 border-gold"
                    animate={{ scale: [1, 1.6], opacity: [0.8, 0] }}
                    transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
                  />
                )}
                {state === 'done' ? (
                  <Check className="size-3.5" strokeWidth={3} />
                ) : isNightStage(p) ? (
                  <RoleGlyph role={NIGHT_PHASE_TO_ROLE[p]} size={dense ? 17 : 22} className={cn(state === 'todo' && 'opacity-60 grayscale')} />
                ) : (
                  ICON[p]
                )}
              </div>
              <span
                className={cn(
                  'mt-1 whitespace-nowrap text-[11px] leading-none md:text-[12px]',
                  state === 'now' ? 'font-bold text-ivory-50' : 'hidden text-ivory-200/55 md:block',
                )}
              >
                {stagePhaseName(p)}
              </span>
            </div>
          );
        })}
      </div>
      <div
        className={cn(
          'tabular flex h-[30px] w-[62px] shrink-0 items-center justify-center gap-1 rounded-full font-mono text-[13px] font-semibold ring-1 md:w-[70px]',
          remainingMs === null
            ? 'text-ivory-200/40 ring-ivory-200/10'
            : low
              ? 'bg-bad/15 text-bad ring-bad/40'
              : 'bg-base-950/60 text-ivory-50 ring-ivory-200/15',
        )}
        aria-label="剩余时间"
      >
        {isNightStage(stage) ? <Moon className="size-3 shrink-0" /> : <Sun className="size-3 shrink-0" />}
        {formatCountdown(remainingMs)}
      </div>
    </div>
  );
}
