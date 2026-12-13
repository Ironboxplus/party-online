// 阶段倒计时细条 + 数字（谁是间谍 / 你画我猜状态条共用）；剩余 10 秒内转红。
import { motion } from 'motion/react';
import { formatCountdown, type PhaseClock } from '../lib/time';
import { cn } from '../lib/utils';

export function PhaseTimerBar({ clock, accentClass }: { clock: PhaseClock; accentClass: string }) {
  const ratio = clock.remainingMs !== null && clock.durationMs ? Math.max(0, Math.min(1, clock.remainingMs / clock.durationMs)) : null;
  return (
    <>
      <div className="relative h-[4px] min-w-0 flex-1 overflow-hidden rounded-full bg-ivory-200/10">
        {ratio !== null && (
          <motion.div
            className={cn('absolute inset-y-0 left-0 origin-left rounded-full', (clock.remainingMs ?? 0) < 10_000 ? 'bg-bad' : accentClass)}
            style={{ width: '100%' }}
            animate={{ scaleX: ratio }}
            transition={{ duration: 0.25, ease: 'linear' }}
          />
        )}
      </div>
      <span className="tabular w-[52px] shrink-0 text-right font-mono text-[13px] font-semibold text-ivory-100">{formatCountdown(clock.remainingMs)}</span>
    </>
  );
}
