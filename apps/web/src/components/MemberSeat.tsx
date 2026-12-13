// 谁是间谍 / 你画我猜共用的圆形成员席位：沿用议事台席位的身份色外环、首字剪影、说话声波环与边缘印记。
import type { PublicMemberView } from '@online/shared';
import { motion } from 'motion/react';
import { Crown, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { initialOf, tintOf } from '../lib/player-colors';
import { cn } from '../lib/utils';
import { MicBadge, ReadyMark, SpeakRing, type SeatVoice } from './SeatMarks';

const rim = (deg: number) => {
  const r = (deg * Math.PI) / 180;
  return { left: `${50 + 50 * Math.cos(r)}%`, top: `${50 + 50 * Math.sin(r)}%`, translate: '-50% -50%' } as const;
};

export interface MemberSeatProps {
  readonly member: PublicMemberView;
  readonly isMe: boolean;
  readonly voice: SeatVoice;
  readonly size?: 'sm' | 'md';
  readonly ready?: boolean | null;
  readonly selected?: boolean;
  readonly aimable?: boolean;
  readonly dim?: boolean;
  /** 圆盘中央替换内容（例如结算时的身份徽章）。 */
  readonly face?: ReactNode;
  /** 右上角印记（例如锁票、猜中）。 */
  readonly badge?: ReactNode;
  readonly caption?: ReactNode;
  readonly onClick?: () => void;
  readonly testId?: string;
  readonly ariaLabel?: string;
}

export function MemberSeat(p: MemberSeatProps) {
  const tint = tintOf(p.member.colorIndex);
  const interactive = Boolean(p.onClick);
  const box = p.size === 'sm' ? 'size-[54px] md:size-[64px]' : 'size-[64px] md:size-[78px]';
  return (
    <div className={cn('flex w-[84px] flex-col items-center gap-1.5 md:w-[96px]', p.dim && 'opacity-45')}>
      <div className={cn('relative shrink-0', box)}>
        <SpeakRing on={p.voice.speaking && !p.voice.nightLock} />
        {p.aimable && <span className="pointer-events-none absolute -inset-[6px] animate-breathe rounded-full border-2 border-dashed border-amber/90" />}
        {p.selected && (
          <span className="pointer-events-none absolute -inset-[6px] rounded-full border-[2.5px] border-amber bg-amber/10 shadow-[0_0_22px_4px_rgba(226,167,62,0.45)]" />
        )}
        {p.ready === false && <span className="pointer-events-none absolute -inset-[5px] animate-breathe rounded-full border-2 border-dashed border-ivory-200/35" />}
        <motion.button
          type="button"
          data-testid={p.testId}
          disabled={!interactive}
          onClick={p.onClick}
          aria-label={p.ariaLabel ?? `${p.member.nickname}${p.isMe ? '（你）' : ''}`}
          whileHover={interactive ? { scale: 1.05 } : undefined}
          whileTap={interactive ? { scale: 0.95 } : undefined}
          className="relative block size-full rounded-full shadow-[var(--shadow-node)]"
          style={{
            background: `conic-gradient(from 210deg, ${tint.color}, ${tint.color}cc 40%, ${tint.color} 70%, ${tint.color}aa)`,
            padding: p.isMe ? 3.5 : 2.5,
          }}
        >
          <span
            className={cn('relative grid size-full place-items-center overflow-hidden rounded-full', !p.member.isConnected && 'grayscale')}
            style={{ background: `radial-gradient(circle at 50% 30%, ${tint.soft}, transparent 70%), radial-gradient(circle at 50% 50%, #1c2130, #0f1219)` }}
          >
            {p.face ?? (
              <span className="font-serif text-[20px] font-bold md:text-[24px]" style={{ color: tint.color }}>
                {initialOf(p.member.nickname)}
              </span>
            )}
          </span>
        </motion.button>
        <span className="absolute" style={rim(45)}>
          <MicBadge voice={p.voice} />
        </span>
        {p.ready && (
          <span className="absolute" style={rim(-45)}>
            <ReadyMark ready />
          </span>
        )}
        {p.badge && (
          <span className="absolute z-10" style={rim(-45)}>
            {p.badge}
          </span>
        )}
        {p.member.isHost && (
          <span className="absolute z-10 grid size-[20px] place-items-center rounded-full bg-gold text-base-950 ring-2 ring-base-950" style={rim(-135)} title="房主">
            <Crown className="size-3" strokeWidth={2.6} />
          </span>
        )}
        {!p.member.isConnected && (
          <span className="absolute z-10 grid size-[20px] place-items-center rounded-full bg-base-800 text-warn ring-2 ring-base-950" style={rim(135)} title="断线中">
            <WifiOff className="size-3" />
          </span>
        )}
      </div>
      <span className="flex h-[22px] max-w-full items-center gap-1 whitespace-nowrap rounded-full bg-base-950/75 pl-2 pr-1.5 text-[12px] font-medium text-ivory-100 ring-1 ring-ivory-200/10">
        <span className="size-1.5 shrink-0 rounded-full" style={{ background: tint.color }} />
        <span className="truncate">{p.member.nickname}</span>
        {p.isMe && (
          <span className="shrink-0 rounded-full px-1 text-[10px] font-bold text-base-950" style={{ background: tint.color }}>
            你
          </span>
        )}
      </span>
      {p.caption}
    </div>
  );
}

/** 由房间成员与说话者集合得出席位语音态。 */
export function seatVoiceOf(member: PublicMemberView, speaking: ReadonlySet<string>, nightLock = false): SeatVoice {
  return { speaking: speaking.has(member.playerId) && !nightLock, selfMuted: member.voiceMutedByUser, nightLock };
}
