import { CLASSIC_ROLE_DICTIONARY, CLASSIC_ROLE_IDS, PLAYABLE_GAME_IDS, ROLE_DICTIONARY } from '@online/shared';
import { describe, expect, it } from 'vitest';
import { GAME_GUIDES, GUIDE_TABS, guideOf, oneNightSkillOf, type GameGuideDef } from '../src/lib/game-guides';
import { loadSeenGuides, markGuideSeen } from '../src/lib/guide-progress';
import { serverMuteCopy, serverMuteKindOf } from '../src/lib/media-policy-text';
import type { KeyValueStorage } from '../src/net/credentials';

/** 禁用词按码位拼出，测试源码里同样不出现原字。 */
const FORBIDDEN = [String.fromCodePoint(0x724c), String.fromCodePoint(0x6251, 0x514b), String.fromCodePoint(0x5361, 0x6c60)];

const allText = (g: GameGuideDef): string[] => [
  g.title,
  g.players,
  g.intro,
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

  it('每款可玩游戏都有教程，且每个分页都有内容', () => {
    for (const id of PLAYABLE_GAME_IDS) {
      const g = guideOf(id);
      expect(g?.gameId).toBe(id);
      expect(g!.quickSteps.length).toBeGreaterThanOrEqual(3);
      expect(g!.roles.length).toBeGreaterThanOrEqual(2);
      expect(g!.keyRules.length).toBeGreaterThanOrEqual(3);
      expect(g!.voiceAndChatTips.length).toBeGreaterThanOrEqual(2);
    }
    expect(guideOf('unknown-game')).toBeNull();
    expect(guideOf(null)).toBeNull();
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
