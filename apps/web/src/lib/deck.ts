/**
 * 身份池（按角色计数）的通用换算：一夜狼人杀与经典狼人杀的配置面板共用。
 * order 决定展开顺序（取共享角色表顺序，与服务端校验口径一致）。
 */
export type DeckCounts<R extends string> = Record<R, number>;

export function countDeck<R extends string>(order: readonly R[], deck: readonly R[]): DeckCounts<R> {
  const counts = Object.fromEntries(order.map((r) => [r, 0])) as DeckCounts<R>;
  for (const r of deck) if (r in counts) counts[r] += 1;
  return counts;
}

export function expandDeck<R extends string>(order: readonly R[], counts: DeckCounts<R>): R[] {
  return order.flatMap((r) => Array.from({ length: counts[r] }, () => r));
}

/** 两个身份池的组成是否相同（与顺序无关）。 */
export function sameDeck<R extends string>(a: readonly R[], b: readonly R[]): boolean {
  if (a.length !== b.length) return false;
  const tally = new Map<R, number>();
  for (const r of a) tally.set(r, (tally.get(r) ?? 0) + 1);
  for (const r of b) {
    const n = tally.get(r) ?? 0;
    if (n === 0) return false;
    tally.set(r, n - 1);
  }
  return true;
}
