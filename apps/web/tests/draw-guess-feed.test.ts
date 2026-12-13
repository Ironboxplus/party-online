import type { DrawGuessFeedEntry } from '@online/shared';
import { describe, expect, it } from 'vitest';
import { EMPTY_FEED, FEED_LIMIT, applyFeedSnapshot, applyGuessMessage, parseGuessMessage } from '../src/plugins/draw-guess/feed-model';
import { P1, P2 } from './fixtures';

const T0 = { roundId: 'r1', turnIndex: 0 };
const T1 = { roundId: 'r1', turnIndex: 1 };

const entry = (id: string, timestamp: number, extra: Partial<DrawGuessFeedEntry> = {}): DrawGuessFeedEntry => ({
  id,
  kind: 'guess',
  playerId: P1,
  nickname: '乙',
  text: `猜测${id}`,
  timestamp,
  ...extra,
});

describe('你画我猜猜词流', () => {
  it('guess_message 增量在同一回合内按 id 去重追加，按时间排序', () => {
    let m = applyFeedSnapshot(EMPTY_FEED, T0, [entry('a', 1)]);
    m = applyGuessMessage(m, { turn: T0, entry: entry('c', 3) });
    m = applyGuessMessage(m, { turn: T0, entry: entry('b', 2) });
    const same = applyGuessMessage(m, { turn: T0, entry: entry('b', 2) });
    expect(same).toBe(m);
    expect(m.entries.map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });

  it('其它回合的迟到增量被忽略', () => {
    const m = applyFeedSnapshot(EMPTY_FEED, T1, []);
    expect(applyGuessMessage(m, { turn: T0, entry: entry('old', 1) })).toBe(m);
  });

  it('同一回合内滞后的快照不会抹掉已收到的增量；内容相同则保持引用', () => {
    let m = applyFeedSnapshot(EMPTY_FEED, T0, [entry('a', 1)]);
    m = applyGuessMessage(m, { turn: T0, entry: entry('b', 2) });
    const lagging = applyFeedSnapshot(m, T0, [entry('a', 1)]);
    expect(lagging.entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(lagging).toBe(m);
    const fresh = applyFeedSnapshot(m, T0, [entry('a', 1), entry('b', 2), entry('x', 3, { kind: 'correct' })]);
    expect(fresh.entries.map((e) => e.id)).toEqual(['a', 'b', 'x']);
  });

  it('换回合时以新快照整体替换', () => {
    let m = applyFeedSnapshot(EMPTY_FEED, T0, [entry('a', 1)]);
    m = applyGuessMessage(m, { turn: T0, entry: entry('b', 2) });
    expect(applyFeedSnapshot(m, T1, []).entries).toEqual([]);
    expect(applyFeedSnapshot(m, null, []).entries).toEqual([]);
  });

  it(`最多保留最近 ${FEED_LIMIT} 条（与服务端上限一致）`, () => {
    let m = applyFeedSnapshot(EMPTY_FEED, T0, []);
    for (let i = 0; i < FEED_LIMIT + 5; i++) m = applyGuessMessage(m, { turn: T0, entry: entry(`g${i}`, i) });
    expect(m.entries).toHaveLength(FEED_LIMIT);
    expect(m.entries[0]!.id).toBe('g5');
  });

  it('解析 guess_message 载荷并校验字段；其它事件与非法载荷返回 null', () => {
    const payload = { ...T0, entry: { id: 'g1', kind: 'guess', playerId: P2, nickname: '丙', text: '大＊猫', masked: true, timestamp: 5 } };
    expect(parseGuessMessage('guess_message', payload)).toEqual({ turn: T0, entry: payload.entry });
    expect(parseGuessMessage('canvas_clear', payload)).toBeNull();
    expect(parseGuessMessage('guess_message', { entry: payload.entry })).toBeNull();
    expect(parseGuessMessage('guess_message', { ...T0, entry: { ...payload.entry, kind: 'spam' } })).toBeNull();
    expect(parseGuessMessage('guess_message', { ...T0, entry: { ...payload.entry, timestamp: '5' } })).toBeNull();
    expect(parseGuessMessage('guess_message', { ...T0, entry: null })).toBeNull();
  });
});
