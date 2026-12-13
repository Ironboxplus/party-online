import type { KnowledgeRecord, ResolutionResult, SeatId } from '@online/shared';
import { describe, expect, it } from 'vitest';
import {
  chipsFrom,
  cueForRecord,
  interactionFor,
  layoutSeats,
  mayHaveChanged,
  railPhases,
  revealFrom,
  stagePhaseName,
  stagePhaseOf,
  stickersFrom,
  type MemoryContext,
} from '../src/plugins/werewolf/view-model';
import { P0, P1, P2, room, werewolfSnapshot } from './fixtures';

const ROOM = room('one-night-werewolf');
const SCHEDULE = ['PHASE_WEREWOLVES', 'PHASE_SEER', 'PHASE_ROBBER', 'PHASE_TROUBLEMAKER'] as const;

const windowOf = (allowedActionTypes: NonNullable<ReturnType<typeof werewolfSnapshot>['myActionWindow']>['allowedActionTypes']) => ({
  roundId: 'r1',
  phaseId: 'PHASE_SEER' as const,
  endsAt: 10_000,
  allowedActionTypes,
  promptZh: '服务端提示',
});

function record(kind: KnowledgeRecord['kind'], extra: Partial<KnowledgeRecord> = {}): KnowledgeRecord {
  return { id: `k-${kind}`, roundId: 'r1', phaseId: 'PHASE_SEER', kind, summaryZh: '记录', observedCards: [], timestamp: 1, ...extra };
}

describe('阶段映射', () => {
  it('服务端阶段 → 舞台阶段，夜晚取当前公开日程', () => {
    expect(stagePhaseOf({ phase: 'LOBBY', currentNightPhaseId: null })).toBe('ready');
    expect(stagePhaseOf({ phase: 'NIGHT', currentNightPhaseId: 'PHASE_ROBBER' })).toBe('PHASE_ROBBER');
    expect(stagePhaseOf({ phase: 'VOTING', currentNightPhaseId: null })).toBe('vote');
    expect(railPhases(SCHEDULE)).toEqual(['ready', ...SCHEDULE, 'discuss', 'vote', 'result']);
    expect(stagePhaseName('PHASE_SEER')).toBe('预言家');
    expect(stagePhaseName('discuss')).toBe('讨论');
  });
});

describe('席位布局', () => {
  it('本人恒在下方，其余两席依次放左、右', () => {
    const seats = layoutSeats(werewolfSnapshot({ myPlayerId: P1, mySeatId: 'SEAT_1' }), ROOM);
    const pos = Object.fromEntries(seats.map((s) => [s.seatId, s.position]));
    expect(pos).toEqual({ SEAT_1: 'bottom', SEAT_0: 'left', SEAT_2: 'right' });
    expect(seats.find((s) => s.isMe)?.playerId).toBe(P1);
  });
});

describe('可点目标与意图', () => {
  const seatsOf = (s: ReturnType<typeof werewolfSnapshot>) => layoutSeats(s, ROOM);

  it('投票：只能瞄准其他玩家席位，不能瞄准自己与中央封印', () => {
    const snap = werewolfSnapshot({ phase: 'VOTING' });
    const it = interactionFor(snap, seatsOf(snap), []);
    expect([...it.legal].sort()).toEqual(['SEAT_1', 'SEAT_2']);
    expect(it.intent('SEAT_1')).toEqual({ kind: 'aim', seat: 'SEAT_1' });
    expect(it.intent('SEAT_0').kind).toBe('none');
    expect(it.intent('CENTER_0').kind).toBe('none');
  });

  it('已投票后不再可点', () => {
    const snap = werewolfSnapshot({ phase: 'VOTING', myVoteTargetSeatId: 'SEAT_1' });
    expect(interactionFor(snap, seatsOf(snap), []).legal.size).toBe(0);
  });

  it('孤狼：单击中央封印直接提交', () => {
    const snap = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: { ...windowOf(['LONE_WOLF_PEEK', 'SKIP_ACTION']), phaseId: 'PHASE_WEREWOLVES' } });
    const it = interactionFor(snap, seatsOf(snap), []);
    expect(it.intent('CENTER_1')).toEqual({ kind: 'night', action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_1' } });
    expect(it.intent('SEAT_1').kind).toBe('none');
  });

  it('预言家：单击玩家直接查验；中央封印需选两个，再点第一个可取消', () => {
    const snap = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: windowOf(['VIEW_PLAYER_CARD', 'VIEW_TWO_CENTER_CARDS', 'SKIP_ACTION']) });
    const seats = seatsOf(snap);
    const first = interactionFor(snap, seats, []);
    expect(first.intent('SEAT_2')).toEqual({ kind: 'night', action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: 'SEAT_2' } });
    expect(first.intent('CENTER_0')).toEqual({ kind: 'draft', seat: 'CENTER_0' });
    const second = interactionFor(snap, seats, ['CENTER_0']);
    expect(second.need).toBe(2);
    expect(second.intent('CENTER_0')).toEqual({ kind: 'undraft', seat: 'CENTER_0' });
    expect(second.intent('CENTER_2')).toEqual({
      kind: 'night',
      action: { actionType: 'VIEW_TWO_CENTER_CARDS', targetSeatId1: 'CENTER_0', targetSeatId2: 'CENTER_2' },
    });
  });

  it('强盗：单击对手直接提交；捣蛋鬼：依次选两位对手', () => {
    const robber = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: windowOf(['SWAP_WITH_PLAYER_THEN_PEEK', 'SKIP_ACTION']) });
    expect(interactionFor(robber, seatsOf(robber), []).intent('SEAT_1')).toEqual({
      kind: 'night',
      action: { actionType: 'SWAP_WITH_PLAYER_THEN_PEEK', targetSeatId: 'SEAT_1' },
    });
    const tm = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: windowOf(['SWAP_TWO_OTHER_PLAYERS', 'SKIP_ACTION']) });
    expect(interactionFor(tm, seatsOf(tm), []).intent('SEAT_1')).toEqual({ kind: 'draft', seat: 'SEAT_1' });
    expect(interactionFor(tm, seatsOf(tm), ['SEAT_1']).intent('SEAT_2')).toEqual({
      kind: 'night',
      action: { actionType: 'SWAP_TWO_OTHER_PLAYERS', targetSeatId1: 'SEAT_1', targetSeatId2: 'SEAT_2' },
    });
  });
});

describe('夜晚记忆', () => {
  const snap = werewolfSnapshot({ myInitialRole: 'ROBBER' });
  const ctx: MemoryContext = { seats: layoutSeats(snap, ROOM), schedule: SCHEDULE, mySeat: 'SEAT_0', myInitialRole: 'ROBBER', wolfAllyPlayerIds: [] };

  it('之后日程仍有调换时标记「可能已变」，中央封印不受影响', () => {
    const peek = record('SEER_PLAYER_PEEK', { observedCards: [{ seatId: 'SEAT_1', roleId: 'WEREWOLF' }] });
    expect(mayHaveChanged(peek, SCHEDULE)).toBe(true);
    expect(mayHaveChanged(record('TROUBLEMAKER_SWAP', { phaseId: 'PHASE_TROUBLEMAKER' }), SCHEDULE)).toBe(false);
    const stickers = stickersFrom(
      [peek, record('SEER_CENTER_PEEK', { observedCards: [{ seatId: 'CENTER_0', roleId: 'VILLAGER' }] })],
      ctx,
    );
    expect(stickers.SEAT_1).toMatchObject({ role: 'WEREWOLF', mayChange: true });
    expect(stickers.CENTER_0).toMatchObject({ role: 'VILLAGER', mayChange: false });
  });

  it('强盗：本人席位记窃得身份，对方席位记交出的初始身份', () => {
    const k = record('ROBBER_SWAP', {
      phaseId: 'PHASE_ROBBER',
      observedCards: [{ seatId: 'SEAT_0', roleId: 'SEER' }],
      swappedSeats: ['SEAT_0', 'SEAT_2'],
    });
    const stickers = stickersFrom([k], ctx);
    expect(stickers.SEAT_0).toMatchObject({ role: 'SEER', icon: 'swap', mayChange: true });
    expect(stickers.SEAT_2).toMatchObject({ role: 'ROBBER', icon: 'swap' });
    const chips = chipsFrom([k], ctx);
    expect(chips[0]).toMatchObject({ kind: 'robbed', from: 'SEAT_2', got: 'SEER' });
    expect(chips[0]!.tip).toBe('从丙窃得预言家，之后可能又被调换');
    expect(cueForRecord(k, 'SEAT_0')).toEqual({ flash: null, flight: { a: 'SEAT_0', b: 'SEAT_2' }, afterFlight: { seats: ['SEAT_0'], roles: ['SEER'] } });
  });

  it('狼同伴记录按记住的同伴 ID 标在对应席位', () => {
    const wolfCtx = { ...ctx, myInitialRole: 'WEREWOLF' as const, wolfAllyPlayerIds: [P2] };
    const k = record('WOLF_ALLIES', { phaseId: 'PHASE_WEREWOLVES' });
    expect(stickersFrom([k], wolfCtx).SEAT_2).toMatchObject({ role: 'WEREWOLF' });
    expect(chipsFrom([k], wolfCtx)[0]).toMatchObject({ kind: 'allies', allies: [P2], tip: '狼同伴：丙' });
  });
});

describe('结算真相', () => {
  const board: ResolutionResult['finalBoard'] = (
    [
      ['SEAT_0', P0, '甲', 'ROBBER', 'WEREWOLF'],
      ['SEAT_1', P1, '乙', 'WEREWOLF', 'ROBBER'],
      ['SEAT_2', P2, '丙', 'SEER', 'SEER'],
      ['CENTER_0', null, null, 'WEREWOLF', 'WEREWOLF'],
      ['CENTER_1', null, null, 'VILLAGER', 'VILLAGER'],
      ['CENTER_2', null, null, 'TROUBLEMAKER', 'TROUBLEMAKER'],
    ] as const
  ).map(([seatId, pid, nick, initialRoleId, finalRoleId]) => ({
    seatId: seatId as SeatId,
    isCenter: seatId.startsWith('CENTER'),
    occupantPlayerId: pid,
    occupantNickname: nick,
    initialRoleId,
    finalRoleId,
  }));

  const result: ResolutionResult = {
    roundId: 'r1',
    finalBoard: board,
    swapHistory: [{ order: 1, actorPlayerId: P0, actorNickname: '甲', actorInitialRole: 'ROBBER', fromSeatId: 'SEAT_0', toSeatId: 'SEAT_1', descriptionZh: '调换' }],
    voteBreakdown: [
      { voterPlayerId: P0, voterNickname: '甲', targetSeatId: 'SEAT_2', targetPlayerId: P2, targetNickname: '丙', abstained: false },
      { voterPlayerId: P1, voterNickname: '乙', targetSeatId: 'SEAT_2', targetPlayerId: P2, targetNickname: '丙', abstained: false },
      { voterPlayerId: P2, voterNickname: '丙', targetSeatId: null, targetPlayerId: null, targetNickname: null, abstained: true },
    ],
    voteTallies: { SEAT_2: 2 },
    deadPlayerIds: [P2],
    deadSeatIds: ['SEAT_2'],
    winningTeams: ['STRAT_WEREWOLF'],
    winnerPlayerIds: [P0],
    summaryZh: '服务端摘要',
  };

  it('结算前返回 null', () => {
    const snap = werewolfSnapshot({ phase: 'VOTING' });
    expect(revealFrom(snap, layoutSeats(snap, ROOM))).toBeNull();
  });

  it('由结构化字段生成标题、原因、投票与调换（不依赖服务端摘要文案）', () => {
    const snap = werewolfSnapshot({ phase: 'RESOLUTION', resolutionResult: result });
    const r = revealFrom(snap, layoutSeats(snap, ROOM))!;
    expect(r.titleZh).toBe('狼人阵营获胜');
    expect(r.emblem).toBe('WEREWOLF');
    expect(r.reasonZh).toBe('丙出局，最终身份是预言家');
    expect(r.votes).toEqual({ SEAT_0: 'SEAT_2', SEAT_1: 'SEAT_2', SEAT_2: null });
    expect(r.swaps).toEqual([{ a: 'SEAT_0', b: 'SEAT_1', byPlayerId: P0, byRole: 'ROBBER', order: 1 }]);
    expect(r.currentRole.SEAT_0).toBe('WEREWOLF');
    expect(r.winnerPlayerIds.has(P0)).toBe(true);
  });
});
