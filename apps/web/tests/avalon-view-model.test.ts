import type { AvalonKnownPlayerView, AvalonQuestRecord, AvalonVoteRecord } from '@online/shared';
import { describe, expect, it } from 'vitest';
import {
  avalonActionFor,
  canSubmitTeam,
  configToggles,
  didIWin,
  isAvalonSnapshot,
  ladyFindingViews,
  layoutAvalonSeats,
  questTrack,
  recentVote,
  revealRows,
  roleShortName,
  visionBadgeViews,
  visionMarks,
  visionSummary,
  voteMatrix,
} from '../src/plugins/avalon/view-model';
import { avalonPlayers, avalonSnapshot, nick, pid, room, roomOf } from './fixtures';

const ME = pid(0);

const known = (i: number, relation: AvalonKnownPlayerView['relation'], labelZh = ''): AvalonKnownPlayerView => ({
  playerId: pid(i),
  nickname: nick(i),
  seatIndex: i,
  relation,
  labelZh,
});

const quest = (questNumber: number, outcome: 'success' | 'fail'): AvalonQuestRecord => ({
  questNumber,
  teamSize: 2,
  leaderPlayerId: pid(0),
  teamPlayerIds: [pid(0), pid(1)],
  successCount: outcome === 'success' ? 2 : 1,
  failCount: outcome === 'success' ? 0 : 1,
  outcome,
  twoFailsRequired: false,
});

const vote = (questNumber: number, attemptNumber: number, approved: boolean): AvalonVoteRecord => ({
  questNumber,
  attemptNumber,
  leaderPlayerId: pid(attemptNumber - 1),
  leaderNickname: nick(attemptNumber - 1),
  teamPlayerIds: [pid(0), pid(1)],
  votes: { [pid(0)]: true, [pid(1)]: approved, [pid(2)]: approved, [pid(3)]: false, [pid(4)]: false },
  approveCount: approved ? 3 : 1,
  rejectCount: approved ? 2 : 4,
  approved,
});

describe('阿瓦隆快照守卫', () => {
  it('只认阿瓦隆房间且结构完整的快照', () => {
    const s = avalonSnapshot();
    expect(isAvalonSnapshot(s, room('avalon'))).toBe(true);
    expect(isAvalonSnapshot(s, room('spyfall'))).toBe(false);
    const partial = { phase: 'LOBBY', players: [] };
    expect(isAvalonSnapshot(partial, room('avalon'))).toBe(false);
  });
});

describe('大厅配置开关', () => {
  it('5 人局：再加莫德雷德 / 奥伯伦会超出红方特殊席位，湖中仙女需要 7 人；关闭派西维尔合法', () => {
    const toggles = configToggles({ usePercivalMorgana: true, useMordred: false, useOberon: false, enableLadyOfLake: false }, 5);
    const by = Object.fromEntries(toggles.map((t) => [t.key, t]));
    expect(by.usePercivalMorgana!.on).toBe(true);
    expect(by.usePercivalMorgana!.blockedReason).toBeNull();
    expect(by.useMordred!.blockedReason).toContain('红方特殊角色席位');
    expect(by.useOberon!.blockedReason).toContain('红方特殊角色席位');
    expect(by.enableLadyOfLake!.blockedReason).toContain('7 名及以上');
  });

  it('7 人局可以开启湖中仙女；人数不在 5–10 时不预先拦截', () => {
    const cfg = { usePercivalMorgana: true, useMordred: false, useOberon: false, enableLadyOfLake: false };
    expect(configToggles(cfg, 7).find((t) => t.key === 'enableLadyOfLake')!.blockedReason).toBeNull();
    expect(configToggles(cfg, 3).every((t) => t.blockedReason === null)).toBe(true);
  });
});

describe('圆桌席位', () => {
  it('座位号从 1 起，本人标记正确并关联房间成员', () => {
    const s = avalonSnapshot({ players: avalonPlayers(5, (i) => ({ isLeader: i === 2, isOnProposedTeam: i === 1 })) });
    const seats = layoutAvalonSeats(s, roomOf('avalon', 5), pid(3));
    expect(seats.map((x) => x.seatNo)).toEqual([1, 2, 3, 4, 5]);
    expect(seats.find((x) => x.isMe)?.playerId).toBe(pid(3));
    expect(seats[2]!.isLeader).toBe(true);
    expect(seats[1]!.onTeam).toBe(true);
    expect(seats.every((x) => x.member?.playerId === x.playerId)).toBe(true);
  });
});

describe('任务轨', () => {
  it('7 人局：已完成的任务显示结果，当前轮高亮，第 4 轮需要 2 张失败票', () => {
    const s = avalonSnapshot({
      phase: 'TEAM_PROPOSE',
      players: avalonPlayers(7),
      questTeamSizes: [2, 3, 3, 4, 4],
      currentQuestNumber: 3,
      questHistory: [quest(1, 'success'), quest(2, 'fail')],
    });
    const track = questTrack(s);
    expect(track.map((q) => q.result)).toEqual(['success', 'fail', null, null, null]);
    expect(track.map((q) => q.current)).toEqual([false, false, true, false, false]);
    expect(track.map((q) => q.twoFails)).toEqual([false, false, false, true, false]);
    expect(track.map((q) => q.teamSize)).toEqual([2, 3, 3, 4, 4]);
  });

  it('大厅与终局没有「当前轮」', () => {
    expect(questTrack(avalonSnapshot()).some((q) => q.current)).toBe(false);
    expect(questTrack(avalonSnapshot({ phase: 'GAME_OVER', currentQuestNumber: 4 })).some((q) => q.current)).toBe(false);
  });
});

describe('当前该做什么', () => {
  const inGame = { myRole: 'LOYAL_SERVANT' as const, myAlignment: 'good' as const, leaderPlayerId: pid(1) };

  it('队长组队：可以点选包括自己在内的全部成员，人数取本轮要求', () => {
    const a = avalonActionFor(avalonSnapshot({ ...inGame, phase: 'TEAM_PROPOSE', leaderPlayerId: ME, teamSizeRequired: 2 }), ME);
    expect(a.kind).toBe('propose');
    expect(a.need).toBe(2);
    expect(a.targets.size).toBe(5);
    expect(a.targets.has(ME)).toBe(true);
  });

  it('非队长只看到等待提示（带队长昵称）', () => {
    const a = avalonActionFor(avalonSnapshot({ ...inGame, phase: 'TEAM_PROPOSE' }), ME);
    expect(a.kind).toBe('none');
    expect(a.prompt).toContain(nick(1));
  });

  it('组队表决：未投时可投；投过后显示自己的票与进度', () => {
    const open = avalonActionFor(avalonSnapshot({ ...inGame, phase: 'TEAM_VOTE', canIMakeDecision: true }), ME);
    expect(open.kind).toBe('team_vote');
    expect(open.myVote).toBeNull();
    const done = avalonActionFor(avalonSnapshot({ ...inGame, phase: 'TEAM_VOTE', myTeamVote: true, teamVoteSubmittedIds: [ME] }), ME);
    expect(done.kind).toBe('team_vote');
    expect(done.myVote).toBe(true);
    expect(done.prompt).toContain('赞成');
    expect(done.prompt).toContain('1/5');
  });

  it('中途进来的观战者（没有身份）不会出现投票按钮', () => {
    const a = avalonActionFor(avalonSnapshot({ phase: 'TEAM_VOTE', canIMakeDecision: true, leaderPlayerId: pid(1) }), ME);
    expect(a.kind).toBe('none');
  });

  it('执行任务：只有红方可以投失败，不在车上的人只看进度', () => {
    const team = { phase: 'QUEST_VOTE' as const, proposedTeam: [ME, pid(1)], canIMakeDecision: true };
    expect(avalonActionFor(avalonSnapshot({ ...inGame, ...team }), ME).canFail).toBe(false);
    const evil = avalonActionFor(avalonSnapshot({ ...team, myRole: 'MINION', myAlignment: 'evil' }), ME);
    expect(evil.kind).toBe('quest_vote');
    expect(evil.canFail).toBe(true);
    const off = avalonActionFor(avalonSnapshot({ ...inGame, ...team, proposedTeam: [pid(1), pid(2)] }), ME);
    expect(off.kind).toBe('none');
  });

  it('湖中仙女：不能查验自己，也不能查验曾经持有过的人', () => {
    const a = avalonActionFor(
      avalonSnapshot({ ...inGame, phase: 'LADY_CHECK', players: avalonPlayers(7), ladyHolderPlayerId: ME, ladyIneligiblePlayerIds: [ME, pid(4)] }),
      ME,
    );
    expect(a.kind).toBe('lady');
    expect(a.targets.has(ME)).toBe(false);
    expect(a.targets.has(pid(4))).toBe(false);
    expect(a.targets.size).toBe(5);
  });

  it('刺杀：只有刺客能操作，目标排除自己与已互认的红方同伴', () => {
    const s = avalonSnapshot({ phase: 'ASSASSINATE', myRole: 'ASSASSIN', myAlignment: 'evil', knownPlayers: [known(3, 'evil')] });
    const a = avalonActionFor(s, ME);
    expect(a.kind).toBe('assassinate');
    expect([...a.targets].sort()).toEqual([pid(1), pid(2), pid(4)]);
    expect(avalonActionFor(avalonSnapshot({ ...inGame, phase: 'ASSASSINATE' }), ME).kind).toBe('none');
  });
});

describe('组队提交校验', () => {
  it('人数必须恰好、不能重复、必须都在圆桌上', () => {
    const s = avalonSnapshot({ teamSizeRequired: 2 });
    expect(canSubmitTeam(s, [pid(0), pid(1)])).toBe(true);
    expect(canSubmitTeam(s, [pid(0)])).toBe(false);
    expect(canSubmitTeam(s, [pid(0), pid(0)])).toBe(false);
    expect(canSubmitTeam(s, [pid(0), 'player-99'])).toBe(false);
  });
});

describe('私密视野', () => {
  it('红方与模糊人影分别标记；湖中查验结果覆盖先前视野', () => {
    const s = avalonSnapshot({
      myRole: 'PERCIVAL',
      myAlignment: 'good',
      knownPlayers: [known(1, 'merlin_or_morgana'), known(2, 'merlin_or_morgana'), known(3, 'evil')],
      myLadyFindings: [{ questNumber: 2, targetPlayerId: pid(2), targetNickname: nick(2), alignment: 'evil', alignmentLabelZh: '' }],
    });
    const marks = visionMarks(s);
    expect(marks.get(pid(1))?.kind).toBe('shadow');
    expect(marks.get(pid(3))?.kind).toBe('evil');
    expect(marks.get(pid(2))).toMatchObject({ kind: 'lady_evil', label: '湖中查验：红方', short: '验红' });
    expect(marks.get(pid(1))).toMatchObject({ short: '人影' });
    expect(marks.get(pid(3))).toMatchObject({ short: '红方' });
    expect(marks.has(pid(4))).toBe(false);
  });

  it('一句话总结：梅林看不到莫德雷德、派西维尔局中无莫甘娜、普通忠臣取共享说明', () => {
    expect(visionSummary(avalonSnapshot({ myRole: 'MERLIN', myAlignment: 'good', knownPlayers: [known(3, 'evil')] }))).toContain('莫德雷德不在其中');
    expect(visionSummary(avalonSnapshot({ myRole: 'PERCIVAL', myAlignment: 'good' }))).toContain('本局没有莫甘娜');
    expect(visionSummary(avalonSnapshot({ myRole: 'LOYAL_SERVANT', myAlignment: 'good' }))).toContain('无额外视野');
    expect(visionSummary(avalonSnapshot())).toBe('');
  });

  it('一句话总结带座位号，方便在圆桌上对照', () => {
    expect(visionSummary(avalonSnapshot({ myRole: 'MERLIN', myAlignment: 'good', knownPlayers: [known(3, 'evil')] }))).toBe('你看到的红方：4号丁（莫德雷德不在其中）');
    expect(
      visionSummary(avalonSnapshot({ myRole: 'PERCIVAL', myAlignment: 'good', knownPlayers: [known(1, 'merlin_or_morgana'), known(2, 'merlin_or_morgana')] })),
    ).toBe('疑似梅林双影：2号乙、3号丙——一位是梅林，一位是莫甘娜');
    expect(visionSummary(avalonSnapshot({ myRole: 'ASSASSIN', myAlignment: 'evil', knownPlayers: [known(2, 'evil')] }))).toBe('红方同伴：3号丙');
  });

  it('焦点条视野徽标按座位排序：「人影·2号」「红方·4号」，说明里带座位与昵称', () => {
    const s = avalonSnapshot({
      myRole: 'PERCIVAL',
      myAlignment: 'good',
      knownPlayers: [known(3, 'evil'), known(2, 'merlin_or_morgana'), known(1, 'merlin_or_morgana')],
    });
    const badges = visionBadgeViews(s);
    expect(badges.map((b) => b.badge)).toEqual(['人影·2号', '人影·3号', '红方·4号']);
    expect(badges[0]).toMatchObject({ kind: 'shadow', key: pid(1) });
    expect(badges[0]!.detail.startsWith('2号乙——派西维尔视野')).toBe(true);
  });

  it('湖中查验徽标：「查验·3号红方」，说明写明轮次与对象', () => {
    const s = avalonSnapshot({
      myRole: 'LOYAL_SERVANT',
      myAlignment: 'good',
      myLadyFindings: [{ questNumber: 2, targetPlayerId: pid(2), targetNickname: nick(2), alignment: 'evil', alignmentLabelZh: '' }],
    });
    expect(ladyFindingViews(s)).toEqual([
      {
        key: `2-${pid(2)}`,
        targetPlayerId: pid(2),
        alignment: 'evil',
        label: '查验·3号红方',
        title: '湖中查验：红方',
        detail: '第 2 轮任务后，你用湖中仙女查验了3号丙：红方。结果只有你知道，可以选择公开或隐瞒。',
      },
    ]);
  });

  it('纹章名签简称：长名收成两个字，其余照用全名', () => {
    expect(roleShortName('LOYAL_SERVANT')).toBe('忠臣');
    expect(roleShortName('MINION')).toBe('爪牙');
    expect(roleShortName('MERLIN')).toBe('梅林');
  });
});

describe('投票矩阵与最近一次表决', () => {
  it('行按座位排序，列按每轮每次组队排列', () => {
    const s = avalonSnapshot({ voteHistory: [vote(1, 1, false), vote(1, 2, true)] });
    const m = voteMatrix(s);
    expect(m.rows.map((r) => r.seatNo)).toEqual([1, 2, 3, 4, 5]);
    expect(m.columns.map((c) => c.label)).toEqual(['1·1', '1·2']);
    expect(m.columns[1]!.approved).toBe(true);
    expect(m.columns[0]!.votes[pid(3)]).toBe(false);
    expect(m.columns[0]!.team.has(pid(1))).toBe(true);
  });

  it('只在本轮的组队 / 执行阶段展示本轮最近一次表决', () => {
    const history = [vote(1, 1, false)];
    expect(recentVote(avalonSnapshot({ phase: 'TEAM_PROPOSE', currentQuestNumber: 1, voteHistory: history }))?.attemptNumber).toBe(1);
    expect(recentVote(avalonSnapshot({ phase: 'TEAM_PROPOSE', currentQuestNumber: 2, voteHistory: history }))).toBeNull();
    expect(recentVote(avalonSnapshot({ phase: 'TEAM_VOTE', currentQuestNumber: 1, voteHistory: history }))).toBeNull();
  });
});

describe('终局揭晓', () => {
  const gameOver = {
    winner: 'evil' as const,
    winnerLabelZh: '红方',
    winReason: 'ASSASSIN_HIT_MERLIN' as const,
    summaryZh: '刺客刺中梅林',
    assassinPlayerId: pid(3),
    assassinTargetPlayerId: pid(0),
    revealedRoles: {
      [pid(0)]: 'MERLIN' as const,
      [pid(1)]: 'PERCIVAL' as const,
      [pid(2)]: 'LOYAL_SERVANT' as const,
      [pid(3)]: 'ASSASSIN' as const,
      [pid(4)]: 'MORGANA' as const,
    },
  };

  it('公开每人身份与阵营，标出刺客与被刺目标', () => {
    const rows = revealRows(avalonSnapshot({ phase: 'GAME_OVER', gameOver }), ME);
    expect(rows.map((r) => r.role)).toEqual(['MERLIN', 'PERCIVAL', 'LOYAL_SERVANT', 'ASSASSIN', 'MORGANA']);
    expect(rows.filter((r) => r.won).map((r) => r.playerId)).toEqual([pid(3), pid(4)]);
    expect(rows[3]!.isAssassin).toBe(true);
    expect(rows[0]!.wasAssassinTarget).toBe(true);
    expect(rows[0]!.isMe).toBe(true);
  });

  it('本人胜负按阵营判断；观战者为 null', () => {
    expect(didIWin(avalonSnapshot({ phase: 'GAME_OVER', gameOver, myRole: 'MERLIN', myAlignment: 'good' }))).toBe(false);
    expect(didIWin(avalonSnapshot({ phase: 'GAME_OVER', gameOver, myRole: 'ASSASSIN', myAlignment: 'evil' }))).toBe(true);
    expect(didIWin(avalonSnapshot({ phase: 'GAME_OVER', gameOver }))).toBeNull();
  });
});
