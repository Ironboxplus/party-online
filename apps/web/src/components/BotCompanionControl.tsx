// 房间底栏智能陪玩入口（全 7 款游戏共用）：
// - 准备大厅（LOBBY）：房主可一键邀请单名陪玩、选难度档位（迷糊萌新 / 常规玩伴 / 高配高手）、一键补齐开局人数或请出陪玩；
// - 终局复盘（GAME_OVER / RESOLUTION / RESULT）：有陪玩内心独白记录时展示「内心独白」按钮，一键查看各位陪玩本局私有心声。
import { BOT_DIFFICULTY_LABELS, type BotDifficulty, type PublicRoomMeta } from '@online/shared';
import * as Popover from '@radix-ui/react-popover';
import { Bot, Brain, Sparkles, Trash2, UserMinus, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../lib/utils';

const DIFFICULTIES: readonly { readonly id: BotDifficulty; readonly hintZh: string }[] = [
  { id: 'rookie', hintZh: '凭直觉，偶尔迷糊' },
  { id: 'normal', hintZh: '口语自然，正常盘逻辑' },
  { id: 'master', hintZh: '深盘票型与发言漏洞' },
];

export interface BotCompanionControlProps {
  readonly room: PublicRoomMeta;
  readonly isHost: boolean;
  readonly phase: string;
  readonly minPlayers: number;
  readonly maxPlayers: number;
  readonly busy: boolean;
  readonly onInvite: (difficulty: BotDifficulty) => void;
  readonly onFill: (difficulty: BotDifficulty) => void;
  readonly onRemove: (playerId: string) => void;
  readonly onClear: () => void;
}

export function BotCompanionControl({
  room,
  isHost,
  phase,
  minPlayers,
  maxPlayers,
  busy,
  onInvite,
  onFill,
  onRemove,
  onClear,
}: BotCompanionControlProps) {
  const [difficulty, setDifficulty] = useState<BotDifficulty>('normal');
  const bots = room.members.filter((m) => m.isBot);
  const thoughts = room.botThoughts ?? [];
  const inLobby = phase === 'LOBBY';
  const showInvite = inLobby && isHost;
  const showThoughts = !inLobby && thoughts.length > 0;

  if (!showInvite && !showThoughts) return null;

  const missingToStart = Math.max(0, minPlayers - room.members.length);
  const full = room.members.length >= maxPlayers;

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {showInvite && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <button
              type="button"
              data-testid="bot-invite-trigger"
              aria-label="邀请智能陪玩"
              title="邀请智能陪玩"
              className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-gold/15 px-3 text-[12.5px] font-bold text-gold ring-1 ring-gold/40 transition hover:bg-gold/25 active:scale-[0.97]"
            >
              <Bot className="size-4" />
              <span className="hidden sm:inline">邀请陪玩</span>
              {bots.length > 0 && (
                <span className="tabular rounded-full bg-gold/25 px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-ivory-50">
                  {bots.length}
                </span>
              )}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              data-testid="bot-invite-popover"
              side="top"
              align="end"
              sideOffset={10}
              collisionPadding={8}
              onOpenAutoFocus={(e) => e.preventDefault()}
              className="glass z-50 flex max-h-[calc(100dvh-96px)] w-80 max-w-[calc(100vw-24px)] flex-col gap-3 overflow-y-auto overscroll-contain rounded-2xl p-3.5 text-ivory-100 shadow-[var(--shadow-float)] outline-none"
            >
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-gold" />
                <span className="text-[14px] font-bold">邀请智能陪玩</span>
                <span className="tabular ml-auto font-mono text-[11px] text-ivory-200/60">
                  {room.members.length}/{maxPlayers} 人
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[11.5px] font-semibold text-ivory-200/70">陪玩风格档位</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {DIFFICULTIES.map((d) => {
                    const active = difficulty === d.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        data-testid={`bot-diff-${d.id}`}
                        onClick={() => setDifficulty(d.id)}
                        className={cn(
                          'flex flex-col items-center rounded-xl px-2 py-1.5 text-center ring-1 transition',
                          active
                            ? 'bg-gold/18 text-gold ring-gold/55'
                            : 'bg-base-950/50 text-ivory-200/75 ring-ivory-200/10 hover:bg-base-800',
                        )}
                      >
                        <span className="text-[12px] font-bold">{BOT_DIFFICULTY_LABELS[d.id]}</span>
                        <span className="mt-0.5 text-[10px] leading-tight opacity-70">{d.hintZh}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="bot-invite-one-btn"
                  disabled={busy || full}
                  onClick={() => onInvite(difficulty)}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-gold text-[12.5px] font-bold text-base-950 shadow transition hover:brightness-110 active:scale-[0.97] disabled:opacity-45"
                >
                  <UserPlus className="size-4" />
                  邀请 1 位
                </button>
                <button
                  type="button"
                  data-testid="bot-fill-btn"
                  disabled={busy || missingToStart === 0}
                  onClick={() => onFill(difficulty)}
                  className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-gold/15 text-[12.5px] font-bold text-gold ring-1 ring-gold/40 transition hover:bg-gold/25 active:scale-[0.97] disabled:opacity-45"
                >
                  <Users className="size-4" />
                  {missingToStart > 0 ? `补齐 ${missingToStart} 位` : '人数已够'}
                </button>
              </div>

              {bots.length > 0 && (
                <div className="flex flex-col gap-1.5 rounded-xl bg-base-950/45 p-2.5 ring-1 ring-ivory-200/8">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-semibold text-ivory-200/75">房内陪玩（{bots.length} 位）</span>
                    <button
                      type="button"
                      data-testid="bot-clear-btn"
                      disabled={busy}
                      onClick={onClear}
                      className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-bad/90 transition hover:bg-bad/15 disabled:opacity-45"
                    >
                      <Trash2 className="size-3" />
                      全部请出
                    </button>
                  </div>
                  <div className="flex flex-col gap-1">
                    {bots.map((b) => (
                      <div key={b.playerId} className="flex items-center gap-2 rounded-lg bg-base-900/70 px-2 py-1.5 text-[12px]">
                        <span className="font-bold text-ivory-50">{b.nickname}</span>
                        {b.botPersonaLabel && <span className="text-[10.5px] text-ivory-200/60">{b.botPersonaLabel}</span>}
                        {b.botDifficulty && (
                          <span className="rounded-full bg-gold/15 px-1.5 py-0.5 text-[10px] font-semibold text-gold">
                            {BOT_DIFFICULTY_LABELS[b.botDifficulty]}
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={`请出${b.nickname}`}
                          disabled={busy}
                          onClick={() => onRemove(b.playerId)}
                          className="ml-auto flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-semibold text-ivory-200/75 ring-1 ring-ivory-200/12 transition hover:bg-bad/15 hover:text-bad disabled:opacity-45"
                        >
                          <UserMinus className="size-3" />
                          请出
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <p className="text-[11px] leading-relaxed text-ivory-200/55">
                每位陪玩仅看自己的私有视角，绝不偷看他人身份；你在公屏发言会实时触发陪玩自主决定回复、改选项或沉默。
              </p>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      {showThoughts && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <button
              type="button"
              data-testid="bot-thoughts-trigger"
              aria-label="查看陪玩内心独白"
              title="查看陪玩内心独白"
              className="flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-amber/15 px-3 text-[12.5px] font-bold text-amber ring-1 ring-amber/40 transition hover:bg-amber/25 active:scale-[0.97]"
            >
              <Brain className="size-4" />
              <span className="hidden sm:inline">内心独白</span>
              <span className="tabular rounded-full bg-amber/25 px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-ivory-50">
                {thoughts.length}
              </span>
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              data-testid="bot-thoughts-popover"
              side="top"
              align="end"
              sideOffset={10}
              collisionPadding={8}
              onOpenAutoFocus={(e) => e.preventDefault()}
              className="glass z-50 flex max-h-[60dvh] w-80 max-w-[calc(100vw-24px)] flex-col gap-2 overflow-y-auto overscroll-contain rounded-2xl p-3.5 text-ivory-100 shadow-[var(--shadow-float)] outline-none"
            >
              <div className="flex items-center gap-2">
                <Brain className="size-4 text-amber" />
                <span className="text-[14px] font-bold">本局陪玩内心独白</span>
                <span className="ml-auto text-[11px] text-ivory-200/55">终局公开</span>
              </div>
              <div className="flex flex-col gap-1.5">
                {thoughts.map((t) => (
                  <div key={t.id} className="rounded-xl bg-base-950/55 px-2.5 py-2 ring-1 ring-ivory-200/8">
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="font-bold text-gold">{t.nickname}</span>
                      <span className="rounded bg-base-800 px-1.5 py-0.5 text-[10px] text-ivory-200/65">{t.phase}</span>
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-ivory-100/90">{t.thought}</p>
                  </div>
                ))}
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}
