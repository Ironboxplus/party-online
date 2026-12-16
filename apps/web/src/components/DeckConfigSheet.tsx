// 身份池配置抽屉（一夜狼人杀 / 经典狼人杀共用）：一键套用推荐预设，或逐个增减身份凑满目标数量。
// 合法性校验由调用方传入（各游戏复用 @online/shared 里与服务端同一份校验函数）；非房主只读查看。
// 手机端是底部抽屉，宽屏是居中面板；390px 宽不横向溢出。
import * as Dialog from '@radix-ui/react-dialog';
import { Minus, Plus, RotateCcw, Save, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { countDeck, expandDeck, sameDeck, type DeckCounts } from '../lib/deck';
import { cn } from '../lib/utils';
import { presentServerText } from '../net/server-text';
import { AutoMarquee } from './AutoMarquee';

export interface DeckRoleOption<R extends string> {
  readonly id: R;
  readonly name: string;
  readonly campLabel: string;
  readonly skill: string;
  readonly maxCopies: number;
  /** 36px 圆形身份徽记。 */
  readonly token: ReactNode;
}

export interface DeckPreset<R extends string> {
  readonly key: string;
  readonly label: string;
  readonly roleIds: readonly R[];
  /** 标准板子（例如经典 6 / 9 / 12 人）加金色描边。 */
  readonly featured?: boolean;
}

export interface DeckConfigSheetProps<R extends string> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  roles: readonly DeckRoleOption<R>[];
  presets: readonly DeckPreset<R>[];
  /** 「恢复推荐」使用的身份池。 */
  recommended: readonly R[];
  /** 服务端当前身份池。 */
  deck: readonly R[];
  /** 当前房间人数需要的身份总数。 */
  target: number;
  /** 身份总数对应的开局人数（一夜狼人杀要减去 3 个中央席）。 */
  playersOf: (deckSize: number) => number;
  /**
   * 按草稿自身对应的人数校验（与服务端保存时的契约一致），
   * 因此人没到齐时房主也能先保存其他人数的合法板子。
   */
  validate: (draft: readonly R[]) => { valid: boolean; errorMessage: string | null };
  isHost: boolean;
  busy: boolean;
  onSave: (roleIds: R[]) => void;
  /** 角色列表上方的附加设置（例如警长竞选开关）。 */
  extra?: ReactNode;
}

export function DeckConfigSheet<R extends string>(p: DeckConfigSheetProps<R>) {
  const order = useMemo(() => p.roles.map((r) => r.id), [p.roles]);
  const [counts, setCounts] = useState<DeckCounts<R>>(() => countDeck(order, p.deck));
  // 每次打开都从服务端当前身份池开始编辑
  useEffect(() => {
    if (p.open) setCounts(countDeck(order, p.deck));
  }, [p.open, p.deck, order]);

  const draft = useMemo(() => expandDeck(order, counts), [order, counts]);
  const validation = p.validate(draft);
  const fitsRoom = draft.length === p.target;
  const draftPlayers = p.playersOf(draft.length);
  const status = !validation.valid
    ? presentServerText(validation.errorMessage ?? '当前配置不合法')
    : fitsRoom
      ? '配置合法'
      : `已预配置为 ${draftPlayers} 人板子，满 ${draftPlayers} 人即可开局`;
  const changed = !sameDeck(draft, p.deck);
  const editable = p.isHost;
  const matched = p.presets.find((x) => sameDeck(x.roleIds, draft))?.key ?? null;

  const step = (role: DeckRoleOption<R>, delta: number) =>
    setCounts((c) => ({ ...c, [role.id]: Math.max(0, Math.min(role.maxCopies, c[role.id] + delta)) }));

  return (
    <Dialog.Root open={p.open} onOpenChange={p.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
        <Dialog.Content
          data-testid="role-config-sheet"
          className="glass fixed inset-x-0 bottom-0 z-[71] flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl text-ivory-100 shadow-[var(--shadow-float)] md:inset-x-auto md:bottom-auto md:left-1/2 md:top-1/2 md:max-h-[84dvh] md:w-[560px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl"
        >
          <header className="flex shrink-0 items-start gap-3 border-b border-ivory-200/10 px-4 pb-3 pt-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="font-serif text-[17px] font-bold tracking-wider">{p.title}</Dialog.Title>
              <Dialog.Description className="mt-1 text-[12px] leading-relaxed text-ivory-200/70">{p.description}</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" aria-label="关闭" className="grid size-9 shrink-0 place-items-center rounded-full text-ivory-200/70 ring-1 ring-ivory-200/15 hover:text-ivory-50">
                <X className="size-4" />
              </button>
            </Dialog.Close>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3">
            {p.extra}
            <section aria-label="推荐预设">
              <h3 className="mb-2 text-[12px] font-semibold tracking-wider text-ivory-200/60">推荐预设</h3>
              <div className="grid grid-cols-4 gap-1.5">
                {p.presets.map((x) => (
                  <button
                    key={x.key}
                    type="button"
                    data-testid={`role-preset-${x.key}`}
                    disabled={!editable}
                    onClick={() => setCounts(countDeck(order, x.roleIds))}
                    className={cn(
                      'h-9 rounded-xl text-[13px] font-semibold ring-1 transition disabled:cursor-default',
                      matched === x.key
                        ? 'bg-gold text-base-950 ring-gold'
                        : cn('bg-base-950/60 text-ivory-100 enabled:hover:bg-base-800', x.featured ? 'ring-gold/60' : 'ring-ivory-200/15'),
                    )}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
            </section>

            <section aria-label="身份" className="mt-4">
              <h3 className="mb-2 text-[12px] font-semibold tracking-wider text-ivory-200/60">身份（点加减调整数量）</h3>
              <ul className="flex flex-col gap-1.5">
                {p.roles.map((r) => {
                  const n = counts[r.id];
                  return (
                    <li
                      key={r.id}
                      data-testid={`role-row-${r.id}`}
                      className={cn('flex min-w-0 items-center gap-2.5 rounded-xl px-2 py-1.5 ring-1', n > 0 ? 'bg-base-950/55 ring-gold/25' : 'bg-base-950/25 ring-ivory-200/10')}
                    >
                      <span className={cn('shrink-0', n === 0 && 'opacity-55 grayscale-[0.5]')}>{r.token}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5">
                          <span className="text-[14px] font-semibold">{r.name}</span>
                          <span className="shrink-0 rounded-full bg-base-800/80 px-1.5 text-[10px] text-ivory-200/70">{r.campLabel}</span>
                        </div>
                        <p className="mt-0.5 text-[11px] leading-snug text-ivory-200/60">{r.skill}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {editable && (
                          <button
                            type="button"
                            aria-label={`减少${r.name}`}
                            disabled={n === 0}
                            onClick={() => step(r, -1)}
                            className="grid size-8 place-items-center rounded-full bg-base-900 ring-1 ring-ivory-200/15 transition enabled:hover:bg-base-800 disabled:opacity-30"
                          >
                            <Minus className="size-3.5" />
                          </button>
                        )}
                        <span className="tabular w-6 text-center font-mono text-[15px] font-semibold">{n}</span>
                        {editable && (
                          <button
                            type="button"
                            aria-label={`增加${r.name}`}
                            disabled={n >= r.maxCopies}
                            onClick={() => step(r, 1)}
                            className="grid size-8 place-items-center rounded-full bg-base-900 ring-1 ring-ivory-200/15 transition enabled:hover:bg-base-800 disabled:opacity-30"
                          >
                            <Plus className="size-3.5" />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>

          <footer className="flex shrink-0 flex-col gap-2 border-t border-ivory-200/10 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className={cn('tabular shrink-0 font-mono', fitsRoom ? 'text-speak' : validation.valid ? 'text-ivory-200/70' : 'text-warn')}>
                已选 {draft.length} / 需 {p.target}
              </span>
              <AutoMarquee
                className={cn('min-w-0 text-right', validation.valid ? 'text-ivory-200/60' : 'text-warn')}
                title={status}
              >
                <span data-testid="role-config-status">{status}</span>
              </AutoMarquee>
            </div>
            {editable ? (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setCounts(countDeck(order, p.recommended))}
                  className="flex h-11 shrink-0 items-center gap-1 rounded-full bg-base-950/70 px-3 text-[13px] text-ivory-100 ring-1 ring-ivory-200/20 hover:bg-base-800"
                >
                  <RotateCcw className="size-4" />
                  恢复推荐
                </button>
                <button
                  type="button"
                  data-testid="role-config-save"
                  disabled={!validation.valid || !changed || p.busy}
                  onClick={() => p.onSave(draft)}
                  className="flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full bg-gold text-[14px] font-bold text-base-950 shadow-md transition hover:brightness-110 active:scale-95 disabled:opacity-50 disabled:active:scale-100"
                >
                  <Save className="size-4" />
                  {changed ? '保存身份池' : '未修改'}
                </button>
              </div>
            ) : (
              <p className="text-center text-[12px] text-ivory-200/60">只有房主可以调整身份池</p>
            )}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
