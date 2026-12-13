/**
 * 你画我猜猜词流纯逻辑（单测覆盖）：
 * - 快照 recentGuesses 为基线；同一回合内 plugin_event `guess_message` 增量按 id 去重追加，
 *   因此服务端未命中猜词不必重发全量快照，观众端也能立刻看到（已由服务端防剧透打码的）猜测；
 * - 同一回合内服务端只会在超出上限时从头部淘汰旧条目，故快照与增量取并集、按时间排序、保留最近 FEED_LIMIT 条；
 * - 换回合（或回到大厅）时以新快照整体替换。
 */
import { drawGuessTurnRefPayloadSchema, type DrawGuessFeedEntry } from '@online/shared';
import { sameTurn, type TurnRef } from './canvas-model';

/** 与服务端 DrawGuessSession 的 MAX_RECENT_GUESSES 保持一致。 */
export const FEED_LIMIT = 40;

export interface GuessFeedModel {
  readonly turn: TurnRef | null;
  readonly entries: readonly DrawGuessFeedEntry[];
}

export const EMPTY_FEED: GuessFeedModel = { turn: null, entries: [] };

function merge(base: readonly DrawGuessFeedEntry[], extra: readonly DrawGuessFeedEntry[]): DrawGuessFeedEntry[] {
  const ids = new Set(base.map((e) => e.id));
  const all = [...base, ...extra.filter((e) => !ids.has(e.id))];
  // Array.prototype.sort 稳定：同一时间戳保持到达顺序
  all.sort((a, b) => a.timestamp - b.timestamp);
  return all.slice(-FEED_LIMIT);
}

export function applyFeedSnapshot(model: GuessFeedModel, turn: TurnRef | null, entries: readonly DrawGuessFeedEntry[]): GuessFeedModel {
  if (!sameTurn(model.turn, turn)) return { turn, entries: entries.slice(-FEED_LIMIT) };
  const next = merge(entries, model.entries);
  // 条目一经服务端写入即不再修改，id 序列相同即内容相同（快照每次都是新解析的对象，不能按引用比较）
  const unchanged = next.length === model.entries.length && next.every((e, i) => e.id === model.entries[i]!.id);
  return unchanged ? model : { turn, entries: next };
}

export interface GuessMessageEvent {
  readonly turn: TurnRef;
  readonly entry: DrawGuessFeedEntry;
}

export function applyGuessMessage(model: GuessFeedModel, event: GuessMessageEvent): GuessFeedModel {
  if (!sameTurn(model.turn, event.turn)) return model;
  if (model.entries.some((e) => e.id === event.entry.id)) return model;
  return { ...model, entries: merge(model.entries, [event.entry]) };
}

const FEED_KINDS = new Set<DrawGuessFeedEntry['kind']>(['guess', 'correct', 'system']);
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string';

/** 解析 plugin_event `guess_message` 载荷；不是该事件或字段不合法时返回 null。 */
export function parseGuessMessage(kind: string, payload: Record<string, unknown>): GuessMessageEvent | null {
  if (kind !== 'guess_message') return null;
  const ref = drawGuessTurnRefPayloadSchema.safeParse(payload);
  if (!ref.success) return null;
  const raw = payload.entry;
  if (typeof raw !== 'object' || raw === null) return null;
  const e = raw as Record<string, unknown>;
  if (
    typeof e.id !== 'string' ||
    typeof e.kind !== 'string' ||
    !FEED_KINDS.has(e.kind as DrawGuessFeedEntry['kind']) ||
    !isNullableString(e.playerId) ||
    !isNullableString(e.nickname) ||
    typeof e.text !== 'string' ||
    typeof e.timestamp !== 'number' ||
    !Number.isFinite(e.timestamp)
  ) {
    return null;
  }
  const entry: DrawGuessFeedEntry = {
    id: e.id,
    kind: e.kind as DrawGuessFeedEntry['kind'],
    playerId: e.playerId,
    nickname: e.nickname,
    text: e.text,
    timestamp: e.timestamp,
    ...(typeof e.pointsAwarded === 'number' ? { pointsAwarded: e.pointsAwarded } : {}),
    ...(typeof e.masked === 'boolean' ? { masked: e.masked } : {}),
  };
  return { turn: ref.data, entry };
}
