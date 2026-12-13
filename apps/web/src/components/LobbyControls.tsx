// 谁是间谍 / 你画我猜 / 经典狼人杀大厅阶段共用的准备 / 开局按钮（与议事台底栏同一套金色主按钮）。
import type { PublicRoomMeta } from '@online/shared';
import { Check, Play, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { tintOf } from '../lib/player-colors';
import { cn } from '../lib/utils';

/** 准备进度：8 人及以下逐人显示身份色圆点，更多人只显示计数，保证手机端按钮不被撑宽。 */
export function ReadyDots({ room }: { room: PublicRoomMeta }) {
  const n = room.members.filter((m) => m.isReady).length;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {room.members.length <= 8 &&
        room.members.map((m) => (
          <span
            key={m.playerId}
            className={cn('size-2 rounded-full', !m.isReady && 'border border-current opacity-40')}
            style={m.isReady ? { background: tintOf(m.colorIndex).color } : undefined}
          />
        ))}
      <span className="tabular ml-0.5 font-mono text-[12px]">
        {n}/{room.members.length}
      </span>
    </span>
  );
}

export function GoldButton({
  testId,
  onClick,
  disabled,
  icon,
  tone = 'gold',
  children,
  className,
}: {
  testId?: string;
  onClick: () => void;
  disabled?: boolean;
  icon?: ReactNode;
  tone?: 'gold' | 'quiet';
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex h-11 min-w-0 items-center justify-center gap-2 rounded-full px-4 text-[14px] font-bold shadow-md transition active:scale-95 disabled:opacity-50 disabled:active:scale-100',
        tone === 'gold' ? 'bg-gold text-base-950 hover:brightness-110' : 'bg-base-950/70 text-ivory-100 ring-1 ring-ivory-200/20 hover:bg-base-800',
        className,
      )}
    >
      {icon}
      {children}
    </button>
  );
}

/**
 * 非房主：准备 / 取消准备；房主：开局（人数满足 minPlayers 后可点；blockedReason 非空时禁用并显示原因）。
 */
export function LobbyReadyStart({
  room,
  myPlayerId,
  minPlayers,
  maxPlayers,
  busy,
  onToggleReady,
  onStart,
  extra,
  blockedReason,
}: {
  room: PublicRoomMeta;
  myPlayerId: string;
  minPlayers: number;
  maxPlayers: number;
  busy: boolean;
  onToggleReady: () => void;
  onStart: () => void;
  extra?: ReactNode;
  blockedReason?: string | null;
}) {
  const me = room.members.find((m) => m.playerId === myPlayerId);
  const isHost = room.hostPlayerId === myPlayerId;
  const count = room.members.length;
  const enough = count >= minPlayers && count <= maxPlayers;
  const label = !enough ? (count < minPlayers ? `至少 ${minPlayers} 人` : `最多 ${maxPlayers} 人`) : (blockedReason ?? '开局');
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-center gap-2">
      {extra}
      {isHost ? (
        <GoldButton testId="start-game-btn" onClick={onStart} disabled={!enough || Boolean(blockedReason) || busy} icon={<Play className="size-4 fill-current" />}>
          {label}
          <ReadyDots room={room} />
        </GoldButton>
      ) : (
        <GoldButton
          testId="toggle-ready-btn"
          onClick={onToggleReady}
          tone={me?.isReady ? 'quiet' : 'gold'}
          icon={me?.isReady ? <X className="size-4" /> : <Check className="size-4" strokeWidth={3} />}
        >
          {me?.isReady ? '取消准备' : '准备'}
          <ReadyDots room={room} />
        </GoldButton>
      )}
    </div>
  );
}
