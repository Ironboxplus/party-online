import { useEffect, useState } from 'react';

/** 倒计时文本 m:ss；null 显示为「—」。 */
export function formatCountdown(ms: number | null): string {
  if (ms === null) return '—';
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export interface PhaseClock {
  readonly remainingMs: number | null;
  readonly durationMs: number | null;
}

/** 按服务端时间（本地时间 + 时钟偏移）计算阶段剩余时间。 */
export function computePhaseClock(
  startedAt: number | null,
  endsAt: number | null,
  serverNow: number,
): PhaseClock {
  if (endsAt === null) return { remainingMs: null, durationMs: null };
  const durationMs = startedAt !== null && endsAt > startedAt ? endsAt - startedAt : null;
  return { remainingMs: Math.max(0, endsAt - serverNow), durationMs };
}

/** 每 tickMs 刷新一次的服务端时间。 */
export function useServerNow(clockOffsetMs: number, tickMs = 250): number {
  const [now, setNow] = useState(() => Date.now() + clockOffsetMs);
  useEffect(() => {
    setNow(Date.now() + clockOffsetMs);
    const t = setInterval(() => setNow(Date.now() + clockOffsetMs), tickMs);
    return () => clearInterval(t);
  }, [clockOffsetMs, tickMs]);
  return now;
}
