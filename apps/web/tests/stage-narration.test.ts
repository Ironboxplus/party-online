// 七款游戏的法官播报 / 舞台特效节拍：快照前后对比的纯函数，重点核对时机、文案与不泄露秘密信息。
import type { MegaMinesweeperDeltaEventPayload, WerewolfSnapshot } from '@online/shared';
import { describe, expect, it } from 'vitest';
import { avalonBeats } from '../src/plugins/avalon/narration';
import { bubbleBeats, bubbleComboBeats } from '../src/plugins/bubble-battle/narration';
import { classicBeats } from '../src/plugins/classic-werewolf/narration';
import { drawGuessBeats } from '../src/plugins/draw-guess/narration';
import { CASCADE_MIN_CELLS, minesweeperBeats, minesweeperDeltaBeats } from '../src/plugins/mega-minesweeper/narration';
import { spyfallBeats } from '../src/plugins/spyfall/narration';
import { werewolfBeats, werewolfVerdictTitle } from '../src/plugins/werewolf/narration';
import type { StageBeat } from '../src/lib/stage-fx';
import {
  P0,
  P1,
  avalonPlayers,
  avalonSnapshot,
  bubblePlayer,
  bubbleSnapshot,
  classicPlayers,
  classicSnapshot,
  drawGuessSnapshot,
  minesweeperPlayer,
  minesweeperSnapshot,
  nick,
  pid,
  spyfallSnapshot,
  werewolfSnapshot,
} from './fixtures';

const speech = (beats: readonly StageBeat[]) => beats.map((b) => b.speak).filter(Boolean);
const cues = (beats: readonly StageBeat[]) => beats.map((b) => b.cue).filter(Boolean);
const banners = (beats: readonly StageBeat[]) => beats.flatMap((b) => (b.banner ? [b.banner] : []));

type Resolution = NonNullable<WerewolfSnapshot['resolutionResult']>;
const resolution = (extra: Partial<Resolution>): Resolution =>
  ({
    roundId: 'r1',
    finalBoard: [],
    swapHistory: [],
    voteBreakdown: [],
    voteTallies: {},
    deadPlayerIds: [],
    deadSeatIds: [],
    winningTeams: [],
    winnerPlayerIds: [],
    summaryZh: '结算',
    ...extra,
  }) as Resolution;

describe('一夜狼人杀', () => {
  const lobby = werewolfSnapshot();
  const night = werewolfSnapshot({ phase: 'NIGHT', roundId: 'r1', currentNightPhaseId: 'PHASE_WEREWOLVES', currentNightPhaseIndex: 0 });

  it('同一快照不出声', () => {
    expect(werewolfBeats(night, night)).toEqual([]);
  });

  it('入夜：打断旧播报、月蚀幕布与夜风钟声，随后延时唤醒狼人并配狼啸', () => {
    const beats = werewolfBeats(lobby, night);
    expect(beats[0]).toMatchObject({ speak: '天黑请闭眼', interrupt: true, cue: 'night_fall', banner: { theme: 'night', title: '天黑请闭眼' } });
    expect(beats[1]).toMatchObject({ speak: '狼人请睁眼', cue: 'wolf_howl' });
    expect(beats[1]!.delayMs).toBeGreaterThan(0);
  });

  it('夜晚日程推进：上一角色闭眼、下一角色睁眼', () => {
    const seer = { ...night, currentNightPhaseId: 'PHASE_SEER' as const, currentNightPhaseIndex: 1 };
    const beats = werewolfBeats(night, seer);
    expect(speech(beats)).toEqual(['狼人请闭眼。预言家请睁眼']);
    expect(cues(beats)).toEqual(['role_wake']);
    expect(beats[0]!.delayMs).toBeUndefined();
  });

  it('天亮与投票各有幕布与播报', () => {
    const day = werewolfSnapshot({ phase: 'DAY', roundId: 'r1' });
    expect(werewolfBeats(night, day)[0]).toMatchObject({ speak: '天亮了，请睁眼，开始自由讨论', cue: 'dawn_break', banner: { theme: 'dawn' } });
    const voting = werewolfSnapshot({ phase: 'VOTING', roundId: 'r1', phaseEndsAt: 1000 });
    expect(werewolfBeats(day, voting)[0]).toMatchObject({ speak: '请投出你怀疑的对象', cue: 'vote_lock', banner: { theme: 'vote', title: '进入公投放逐' } });
  });

  it('结算：胜者礼花号角，败者钟鸣；皮匠独胜单独播报；猎人连带先枪响', () => {
    const voting = werewolfSnapshot({ phase: 'VOTING', roundId: 'r1' });
    const villageWin = werewolfSnapshot({ phase: 'RESOLUTION', roundId: 'r1', resolutionResult: resolution({ winningTeams: ['STRAT_VILLAGE'], winnerPlayerIds: [P0] }) });
    expect(werewolfBeats(voting, villageWin)[0]).toMatchObject({ speak: '好人阵营获胜！', cue: 'victory_fanfare', confetti: 'full', banner: { theme: 'victory' } });

    const wolfWin = { ...villageWin, resolutionResult: resolution({ winningTeams: ['STRAT_WEREWOLF'], winnerPlayerIds: [P1] }) };
    const lost = werewolfBeats(voting, wolfWin)[0]!;
    expect(lost).toMatchObject({ speak: '狼人阵营获胜！', cue: 'defeat_toll' });
    expect(lost.confetti).toBeUndefined();

    const tanner = { ...villageWin, resolutionResult: resolution({ winningTeams: ['STRAT_TANNER'], winnerPlayerIds: [P1] }) };
    expect(werewolfVerdictTitle(tanner)).toBe('皮匠独自获胜！');

    const hunter = {
      ...villageWin,
      resolutionResult: resolution({ winningTeams: ['STRAT_VILLAGE'], winnerPlayerIds: [P0], hunterKillChain: [{} as never] }),
    };
    const beats = werewolfBeats(voting, hunter);
    expect(beats[0]).toMatchObject({ cue: 'gunshot', impact: { tone: 'red', shake: true }, interrupt: true });
    expect(beats[1]).toMatchObject({ banner: { theme: 'victory' }, delayMs: 650 });
    expect(beats[1]!.speak).toBeUndefined();
  });
});

describe('经典狼人杀', () => {
  const base = classicSnapshot({ roundId: 'r1', players: classicPlayers(6), deck: ['WEREWOLF', 'WEREWOLF', 'SEER', 'WITCH', 'GUARD', 'VILLAGER'] });

  it('第 N 夜入夜：血月幕布 + 夜风钟声，随后点名狼人与身份池里的神职', () => {
    const night = { ...base, phase: 'NIGHT' as const, dayNumber: 2, nightStep: 'WOLF_GUARD_SEER' as const };
    const beats = classicBeats({ ...base, phase: 'DAY_VOTE', dayNumber: 1 }, night);
    expect(beats[0]).toMatchObject({ speak: '第2夜，天黑请闭眼', cue: 'night_fall', banner: { theme: 'night', subtitle: '第 2 夜 · 血月升起' } });
    expect(beats[1]).toMatchObject({ speak: '狼人、守卫、预言家请睁眼', cue: 'wolf_howl' });
  });

  it('女巫步骤：前一步闭眼、女巫睁眼，配魔药冒泡', () => {
    const wolves = { ...base, phase: 'NIGHT' as const, dayNumber: 1, nightStep: 'WOLF_GUARD_SEER' as const };
    const witch = { ...wolves, nightStep: 'WITCH' as const };
    expect(classicBeats(wolves, witch)).toEqual([
      {
        speak: '狼人、守卫、预言家请闭眼。女巫请睁眼',
        clips: ['cw_close_wgs', 'cw_wake_witch'],
        tone: 'night',
        cue: 'potion_bubble',
      },
    ]);
  });

  it('天亮公布：有出局 / 平安夜两种副标题，用服务端公布文案播报', () => {
    const night = { ...base, phase: 'NIGHT' as const, dayNumber: 1, nightStep: 'WITCH' as const };
    const dead = { ...base, phase: 'DAWN_ANNOUNCE' as const, dayNumber: 1, dawnDeadPlayerIds: [pid(3)], dawnSummaryZh: '天亮了，昨晚 4 号出局' };
    expect(classicBeats(night, dead)[0]).toMatchObject({ speak: '天亮了，昨晚 4 号出局', cue: 'dawn_break', banner: { theme: 'dawn', subtitle: `昨晚 ${nick(3)} 出局` } });
    const peace = { ...dead, dawnDeadPlayerIds: [], dawnSummaryZh: null };
    expect(classicBeats(night, peace)[0]).toMatchObject({ speak: '天亮了，昨晚是平安夜', banner: { subtitle: '昨晚是平安夜' } });
  });

  it('公投结果缓冲与遗言环节：展示公投结果横幅不重复播报，再切入遗言播报', () => {
    const voting = { ...base, phase: 'DAY_VOTE' as const, dayNumber: 1 };
    const result = {
      ...voting,
      phase: 'VOTE_RESULT' as const,
      lastVoteSummaryZh: '公投结果：「丙」以 3 票被放逐！',
    };
    const resBeats = classicBeats(voting, result);
    expect(speech(resBeats)).toEqual(['公投结果：「丙」以 3 票被放逐！']);
    expect(banners(resBeats)).toEqual([
      { theme: 'vote', title: '公投结果', subtitle: '公投结果：「丙」以 3 票被放逐！' },
    ]);

    const lastWords = { ...result, phase: 'LAST_WORDS' as const, lastWordsPlayerId: pid(2) };
    const lwBeats = classicBeats(result, lastWords);
    expect(speech(lwBeats)).toEqual(['请丙发表遗言']);
    expect(banners(lwBeats)).toEqual([{ theme: 'vote', title: '遗言环节', subtitle: '请 丙 发表遗言' }]);
  });

  it('猎人开枪：进入时暗红警示与播报，开枪带走人时枪响 + 屏震', () => {
    const dawn = { ...base, phase: 'DAWN_ANNOUNCE' as const, dayNumber: 1 };
    const shoot = { ...dawn, phase: 'HUNTER_SHOOT' as const, activeHunterPlayerId: pid(2) };
    expect(classicBeats(dawn, shoot)[0]).toMatchObject({ speak: '猎人亮明身份，请开枪带走一名玩家', banner: { theme: 'danger', title: '猎人开枪' } });
    const after = { ...shoot, phase: 'DAY_DISCUSS' as const, players: classicPlayers(6, [5]) };
    const beats = classicBeats(shoot, after);
    expect(beats[0]).toMatchObject({ cue: 'gunshot', impact: { shake: true }, speak: `枪声响起，${nick(5)}被猎人带走` });
    // 压枪不开：没有新出局就没有枪响
    expect(cues(classicBeats(shoot, { ...after, players: classicPlayers(6) }))).not.toContain('gunshot');
  });

  it('投票小结先报、下一阶段排在其后（同批只打断一次由执行器保证）', () => {
    const vote = { ...base, phase: 'DAY_VOTE' as const, dayNumber: 1 };
    const night = { ...base, phase: 'NIGHT' as const, dayNumber: 2, nightStep: 'WOLF_GUARD_SEER' as const, lastVoteSummaryZh: '乙 被放逐' };
    expect(speech(classicBeats(vote, night)).slice(0, 2)).toEqual(['乙 被放逐', '第2夜，天黑请闭眼']);
  });

  it('平票对决与终局胜负', () => {
    const vote = { ...base, phase: 'DAY_VOTE' as const, dayNumber: 1 };
    expect(classicBeats(vote, { ...vote, phase: 'PK_VOTE' })[0]).toMatchObject({ banner: { title: '平票对决' }, cue: 'vote_lock' });
    const over = {
      ...vote,
      phase: 'GAME_OVER' as const,
      gameOver: {
        roundId: 'r1',
        winner: 'GOOD' as const,
        winReasonZh: '狼人全部出局',
        finalRoles: [{ playerId: P0, nickname: '甲', seatIndex: 0, roleId: 'SEER' as const, roleNameZh: '预言家', alive: true, deathDay: null, deathCause: null }],
        timeline: [],
      },
    };
    expect(classicBeats(vote, over)[0]).toMatchObject({ speak: '好人阵营获胜！', cue: 'victory_fanfare', confetti: 'full' });
  });
});

describe('阿瓦隆', () => {
  const players = avalonPlayers(5);
  const propose = avalonSnapshot({ phase: 'TEAM_PROPOSE', roundId: 'r1', players, leaderPlayerId: pid(1), teamSizeRequired: 2 });

  it('组队：圆桌钟声 + 点名队长与人数', () => {
    expect(avalonBeats(avalonSnapshot({ players }), propose)[0]).toMatchObject({ speak: `第1轮任务，请队长${nick(1)}提名2人车队`, cue: 'roundtable_bell' });
  });

  it('表决进入双剑交鸣；任务成功圣蓝光效，任务失败暗红碎裂', () => {
    const vote = { ...propose, phase: 'TEAM_VOTE' as const };
    expect(avalonBeats(propose, vote)[0]).toMatchObject({ cue: 'sword_vote' });

    const quest = { ...vote, phase: 'QUEST_VOTE' as const };
    const record = { questNumber: 1, teamSize: 2, leaderPlayerId: pid(1), teamPlayerIds: [pid(1), pid(2)], successCount: 2, failCount: 0, outcome: 'success' as const, twoFailsRequired: false };
    const ok = avalonBeats(quest, { ...propose, currentQuestNumber: 2, questHistory: [record], goodWins: 1 });
    expect(ok[0]).toMatchObject({ speak: '第1轮任务成功！', cue: 'quest_success', banner: { theme: 'quest_ok' } });

    const failed = avalonBeats(quest, { ...propose, currentQuestNumber: 2, questHistory: [{ ...record, successCount: 1, failCount: 1, outcome: 'fail' as const }], evilWins: 1 });
    expect(failed[0]).toMatchObject({ cue: 'quest_fail', impact: { tone: 'red', shake: true }, banner: { theme: 'danger', title: '第 1 轮任务遭到破坏' } });
  });

  it('刺杀阶段与刺客命中梅林', () => {
    const quest = { ...propose, phase: 'QUEST_VOTE' as const };
    expect(avalonBeats(quest, { ...quest, phase: 'ASSASSINATE' })[0]).toMatchObject({ cue: 'assassin_blade', banner: { theme: 'danger', title: '刺客现身' } });
    const assassinate = { ...quest, phase: 'ASSASSINATE' as const, myAlignment: 'good' as const };
    const over = {
      ...assassinate,
      phase: 'GAME_OVER' as const,
      gameOver: { winner: 'evil' as const, winnerLabelZh: '红方', winReason: 'ASSASSIN_HIT_MERLIN' as const, summaryZh: '', assassinPlayerId: pid(3), assassinTargetPlayerId: pid(0), revealedRoles: {} },
    };
    const beats = avalonBeats(assassinate, over);
    expect(beats[0]).toMatchObject({ cue: 'assassin_blade', speak: '刺客一击命中梅林！红方获胜！' });
    expect(beats[1]).toMatchObject({ cue: 'defeat_toll', banner: { theme: 'victory', title: '红方获胜！' } });
  });
});

describe('大屏扫雷', () => {
  const delta = (extra: Partial<MegaMinesweeperDeltaEventPayload>): MegaMinesweeperDeltaEventPayload =>
    ({
      roundId: 'r1',
      mode: 'territory',
      action: 'reveal',
      actorPlayerId: P0,
      actorNickname: '甲',
      actorColorIndex: 0,
      pointsDelta: 1,
      changedCells: [],
      explosion: null,
      wrongFlag: null,
      boardProgress: {} as never,
      players: [],
      timestamp: 10_000,
      ...extra,
    }) as MegaMinesweeperDeltaEventPayload;

  it('只对本人操作出声：单格 / 泛洪 / 插旗 / 误标', () => {
    expect(minesweeperDeltaBeats(delta({ actorPlayerId: P1 }), P0)).toEqual([]);
    expect(cues(minesweeperDeltaBeats(delta({ changedCells: [{} as never] }), P0))).toEqual(['mine_reveal']);
    const flood = minesweeperDeltaBeats(delta({ changedCells: Array.from({ length: CASCADE_MIN_CELLS + 3 }, () => ({}) as never) }), P0);
    expect(flood).toEqual([{ cue: 'mine_cascade', cueStrength: CASCADE_MIN_CELLS + 3 }]);
    expect(cues(minesweeperDeltaBeats(delta({ action: 'flag_correct' }), P0))).toEqual(['mine_flag']);
    expect(cues(minesweeperDeltaBeats(delta({ action: 'flag_wrong' }), P0))).toEqual(['mine_wrong_flag']);
  });

  it('踩雷：爆炸音效 + 屏震 + 按眩晕时长播报', () => {
    const beats = minesweeperDeltaBeats(
      delta({ action: 'mine_exploded', explosion: { idx: 0, row: 0, col: 0, playerId: P0, stunnedUntil: 15_000 } }),
      P0,
    );
    expect(beats).toEqual([
      {
        cue: 'mine_explode',
        impact: { tone: 'red', shake: true },
        speak: '踩到地雷，眩晕5秒',
        clips: ['ms_mine_exploded'],
        dynamic: true,
        persona: 'party',
        interrupt: true,
        tone: 'danger',
      },
    ]);
  });

  it('开局播报与冠军揭晓', () => {
    const lobby = minesweeperSnapshot({ phase: 'LOBBY', roundId: null });
    const playing = minesweeperSnapshot();
    expect(minesweeperBeats(lobby, playing)[0]).toMatchObject({ speak: '扫雷竞技开始！', banner: { theme: 'quest_ok' } });
    const result = minesweeperSnapshot({ phase: 'RESULT', winnerPlayerIds: [P0], players: [minesweeperPlayer(0), minesweeperPlayer(1)] });
    expect(minesweeperBeats(playing, result)[0]).toMatchObject({ speak: '对局结束，冠军是甲！', confetti: 'full', banner: { title: '你是冠军！' } });
  });
});

describe('火拼泡泡龙', () => {
  it('开局、本人出局与冠军揭晓', () => {
    const lobby = bubbleSnapshot();
    const playing = bubbleSnapshot({ phase: 'PLAYING', roundId: 'r1' });
    expect(bubbleBeats(lobby, playing)[0]).toMatchObject({ speak: '火拼泡泡龙开始' });
    const out = { ...playing, players: [bubblePlayer(0, { alive: false }), bubblePlayer(1)] };
    expect(bubbleBeats(playing, out)[0]).toMatchObject({ cue: 'defeat_toll', pop: { text: '出局' } });
    const result = bubbleSnapshot({
      phase: 'RESULT',
      roundId: 'r1',
      winnerPlayerId: P1,
      rankings: [{ rank: 1, playerId: P1, nickname: '乙', colorIndex: 1, alive: true, score: 10, maxCombo: 3, poppedTotal: 9, droppedTotal: 2 }],
    });
    expect(bubbleBeats(playing, result)[0]).toMatchObject({ speak: '对局结束，冠军是乙！', confetti: 'light', banner: { title: '乙 夺冠' } });
  });

  it('3 连击以上点亮剧场连击光晕', () => {
    expect(bubbleComboBeats(2)).toEqual([]);
    expect(bubbleComboBeats(4)[0]).toMatchObject({ pop: { text: '4 连击！', tone: 'gold' }, impact: { tone: 'gold' } });
  });
});

describe('谁是间谍', () => {
  const discussing = spyfallSnapshot({ phase: 'DISCUSSING', roundId: 'r1', myRole: 'CIVILIAN' });

  it('开局与发起指认（悬疑鼓点 + 红色脉冲），指认未通过继续审讯', () => {
    expect(spyfallBeats(spyfallSnapshot(), discussing)[0]).toMatchObject({ cue: 'role_wake', banner: { title: '审讯开始' } });
    const accusation = {
      accuserPlayerId: P0,
      accuserNickname: '甲',
      targetPlayerId: P1,
      targetNickname: '乙',
      eligibleVoterIds: [],
      agreedPlayerIds: [],
      disagreedPlayerIds: [],
      endsAt: 0,
    };
    const accusing = { ...discussing, phase: 'ACCUSING' as const, activeAccusation: accusation };
    expect(spyfallBeats(discussing, accusing)[0]).toMatchObject({ speak: '甲指认乙是间谍，请表决', cue: 'spy_alert', impact: { tone: 'red' } });
    expect(speech(spyfallBeats(accusing, discussing))).toEqual(['指认未通过，审讯继续']);
  });

  it('揭晓：好人揪出间谍时好人方获胜礼花', () => {
    const res = {
      roundId: 'r1',
      winner: 'CIVILIANS' as const,
      winReasonZh: '成功指认间谍',
      realLocation: { id: 'x', nameZh: '某地' } as never,
      spyPlayerId: P1,
      spyNickname: '乙',
      guessedLocation: null,
      accusedPlayerId: P1,
      allRoles: [],
    };
    const beats = spyfallBeats(discussing, { ...discussing, phase: 'RESOLUTION', resolution: res });
    expect(beats[0]).toMatchObject({ speak: '揪出间谍乙，好人获胜！', cue: 'victory_fanfare', confetti: 'full' });
  });
});

describe('你画我猜', () => {
  const drawing = drawGuessSnapshot({
    phase: 'DRAWING',
    roundId: 'r1',
    turnIndex: 0,
    currentDrawerId: P1,
    currentDrawerNickname: '乙',
    mySecretWord: null,
    scores: [
      { rank: 1, playerId: P0, nickname: '甲', score: 0, guessedCount: 0 },
      { rank: 2, playerId: pid(2), nickname: '丙', score: 0, guessedCount: 0 },
    ],
  });

  it('有人猜中：叮咚 + 金色飘字，不含题目（含最后一名猜中者直切揭晓的瞬间）', () => {
    const beats = drawGuessBeats(drawing, { ...drawing, guessedPlayerIds: [pid(2)] });
    expect(beats).toEqual([{ cue: 'guess_hit', impact: { tone: 'gold' }, pop: { text: '丙 猜中了！', tone: 'gold' } }]);
    expect(drawGuessBeats(drawing, { ...drawing, guessedPlayerIds: [P0] })[0]!.pop?.text).toBe('你猜中了！');
    const lastHitReveal = drawGuessBeats(drawing, {
      ...drawing,
      phase: 'TURN_REVEAL',
      guessedPlayerIds: [P0],
      revealedWord: { id: 'w1', text: '大熊猫', category: 'animal' as never },
    });
    expect(lastHitReveal[0]).toEqual({ cue: 'guess_hit', impact: { tone: 'gold' }, pop: { text: '你猜中了！', tone: 'gold' } });
    expect(speech(lastHitReveal)).toEqual(['本轮答案是大熊猫']);
  });

  it('画手视角的播报也绝不读出题目；揭晓阶段才读答案', () => {
    const secret = { id: 'w1', text: '大熊猫', category: 'animal' as never };
    const choosing = drawGuessSnapshot({ phase: 'CHOOSING_WORD', roundId: 'r1', turnIndex: 1, isMyTurnToDraw: true, candidateWords: [secret] });
    const myDrawing = { ...choosing, phase: 'DRAWING' as const, mySecretWord: secret };
    const before = [...drawGuessBeats(drawing, choosing), ...drawGuessBeats(choosing, myDrawing)];
    expect(speech(before).join('')).not.toContain('大熊猫');
    expect(speech(before)).toEqual(['新一轮开始，轮到你作画，请选词', '开始作画']);
    const reveal = { ...myDrawing, phase: 'TURN_REVEAL' as const, revealedWord: secret };
    expect(speech(drawGuessBeats(myDrawing, reveal))).toEqual(['本轮答案是大熊猫']);
  });

  it('终局冠军', () => {
    const over = { ...drawing, phase: 'GAME_OVER' as const };
    expect(banners(drawGuessBeats(drawing, over))).toEqual([{ theme: 'victory', title: '你是冠军！', subtitle: '全场最佳' }]);
  });
});
