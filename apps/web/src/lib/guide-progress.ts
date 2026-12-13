// 新手速览提示条的「已看过」记录：按游戏 ID 存在 localStorage（跨标签页、跨会话保留），
// 隐私模式等不可用时退化为内存记录（本页内仍只提示一次）。
import { useCallback, useMemo, useState } from 'react';
import { browserLocalStorage, type KeyValueStorage } from '../net/credentials';

const GUIDE_SEEN_KEY = 'tongyou.guide.seen.v1';

export function loadSeenGuides(storage: KeyValueStorage): ReadonlySet<string> {
  const raw = storage.getItem(GUIDE_SEEN_KEY);
  if (!raw) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

export function markGuideSeen(storage: KeyValueStorage, gameId: string): ReadonlySet<string> {
  const next = new Set(loadSeenGuides(storage));
  next.add(gameId);
  storage.setItem(GUIDE_SEEN_KEY, JSON.stringify([...next]));
  return next;
}

/** 某款游戏的速览提示条是否该出现，以及「看过」的标记动作。 */
export function useGuideIntro(gameId: string): { readonly show: boolean; readonly dismiss: () => void } {
  const storage = useMemo(() => browserLocalStorage(), []);
  const [seen, setSeen] = useState(() => loadSeenGuides(storage));
  const dismiss = useCallback(() => setSeen(markGuideSeen(storage, gameId)), [storage, gameId]);
  return { show: !seen.has(gameId), dismiss };
}
