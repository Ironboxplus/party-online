// 谁是间谍 / 你画我猜 / 经典狼人杀共用的圆形成员席位：沿用议事台席位的身份色外环、首字剪影、说话声波环与边缘印记。
// 经典狼人杀圆台另用到：按人数档位给出的直径、座位号、亡灵（出局）灰化、名字在上方的倒排与名字限宽。
import type { PublicMemberView } from '@online/shared';
import { motion } from 'motion/react';
import { Crown, Ghost, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { initialOf, tintOf } from '../lib/player-colors';
import { cn } from '../lib/utils';
import { ExplainBadge } from './InfoPopover';
import { AutoMarquee } from './AutoMarquee';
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
  /** 指定圆盘直径（像素），优先于 size；圆台排布按人数档位给出。 */
  readonly diameter?: number;
  /** 名字胶囊前的座位号（1 起）。 */
  readonly seatNo?: number;
  /** 出局亡灵：圆盘灰化并挂亡灵印记。 */
  readonly ghost?: boolean;
  /** 名字放在圆盘上方（圆台上半圈）。 */
  readonly labelAbove?: boolean;
  /** 名字胶囊最大宽度（像素）。 */
  readonly labelMaxWidth?: number;
  readonly ready?: boolean | null;
  readonly selected?: boolean;
  readonly aimable?: boolean;
  readonly dim?: boolean;
  /** 圆盘中央替换内容（例如结算时的身份徽章）。 */
  readonly face?: ReactNode;
  /** 圆盘与名字之间的一行说明（例如本人身份的中文名签）；放在圆盘外，不压住边缘角标。 */
  readonly faceCaption?: ReactNode;
  /** 右上角印记（例如锁票、猜中）。 */
  readonly badge?: ReactNode;
  /** 正上方印记（例如警徽）。 */
  readonly crest?: ReactNode;
  /** 左下角印记（例如查验结果、狼同伴）。 */
  readonly mark?: ReactNode;
  readonly caption?: ReactNode;
  readonly onClick?: () => void;
  readonly testId?: string;
  readonly ariaLabel?: string;
}

export function MemberSeat(p: MemberSeatProps) {
  const tint = tintOf(p.member.colorIndex);
  const interactive = Boolean(p.onClick);
  const sized = p.diameter !== undefined;
  const box = sized ? '' : p.size === 'sm' ? 'size-[54px] md:size-[64px]' : 'size-[64px] md:size-[78px]';
  const d = p.diameter ?? 64;
  return (
    <div
      className={cn(
        'flex items-center gap-1.5',
        p.labelAbove ? 'flex-col-reverse' : 'flex-col',
        sized ? 'w-max' : 'w-[84px] md:w-[96px]',
        p.dim && 'opacity-45',
      )}
    >
      <div className={cn('relative shrink-0', box)} style={sized ? { width: d, height: d } : undefined}>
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
            background: p.ghost
              ? 'conic-gradient(from 210deg, #5b616d, #3b404a 50%, #5b616d)'
              : `conic-gradient(from 210deg, ${tint.color}, ${tint.color}cc 40%, ${tint.color} 70%, ${tint.color}aa)`,
            padding: p.isMe ? 3.5 : 2.5,
          }}
        >
          <span
            className={cn('relative grid size-full place-items-center overflow-hidden rounded-full', (!p.member.isConnected || p.ghost) && 'grayscale', p.ghost && 'opacity-60')}
            style={{ background: `radial-gradient(circle at 50% 30%, ${tint.soft}, transparent 70%), radial-gradient(circle at 50% 50%, #1c2130, #0f1219)` }}
          >
            {p.face ?? (
              <span
                className={cn('font-serif font-bold leading-none', !sized && 'text-[20px] md:text-[24px]')}
                style={sized ? { color: tint.color, fontSize: Math.round(d * 0.34) } : { color: tint.color }}
              >
                {initialOf(p.member.nickname)}
              </span>
            )}
          </span>
        </motion.button>
        {!p.ghost && (
          <span className="absolute" style={rim(45)}>
            <MicBadge voice={p.voice} />
          </span>
        )}
        {p.ghost && (
          <span className="absolute z-10" style={rim(45)}>
            <ExplainBadge
              variant="rim"
              tone="off"
              label="出局"
              glyph={<Ghost className="size-3" />}
              title="已出局"
              tag="亡灵观战"
              body="这名玩家已经出局，以亡灵身份观战：可以收听语音，不能发言、公屏聊天或投票。"
            />
          </span>
        )}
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
        {p.crest && (
          <span className="absolute z-10" style={rim(-90)}>
            {p.crest}
          </span>
        )}
        {p.mark && (
          <span className="absolute z-10" style={rim(135)}>
            {p.mark}
          </span>
        )}
        {p.member.isHost && (
          <span className="absolute z-10 grid size-[20px] place-items-center rounded-full bg-gold text-base-950 ring-2 ring-base-950" style={rim(-135)} title="房主">
            <Crown className="size-3" strokeWidth={2.6} />
          </span>
        )}
        {!p.member.isConnected && !p.mark && (
          <span className="absolute z-10 grid size-[20px] place-items-center rounded-full bg-base-800 text-warn ring-2 ring-base-950" style={rim(135)} title="断线中">
            <WifiOff className="size-3" />
          </span>
        )}
      </div>
      {p.faceCaption}
      <span
        className="flex h-[22px] max-w-full min-w-0 items-center gap-1 whitespace-nowrap rounded-full bg-base-950/75 pl-1 pr-1.5 text-[12px] font-medium text-ivory-100 ring-1 ring-ivory-200/10"
        style={p.labelMaxWidth ? { maxWidth: p.labelMaxWidth } : undefined}
        title={p.member.nickname}
      >
        {p.seatNo !== undefined ? (
          <span
            className="tabular grid size-4 shrink-0 place-items-center rounded-full font-mono text-[10px] font-bold text-base-950"
            style={{ background: p.ghost ? '#6b7280' : tint.color }}
          >
            {p.seatNo}
          </span>
        ) : (
          <span className="ml-1 size-1.5 shrink-0 rounded-full" style={{ background: tint.color }} />
        )}
        <AutoMarquee className={cn('min-w-0 flex-1', p.ghost && 'text-ivory-200/55 line-through decoration-ivory-200/40')}>{p.member.nickname}</AutoMarquee>
        {p.isMe && (
          <span className="shrink-0 rounded-full px-1 text-[10px] font-bold text-base-950" style={{ background: tint.color }}>
            你
          </span>
        )}
        {p.member.isBot && (
          <span className="shrink-0 rounded-full bg-gold/20 px-1 text-[10px] font-bold text-gold ring-1 ring-gold/35">
            陪玩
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

/**
 * 圆台席位锚：圆盘中心对准 (x, y)。名字在上方时整列倒排（名字在上、圆盘在下），
 * 以圆盘而不是整列的中心对准坐标点。一夜议事台与经典狼人杀圆台共用。
 */
export function RingSeatAnchor({
  children,
  anchorId,
  x,
  y,
  diameter,
  labelAbove,
}: {
  children: ReactNode;
  anchorId: string;
  x: number;
  y: number;
  diameter: number;
  labelAbove: boolean;
}) {
  return (
    <div
      data-seat={anchorId}
      className={cn('absolute z-10 flex w-max -translate-x-1/2 items-center gap-1.5', labelAbove ? 'flex-col-reverse' : 'flex-col')}
      style={labelAbove ? { left: x, bottom: `calc(100% - ${y + diameter / 2}px)` } : { left: x, top: y - diameter / 2 }}
    >
      {children}
    </div>
  );
}
