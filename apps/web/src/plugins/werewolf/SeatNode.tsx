// 移植自定稿原型 components/SeatNode.tsx：圆形玩家席位仪。
// 身份色外环 + 圆盘（本人=初始身份纹章；他人=身份色首字剪影），
// 说话声波环、麦克风状态、就绪勾印、锁票蜡封、观测印记、出局印章都附着在圆环边缘。
// 圆盘直径由圆台排布按人数档位给出（diameter），与环形几何使用同一份尺寸。
import type { RoleId } from '@online/shared';
import { motion } from 'motion/react';
import { EyeOff, UserPlus } from 'lucide-react';
import type { CSSProperties } from 'react';
import { cn } from '../../lib/utils';
import { MicBadge, ReadyMark, SpeakRing, type SeatVoice } from '../../components/SeatMarks';
import { DeadStamp, InitialBadge, MemoryMark, WaxSeal } from './Marks';
import { RoleToken } from './RoleToken';
import type { SeatInfo, Sticker } from './view-model';

export type SeatFace =
  | { kind: 'role'; role: RoleId; glowKey?: number }
  | { kind: 'persona' }
  | { kind: 'covered' }
  | { kind: 'empty' };
export type NodeTarget = 'legal' | 'selected' | 'aimable' | null;

/** 圆环上某个角度的位置（0° 在正右，顺时针），用于把小印记贴在圆周上。 */
export const onRim = (deg: number): CSSProperties => {
  const r = (deg * Math.PI) / 180;
  return { left: `${50 + 50 * Math.cos(r)}%`, top: `${50 + 50 * Math.sin(r)}%`, translate: '-50% -50%' };
};

export interface SeatNodeProps {
  seat: SeatInfo;
  face: SeatFace;
  voice: SeatVoice;
  target: NodeTarget;
  selectedIndex?: number;
  ready?: boolean | null;
  locked?: boolean;
  dead?: boolean;
  initial?: { role: RoleId; changed: boolean } | null;
  sticker?: Sticker | null;
  dim?: boolean;
  highlight?: boolean;
  /** 圆盘直径（像素）。 */
  diameter: number;
  ariaLabel: string;
  onClick?: () => void;
}

export function SeatNode(p: SeatNodeProps) {
  const m = p.seat;
  const me = m.isMe;
  const interactive = Boolean(p.onClick);
  const d = p.diameter;
  const markSize = Math.round(Math.max(22, Math.min(30, d * 0.42)));
  const ring =
    p.face.kind === 'empty'
      ? 'transparent'
      : `conic-gradient(from 210deg, ${m.color}, ${m.color}cc 40%, ${m.color} 70%, ${m.color}aa)`;
  return (
    <motion.div animate={{ opacity: p.dim ? 0.38 : 1 }} className="relative shrink-0" style={{ width: d, height: d }}>
      <SpeakRing on={p.voice.speaking && !p.voice.nightLock} />
      {p.target === 'legal' && (
        <span className="pointer-events-none absolute -inset-[8px] animate-breathe rounded-full border-2 border-gold shadow-[0_0_22px_4px_rgba(208,173,102,0.4)]" />
      )}
      {p.target === 'aimable' && <span className="pointer-events-none absolute -inset-[8px] animate-breathe rounded-full border-2 border-dashed border-amber/90" />}
      {p.target === 'selected' && (
        <span className="pointer-events-none absolute -inset-[8px] rounded-full border-[2.5px] border-amber bg-amber/10 shadow-[0_0_26px_6px_rgba(226,167,62,0.5)]" />
      )}
      {p.ready === false && <span className="pointer-events-none absolute -inset-[6px] animate-breathe rounded-full border-2 border-dashed border-ivory-200/35" />}
      {p.highlight && <span className="pointer-events-none absolute -inset-[6px] rounded-full border-2 border-ivory-50/80 shadow-[0_0_22px_2px_rgba(246,244,239,0.35)]" />}

      <motion.button
        type="button"
        data-anchor={`node-${m.seatId}`}
        data-testid={`seat-${m.seatId}`}
        data-player-id={m.playerId ?? ''}
        data-is-me={me ? 'true' : 'false'}
        aria-label={p.ariaLabel}
        disabled={!interactive}
        onClick={p.onClick}
        whileHover={interactive ? { scale: 1.04 } : undefined}
        whileTap={interactive ? { scale: 0.96 } : undefined}
        className={cn(
          'relative block size-full rounded-full shadow-[var(--shadow-node)]',
          p.face.kind === 'empty' && 'border-2 border-dashed border-ivory-200/25',
        )}
        style={{ background: ring, padding: d >= 64 ? (me ? 4 : 3) : 2.5 }}
      >
        <span className={cn('relative grid size-full place-items-center overflow-hidden rounded-full bg-base-950', d >= 64 ? 'p-[3px]' : 'p-[2px]', p.dead && 'grayscale-[0.7]')}>
          <Disc face={p.face} seat={m} diameter={d} />
        </span>
      </motion.button>
      {p.face.kind === 'role' && p.face.glowKey !== undefined && <RevealHalo key={p.face.glowKey} />}

      {p.face.kind !== 'empty' && (
        <span className="pointer-events-auto absolute" style={onRim(45)}>
          <MicBadge voice={p.voice} />
        </span>
      )}
      {p.ready && (
        <span className="absolute" style={onRim(-45)}>
          <ReadyMark ready />
        </span>
      )}
      {p.locked && (
        <span className="absolute z-20" style={onRim(-135)}>
          <WaxSeal />
        </span>
      )}
      {p.initial && (
        <span className="absolute z-20" style={onRim(-135)}>
          <InitialBadge role={p.initial.role} changed={p.initial.changed} size={markSize} className="relative" />
        </span>
      )}
      {p.sticker && (
        <span className="absolute z-20" style={onRim(-45)}>
          <MemoryMark sticker={p.sticker} size={me ? markSize + 4 : markSize} className="relative" />
        </span>
      )}
      {p.selectedIndex !== undefined && (
        <span className="absolute z-20 grid size-6 place-items-center rounded-full bg-amber text-[12px] font-bold text-ink shadow-md" style={onRim(-45)}>
          {p.selectedIndex}
        </span>
      )}
      {/* 出局印章压在圆盘下半部，不伸出圆周，免得盖住射入的投票箭头 */}
      {p.dead && <DeadStamp className="left-1/2 top-[80%] -translate-x-1/2 -translate-y-1/2" />}
    </motion.div>
  );
}

function Disc({ face, seat, diameter }: { face: SeatFace; seat: SeatInfo; diameter: number }) {
  if (face.kind === 'role') {
    return (
      <motion.span
        key={`${face.role}-${face.glowKey ?? 0}`}
        initial={face.glowKey ? { scale: 0.5, opacity: 0, filter: 'brightness(2.2)' } : false}
        animate={{ scale: 1, opacity: 1, filter: 'brightness(1)' }}
        transition={{ type: 'spring', stiffness: 200, damping: 16 }}
        className="relative block size-full"
      >
        <RoleToken role={face.role} size={diameter} className="size-full" />
      </motion.span>
    );
  }
  if (face.kind === 'empty') {
    return (
      <span className="relative grid size-full place-items-center rounded-full bg-base-900/70">
        <UserPlus className="text-ivory-200/40" style={{ width: diameter * 0.32, height: diameter * 0.32 }} />
      </span>
    );
  }
  return (
    <span
      className="relative grid size-full place-items-center rounded-full"
      style={{ background: `radial-gradient(circle at 50% 30%, ${seat.soft}, transparent 70%), radial-gradient(circle at 50% 50%, #1c2130, #0f1219)` }}
    >
      <Silhouette color={seat.color} />
      {face.kind === 'covered' ? (
        <EyeOff className="relative text-ivory-200/70" style={{ width: diameter * 0.3, height: diameter * 0.3 }} />
      ) : (
        <span className="relative font-serif font-bold leading-none" style={{ color: seat.color, fontSize: Math.round(diameter * 0.32) }}>
          {seat.initial}
        </span>
      )}
    </span>
  );
}

/** 神秘剪影：兜帽轮廓 + 细刻度环，表示「身份未知」。 */
function Silhouette({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 64 64" className="absolute inset-0 size-full" aria-hidden>
      <circle cx={32} cy={32} r={27} fill="none" stroke={color} strokeOpacity={0.28} strokeWidth={0.8} strokeDasharray="0.8 3.2" />
      <path d="M32 14 C22 14 17 22 17.5 32 C18 40 15 46 12 52 C20 57 44 57 52 52 C49 46 46 40 46.5 32 C47 22 42 14 32 14 Z" fill={color} opacity={0.09} />
    </svg>
  );
}

/** 揭示瞬间的光晕：从圆心向外扩散一圈金光。 */
export function RevealHalo() {
  return (
    <motion.span
      className="pointer-events-none absolute inset-0 rounded-full"
      initial={{ boxShadow: '0 0 0 0 rgba(208,173,102,0.9)', opacity: 1 }}
      animate={{ boxShadow: '0 0 0 18px rgba(208,173,102,0)', opacity: 0 }}
      transition={{ duration: 1.1, ease: 'easeOut' }}
    />
  );
}
