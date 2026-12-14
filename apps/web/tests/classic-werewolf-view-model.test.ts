import type { ClassicGameOverSummary, ClassicWerewolfSnapshot } from '@online/shared';
import { describe, expect, it } from 'vitest';
import { countDeck, expandDeck, sameDeck } from '../src/lib/deck';
import {
  CLASSIC_PHASE_NAME,
  classicActionFor,
  classicFocusView,
  isClassicWerewolfSnapshot,
  isGhost,
  layoutClassicSeats,
  myOutcome,
  parseWolfChatEvent,
  phaseHeadline,
  readyThreshold,
  reviewRows,
  seerMarks,
  timelineRows,
  witchPanel,
  wolfIntents,
} from '../src/plugins/classic-werewolf/view-model';
import { isWerewolfSnapshot } from '../src/plugins/werewolf/view-model';
import { classicPlayers, classicSnapshot, P0, pid, room, roomOf, werewolfSnapshot } from './fixtures';

const ROOM = roomOf('classic-werewolf', 6);
/** 界面源码与测试源码都不直接书写桌游原词，按码位拼出。 */
const LEGACY = String.fromCodePoint(0x724c);

const night = (extra: Partial<ClassicWerewolfSnapshot>) =>
  classicSnapshot({ phase: 'NIGHT', roundId: 'r1', dayNumber: 1, nightStep: 'WOLF_GUARD_SEER', ...extra });

describe('快照守卫', () => {
  it('只认经典狼人杀房间的经典快照，与一夜狼人杀互不混淆', () => {
    expect(isClassicWerewolfSnapshot(classicSnapshot(), ROOM)).toBe(true);
    expect(isClassicWerewolfSnapshot(classicSnapshot(), room('one-night-werewolf'))).toBe(false);
    expect(isClassicWerewolfSnapshot(werewolfSnapshot(), ROOM)).toBe(false);
    expect(isWerewolfSnapshot(classicSnapshot(), room('one-night-werewolf'))).toBe(false);
  });
});

describe('阶段标题', () => {
  it('阶段名全中文，平票加赛叫「平票对决」', () => {
    expect(CLASSIC_PHASE_NAME.PK_VOTE).toBe('平票对决');
    for (const name of Object.values(CLASSIC_PHASE_NAME)) expect(name).not.toMatch(/[A-Za-z]/);
  });

  it('夜晚按步骤给副标题，白天带天数', () => {
    expect(phaseHeadline(night({ dayNumber: 2, nightStep: 'WITCH' }))).toEqual({ title: '第 2 夜', subtitle: '女巫行动中', night: true });
    expect(phaseHeadline(night({}))).toMatchObject({ subtitle: '狼人、守卫、预言家行动中' });
    expect(phaseHeadline(classicSnapshot({ phase: 'PK_VOTE', dayNumber: 3 }))).toEqual({ title: '第 3 天', subtitle: '平票对决', night: false });
    expect(phaseHeadline(classicSnapshot({ phase: 'SHERIFF_ELECTION', sheriffStep: 'VOTE' })).subtitle).toBe('投票选出警长');
    expect(phaseHeadline(classicSnapshot({ phase: 'HUNTER_SHOOT', activeHunterPlayerId: pid(2) })).subtitle).toBe('猎人「丙」正在决定');
  });
});

describe('圆台席位（6–12 人）', () => {
  it('十二人：本人在正下方，座位号按 seatIndex 从 1 起，成员信息按 ID 关联', () => {
    const s = classicSnapshot({ players: classicPlayers(12, [7]), myPlayerId: pid(5) });
    const seats = layoutClassicSeats(s, roomOf('classic-werewolf', 12));
    expect(seats).toHaveLength(12);
    expect(seats.map((x) => x.seatNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(seats[5]).toMatchObject({ isMe: true, slot: { angleDeg: 90 } });
    expect(seats[6]!.slot.angleDeg).toBe(120);
    expect(seats[7]).toMatchObject({ alive: false, deathDay: 1 });
    expect(seats.every((x) => x.member?.playerId === x.playerId)).toBe(true);
  });

  it('亡灵：对局中出局即为亡灵，复盘时不再算', () => {
    expect(isGhost({ myAlive: false, phase: 'DAY_VOTE' })).toBe(true);
    expect(isGhost({ myAlive: false, phase: 'GAME_OVER' })).toBe(false);
    expect(isGhost({ myAlive: true, phase: 'NIGHT' })).toBe(false);
  });

  it('准备投票门槛：存活过半，至少 2 人', () => {
    expect([2, 3, 6, 9, 12].map(readyThreshold)).toEqual([2, 2, 4, 5, 7]);
  });
});

describe('本人当前动作', () => {
  it('狼人：可袭击任意存活玩家或空刀，已选后提示可改选', () => {
    const first = classicActionFor(night({ myRole: 'WEREWOLF', players: classicPlayers(6, [5]) }));
    expect(first).toMatchObject({ kind: 'wolf_kill', confirmZh: '确认袭击', skipZh: '空刀' });
    expect([...first.targets].sort()).toEqual([0, 1, 2, 3, 4].map(pid));
    const chose = classicActionFor(night({ myRole: 'WEREWOLF', wolfKillVotes: { [P0]: pid(3) } }));
    expect(chose.promptZh).toBe('你选择袭击「丁」，可以改选');
    expect(classicActionFor(night({ myRole: 'WEREWOLF', wolfKillVotes: { [P0]: null } })).promptZh).toBe('你选择了空刀，可以改选');
  });

  it('守卫：不能连续两晚守同一人，可守自己或空守；守完等待', () => {
    const a = classicActionFor(night({ myRole: 'GUARD', guardLastProtectedId: pid(2) }));
    expect(a.kind).toBe('guard_protect');
    expect(a.targets.has(pid(2))).toBe(false);
    expect(a.targets.has(P0)).toBe(true);
    expect(a.promptZh).toContain('昨晚守了「丙」');
    expect(a.skipZh).toBe('空守');
    expect(classicActionFor(night({ myRole: 'GUARD', guardActedTonight: true }))).toMatchObject({ kind: 'none', done: true });
  });

  it('预言家：只能查验其他存活玩家，不能跳过', () => {
    const a = classicActionFor(night({ myRole: 'SEER', players: classicPlayers(6, [4]) }));
    expect([...a.targets].sort()).toEqual([1, 2, 3, 5].map(pid));
    expect(a.skipZh).toBeNull();
  });

  it('平民夜里只能等待；女巫步骤只有女巫行动，毒药用完后不能点人', () => {
    expect(classicActionFor(night({ myRole: 'VILLAGER' })).kind).toBe('none');
    const witchInfo = { hasAntidote: true, hasPoison: false, tonightWolfTargetId: pid(1), tonightWolfTargetNickname: '乙', actedTonight: false };
    const w = classicActionFor(night({ nightStep: 'WITCH', myRole: 'WITCH', witchInfo }));
    expect(w).toMatchObject({ kind: 'witch', promptZh: '可以选择是否使用解药' });
    expect(w.targets.size).toBe(0);
    expect(classicActionFor(night({ nightStep: 'WITCH', myRole: 'WEREWOLF' })).promptZh).toBe('闭眼等待：女巫行动中');
  });

  it('警长竞选：报名阶段可上警 / 退水；投票阶段候选人不能投，其余人只能投候选人', () => {
    const signup = classicSnapshot({ phase: 'SHERIFF_ELECTION', sheriffStep: 'SIGNUP', myRole: 'SEER', sheriffCandidateIds: [P0] });
    expect(classicActionFor(signup)).toMatchObject({ kind: 'sheriff_signup', promptZh: '你已报名上警，可以退水' });
    const vote = { phase: 'SHERIFF_ELECTION' as const, sheriffStep: 'VOTE' as const, myRole: 'SEER' as const, sheriffCandidateIds: [pid(1), pid(2)] };
    const voter = classicActionFor(classicSnapshot(vote));
    expect(voter.kind).toBe('sheriff_vote');
    expect([...voter.targets]).toEqual([pid(1), pid(2)]);
    expect(classicActionFor(classicSnapshot({ ...vote, sheriffCandidateIds: [P0, pid(1)] })).kind).toBe('none');
  });

  it('白天：讨论阶段准备投票；警长投票提示 1.5 票；不能投自己与出局者', () => {
    expect(classicActionFor(classicSnapshot({ phase: 'DAY_DISCUSS', myRole: 'VILLAGER' })).kind).toBe('ready_to_vote');
    const v = classicActionFor(classicSnapshot({ phase: 'DAY_VOTE', myRole: 'VILLAGER', sheriffPlayerId: P0, players: classicPlayers(6, [3]) }));
    expect(v.kind).toBe('day_vote');
    expect(v.promptZh).toContain('计 1.5 票');
    expect([...v.targets].sort()).toEqual([1, 2, 4, 5].map(pid));
    expect(v.skipZh).toBe('弃票');
  });

  it('平票对决：对决双方不能投，其余人只能在对决者中选', () => {
    const pk = { phase: 'PK_VOTE' as const, myRole: 'VILLAGER' as const, pkCandidateIds: [pid(1), pid(2)] };
    expect([...classicActionFor(classicSnapshot(pk)).targets]).toEqual([pid(1), pid(2)]);
    expect(classicActionFor(classicSnapshot({ ...pk, pkCandidateIds: [P0, pid(2)] }))).toMatchObject({ kind: 'none', promptZh: '你在平票对决中，本轮不能投票' });
  });

  it('出局亡灵不能投票；但刚出局的猎人可开枪、警长可移交警徽', () => {
    const dead = { myAlive: false, players: classicPlayers(6, [0]) };
    expect(classicActionFor(classicSnapshot({ ...dead, phase: 'DAY_VOTE', myRole: 'HUNTER' }))).toMatchObject({
      kind: 'none',
      promptZh: '你已出局，正在以亡灵身份观战',
    });
    const shoot = classicActionFor(classicSnapshot({ ...dead, phase: 'HUNTER_SHOOT', myRole: 'HUNTER', activeHunterPlayerId: P0 }));
    expect(shoot).toMatchObject({ kind: 'hunter_shoot', confirmZh: '开枪', skipZh: '压枪不开' });
    expect(shoot.targets.has(P0)).toBe(false);
    const transfer = classicActionFor(classicSnapshot({ ...dead, phase: 'SHERIFF_TRANSFER', myRole: 'SEER', activeSheriffTransferPlayerId: P0 }));
    expect(transfer).toMatchObject({ kind: 'transfer_sheriff', confirmZh: '移交警徽', skipZh: '撕毁警徽' });
    expect(classicActionFor(classicSnapshot({ phase: 'HUNTER_SHOOT', activeHunterPlayerId: pid(3) })).promptZh).toBe('等待猎人「丁」决定是否开枪');
  });
});

describe('狼队私聊与私密信息', () => {
  const message = { id: 'm1', playerId: P0, nickname: '甲', content: '刀丁', sentAt: 5 };

  it('只解析经典狼人杀的狼队私聊增量，结构不对返回 null', () => {
    expect(parseWolfChatEvent({ gameId: 'classic-werewolf', kind: 'wolf_chat', payload: { roundId: 'r1', message } })).toEqual({ roundId: 'r1', message });
    expect(parseWolfChatEvent({ gameId: 'one-night-werewolf', kind: 'wolf_chat', payload: { roundId: 'r1', message } })).toBeNull();
    expect(parseWolfChatEvent({ gameId: 'classic-werewolf', kind: 'wolf_chat', payload: { roundId: 'r1', message: { ...message, sentAt: '5' } } })).toBeNull();
    expect(parseWolfChatEvent({ gameId: 'classic-werewolf', kind: 'other', payload: { roundId: 'r1', message } })).toBeNull();
  });

  it('狼队意向按目标归组，空刀归在 null 下', () => {
    const m = wolfIntents({ wolfKillVotes: { [P0]: pid(3), [pid(1)]: pid(3), [pid(2)]: null } });
    expect(m.get(pid(3))).toEqual([P0, pid(1)]);
    expect(m.get(null)).toEqual([pid(2)]);
  });

  it('查验印记取同一目标最近一次结果', () => {
    const marks = seerMarks({
      seerChecks: [
        { nightNumber: 1, targetPlayerId: pid(1), targetNickname: '乙', camp: 'GOOD', summaryZh: '好人' },
        { nightNumber: 2, targetPlayerId: pid(2), targetNickname: '丙', camp: 'WEREWOLF', summaryZh: '狼人' },
      ],
    });
    expect(marks.get(pid(1))).toBe('GOOD');
    expect(marks.get(pid(2))).toBe('WEREWOLF');
  });

  it('女巫面板：有解药且知道遇袭者才能救，行动后两瓶都不可用', () => {
    expect(witchPanel({ witchInfo: null })).toBeNull();
    const info = { hasAntidote: true, hasPoison: true, tonightWolfTargetId: pid(1), tonightWolfTargetNickname: '乙', actedTonight: false };
    expect(witchPanel({ witchInfo: info })).toMatchObject({ attackedName: '乙', canSave: true, canPoison: true });
    expect(witchPanel({ witchInfo: { ...info, hasAntidote: false, tonightWolfTargetId: null, tonightWolfTargetNickname: null } })).toMatchObject({
      canSave: false,
      canPoison: true,
    });
    expect(witchPanel({ witchInfo: { ...info, actedTonight: true } })).toMatchObject({ canSave: false, canPoison: false });
  });
});

describe('我的身份焦点条', () => {
  it('未参与本局为 null', () => {
    expect(classicFocusView(night({ myRole: null }))).toBeNull();
  });

  it('狼人：写明狼同伴的座位与昵称，出局的同伴单独标出', () => {
    const s = night({ myRole: 'WEREWOLF', wolfAllyIds: [pid(1), pid(4)], players: classicPlayers(6, [4]) });
    const v = classicFocusView(s)!;
    expect(v).toMatchObject({ role: 'WEREWOLF', roleName: '狼人', camp: 'WEREWOLF', campZh: '狼人阵营', alive: true, statusZh: '存活' });
    expect(v.summary).toBe('狼同伴：2号「乙」、5号「戊」（已出局）');
    expect(v.facts.map((f) => f.label)).toEqual(['狼友·2号', '狼友·5号']);
    expect(classicFocusView(night({ myRole: 'WEREWOLF' }))!.summary).toBe('你是唯一的狼人');
  });

  it('预言家：每次查验一条徽标「N号·狼人 / 好人」', () => {
    const s = night({
      myRole: 'SEER',
      seerChecks: [
        { nightNumber: 1, targetPlayerId: pid(1), targetNickname: '乙', camp: 'GOOD', summaryZh: '好人' },
        { nightNumber: 2, targetPlayerId: pid(2), targetNickname: '丙', camp: 'WEREWOLF', summaryZh: '狼人' },
      ],
    });
    const v = classicFocusView(s)!;
    expect(v.campZh).toBe('好人阵营 · 神职');
    expect(v.facts.map((f) => [f.label, f.title, f.tone])).toEqual([
      ['2号·好人', '第 1 夜查验', 'good'],
      ['3号·狼人', '第 2 夜查验', 'wolf'],
    ]);
    expect(v.summary).toBe('查验结果：2号好人、3号狼人');
  });

  it('女巫：解药 / 毒药各自「可用 / 已用」', () => {
    const info = { hasAntidote: true, hasPoison: false, tonightWolfTargetId: null, tonightWolfTargetNickname: null, actedTonight: false };
    const v = classicFocusView(night({ myRole: 'WITCH', witchInfo: info }))!;
    expect(v.summary).toBe('解药可用 · 毒药已用');
    expect(v.facts.map((f) => [f.label, f.tone])).toEqual([
      ['解药可用', 'speak'],
      ['毒药已用', 'off'],
    ]);
  });

  it('守卫：写明昨夜守护的座位，提醒今晚不可连守', () => {
    const v = classicFocusView(night({ myRole: 'GUARD', guardLastProtectedId: pid(3) }))!;
    expect(v.summary).toBe('昨夜守护：4号「丁」（今晚不可连守）');
    expect(v.facts).toEqual([expect.objectContaining({ kind: 'guard', label: '昨夜守护·4号' })]);
    expect(classicFocusView(night({ myRole: 'GUARD' }))!.facts).toEqual([]);
  });

  it('警长与出局：警长 1.5 票徽标排在最前；出局后状态为亡灵观战', () => {
    const s = classicSnapshot({ phase: 'DAY_DISCUSS', roundId: 'r1', dayNumber: 2, myRole: 'VILLAGER', myAlive: false, sheriffPlayerId: P0 });
    const v = classicFocusView(s)!;
    expect(v).toMatchObject({ campZh: '好人阵营 · 平民', alive: false, statusZh: '已出局 · 亡灵观战', summary: '没有技能，白天靠发言与投票找出狼人' });
    expect(v.facts[0]).toMatchObject({ kind: 'sheriff', label: '警长·1.5票', tone: 'gold' });
  });
});

describe('时间线与复盘', () => {
  it('时间线标注夜 / 天与阶段，服务端文案换成界面用词', () => {
    const rows = timelineRows([
      { id: 'e1', dayNumber: 1, phase: 'NIGHT', summaryZh: '第 1 夜结束', at: 1 },
      { id: 'e2', dayNumber: 1, phase: 'PK_VOTE', summaryZh: '平票 PK 开始', at: 2 },
      { id: 'e3', dayNumber: 2, phase: 'HUNTER_SHOOT', summaryZh: `猎人亮${LEGACY}开枪`, at: 3 },
    ]);
    expect(rows.map((r) => r.label)).toEqual(['第 1 夜', '第 1 天 · 平票对决', '第 2 天 · 猎人开枪']);
    expect(rows[1]!.text).toBe('平票对决开始');
    expect(rows[2]!.text).toBe('猎人开枪');
    for (const r of rows) expect(r.text).not.toContain(LEGACY);
  });

  const over: ClassicGameOverSummary = {
    roundId: 'r1',
    winner: 'GOOD',
    winReasonZh: '狼人全部出局',
    finalRoles: [
      { playerId: pid(1), nickname: '乙', seatIndex: 1, roleId: 'WEREWOLF', roleNameZh: '狼人', alive: false, deathDay: 2, deathCause: 'DAY_VOTE' },
      { playerId: P0, nickname: '甲', seatIndex: 0, roleId: 'GUARD', roleNameZh: '守卫', alive: true, deathDay: null, deathCause: null },
      { playerId: pid(2), nickname: '丙', seatIndex: 2, roleId: 'VILLAGER', roleNameZh: '平民', alive: false, deathDay: 1, deathCause: 'MILK_PIERCE' },
    ],
    timeline: [],
  };

  it('复盘按座位排序，写明出局原因（含同守同救失效）与输赢', () => {
    const rows = reviewRows(classicSnapshot({ phase: 'GAME_OVER', gameOver: over }));
    expect(rows.map((r) => r.seatNo)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.fateZh)).toEqual(['存活到最后', '第 2 天 · 被放逐', '第 1 天 · 同守同救失效']);
    expect(rows.map((r) => r.won)).toEqual([true, false, true]);
    expect(reviewRows(classicSnapshot())).toEqual([]);
  });

  it('本人输赢：未参与本局为 null', () => {
    expect(myOutcome(classicSnapshot({ phase: 'GAME_OVER', gameOver: over }))).toBe(true);
    expect(myOutcome(classicSnapshot({ phase: 'GAME_OVER', gameOver: over, myPlayerId: pid(1) }))).toBe(false);
    expect(myOutcome(classicSnapshot({ phase: 'GAME_OVER', gameOver: over, myPlayerId: pid(9) }))).toBeNull();
    expect(myOutcome(classicSnapshot())).toBeNull();
  });
});

describe('身份池计数（一夜 / 经典配置面板共用）', () => {
  const ORDER = ['WEREWOLF', 'SEER', 'VILLAGER'] as const;

  it('计数与展开互逆，展开按角色表顺序', () => {
    const counts = countDeck(ORDER, ['VILLAGER', 'WEREWOLF', 'VILLAGER', 'SEER']);
    expect(counts).toEqual({ WEREWOLF: 1, SEER: 1, VILLAGER: 2 });
    expect(expandDeck(ORDER, counts)).toEqual(['WEREWOLF', 'SEER', 'VILLAGER', 'VILLAGER']);
  });

  it('组成相同即视为同一身份池，与顺序无关', () => {
    expect(sameDeck(['WEREWOLF', 'SEER'], ['SEER', 'WEREWOLF'])).toBe(true);
    expect(sameDeck(['WEREWOLF', 'WEREWOLF'], ['WEREWOLF', 'SEER'])).toBe(false);
    expect(sameDeck(['WEREWOLF'], ['WEREWOLF', 'WEREWOLF'])).toBe(false);
  });
});
