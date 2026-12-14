/**
 * 「大屏竞技扫雷（Mega Minesweeper）」共享领域模型、计分算法与协议 Schema。
 *
 * 支持两种竞技模式（2–12 人）：
 * - territory（默认主推）：全员共享一张超大雷盘抢占地盘，精准插旗排雷 +5 分、误标安全格 -2 分清连击、
 *   踩雷爆裂眩晕 5 秒 -8 分，实时光标与增量 delta 广播；
 * - race：全员同种子独立雷盘极速竞速，踩雷眩晕 3 秒 -5 分，率先 100% 清盘或限时进度/总分最高者夺冠。
 *
 * 严格零透视安全边界：
 * - 发往客户端的 MegaMinesweeperCellView 紧凑数组对未翻开格子仅暴露 `{ s: 'H' }`，绝不含地雷布尔值；
 * - 全部雷位索引仅在结算阶段（RESULT）通过 `revealedMineIndices` 公开复盘。
 */

import { z } from 'zod';
import type { GamePluginMetadata } from './plugin.js';

export const MEGA_MINESWEEPER_GAME_ID = 'mega-minesweeper' as const;

export const MEGA_MINESWEEPER_META: GamePluginMetadata = {
  id: MEGA_MINESWEEPER_GAME_ID,
  name: '大屏竞技扫雷',
  subtitle: '2–12 人 · 共享大雷区抢地盘 · 实时光标与极速竞速',
  description:
    '支持 2 至 12 人同屏实时抢占超大共享雷区，首步 3×3 安全区展开、精准插旗排雷加分、踩雷爆裂眩晕，亦可开启同种子极速竞速对决。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 2,
  maxPlayers: 12,
  recommendedPlayers: 4,
  estimatedMinutes: 5,
  supportsVoice: true,
  mediaCapabilities: {
    audio: true,
    video: false,
    screenShare: false,
    dataChannel: false,
  },
};

// ============================================================
// 模式、尺寸预设与计分常量
// ============================================================

export const MEGA_MINESWEEPER_MODES = ['territory', 'race'] as const;
export type MegaMinesweeperMode = (typeof MEGA_MINESWEEPER_MODES)[number];

export const MEGA_MINESWEEPER_MODE_LABELS: Record<MegaMinesweeperMode, string> =
  {
    territory: '共享大雷区阵地战',
    race: '同种子极速竞速',
  };

export const TERRITORY_BOARD_PRESETS = [
  'standard',
  'mega',
  'colossal',
] as const;
export type TerritoryBoardPreset = (typeof TERRITORY_BOARD_PRESETS)[number];

export const RACE_BOARD_PRESETS = ['race-standard'] as const;
export type RaceBoardPreset = (typeof RACE_BOARD_PRESETS)[number];

export const MEGA_MINESWEEPER_BOARD_PRESETS = [
  'standard',
  'mega',
  'colossal',
  'race-standard',
] as const;
export type MegaMinesweeperBoardPreset =
  (typeof MEGA_MINESWEEPER_BOARD_PRESETS)[number];

export interface MegaMinesweeperPresetConfig {
  readonly id: MegaMinesweeperBoardPreset;
  readonly labelZh: string;
  readonly mode: MegaMinesweeperMode;
  readonly cols: number;
  readonly rows: number;
  readonly mineCount: number;
  readonly defaultDurationSec: number;
}

export const MEGA_MINESWEEPER_PRESET_CONFIGS: Record<
  MegaMinesweeperBoardPreset,
  MegaMinesweeperPresetConfig
> = {
  standard: {
    id: 'standard',
    labelZh: '标准大雷区（28×16 · 75 雷）',
    mode: 'territory',
    cols: 28,
    rows: 16,
    mineCount: 75,
    defaultDurationSec: 180,
  },
  mega: {
    id: 'mega',
    labelZh: '巨型大雷区（40×22 · 155 雷）',
    mode: 'territory',
    cols: 40,
    rows: 22,
    mineCount: 155,
    defaultDurationSec: 210,
  },
  colossal: {
    id: 'colossal',
    labelZh: '史诗超大雷区（48×26 · 220 雷）',
    mode: 'territory',
    cols: 48,
    rows: 26,
    mineCount: 220,
    defaultDurationSec: 240,
  },
  'race-standard': {
    id: 'race-standard',
    labelZh: '同种子竞速图（20×14 · 45 雷）',
    mode: 'race',
    cols: 20,
    rows: 14,
    mineCount: 45,
    defaultDurationSec: 180,
  },
};

export const DEFAULT_PRESET_BY_MODE: Record<
  MegaMinesweeperMode,
  MegaMinesweeperBoardPreset
> = {
  territory: 'standard',
  race: 'race-standard',
};

export const MEGA_MINESWEEPER_MIN_PLAYERS = 2;
export const MEGA_MINESWEEPER_MAX_PLAYERS = 12;

export const MEGA_MINESWEEPER_SCORE_CORRECT_FLAG = 5;
export const MEGA_MINESWEEPER_SCORE_WRONG_FLAG = -2;
export const MEGA_MINESWEEPER_TERRITORY_MINE_PENALTY = -8;
export const MEGA_MINESWEEPER_TERRITORY_STUN_MS = 5_000;
export const MEGA_MINESWEEPER_RACE_MINE_PENALTY = -5;
export const MEGA_MINESWEEPER_RACE_STUN_MS = 3_000;

export const MEGA_MINESWEEPER_COMBO_STEP = 5;
export const MEGA_MINESWEEPER_COMBO_INCREMENT = 0.25;
export const MEGA_MINESWEEPER_COMBO_MAX_MULTIPLIER = 2.0;

export const MEGA_MINESWEEPER_CURSOR_THROTTLE_MS = 60;

/**
 * 连续安全翻格连击倍率：每 5 次 +0.25×，上限 2.0×。
 */
export function computeComboMultiplier(combo: number): number {
  const safeCombo = Math.max(0, Math.floor(combo));
  const steps = Math.floor(safeCombo / MEGA_MINESWEEPER_COMBO_STEP);
  return Math.min(
    MEGA_MINESWEEPER_COMBO_MAX_MULTIPLIER,
    1.0 + steps * MEGA_MINESWEEPER_COMBO_INCREMENT,
  );
}

/**
 * 单次安全翻格基础分：单格 +1，大片零格泛洪按 `1 + Math.floor(Math.sqrt(extraCells))` 奖励防失衡。
 */
export function computeSafeRevealBasePoints(openedCount: number): number {
  if (openedCount <= 0) return 0;
  const extraCells = Math.max(0, openedCount - 1);
  return 1 + Math.floor(Math.sqrt(extraCells));
}

/**
 * 计算单次安全翻格/和弦快开的最终加分（基础分 × 连击倍率，向上取整保证每档倍率即时生效）。
 */
export function computeSafeRevealPoints(
  openedCount: number,
  comboAfterAction: number,
): number {
  const base = computeSafeRevealBasePoints(openedCount);
  if (base <= 0) return 0;
  const multiplier = computeComboMultiplier(comboAfterAction);
  return Math.ceil(base * multiplier);
}

export function toMinesweeperCellIndex(
  row: number,
  col: number,
  cols: number,
): number {
  return row * cols + col;
}

export function fromMinesweeperCellIndex(
  idx: number,
  cols: number,
): { readonly row: number; readonly col: number } {
  return {
    row: Math.floor(idx / cols),
    col: idx % cols,
  };
}

// ============================================================
// 阶段、零透视格子视图、快照与实时增量事件模型
// ============================================================

export const MEGA_MINESWEEPER_PHASES = ['LOBBY', 'PLAYING', 'RESULT'] as const;
export type MegaMinesweeperPhase = (typeof MEGA_MINESWEEPER_PHASES)[number];

export const MEGA_MINESWEEPER_PHASE_LABELS: Record<
  MegaMinesweeperPhase,
  string
> = {
  LOBBY: '准备大厅',
  PLAYING: '扫雷激战',
  RESULT: '战果复盘',
};

export interface MegaMinesweeperConfig {
  readonly mode: MegaMinesweeperMode;
  readonly boardPreset: MegaMinesweeperBoardPreset;
  readonly cols: number;
  readonly rows: number;
  readonly mineCount: number;
  readonly durationSec: number;
}

/**
 * 规范化对局配置：确保预设与模式匹配，未显式传入预设或时长时自动回落至该模式默认值。
 */
export function resolveMegaMinesweeperConfig(input: {
  readonly mode: MegaMinesweeperMode;
  readonly boardPreset?: MegaMinesweeperBoardPreset;
  readonly durationSec?: number;
}): MegaMinesweeperConfig {
  const requestedPreset = input.boardPreset;
  const presetId: MegaMinesweeperBoardPreset =
    requestedPreset &&
    MEGA_MINESWEEPER_PRESET_CONFIGS[requestedPreset].mode === input.mode
      ? requestedPreset
      : DEFAULT_PRESET_BY_MODE[input.mode];
  const preset = MEGA_MINESWEEPER_PRESET_CONFIGS[presetId];
  return {
    mode: input.mode,
    boardPreset: preset.id,
    cols: preset.cols,
    rows: preset.rows,
    mineCount: preset.mineCount,
    durationSec: input.durationSec ?? preset.defaultDurationSec,
  };
}

/**
 * 紧凑公开格子视图（按行扁平索引 `idx = row * cols + col`）：
 * - `{ s: 'H' }`：未翻开（严格零雷信息）
 * - `{ s: 'R', n, o }`：已安全翻开（邻雷数 0..8 + 占领者 playerId）
 * - `{ s: 'F', o }`：已确认排雷旗（排雷者 playerId，锁定防拔）
 * - `{ s: 'X', o }`：已引爆地雷（踩雷者 playerId，不再误伤他人）
 */
export type MegaMinesweeperCellView =
  | { readonly s: 'H' }
  | { readonly s: 'R'; readonly n: number; readonly o: string }
  | { readonly s: 'F'; readonly o: string }
  | { readonly s: 'X'; readonly o: string };

export interface MegaMinesweeperCellDelta {
  readonly idx: number;
  readonly cell: MegaMinesweeperCellView;
}

export interface MegaMinesweeperBoardProgress {
  readonly totalCells: number;
  readonly totalSafeCells: number;
  readonly mineCount: number;
  readonly revealedSafeCount: number;
  readonly flaggedMineCount: number;
  readonly explodedMineCount: number;
  readonly remainingMines: number;
  readonly progressPercent: number;
}

export interface MegaMinesweeperBoardSnapshot {
  readonly cols: number;
  readonly rows: number;
  readonly mineCount: number;
  readonly minesGenerated: boolean;
  /** 竞速模式下保证 3×3 安全的推荐开局点；阵地模式下为 null（任意首击均保证 3×3 安全） */
  readonly recommendedStartCell: {
    readonly row: number;
    readonly col: number;
  } | null;
  readonly cells: readonly MegaMinesweeperCellView[];
  readonly progress: MegaMinesweeperBoardProgress;
}

export interface MegaMinesweeperPlayerView {
  readonly rank: number;
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly score: number;
  readonly combo: number;
  readonly comboMultiplier: number;
  readonly safeCellsClaimed: number;
  readonly flagsCorrect: number;
  readonly wrongFlags: number;
  readonly minesHit: number;
  /** 阵地模式表示安全格占领占比，竞速模式表示个人清盘完成度（0..100） */
  readonly progressPercent: number;
  /** 眩晕截止时间戳（ms），null 表示未曾眩晕或已解除 */
  readonly stunnedUntil: number | null;
  /** 竞速模式下达成 100% 清盘的时间戳（ms） */
  readonly finishedAt: number | null;
}

export interface MegaMinesweeperCursorView {
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly row: number;
  readonly col: number;
  readonly timestamp: number;
}

export type MegaMinesweeperEndReason =
  | 'all_safe_cleared'
  | 'all_mines_resolved'
  | 'race_finished'
  | 'timeout';

export interface MegaMinesweeperSnapshot {
  readonly phase: MegaMinesweeperPhase;
  readonly roundId: string | null;
  readonly config: MegaMinesweeperConfig;
  readonly phaseStartedAt: number | null;
  readonly phaseEndsAt: number | null;
  readonly myPlayerId: string;
  /** territory 模式为全员共享雷盘，race 模式为当前玩家独立雷盘，LOBBY 为 null */
  readonly board: MegaMinesweeperBoardSnapshot | null;
  readonly players: readonly MegaMinesweeperPlayerView[];
  /** territory 模式下最近在线光标列表（供重连快速恢复） */
  readonly cursors: readonly MegaMinesweeperCursorView[];
  /** 仅 RESULT 阶段公开全部地雷扁平索引供复盘；LOBBY / PLAYING 恒为 [] */
  readonly revealedMineIndices: readonly number[];
  readonly endReason: MegaMinesweeperEndReason | null;
  readonly winnerPlayerId: string | null;
  readonly winnerPlayerIds: readonly string[];
  readonly [key: string]: unknown;
}

// ============================================================
// 高帧率增量 plugin_event 载荷类型
// ============================================================

export type MegaMinesweeperDeltaAction =
  | 'reveal'
  | 'chord'
  | 'flag_correct'
  | 'flag_wrong'
  | 'mine_exploded';

export interface MegaMinesweeperExplosionEffect {
  readonly idx: number;
  readonly row: number;
  readonly col: number;
  readonly playerId: string;
  readonly stunnedUntil: number;
}

export interface MegaMinesweeperWrongFlagEffect {
  readonly idx: number;
  readonly row: number;
  readonly col: number;
  readonly playerId: string;
}

/** `plugin_event` (`kind: 'minesweeper_delta'`) 载荷 */
export interface MegaMinesweeperDeltaEventPayload {
  readonly roundId: string;
  readonly mode: MegaMinesweeperMode;
  readonly action: MegaMinesweeperDeltaAction;
  readonly actorPlayerId: string;
  readonly actorNickname: string;
  readonly actorColorIndex: number;
  readonly pointsDelta: number;
  readonly changedCells: readonly MegaMinesweeperCellDelta[];
  readonly explosion: MegaMinesweeperExplosionEffect | null;
  readonly wrongFlag: MegaMinesweeperWrongFlagEffect | null;
  readonly boardProgress: MegaMinesweeperBoardProgress;
  readonly players: readonly MegaMinesweeperPlayerView[];
  readonly timestamp: number;
}

/** `plugin_event` (`kind: 'minesweeper_race_progress'`) 载荷（仅竞速模式发往对手，严禁含任何格子坐标或雷位） */
export interface MegaMinesweeperRaceProgressEventPayload {
  readonly roundId: string;
  readonly actorPlayerId: string;
  readonly action: MegaMinesweeperDeltaAction;
  readonly pointsDelta: number;
  readonly players: readonly MegaMinesweeperPlayerView[];
  readonly timestamp: number;
}

/** `plugin_event` (`kind: 'minesweeper_cursor'`) 载荷（仅阵地模式每 60ms 节流广播） */
export interface MegaMinesweeperCursorEventPayload {
  readonly roundId: string;
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly row: number;
  readonly col: number;
  readonly timestamp: number;
}

// ============================================================
// 客户端游戏命令 Zod Schema
// ============================================================

const roundIdFieldSchema = z.string().trim().min(1).max(128);
const gridCoordSchema = z.number().int().min(0).max(100);

export const megaMinesweeperConfigureGamePayloadSchema = z.object({
  mode: z.enum(MEGA_MINESWEEPER_MODES),
  boardPreset: z.enum(MEGA_MINESWEEPER_BOARD_PRESETS).optional(),
  durationSec: z.number().int().min(10).max(600).optional(),
});

export type MegaMinesweeperConfigureGamePayload = z.infer<
  typeof megaMinesweeperConfigureGamePayloadSchema
>;

export const megaMinesweeperStartRoundPayloadSchema = z.object({
  mode: z.enum(MEGA_MINESWEEPER_MODES).optional(),
  boardPreset: z.enum(MEGA_MINESWEEPER_BOARD_PRESETS).optional(),
  durationSec: z.number().int().min(10).max(600).optional(),
});

export type MegaMinesweeperStartRoundPayload = z.infer<
  typeof megaMinesweeperStartRoundPayloadSchema
>;

export const megaMinesweeperCellActionPayloadSchema = z.object({
  roundId: roundIdFieldSchema,
  row: gridCoordSchema,
  col: gridCoordSchema,
});

export type MegaMinesweeperCellActionPayload = z.infer<
  typeof megaMinesweeperCellActionPayloadSchema
>;

export const megaMinesweeperRevealCellPayloadSchema =
  megaMinesweeperCellActionPayloadSchema;
export const megaMinesweeperToggleFlagPayloadSchema =
  megaMinesweeperCellActionPayloadSchema;
export const megaMinesweeperChordRevealPayloadSchema =
  megaMinesweeperCellActionPayloadSchema;
export const megaMinesweeperMoveCursorPayloadSchema =
  megaMinesweeperCellActionPayloadSchema;

export const megaMinesweeperReturnToLobbyPayloadSchema = z.object({
  roundId: roundIdFieldSchema,
});

export type MegaMinesweeperReturnToLobbyPayload = z.infer<
  typeof megaMinesweeperReturnToLobbyPayloadSchema
>;
