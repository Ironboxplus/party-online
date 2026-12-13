/**
 * 「你画我猜（Draw & Guess）」共享领域定义：
 * - 126 个接地气中文趣味词库（6 大类别）；
 * - 矢量画笔笔迹 Schema（归一化坐标 0..1，限制点数与笔数上限防刷爆）；
 * - 阶段、竞速防剧透快照与命令载荷 Schema。
 */

import { z } from 'zod';
import type { GamePluginMetadata } from './plugin.js';

export const DRAW_GUESS_GAME_ID = 'draw-guess' as const;

export const DRAW_GUESS_META: GamePluginMetadata = {
  id: DRAW_GUESS_GAME_ID,
  name: '你画我猜',
  subtitle: '2–8 人 · 实时矢量画板 · 竞速猜词',
  description:
    '轮流选词执笔创作，全房毫秒级同步矢量画板；猜词越快得分越高，内置防剧透打码与语音爆笑互动。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 2,
  maxPlayers: 8,
  recommendedPlayers: 4,
  estimatedMinutes: 10,
  supportsVoice: true,
  mediaCapabilities: {
    audio: true,
    video: false,
    screenShare: false,
    dataChannel: false,
  },
};

export const DRAW_GUESS_CATEGORIES = [
  '动物',
  '美食',
  '日常物品',
  '趣味动作',
  '奇幻科幻',
  '地标场景',
] as const;

export type DrawGuessCategory = (typeof DRAW_GUESS_CATEGORIES)[number];

export interface DrawGuessWord {
  readonly id: string;
  readonly text: string;
  readonly category: DrawGuessCategory;
}

const RAW_WORD_BANK: Record<DrawGuessCategory, readonly string[]> = {
  动物: [
    '大熊猫',
    '企鹅',
    '长颈鹿',
    '河豚',
    '变色龙',
    '考拉',
    '章鱼',
    '火烈鸟',
    '穿山甲',
    '羊驼',
    '刺猬',
    '树懒',
    '孔雀',
    '水豚',
    '霸王龙',
    '海马',
    '猫头鹰',
    '袋鼠',
    '鲸鱼',
    '小龙虾',
    '柴犬',
    '仓鼠',
  ],
  美食: [
    '鸳鸯火锅',
    '冰糖葫芦',
    '煎饼果子',
    '珍珠奶茶',
    '小笼包',
    '螺蛳粉',
    '烤冷面',
    '臭豆腐',
    '麻婆豆腐',
    '北京烤鸭',
    '提拉米苏',
    '披萨',
    '抹茶冰淇淋',
    '关东煮',
    '蛋挞',
    '羊肉串',
    '肉夹馍',
    '酸菜鱼',
    '油条',
    '寿司',
    '汉堡包',
    '彩虹蛋糕',
  ],
  日常物品: [
    '扫地机器人',
    '蓝牙耳机',
    '保温杯',
    '折叠伞',
    '充电宝',
    '平衡车',
    '机械键盘',
    '筋膜枪',
    '电饭煲',
    '拍立得',
    '魔方',
    '电风扇',
    '指甲剪',
    '订书机',
    '暖手宝',
    '防晒霜',
    '行李箱',
    '晾衣架',
    '猫砂盆',
    '空气炸锅',
    '显微镜',
    '沙漏',
  ],
  趣味动作: [
    '摸鱼打盹',
    '熬夜加班',
    '蹦迪摇摆',
    '抓娃娃',
    '放风筝',
    '踩滑板',
    '撸猫吸狗',
    '倒立洗头',
    '跳广场舞',
    '双人骑车',
    '掰手腕',
    '吹泡泡',
    '打喷嚏',
    '吃瓜围观',
    '闭眼许愿',
    '挤早高峰',
    '抢红包',
    '拍毕业照',
    '举铁健身',
    '滑冰摔跤',
  ],
  奇幻科幻: [
    '飞碟外星人',
    '时空穿梭机',
    '机械恐龙',
    '魔法扫帚',
    '喷火巨龙',
    '隐身斗篷',
    '赛博义眼',
    '星际战舰',
    '占卜水晶球',
    '幽灵海盗船',
    '光剑对决',
    '独角兽',
    '月宫玉兔',
    '筋斗云',
    '宇宙黑洞',
    '像素怪兽',
    '浮空城堡',
    '机甲战士',
    '时间暂停表',
    '梦境捕手',
  ],
  地标场景: [
    '长城烽火台',
    '埃菲尔铁塔',
    '摩天轮夜景',
    '海边灯塔',
    '樱花校园',
    '沙漠绿洲',
    '火山喷发',
    '雪山木屋',
    '热带雨林',
    '海底珊瑚礁',
    '太空电梯',
    '古镇拱桥',
    '露天电影院',
    '霓虹夜市',
    '风车草原',
    '埃及金字塔',
    '火箭发射台',
    '冰雪城堡',
    '云端热气球',
    '海底沉船',
  ],
};

export const DRAW_GUESS_WORDS: readonly DrawGuessWord[] = (() => {
  const result: DrawGuessWord[] = [];
  let seq = 1;
  for (const category of DRAW_GUESS_CATEGORIES) {
    for (const text of RAW_WORD_BANK[category]) {
      result.push({
        id: `word-${seq}`,
        text,
        category,
      });
      seq += 1;
    }
  }
  return result;
})();

export function findDrawGuessWord(id: string): DrawGuessWord | undefined {
  return DRAW_GUESS_WORDS.find((w) => w.id === id);
}

// ============================================================
// 矢量笔迹 Schema 与安全上限
// ============================================================

export const DRAW_MAX_POINTS_PER_STROKE = 256;
export const DRAW_MAX_STROKES_PER_TURN = 400;

export const drawPointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
});

export type DrawPoint = z.infer<typeof drawPointSchema>;

export const drawStrokeSchema = z.object({
  id: z.string().trim().min(1).max(64),
  tool: z.enum(['pen', 'eraser']),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  width: z.number().finite().min(1).max(32),
  points: z.array(drawPointSchema).min(1).max(DRAW_MAX_POINTS_PER_STROKE),
});

export type DrawStroke = z.infer<typeof drawStrokeSchema>;

// ============================================================
// 阶段、消息与快照定义
// ============================================================

export const DRAW_GUESS_PHASES = [
  'LOBBY',
  'CHOOSING_WORD',
  'DRAWING',
  'TURN_REVEAL',
  'GAME_OVER',
] as const;

export type DrawGuessPhase = (typeof DRAW_GUESS_PHASES)[number];

export const DRAW_GUESS_PHASE_LABELS: Record<DrawGuessPhase, string> = {
  LOBBY: '准备大厅',
  CHOOSING_WORD: '画手选词',
  DRAWING: '你画我猜',
  TURN_REVEAL: '本轮揭晓',
  GAME_OVER: '总分排行',
};

export interface DrawGuessFeedEntry {
  readonly id: string;
  readonly kind: 'guess' | 'correct' | 'system';
  readonly playerId: string | null;
  readonly nickname: string | null;
  readonly text: string;
  readonly pointsAwarded?: number;
  readonly masked?: boolean;
  readonly timestamp: number;
}

export interface DrawGuessScoreEntry {
  readonly rank: number;
  readonly playerId: string;
  readonly nickname: string;
  readonly score: number;
  readonly guessedCount: number;
}

export interface DrawGuessSnapshot {
  readonly phase: DrawGuessPhase;
  readonly roundId: string | null;
  readonly turnIndex: number;
  readonly totalTurns: number;
  readonly currentDrawerId: string | null;
  readonly currentDrawerNickname: string | null;
  readonly phaseStartedAt: number | null;
  readonly phaseEndsAt: number | null;
  readonly myPlayerId: string;
  readonly isMyTurnToDraw: boolean;
  /** 仅画手在 CHOOSING_WORD 阶段可见 3 个候选词，其他玩家恒为 [] */
  readonly candidateWords: readonly DrawGuessWord[];
  /** 仅画手在 DRAWING 阶段可见当前答案词，非画手恒为 null */
  readonly mySecretWord: DrawGuessWord | null;
  /** 仅 TURN_REVEAL 阶段公开揭晓的本轮答案 */
  readonly revealedWord: DrawGuessWord | null;
  /** 过半时间后向全房公开的防剧透线索（字数与类别） */
  readonly hintRevealed: boolean;
  readonly wordLengthHint: number | null;
  readonly wordCategoryHint: DrawGuessCategory | null;
  /** 当前回合完整矢量画布笔迹（用于新进/重连玩家 100% 恢复画板） */
  readonly strokes: readonly DrawStroke[];
  readonly guessedPlayerIds: readonly string[];
  readonly recentGuesses: readonly DrawGuessFeedEntry[];
  readonly scores: readonly DrawGuessScoreEntry[];
  readonly [key: string]: unknown;
}

// ============================================================
// DrawGuess 命令载荷 Zod Schema
// ============================================================

export const drawGuessStartRoundPayloadSchema = z.object({
  roundsPerPlayer: z.number().int().min(1).max(3).optional(),
});

export const drawGuessChooseWordPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  turnIndex: z.number().int().min(0),
  wordId: z.string().trim().min(1).max(64),
});

export const drawGuessStrokePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  turnIndex: z.number().int().min(0),
  stroke: drawStrokeSchema,
});

export const drawGuessTurnRefPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  turnIndex: z.number().int().min(0),
});

export const drawGuessSubmitGuessPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  turnIndex: z.number().int().min(0),
  text: z
    .string()
    .transform((v) => v.trim())
    .pipe(z.string().min(1).max(40)),
});

export const drawGuessReturnToLobbyPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
});
