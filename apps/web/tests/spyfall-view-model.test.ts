import { SPYFALL_LOCATION_SUMMARIES } from '@online/shared';
import { describe, expect, it } from 'vitest';
import { buildSpyfallView, isSpyfallSnapshot, resolutionTitle } from '../src/plugins/spyfall/view-model';
import { P0, P1, P2, room, spyfallSnapshot } from './fixtures';

const ROOM = room('spyfall');

describe('谁是间谍视图', () => {
  it('大厅阶段使用完整场景列表，未知身份不可指认', () => {
    const v = buildSpyfallView(spyfallSnapshot(), ROOM);
    expect(v.locations).toBe(SPYFALL_LOCATION_SUMMARIES);
    expect(v.roleKnown).toBe(false);
    expect(v.canAccuse).toBe(false);
    expect(v.isHost).toBe(true);
    expect(v.others.map((m) => m.playerId)).toEqual([P1, P2]);
  });

  it('讨论期：好人可指认一次；间谍可猜地，好人不可', () => {
    const civ = buildSpyfallView(spyfallSnapshot({ phase: 'DISCUSSING', roundId: 'r1', myRole: 'CIVILIAN' }), ROOM);
    expect(civ.canAccuse).toBe(true);
    expect(civ.canSpyGuess).toBe(false);
    const used = buildSpyfallView(spyfallSnapshot({ phase: 'DISCUSSING', roundId: 'r1', myRole: 'CIVILIAN', myAccusationUsed: true }), ROOM);
    expect(used.canAccuse).toBe(false);
    const spy = buildSpyfallView(spyfallSnapshot({ phase: 'SPY_LAST_GUESS', roundId: 'r1', myRole: 'SPY' }), ROOM);
    expect(spy.isSpy).toBe(true);
    expect(spy.canSpyGuess).toBe(true);
    expect(buildSpyfallView(spyfallSnapshot({ phase: 'RESOLUTION', roundId: 'r1', myRole: 'SPY' }), ROOM).canSpyGuess).toBe(false);
  });

  it('指认表决：发起人已同意，被指认者不参与表决', () => {
    const accusation = {
      accuserPlayerId: P1,
      accuserNickname: '乙',
      targetPlayerId: P0,
      targetNickname: '甲',
      eligibleVoterIds: [P1, P2],
      agreedPlayerIds: [P1],
      disagreedPlayerIds: [],
      endsAt: 5_000,
    };
    const target = buildSpyfallView(spyfallSnapshot({ phase: 'ACCUSING', roundId: 'r1', myRole: 'CIVILIAN', activeAccusation: accusation }), ROOM);
    expect(target.accusation?.myStance).toBe('ineligible');
    expect(target.accusation?.voters).toEqual([
      { playerId: P1, stance: 'agree' },
      { playerId: P2, stance: 'pending' },
    ]);
    const voter = buildSpyfallView(spyfallSnapshot({ phase: 'ACCUSING', roundId: 'r1', myPlayerId: P2, myRole: 'CIVILIAN', activeAccusation: accusation }), ROOM);
    expect(voter.accusation?.myStance).toBe('pending');
  });

  it('终局指认：锁定前可投，锁定后不可再投', () => {
    expect(buildSpyfallView(spyfallSnapshot({ phase: 'FINAL_VOTE', roundId: 'r1', myRole: 'CIVILIAN' }), ROOM).canFinalVote).toBe(true);
    const locked = buildSpyfallView(
      spyfallSnapshot({ phase: 'FINAL_VOTE', roundId: 'r1', myRole: 'CIVILIAN', myFinalVoteTargetId: P1, finalVoteLockedPlayerIds: [P0] }),
      ROOM,
    );
    expect(locked.canFinalVote).toBe(false);
    expect(locked.finalVoteLocked.has(P0)).toBe(true);
  });

  it('结算标题与快照识别', () => {
    expect(resolutionTitle('SPY')).toBe('间谍获胜');
    expect(resolutionTitle('CIVILIANS')).toBe('好人获胜');
    expect(isSpyfallSnapshot(spyfallSnapshot(), ROOM)).toBe(true);
    expect(isSpyfallSnapshot(spyfallSnapshot(), room('draw-guess'))).toBe(false);
  });
});
