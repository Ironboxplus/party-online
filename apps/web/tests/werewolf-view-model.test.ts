import type { KnowledgeRecord, NightPhaseId, ResolutionResult, RoleId, SeatId } from '@online/shared';
import { describe, expect, it } from 'vitest';
import {
  alliesFrom,
  CENTER_LABEL,
  chipsFrom,
  configPlayerCount,
  cueForRecord,
  interactionFor,
  layoutSeats,
  mayHaveChanged,
  namedPlayersIn,
  railPhases,
  revealFrom,
  stagePhaseName,
  stagePhaseOf,
  stickersFrom,
  type MemoryContext,
} from '../src/plugins/werewolf/view-model';
import { P0, P1, P2, pid, room, roomOf, werewolfSnapshot, werewolfTable } from './fixtures';

const ROOM = room('one-night-werewolf');
const SCHEDULE = ['PHASE_WEREWOLVES', 'PHASE_SEER', 'PHASE_ROBBER', 'PHASE_TROUBLEMAKER'] as const;
const FULL_SCHEDULE: readonly NightPhaseId[] = [
  'PHASE_WEREWOLVES',
  'PHASE_MINION',
  'PHASE_MASON',
  'PHASE_SEER',
  'PHASE_ROBBER',
  'PHASE_TROUBLEMAKER',
  'PHASE_DRUNK',
  'PHASE_INSOMNIAC',
];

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
    expect(stagePhaseName('PHASE_DRUNK')).toBe('酒鬼');
    expect(stagePhaseName('PHASE_INSOMNIAC')).toBe('失眠者');
    expect(stagePhaseName('discuss')).toBe('讨论');
  });

  it('中央三席统一叫「中央席 1 / 2 / 3」', () => {
    expect(Object.values(CENTER_LABEL)).toEqual(['中央席 1', '中央席 2', '中央席 3']);
  });
});

describe('席位布局（3–10 人圆台）', () => {
  it('三人：本人恒在正下方，其余按座位顺序顺时针排开，座位号从 1 起', () => {
    const seats = layoutSeats(werewolfSnapshot({ myPlayerId: P1, mySeatId: 'SEAT_1' }), ROOM);
    const angles = Object.fromEntries(seats.map((s) => [s.seatId, s.slot.angleDeg]));
    expect(angles).toEqual({ SEAT_1: 90, SEAT_2: 210, SEAT_0: 330 });
    expect(seats.map((s) => s.seatNo)).toEqual([1, 2, 3]);
    expect(seats.find((s) => s.isMe)?.playerId).toBe(P1);
  });

  it('十人：只取快照里的玩家席，角度两两不同且本人在正下方', () => {
    const snap = werewolfTable(10, { myPlayerId: pid(4), mySeatId: 'SEAT_4' });
    const seats = layoutSeats(snap, roomOf('one-night-werewolf', 10));
    expect(seats).toHaveLength(10);
    expect(seats.map((s) => s.seatNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(seats.find((s) => s.seatId === 'SEAT_4')?.slot.angleDeg).toBe(90);
    expect(seats.find((s) => s.seatId === 'SEAT_5')?.slot.angleDeg).toBe(126);
    expect(new Set(seats.map((s) => s.slot.angleDeg)).size).toBe(10);
  });

  it('配置人数按房间人数取 3–10（少于 3 人按 3 人预览）', () => {
    expect(configPlayerCount(roomOf('one-night-werewolf', 2))).toBe(3);
    expect(configPlayerCount(roomOf('one-night-werewolf', 7))).toBe(7);
    expect(configPlayerCount(roomOf('one-night-werewolf', 12))).toBe(10);
  });
});

describe('可点目标与意图', () => {
  const seatsOf = (s: ReturnType<typeof werewolfSnapshot>) => layoutSeats(s, ROOM);

  it('投票：只能瞄准其他玩家席位，不能瞄准自己与中央席', () => {
    const snap = werewolfSnapshot({ phase: 'VOTING' });
    const it = interactionFor(snap, seatsOf(snap), []);
    expect([...it.legal].sort()).toEqual(['SEAT_1', 'SEAT_2']);
    expect(it.intent('SEAT_1')).toEqual({ kind: 'aim', seat: 'SEAT_1' });
    expect(it.intent('SEAT_0').kind).toBe('none');
    expect(it.intent('CENTER_0').kind).toBe('none');
  });

  it('十人投票：可投其余九人', () => {
    const snap = werewolfTable(10, { phase: 'VOTING' });
    expect(interactionFor(snap, layoutSeats(snap, roomOf('one-night-werewolf', 10)), []).legal.size).toBe(9);
  });

  it('已投票后不再可点', () => {
    const snap = werewolfSnapshot({ phase: 'VOTING', myVoteTargetSeatId: 'SEAT_1' });
    expect(interactionFor(snap, seatsOf(snap), []).legal.size).toBe(0);
  });

  it('孤狼：单击中央席直接提交', () => {
    const snap = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: { ...windowOf(['LONE_WOLF_PEEK', 'SKIP_ACTION']), phaseId: 'PHASE_WEREWOLVES' } });
    const it = interactionFor(snap, seatsOf(snap), []);
    expect(it.intent('CENTER_1')).toEqual({ kind: 'night', action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_1' } });
    expect(it.intent('SEAT_1').kind).toBe('none');
  });

  it('预言家：单击玩家直接查验；中央席需选两个，再点第一个可取消', () => {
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

  it('爪牙 / 守夜人：无需选目标，只给确认动作', () => {
    const minion = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: windowOf(['VIEW_WOLVES_AS_MINION', 'SKIP_ACTION']) });
    const m = interactionFor(minion, seatsOf(minion), []);
    expect(m.legal.size).toBe(0);
    expect(m.confirm).toEqual({ action: { actionType: 'VIEW_WOLVES_AS_MINION' }, label: '记住了' });
    const mason = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: windowOf(['VIEW_FELLOW_MASONS', 'SKIP_ACTION']) });
    expect(interactionFor(mason, seatsOf(mason), []).confirm).toEqual({ action: { actionType: 'VIEW_FELLOW_MASONS' }, label: '确认' });
  });

  it('酒鬼：只能点中央席，单击即盲换', () => {
    const snap = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: windowOf(['SWAP_WITH_CENTER_BLIND', 'SKIP_ACTION']) });
    const it = interactionFor(snap, seatsOf(snap), []);
    expect([...it.legal].sort()).toEqual(['CENTER_0', 'CENTER_1', 'CENTER_2']);
    expect(it.intent('CENTER_2')).toEqual({ kind: 'night', action: { actionType: 'SWAP_WITH_CENTER_BLIND', targetSeatId: 'CENTER_2' } });
    expect(it.intent('SEAT_1').kind).toBe('none');
  });

  it('失眠者：只能点自己的席位，也可直接点确认「查看」', () => {
    const snap = werewolfSnapshot({ phase: 'NIGHT', myActionWindow: windowOf(['PEEK_OWN_CARD']) });
    const it = interactionFor(snap, seatsOf(snap), []);
    expect([...it.legal]).toEqual(['SEAT_0']);
    expect(it.intent('SEAT_0')).toEqual({ kind: 'night', action: { actionType: 'PEEK_OWN_CARD' } });
    expect(it.intent('SEAT_1').kind).toBe('none');
    expect(it.confirm?.label).toBe('查看');
  });
});

describe('夜晚记忆', () => {
  const snap = werewolfSnapshot({ myInitialRole: 'ROBBER' });
  const ctx: MemoryContext = { seats: layoutSeats(snap, ROOM), schedule: SCHEDULE, mySeat: 'SEAT_0', myInitialRole: 'ROBBER', wolfAllyPlayerIds: [] };

  it('之后日程仍有调换时标记「可能已变」，中央席不受影响', () => {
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

  it('酒鬼回合也算调换；失眠者在最后，之后不再有调换', () => {
    expect(mayHaveChanged(record('SEER_PLAYER_PEEK', { phaseId: 'PHASE_TROUBLEMAKER' }), FULL_SCHEDULE)).toBe(true);
    expect(mayHaveChanged(record('DRUNK_SWAP', { phaseId: 'PHASE_DRUNK' }), FULL_SCHEDULE)).toBe(false);
    expect(mayHaveChanged(record('INSOMNIAC_PEEK', { phaseId: 'PHASE_INSOMNIAC' }), FULL_SCHEDULE)).toBe(false);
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

  it('昵称精确匹配：任意顺序的整串相等才算，对不上返回空', () => {
    const seats = ctx.seats;
    expect(namedPlayersIn('你看到的狼人是「乙、丙」', seats)).toEqual([P1, P2]);
    expect(namedPlayersIn('你看到的狼人是「丙、乙」', seats)).toEqual([P2, P1]);
    expect(namedPlayersIn('你看到的狼人是「乙丙」', seats)).toEqual([]);
    expect(namedPlayersIn('场上没有狼人', seats)).toEqual([]);
  });

  it('爪牙看到的狼人标狼，守夜人同伴标守夜人', () => {
    const others = { ...ctx, myInitialRole: 'MINION' as const };
    const minion = record('MINION_WOLVES', { phaseId: 'PHASE_MINION', summaryZh: '在场狼人是「乙」' });
    const mason = record('MASON_ALLIES', { phaseId: 'PHASE_MASON', summaryZh: '守夜人同伴是「丙」' });
    expect(alliesFrom([minion, mason], others)).toEqual([
      { seat: 'SEAT_1', kind: 'wolf' },
      { seat: 'SEAT_2', kind: 'mason' },
    ]);
    const chips = chipsFrom([minion, mason], { ...others, schedule: FULL_SCHEDULE });
    expect(chips[0]).toMatchObject({ kind: 'allies', role: 'WEREWOLF', allies: [P1], tip: '在场狼人：乙' });
    expect(chips[1]).toMatchObject({ kind: 'allies', role: 'MASON', allies: [P2], tip: '守夜人同伴：丙' });
  });

  it('无同伴时给出明确说明：狼人都在中央席 / 另一名守夜人在中央席', () => {
    const chips = chipsFrom(
      [record('MINION_WOLVES', { summaryZh: '场上没有狼人' }), record('MASON_ALLIES', { summaryZh: '你是唯一的守夜人' })],
      ctx,
    );
    expect(chips.map((c) => c.tip)).toEqual(['场上没有狼人：狼人都在中央席', '另一名守夜人在中央席，你是唯一守夜人']);
  });

  it('酒鬼：本人席位只记「盲换」不记身份，中央席记换出的酒鬼', () => {
    const drunkCtx: MemoryContext = { ...ctx, schedule: FULL_SCHEDULE, myInitialRole: 'DRUNK' };
    const k = record('DRUNK_SWAP', { phaseId: 'PHASE_DRUNK', swappedSeats: ['SEAT_0', 'CENTER_1'] });
    const stickers = stickersFrom([k], drunkCtx);
    expect(stickers.SEAT_0).toMatchObject({ icon: 'swap', mayChange: false });
    expect(stickers.SEAT_0?.role).toBeUndefined();
    expect(stickers.CENTER_1).toMatchObject({ role: 'DRUNK', icon: 'swap' });
    expect(chipsFrom([k], drunkCtx)[0]).toEqual({ key: k.id, kind: 'drunk', center: 'CENTER_1', tip: '与中央席 2盲换了身份，新身份未知' });
    expect(cueForRecord(k, 'SEAT_0').flight).toEqual({ a: 'SEAT_0', b: 'CENTER_1' });
  });

  it('失眠者：天亮前看到的是自己现在的身份', () => {
    const insCtx: MemoryContext = { ...ctx, schedule: FULL_SCHEDULE, myInitialRole: 'INSOMNIAC' };
    const k = record('INSOMNIAC_PEEK', { phaseId: 'PHASE_INSOMNIAC', observedCards: [{ seatId: 'SEAT_0', roleId: 'ROBBER' }] });
    expect(stickersFrom([k], insCtx).SEAT_0).toMatchObject({ role: 'ROBBER', mayChange: false, tip: '天亮前查看：你已变成强盗' });
    expect(chipsFrom([k], insCtx)[0]).toMatchObject({ kind: 'seen', mayChange: false, tip: '天亮前查看：你现在是强盗' });
    expect(cueForRecord(k, 'SEAT_0').flash).toEqual({ seats: ['SEAT_0'], roles: ['ROBBER'] });
  });
});

describe('结算真相', () => {
  type Row = readonly [SeatId, string | null, string | null, RoleId, RoleId];
  const boardOf = (rows: readonly Row[]): ResolutionResult['finalBoard'] =>
    rows.map(([seatId, playerId, nickname, initialRoleId, finalRoleId]) => ({
      seatId,
      isCenter: seatId.startsWith('CENTER'),
      occupantPlayerId: playerId,
      occupantNickname: nickname,
      initialRoleId,
      finalRoleId,
    }));
  const CENTERS = (a: RoleId, b: RoleId, c: RoleId): Row[] => [
    ['CENTER_0', null, null, a, a],
    ['CENTER_1', null, null, b, b],
    ['CENTER_2', null, null, c, c],
  ];
  const base = (extra: Partial<ResolutionResult>): ResolutionResult => ({
    roundId: 'r1',
    finalBoard: [],
    swapHistory: [],
    voteBreakdown: [],
    voteTallies: {},
    deadPlayerIds: [],
    deadSeatIds: [],
    winningTeams: [],
    winnerPlayerIds: [],
    summaryZh: '服务端摘要',
    ...extra,
  });
  const reveal = (res: ResolutionResult) => {
    const snap = werewolfSnapshot({ phase: 'RESOLUTION', resolutionResult: res });
    return revealFrom(snap, layoutSeats(snap, ROOM))!;
  };

  const result = base({
    finalBoard: boardOf([
      ['SEAT_0', P0, '甲', 'ROBBER', 'WEREWOLF'],
      ['SEAT_1', P1, '乙', 'WEREWOLF', 'ROBBER'],
      ['SEAT_2', P2, '丙', 'SEER', 'SEER'],
      ...CENTERS('WEREWOLF', 'VILLAGER', 'TROUBLEMAKER'),
    ]),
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
  });

  it('结算前返回 null', () => {
    const snap = werewolfSnapshot({ phase: 'VOTING' });
    expect(revealFrom(snap, layoutSeats(snap, ROOM))).toBeNull();
  });

  it('由结构化字段生成标题、原因、投票与调换（不依赖服务端摘要文案）', () => {
    const r = reveal(result);
    expect(r.titleZh).toBe('狼人阵营获胜');
    expect(r.emblem).toBe('WEREWOLF');
    expect(r.reasonZh).toBe('丙出局，最终身份是预言家');
    expect(r.votes).toEqual({ SEAT_0: 'SEAT_2', SEAT_1: 'SEAT_2', SEAT_2: null });
    expect(r.swaps).toEqual([{ a: 'SEAT_0', b: 'SEAT_1', byPlayerId: P0, byRole: 'ROBBER', order: 1 }]);
    expect(r.hunterShots).toEqual([]);
    expect(r.currentRole.SEAT_0).toBe('WEREWOLF');
    expect(r.winnerPlayerIds.has(P0)).toBe(true);
  });

  it('猎人出局连带其投票对象，原因里写明', () => {
    const r = reveal(
      base({
        finalBoard: boardOf([
          ['SEAT_0', P0, '甲', 'HUNTER', 'HUNTER'],
          ['SEAT_1', P1, '乙', 'WEREWOLF', 'WEREWOLF'],
          ['SEAT_2', P2, '丙', 'VILLAGER', 'VILLAGER'],
          ...CENTERS('SEER', 'ROBBER', 'TROUBLEMAKER'),
        ]),
        hunterKillChain: [{ hunterPlayerId: P0, hunterNickname: '甲', targetPlayerId: P1, targetNickname: '乙', targetSeatId: 'SEAT_1' }],
        deadPlayerIds: [P0, P1],
        deadSeatIds: ['SEAT_0', 'SEAT_1'],
        winningTeams: ['STRAT_VILLAGE'],
        winnerPlayerIds: [P0, P2],
      }),
    );
    expect(r.hunterShots).toEqual([{ hunter: 'SEAT_0', target: 'SEAT_1', order: 1 }]);
    expect(r.titleZh).toBe('好人阵营获胜');
    expect(r.emblem).toBe('VILLAGER');
    expect(r.reasonZh).toBe('甲、乙出局，最终身份是猎人、狼人；猎人甲带走了乙');
  });

  it('皮匠被投出：皮匠获胜', () => {
    const r = reveal(
      base({
        finalBoard: boardOf([
          ['SEAT_0', P0, '甲', 'WEREWOLF', 'WEREWOLF'],
          ['SEAT_1', P1, '乙', 'SEER', 'SEER'],
          ['SEAT_2', P2, '丙', 'TANNER', 'TANNER'],
          ...CENTERS('VILLAGER', 'ROBBER', 'TROUBLEMAKER'),
        ]),
        deadPlayerIds: [P2],
        deadSeatIds: ['SEAT_2'],
        winningTeams: ['STRAT_TANNER'],
        winnerPlayerIds: [P2],
      }),
    );
    expect(r.tannerWon).toBe(true);
    expect(r.emblem).toBe('TANNER');
    expect(r.titleZh).toBe('皮匠阵营获胜');
    expect(r.reasonZh).toBe('丙出局，皮匠如愿求死成功');
  });

  it('无狼局：狼人都在中央席，全员平票存活即好人获胜', () => {
    const r = reveal(
      base({
        finalBoard: boardOf([
          ['SEAT_0', P0, '甲', 'SEER', 'SEER'],
          ['SEAT_1', P1, '乙', 'ROBBER', 'ROBBER'],
          ['SEAT_2', P2, '丙', 'VILLAGER', 'VILLAGER'],
          ...CENTERS('WEREWOLF', 'WEREWOLF', 'TROUBLEMAKER'),
        ]),
        voteTallies: { SEAT_0: 1, SEAT_1: 1, SEAT_2: 1 },
        winningTeams: ['STRAT_VILLAGE'],
        winnerPlayerIds: [P0, P1, P2],
      }),
    );
    expect(r.deadSeats).toEqual([]);
    expect(r.titleZh).toBe('好人阵营获胜');
    expect(r.emblem).toBe('VILLAGER');
    expect(r.reasonZh).toBe('狼人都在中央席，无人出局，全员平安');
  });
});
