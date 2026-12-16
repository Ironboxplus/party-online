import {
  AVALON_MAX_CONSECUTIVE_REJECTIONS,
  AVALON_ROLE_DICTIONARY,
  AVALON_ROLE_IDS,
  BUBBLE_BATTLE_DIFFICULTIES,
  BUBBLE_DIFFICULTY_CONFIGS,
  BUBBLE_NORMAL_COLORS,
  BUBBLE_VISUAL_META,
  CLASSIC_ROLE_DICTIONARY,
  CLASSIC_ROLE_IDS,
  MEGA_MINESWEEPER_RACE_MINE_PENALTY,
  MEGA_MINESWEEPER_SCORE_CORRECT_FLAG,
  MEGA_MINESWEEPER_TERRITORY_MINE_PENALTY,
  PLAYABLE_GAME_IDS,
  ROLE_DICTIONARY,
  type PlayableGameId,
} from '@online/shared';
import { describe, expect, it } from 'vitest';
import { GAME_GUIDES, GUIDE_TABS, SOUND_TIP, guideOf, oneNightSkillOf, type GameGuideDef } from '../src/lib/game-guides';
import { loadSeenGuides, markGuideSeen } from '../src/lib/guide-progress';
import { serverMuteCopy, serverMuteKindOf } from '../src/lib/media-policy-text';
import type { KeyValueStorage } from '../src/net/credentials';

/** 禁用词按码位拼出，测试源码里同样不出现原字。 */
const FORBIDDEN = [String.fromCodePoint(0x724c), String.fromCodePoint(0x6251, 0x514b), String.fromCodePoint(0x5361, 0x6c60)];

const allText = (g: GameGuideDef): string[] => [
  g.title,
  g.players,
  g.intro,
  g.background,
  g.overview,
  ...g.quickSteps.flatMap((s) => [s.title, s.detail]),
  ...g.roles.flatMap((r) => [r.name, r.camp, r.skill]),
  ...g.keyRules.flatMap((r) => [r.question, r.answer]),
  ...g.voiceAndChatTips.map((t) => t.text),
];

const rulesText = (g: GameGuideDef) => g.keyRules.map((r) => `${r.question}${r.answer}`).join('\n');

describe('教程覆盖', () => {
  it('四个分页依次是快速流程 / 身份图鉴 / 胜负与答疑 / 语音与聊天', () => {
    expect(GUIDE_TABS.map((t) => t.label)).toEqual(['快速流程', '身份图鉴', '胜负与答疑', '语音与聊天']);
  });

  it('教程与可玩游戏一一对应，七款游戏全部覆盖', () => {
    expect(Object.keys(GAME_GUIDES).sort()).toEqual([...PLAYABLE_GAME_IDS].sort());
    for (const id of ['avalon', 'bubble-battle', 'mega-minesweeper'] as const) expect(PLAYABLE_GAME_IDS).toContain(id);
    expect(PLAYABLE_GAME_IDS).toHaveLength(7);
  });

  it('每款可玩游戏都有教程，且每个分页都有内容', () => {
    for (const id of PLAYABLE_GAME_IDS) {
      const g = guideOf(id);
      expect(g?.gameId).toBe(id);
      expect(g!.background.length).toBeGreaterThanOrEqual(25);
      expect(g!.overview.length).toBeGreaterThanOrEqual(35);
      expect(g!.quickSteps.length).toBeGreaterThanOrEqual(3);
      expect(g!.roles.length).toBeGreaterThanOrEqual(2);
      expect(g!.keyRules.length).toBeGreaterThanOrEqual(3);
      expect(g!.voiceAndChatTips.length).toBeGreaterThanOrEqual(2);
    }
    expect(guideOf('unknown-game')).toBeNull();
    expect(guideOf(null)).toBeNull();
  });

  it('七款游戏的语音与聊天分页都讲清顶栏声音设置，且关闭语音不影响字幕与通话', () => {
    expect(SOUND_TIP.kind).toBe('sound');
    for (const key of ['法官语音播报', '游戏音效', '主音量', '字幕', '语音通话']) expect(SOUND_TIP.text).toContain(key);
    for (const id of PLAYABLE_GAME_IDS) expect(GAME_GUIDES[id].voiceAndChatTips).toContain(SOUND_TIP);
    expect(GAME_GUIDES['bubble-battle'].voiceAndChatTips.some((t) => t.text.includes('「游戏音效」是同一个开关'))).toBe(true);
  });

  it('全部文案为中文：不含禁用词，也不含连续英文字母', () => {
    for (const g of Object.values(GAME_GUIDES)) {
      for (const text of allText(g)) {
        for (const word of FORBIDDEN) expect(text).not.toContain(word);
        expect(text).not.toMatch(/[A-Za-z]{2,}/);
      }
    }
  });
});

describe('一夜终极狼人杀', () => {
  const g = GAME_GUIDES['one-night-werewolf'];

  it('身份图鉴覆盖全部 11 个角色，名称与阵营取自共享角色表', () => {
    expect(g.roles.map((r) => r.id).sort()).toEqual(Object.keys(ROLE_DICTIONARY).sort());
    for (const r of g.roles) {
      const def = ROLE_DICTIONARY[r.id as keyof typeof ROLE_DICTIONARY];
      expect(r.name).toBe(def.nameZh);
      expect(r.camp).toBe(def.teamNameZh);
    }
    expect(oneNightSkillOf('DRUNK')).toContain('中央席');
  });

  it('答疑讲清中央席 1 / 2 / 3：未发身份、只有孤狼 / 预言家 / 酒鬼能互动、不可投票', () => {
    const text = rulesText(g);
    expect(text).toContain('中央席 1 / 2 / 3');
    expect(text).toContain('未发给任何玩家');
    for (const role of ['孤狼', '预言家', '酒鬼']) expect(text).toContain(role);
    expect(text).toContain('不可投票');
  });

  it('答疑讲清无狼局：平票、全员存活即好人获胜', () => {
    const rule = g.keyRules.find((r) => r.question.includes('无狼局'));
    expect(rule?.answer).toContain('平票');
    expect(rule?.answer).toContain('全员存活');
  });
});

describe('经典多夜狼人杀', () => {
  const g = GAME_GUIDES['classic-werewolf'];

  it('身份图鉴覆盖全部 6 个角色', () => {
    expect(g.roles.map((r) => r.id).sort()).toEqual([...CLASSIC_ROLE_IDS].sort());
    for (const r of g.roles) expect(r.name).toBe(CLASSIC_ROLE_DICTIONARY[r.id as keyof typeof CLASSIC_ROLE_DICTIONARY].nameZh);
  });

  it('答疑讲清屠边、守卫禁连守、同守同救、毒杀禁开枪、警长 1.5 票与移交、亡灵静音', () => {
    const text = rulesText(g);
    for (const key of ['屠边', '连续两晚', '同守同救', '毒杀时不能开枪', '1.5 票', '移交', '服务端自动静音']) expect(text).toContain(key);
  });

  it('语音提示包含亡灵观战静音说明', () => {
    expect(g.voiceAndChatTips.some((t) => t.kind === 'dead' && t.text.includes('亡灵观战静音 · 仅可收听'))).toBe(true);
  });
});

/** 新三款游戏的答疑必须分别讲清手机触控与电脑键鼠两套操作；手机说明不能依赖右键、中键或悬停。 */
describe('手机与电脑两套操作说明', () => {
  const ruleOf = (id: PlayableGameId, q: string) => GAME_GUIDES[id].keyRules.find((r) => r.question === q)?.answer ?? '';

  for (const id of ['avalon', 'bubble-battle', 'mega-minesweeper'] as const) {
    it(`${GAME_GUIDES[id].title}：手机与电脑操作各有一条答疑`, () => {
      const mobile = ruleOf(id, '手机怎么操作？');
      const desktop = ruleOf(id, '电脑怎么操作？');
      expect(mobile.length).toBeGreaterThan(20);
      expect(desktop.length).toBeGreaterThan(20);
      for (const word of ['右键', '中键', '悬停', '滚轮']) expect(mobile).not.toContain(word);
      expect(desktop).toMatch(/鼠标|左键/);
    });
  }

  it('泡泡龙与扫雷讲清手势和快捷键', () => {
    const bubbleMobile = ruleOf('bubble-battle', '手机怎么操作？');
    for (const key of ['拖动瞄准', '松手', '交换', '发射']) expect(bubbleMobile).toContain(key);
    const bubbleDesk = ruleOf('bubble-battle', '电脑怎么操作？');
    for (const key of ['左键发射', '右键', 'A / D', '空格', '回车']) expect(bubbleDesk).toContain(key);
    const mineMobile = ruleOf('mega-minesweeper', '手机怎么操作？');
    for (const key of ['长按', '双指', '插旗', '快开']) expect(mineMobile).toContain(key);
    const mineDesk = ruleOf('mega-minesweeper', '电脑怎么操作？');
    for (const key of ['右键插旗', '中键', '双击', '滚轮', '空格']) expect(mineDesk).toContain(key);
  });
});

describe('阿瓦隆', () => {
  const g = GAME_GUIDES.avalon;

  it('身份图鉴覆盖全部 8 个角色，名称与阵营取自共享角色表，红方用朱红外环', () => {
    expect(g.roles.map((r) => r.id)).toEqual([...AVALON_ROLE_IDS]);
    for (const r of g.roles) {
      const def = AVALON_ROLE_DICTIONARY[r.id as keyof typeof AVALON_ROLE_DICTIONARY];
      expect(r.name).toBe(def.nameZh);
      expect(r.camp).toBe(def.campLabelZh);
      expect(r.tone).toBe(def.alignment === 'evil' ? 'wolf' : 'village');
      expect(r.skill).toContain(def.visionHintZh);
    }
  });

  it('答疑讲清第 4 轮两张失败票、连续否决、刺杀与湖中仙女', () => {
    const text = rulesText(g);
    for (const key of ['2败', `连续 ${AVALON_MAX_CONSECUTIVE_REJECTIONS} 次`, '刺中梅林', '湖中仙女', '7 人及以上', '平票视为否决']) expect(text).toContain(key);
  });
});

describe('火拼泡泡龙', () => {
  const g = GAME_GUIDES['bubble-battle'];

  it('图鉴列出普通泡泡六色与三种特殊泡泡，名称取自共享表', () => {
    expect(g.roles.map((r) => r.id)).toEqual(['normal', 'bomb', 'rainbow', 'ice']);
    const normal = g.roles[0]!;
    for (const c of BUBBLE_NORMAL_COLORS) expect(normal.skill).toContain(BUBBLE_VISUAL_META[c].labelZh);
    for (const kind of ['bomb', 'rainbow', 'ice'] as const) expect(g.roles.find((r) => r.id === kind)?.name).toBe(BUBBLE_VISUAL_META[kind].labelZh);
    expect(g.roles.find((r) => r.id === 'ice')?.skill).toContain('冰冻 6 秒');
  });

  it('答疑覆盖三种难度、攻击抵消与淘汰排名', () => {
    const text = rulesText(g);
    for (const d of BUBBLE_BATTLE_DIFFICULTIES) expect(text).toContain(BUBBLE_DIFFICULTY_CONFIGS[d].labelZh);
    for (const key of ['抵消', '预警', '危险线', '越晚淘汰']) expect(`${text}${g.quickSteps.map((s) => s.detail).join('')}`).toContain(key);
  });
});

describe('大屏竞技扫雷', () => {
  const g = GAME_GUIDES['mega-minesweeper'];

  it('图鉴列出翻开 / 插旗 / 快开 / 地雷，分值取自共享常量', () => {
    expect(g.roles.map((r) => r.id)).toEqual(['reveal', 'flag', 'chord', 'mine']);
    expect(g.roles.find((r) => r.id === 'flag')?.skill).toContain(`加 ${MEGA_MINESWEEPER_SCORE_CORRECT_FLAG} 分`);
    const mine = g.roles.find((r) => r.id === 'mine')?.skill ?? '';
    expect(mine).toContain(`扣 ${Math.abs(MEGA_MINESWEEPER_TERRITORY_MINE_PENALTY)} 分`);
    expect(mine).toContain(`扣 ${Math.abs(MEGA_MINESWEEPER_RACE_MINE_PENALTY)} 分`);
  });

  it('讲清两种模式的区别与竞速赛的安全起点', () => {
    const text = `${rulesText(g)}${g.quickSteps.map((s) => s.detail).join('')}`;
    for (const key of ['阵地战', '竞速赛', '推荐起点', '3×3']) expect(text).toContain(key);
  });
});

describe('新手速览记录', () => {
  const memory = (): KeyValueStorage => {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  };

  it('按游戏分别记录是否看过，重复标记不重复存', () => {
    const s = memory();
    expect(loadSeenGuides(s).size).toBe(0);
    markGuideSeen(s, 'classic-werewolf');
    markGuideSeen(s, 'classic-werewolf');
    const seen = markGuideSeen(s, 'spyfall');
    expect([...seen].sort()).toEqual(['classic-werewolf', 'spyfall']);
    expect(loadSeenGuides(s).has('one-night-werewolf')).toBe(false);
  });

  it('存储内容损坏或不是数组时当作没看过', () => {
    const broken = (raw: string): KeyValueStorage => ({ ...memory(), getItem: () => raw });
    expect(loadSeenGuides(broken('{不是 JSON')).size).toBe(0);
    expect(loadSeenGuides(broken('{"spyfall":true}')).size).toBe(0);
  });
});

describe('服务端禁言原因文案', () => {
  it('夜晚全员禁言与出局亡灵静音分开表述', () => {
    expect(serverMuteKindOf('NIGHT_MUTE')).toBe('night');
    expect(serverMuteKindOf('DEAD_SPECTATOR_MUTE')).toBe('dead');
    expect(serverMuteKindOf(null)).toBe('other');
    expect(serverMuteCopy('DEAD_SPECTATOR_MUTE').badge).toBe('亡灵观战静音 · 仅可收听');
    expect(serverMuteCopy('NIGHT_MUTE').detail).toContain('天亮后');
    expect(serverMuteCopy('DEAD_SPECTATOR_MUTE').detail).not.toBe(serverMuteCopy('NIGHT_MUTE').detail);
  });
});
