/**
 * 「火拼泡泡龙（Bubble Battle）」共享领域模型、确定性六边形蜂窝物理引擎与协议 Schema。
 *
 * 严格零漂移架构：
 * - 前端 60fps Canvas 预测瞄准虚线与服务端权威发射结算完全共享同一套纯函数物理引擎；
 * - 经典六边形蜂窝网格（偶数行 8 格、奇数行 7 格，12 行可玩区，第 12 行越界即 KO 淘汰）；
 * - 6 色普通泡泡 + 炸弹（2 圈全爆）/ 彩虹（万能匹配邻接同色团块）/ 冰冻（霜爆 + 6 秒冰霜减速）特殊泡泡；
 * - 确定性 Mulberry32 PRNG 保障所有玩家同种子公平开局与精准复现。
 */

import { z } from 'zod';
import type { GamePluginMetadata } from './plugin.js';

export const BUBBLE_BATTLE_GAME_ID = 'bubble-battle' as const;

export const BUBBLE_BATTLE_META: GamePluginMetadata = {
  id: BUBBLE_BATTLE_GAME_ID,
  name: '火拼泡泡龙',
  subtitle: '2–4 人 · 炫彩连击 · 特殊泡泡与攻击顶行',
  description:
    '2 至 4 人实时同场泡泡对战！多重墙壁反弹瞄准、悬空塌方连击、炸弹/彩虹/冰冻特殊泡泡与攻防抵消顶行，语音开黑爽感拉满。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 2,
  maxPlayers: 4,
  recommendedPlayers: 2,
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
// 棋盘几何与核心玩法常量
// ============================================================

export const BUBBLE_GRID_COLS = 8;
export const BUBBLE_GRID_ROWS = 12;
export const BUBBLE_RADIUS = 20;
export const BUBBLE_ROW_HEIGHT = BUBBLE_RADIUS * Math.sqrt(3);
export const BUBBLE_BOARD_WIDTH = BUBBLE_GRID_COLS * BUBBLE_RADIUS * 2; // 320
export const BUBBLE_BOARD_HEIGHT = 540;
export const BUBBLE_SHOOTER_X = BUBBLE_BOARD_WIDTH / 2; // 160
export const BUBBLE_SHOOTER_Y = 500;
/** 危险底线 Y 坐标（位于第 11 行下沿与越界第 12 行之间） */
export const BUBBLE_DANGER_LINE_Y =
  BUBBLE_RADIUS + (BUBBLE_GRID_ROWS - 0.5) * BUBBLE_ROW_HEIGHT;
/** 碰撞中心距系数（0.88 既杜绝穿墙，又允许穿针引线反弹入缝） */
export const BUBBLE_COLLISION_FACTOR = 0.88;
export const BUBBLE_MIN_MATCH_COUNT = 3;

/** 统一对称瞄准角坐标系：0 = 垂直正上方，负向左，正向右，严格限幅 [-1.35, 1.35] 弧度 */
export const BUBBLE_MIN_AIM_ANGLE_RAD = -1.35;
export const BUBBLE_MAX_AIM_ANGLE_RAD = 1.35;

export const BUBBLE_NORMAL_FIRE_COOLDOWN_MS = 280;
export const BUBBLE_FROZEN_FIRE_COOLDOWN_MS = 1_100;
export const BUBBLE_FREEZE_DURATION_MS = 6_000;
export const BUBBLE_MAX_GARBAGE_PER_SHOT = 4;
export const BUBBLE_MAX_PENDING_GARBAGE = 8;

// ============================================================
// 泡泡色彩、特殊道具与难度预设
// ============================================================

export const BUBBLE_NORMAL_COLORS = [
  'crimson',
  'amber',
  'emerald',
  'azure',
  'violet',
  'rose',
] as const;

export type BubbleColor = (typeof BUBBLE_NORMAL_COLORS)[number];

export const BUBBLE_SPECIAL_KINDS = ['bomb', 'rainbow', 'ice'] as const;

export type BubbleSpecialKind = (typeof BUBBLE_SPECIAL_KINDS)[number];

export const BUBBLE_ALL_KINDS = [
  ...BUBBLE_NORMAL_COLORS,
  ...BUBBLE_SPECIAL_KINDS,
] as const;

export type BubbleKind = (typeof BUBBLE_ALL_KINDS)[number];

export interface BubbleVisualMeta {
  readonly labelZh: string;
  readonly fillHex: string;
  readonly highlightHex: string;
  readonly glowHex: string;
  readonly isSpecial: boolean;
}

export const BUBBLE_VISUAL_META: Record<BubbleKind, BubbleVisualMeta> = {
  crimson: {
    labelZh: '烈焰红',
    fillHex: '#EF4444',
    highlightHex: '#FCA5A5',
    glowHex: '#F87171',
    isSpecial: false,
  },
  amber: {
    labelZh: '琥珀金',
    fillHex: '#F59E0B',
    highlightHex: '#FDE68A',
    glowHex: '#FBBF24',
    isSpecial: false,
  },
  emerald: {
    labelZh: '翡翠绿',
    fillHex: '#10B981',
    highlightHex: '#A7F3D0',
    glowHex: '#34D399',
    isSpecial: false,
  },
  azure: {
    labelZh: '湛海蓝',
    fillHex: '#3B82F6',
    highlightHex: '#BFDBFE',
    glowHex: '#60A5FA',
    isSpecial: false,
  },
  violet: {
    labelZh: '星云紫',
    fillHex: '#8B5CF6',
    highlightHex: '#DDD6FE',
    glowHex: '#A78BFA',
    isSpecial: false,
  },
  rose: {
    labelZh: '霓虹粉',
    fillHex: '#EC4899',
    highlightHex: '#FBCFE8',
    glowHex: '#F472B6',
    isSpecial: false,
  },
  bomb: {
    labelZh: '爆裂炸弹',
    fillHex: '#1F2937',
    highlightHex: '#F97316',
    glowHex: '#FB923C',
    isSpecial: true,
  },
  rainbow: {
    labelZh: '炫彩彩虹',
    fillHex: '#F43F5E',
    highlightHex: '#FEF08A',
    glowHex: '#38BDF8',
    isSpecial: true,
  },
  ice: {
    labelZh: '极寒冰霜',
    fillHex: '#06B6D4',
    highlightHex: '#CFFAFE',
    glowHex: '#67E8F9',
    isSpecial: true,
  },
};

export const BUBBLE_BATTLE_PHASES = ['LOBBY', 'PLAYING', 'RESULT'] as const;

export type BubbleBattlePhase = (typeof BUBBLE_BATTLE_PHASES)[number];

export const BUBBLE_BATTLE_PHASE_LABELS: Record<BubbleBattlePhase, string> = {
  LOBBY: '准备大厅',
  PLAYING: '火拼对战中',
  RESULT: '战绩结算',
};

export const BUBBLE_BATTLE_DIFFICULTIES = [
  'casual',
  'classic',
  'hyper',
] as const;

export type BubbleBattleDifficulty =
  (typeof BUBBLE_BATTLE_DIFFICULTIES)[number];

export interface BubbleDifficultyConfig {
  readonly id: BubbleBattleDifficulty;
  readonly labelZh: string;
  readonly descriptionZh: string;
  readonly initialRows: number;
  readonly pressureIntervalMs: number;
  readonly minPressureIntervalMs: number;
  readonly pressureStepAccelMs: number;
  readonly specialChance: number;
  readonly garbageTriggerShots: number;
}

export const BUBBLE_DIFFICULTY_CONFIGS: Record<
  BubbleBattleDifficulty,
  BubbleDifficultyConfig
> = {
  casual: {
    id: 'casual',
    labelZh: '休闲畅玩',
    descriptionZh: '4 行开局、缓速压顶、丰富特殊泡泡，轻松体验爽快连消',
    initialRows: 4,
    pressureIntervalMs: 32_000,
    minPressureIntervalMs: 18_000,
    pressureStepAccelMs: 1_500,
    specialChance: 0.14,
    garbageTriggerShots: 3,
  },
  classic: {
    id: 'classic',
    labelZh: '经典火拼',
    descriptionZh: '5 行标准开局、25 秒渐速压顶、2 发射击窗口抵消反击',
    initialRows: 5,
    pressureIntervalMs: 25_000,
    minPressureIntervalMs: 12_000,
    pressureStepAccelMs: 2_000,
    specialChance: 0.12,
    garbageTriggerShots: 2,
  },
  hyper: {
    id: 'hyper',
    labelZh: '极速狂飙',
    descriptionZh: '6 行高压开局、高频特殊泡泡轰炸与迅猛压顶，心跳极限对决',
    initialRows: 6,
    pressureIntervalMs: 18_000,
    minPressureIntervalMs: 9_000,
    pressureStepAccelMs: 2_000,
    specialChance: 0.18,
    garbageTriggerShots: 2,
  },
};

// ============================================================
// 基础几何与数据结构类型
// ============================================================

export type BubbleGrid = (BubbleKind | null)[][];
export type ReadonlyBubbleGrid = readonly (readonly (BubbleKind | null)[])[];

export interface BubbleGridCoord {
  readonly row: number;
  readonly col: number;
}

export interface BubbleBoardPoint {
  readonly x: number;
  readonly y: number;
}

export interface BubbleCellEvent {
  readonly row: number;
  readonly col: number;
  readonly kind: BubbleKind;
}

export interface BubbleTrajectoryResult {
  /** 从发射口出发，经左右墙壁反弹直至碰撞停止的完整折线点（供前端绘虚线与飞行动画） */
  readonly points: readonly BubbleBoardPoint[];
  /** 最终吸附的六边形网格坐标（若 row >= BUBBLE_GRID_ROWS 表示触及越界行） */
  readonly landingCell: BubbleGridCoord;
  /** 吸附格子的棋盘逻辑中心坐标 */
  readonly landingPos: BubbleBoardPoint;
  /** 墙壁反弹次数 */
  readonly bounces: number;
  /** 撞击到的已有泡泡坐标（若直接命中天花板则为 null） */
  readonly hitCell: BubbleGridCoord | null;
}

export interface BubbleShotInput {
  readonly angleRad: number;
  readonly bubble: BubbleKind;
  readonly currentCombo?: number;
  readonly maxBounces?: number;
}

export interface BubbleShotResolution {
  readonly nextGrid: BubbleGrid;
  readonly trajectory: BubbleTrajectoryResult;
  readonly landingCell: BubbleGridCoord;
  readonly poppedCells: readonly BubbleCellEvent[];
  readonly droppedCells: readonly BubbleCellEvent[];
  readonly specialTriggered: BubbleSpecialKind | null;
  readonly overflowed: boolean;
  readonly garbageProduced: number;
  readonly attackPressure: number;
  readonly scoreDelta: number;
  readonly nextCombo: number;
  readonly freezeTargetMs: number;
}

export interface ApplyGarbageResult {
  readonly nextGrid: BubbleGrid;
  readonly overflowed: boolean;
  readonly rowsAdded: number;
}

// ============================================================
// 快照与实时特效事件类型
// ============================================================

export interface BubbleBattlePlayerView {
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly alive: boolean;
  readonly score: number;
  readonly combo: number;
  readonly maxCombo: number;
  readonly poppedTotal: number;
  readonly droppedTotal: number;
  readonly pendingGarbage: number;
  readonly pendingGarbageCountdown: number;
  readonly frozenUntil: number;
  readonly currentBubble: BubbleKind;
  readonly nextBubble: BubbleKind;
  readonly aimAngleRad: number;
  /** 紧凑 12 行二维蜂窝盘面（偶数行 8 格、奇数行 7 格），可直接喂给 computeBubbleTrajectory */
  readonly grid: BubbleGrid;
}

export interface BubbleBattleRankingEntry {
  readonly rank: number;
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly alive: boolean;
  readonly score: number;
  readonly maxCombo: number;
  readonly poppedTotal: number;
  readonly droppedTotal: number;
}

export interface BubbleBattleSnapshot {
  readonly phase: BubbleBattlePhase;
  readonly roundId: string | null;
  readonly difficulty: BubbleBattleDifficulty;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly nextPressureAt: number | null;
  readonly pressureLevel: number;
  readonly fireCooldownMs: number;
  readonly frozenFireCooldownMs: number;
  readonly players: readonly BubbleBattlePlayerView[];
  readonly myPlayerId: string;
  readonly winnerPlayerId: string | null;
  readonly rankings: readonly BubbleBattleRankingEntry[];
  readonly [key: string]: unknown;
}

export interface BubbleShotFxPayload {
  readonly roundId: string;
  readonly playerId: string;
  readonly firedBubble: BubbleKind;
  readonly trajectoryPoints: readonly BubbleBoardPoint[];
  readonly landingCell: BubbleGridCoord;
  readonly landingPos: BubbleBoardPoint;
  readonly poppedCells: readonly BubbleCellEvent[];
  readonly droppedCells: readonly BubbleCellEvent[];
  readonly specialTriggered: BubbleSpecialKind | null;
  readonly combo: number;
  readonly scoreDelta: number;
  readonly offsetCount: number;
  readonly attackTargetId: string | null;
  readonly attackCount: number;
  readonly freezeAppliedMs: number;
  readonly garbageDroppedSelf: number;
  readonly eliminated: boolean;
  readonly timestamp: number;
}

export interface BubbleAimUpdatedPayload {
  readonly roundId: string;
  readonly playerId: string;
  readonly angleRad: number;
}

export interface BubblePressureWavePayload {
  readonly roundId: string;
  readonly pressureLevel: number;
  readonly affectedPlayerIds: readonly string[];
  readonly eliminatedPlayerIds: readonly string[];
  readonly nextPressureAt: number | null;
}

// ============================================================
// 纯函数确定性六边形物理引擎（前后端零漂移共用）
// ============================================================

const NORMAL_COLOR_SET: ReadonlySet<string> = new Set(BUBBLE_NORMAL_COLORS);
const SPECIAL_KIND_SET: ReadonlySet<string> = new Set(BUBBLE_SPECIAL_KINDS);

const EVEN_ROW_NEIGHBOR_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
];

const ODD_ROW_NEIGHBOR_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, 0],
  [1, 1],
];

export function isBubbleNormalColor(kind: unknown): kind is BubbleColor {
  return typeof kind === 'string' && NORMAL_COLOR_SET.has(kind);
}

export function isBubbleSpecialKind(kind: unknown): kind is BubbleSpecialKind {
  return typeof kind === 'string' && SPECIAL_KIND_SET.has(kind);
}

/**
 * 确定性 Mulberry32 PRNG，输出 [0, 1) 均匀分布浮点数。
 */
export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * 经典蜂窝奇偶行列数：偶数行 8 格，奇数行 7 格。
 */
export function getBubbleRowCols(row: number): number {
  return row % 2 === 0 ? BUBBLE_GRID_COLS : BUBBLE_GRID_COLS - 1;
}

export function createEmptyBubbleGrid(rows = BUBBLE_GRID_ROWS): BubbleGrid {
  const safeRows = Math.max(1, Math.floor(rows));
  return Array.from({ length: safeRows }, (_, row) =>
    Array<BubbleKind | null>(getBubbleRowCols(row)).fill(null),
  );
}

export function cloneBubbleGrid(
  grid: ReadonlyBubbleGrid,
  rows = BUBBLE_GRID_ROWS,
): BubbleGrid {
  const out = createEmptyBubbleGrid(rows);
  for (let row = 0; row < rows; row++) {
    const srcRow = grid[row];
    const dstRow = out[row]!;
    const cols = dstRow.length;
    if (!srcRow) continue;
    for (let col = 0; col < cols; col++) {
      dstRow[col] = srcRow[col] ?? null;
    }
  }
  return out;
}

export function gridToBoardPos(coord: BubbleGridCoord): BubbleBoardPoint {
  const rowOffset = coord.row % 2 === 1 ? BUBBLE_RADIUS : 0;
  return {
    x: BUBBLE_RADIUS + coord.col * (BUBBLE_RADIUS * 2) + rowOffset,
    y: BUBBLE_RADIUS + coord.row * BUBBLE_ROW_HEIGHT,
  };
}

export function clampBubbleAimAngle(angleRad: number): number {
  if (!Number.isFinite(angleRad)) return 0;
  return Math.max(
    BUBBLE_MIN_AIM_ANGLE_RAD,
    Math.min(BUBBLE_MAX_AIM_ANGLE_RAD, angleRad),
  );
}

export function aimAngleToDirection(angleRad: number): {
  readonly dx: number;
  readonly dy: number;
} {
  const clamped = clampBubbleAimAngle(angleRad);
  return {
    dx: Math.sin(clamped),
    dy: -Math.cos(clamped),
  };
}

export function boardPointToAimAngle(targetX: number, targetY: number): number {
  const dx = targetX - BUBBLE_SHOOTER_X;
  const dy = BUBBLE_SHOOTER_Y - targetY;
  if (dy <= 1e-6) {
    return dx < 0 ? BUBBLE_MIN_AIM_ANGLE_RAD : BUBBLE_MAX_AIM_ANGLE_RAD;
  }
  return clampBubbleAimAngle(Math.atan2(dx, dy));
}

export function getBubbleNeighborCoords(
  coord: BubbleGridCoord,
  maxRows = BUBBLE_GRID_ROWS,
): BubbleGridCoord[] {
  const offsets =
    coord.row % 2 === 0 ? EVEN_ROW_NEIGHBOR_OFFSETS : ODD_ROW_NEIGHBOR_OFFSETS;
  const result: BubbleGridCoord[] = [];
  for (const [dRow, dCol] of offsets) {
    const nr = coord.row + dRow;
    const nc = coord.col + dCol;
    if (nr >= 0 && nr < maxRows && nc >= 0 && nc < getBubbleRowCols(nr)) {
      result.push({ row: nr, col: nc });
    }
  }
  return result;
}

export function getActiveBubbleColors(grid: ReadonlyBubbleGrid): BubbleColor[] {
  const seen = new Set<BubbleColor>();
  for (let row = 0; row < grid.length; row++) {
    const rowArr = grid[row];
    if (!rowArr) continue;
    for (let col = 0; col < rowArr.length; col++) {
      const cell = rowArr[col];
      if (isBubbleNormalColor(cell)) {
        seen.add(cell);
      }
    }
  }
  return BUBBLE_NORMAL_COLORS.filter((color) => seen.has(color));
}

export function countBubblesInGrid(grid: ReadonlyBubbleGrid): number {
  let count = 0;
  for (let row = 0; row < grid.length; row++) {
    const rowArr = grid[row];
    if (!rowArr) continue;
    for (let col = 0; col < rowArr.length; col++) {
      if (rowArr[col] !== null && rowArr[col] !== undefined) {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * 使用确定性种子生成公平开局蜂窝盘面（带适度同色聚类亲和，确保首杆即有策略连消空间）。
 */
export function createInitialBubbleGrid(
  seed: number,
  initialRows = 5,
): BubbleGrid {
  const rng = createSeededRng(seed);
  const grid = createEmptyBubbleGrid(BUBBLE_GRID_ROWS);
  const clampedRows = Math.max(
    0,
    Math.min(BUBBLE_GRID_ROWS - 2, Math.floor(initialRows)),
  );

  for (let row = 0; row < clampedRows; row++) {
    const rowArr = grid[row]!;
    const cols = rowArr.length;
    for (let col = 0; col < cols; col++) {
      const affinityCandidates: BubbleColor[] = [];
      const left = col > 0 ? rowArr[col - 1] : null;
      if (isBubbleNormalColor(left)) {
        affinityCandidates.push(left);
      }
      if (row > 0) {
        const upNeighbors = getBubbleNeighborCoords({ row, col }, clampedRows).filter(
          (n) => n.row === row - 1,
        );
        for (const up of upNeighbors) {
          const upVal = grid[up.row]?.[up.col];
          if (isBubbleNormalColor(upVal)) {
            affinityCandidates.push(upVal);
          }
        }
      }

      if (affinityCandidates.length > 0 && rng() < 0.32) {
        const pickIdx = Math.floor(rng() * affinityCandidates.length);
        rowArr[col] = affinityCandidates[pickIdx]!;
      } else {
        const colorIdx = Math.floor(rng() * BUBBLE_NORMAL_COLORS.length);
        rowArr[col] = BUBBLE_NORMAL_COLORS[colorIdx]!;
      }
    }
  }

  return grid;
}

/**
 * 确定性抽取下一颗待发泡泡：按特殊概率掉落 bomb / rainbow / ice，普通泡泡优先匹配场上残存色。
 */
export function drawNextBubble(
  rng: () => number,
  activeColors: readonly BubbleColor[],
  specialChance: number,
): BubbleKind {
  const clampedSpecial = Math.max(0, Math.min(0.6, specialChance));
  const roll = rng();
  if (roll < clampedSpecial) {
    const specialIdx = Math.floor(rng() * BUBBLE_SPECIAL_KINDS.length);
    return BUBBLE_SPECIAL_KINDS[specialIdx]!;
  }
  const palette =
    activeColors.length > 0 ? activeColors : BUBBLE_NORMAL_COLORS;
  const colorIdx = Math.floor(rng() * palette.length);
  return palette[colorIdx]!;
}

function coordKey(coord: BubbleGridCoord): string {
  return `${coord.row},${coord.col}`;
}

function sortCellEvents(events: BubbleCellEvent[]): BubbleCellEvent[] {
  return events.sort((a, b) =>
    a.row !== b.row ? a.row - b.row : a.col - b.col,
  );
}

function pickClosestCandidate(
  candidates: readonly BubbleGridCoord[],
  stopX: number,
  stopY: number,
): BubbleGridCoord {
  let best = candidates[0]!;
  let bestDistSq = Infinity;
  for (const candidate of candidates) {
    const pos = gridToBoardPos(candidate);
    const dx = stopX - pos.x;
    const dy = stopY - pos.y;
    const distSq = dx * dx + dy * dy;
    if (
      distSq < bestDistSq - 1e-9 ||
      (Math.abs(distSq - bestDistSq) <= 1e-9 &&
        (candidate.row < best.row ||
          (candidate.row === best.row && candidate.col < best.col)))
    ) {
      bestDistSq = distSq;
      best = candidate;
    }
  }
  return best;
}

/**
 * 解析带左右墙壁反弹的精确圆-射线碰撞轨迹与最终六边形吸附坐标。
 * 供前端绘制多重反弹虚线与飞行动画、服务端权威判定落点共用。
 */
export function computeBubbleTrajectory(
  grid: ReadonlyBubbleGrid,
  angleRad: number,
  maxBounces = 10,
): BubbleTrajectoryResult {
  const clampedAngle = clampBubbleAimAngle(angleRad);
  const dir = aimAngleToDirection(clampedAngle);
  const safeMaxBounces = Math.max(0, Math.min(16, Math.floor(maxBounces)));

  const minX = BUBBLE_RADIUS;
  const maxX = BUBBLE_BOARD_WIDTH - BUBBLE_RADIUS;
  const minY = BUBBLE_RADIUS;
  const collisionDist = BUBBLE_RADIUS * 2 * BUBBLE_COLLISION_FACTOR;
  const collisionDistSq = collisionDist * collisionDist;

  // 预收集全部已占位泡泡的中心坐标，加速多段反弹求交
  const occupied: Array<{
    readonly row: number;
    readonly col: number;
    readonly x: number;
    readonly y: number;
  }> = [];
  const scanRows = Math.min(grid.length, BUBBLE_GRID_ROWS);
  for (let row = 0; row < scanRows; row++) {
    const rowArr = grid[row];
    if (!rowArr) continue;
    const cols = Math.min(rowArr.length, getBubbleRowCols(row));
    for (let col = 0; col < cols; col++) {
      if (rowArr[col] !== null && rowArr[col] !== undefined) {
        const pos = gridToBoardPos({ row, col });
        occupied.push({ row, col, x: pos.x, y: pos.y });
      }
    }
  }

  let x = BUBBLE_SHOOTER_X;
  let y = BUBBLE_SHOOTER_Y;
  let dx = dir.dx;
  const dy = dir.dy; // 恒小于 0

  const points: BubbleBoardPoint[] = [{ x, y }];
  let bounces = 0;
  let hitCell: BubbleGridCoord | null = null;

  for (let segment = 0; segment <= safeMaxBounces; segment++) {
    // 1. 到左右墙的距离
    let tWall = Infinity;
    if (dx < -1e-9) {
      tWall = (minX - x) / dx;
    } else if (dx > 1e-9) {
      tWall = (maxX - x) / dx;
    }
    if (tWall < 0) tWall = 0;

    // 2. 到天花板（第 0 行中心高度）的距离
    const tCeiling = Math.max(0, (minY - y) / dy);

    // 3. 与场上任意泡泡的精确扫掠圆碰撞距离
    let minTBubble = Infinity;
    let segmentHit: BubbleGridCoord | null = null;
    for (const occ of occupied) {
      const ox = x - occ.x;
      const oy = y - occ.y;
      const b = ox * dx + oy * dy;
      if (b >= 0) continue; // 远离该泡泡
      const c = ox * ox + oy * oy - collisionDistSq;
      let t: number;
      if (c <= 0) {
        t = 0;
      } else {
        const disc = b * b - c;
        if (disc < 0) continue;
        t = -b - Math.sqrt(disc);
      }
      if (t >= 0 && t < minTBubble - 1e-9) {
        minTBubble = t;
        segmentHit = { row: occ.row, col: occ.col };
      }
    }

    const tStop = Math.min(minTBubble, tCeiling);

    if (tWall < tStop - 1e-7 && bounces < safeMaxBounces) {
      const nextX = dx < 0 ? minX : maxX;
      const nextY = y + dy * tWall;
      points.push({ x: nextX, y: nextY });
      x = nextX;
      y = nextY;
      dx = -dx;
      bounces += 1;
      continue;
    }

    const tFinal =
      tWall < tStop - 1e-7 ? tWall : tStop;
    const stopX = Math.max(minX, Math.min(maxX, x + dx * tFinal));
    const stopY = Math.max(minY, y + dy * tFinal);
    points.push({ x: stopX, y: stopY });
    x = stopX;
    y = stopY;
    hitCell =
      tFinal === tStop && minTBubble <= tCeiling + 1e-7 ? segmentHit : null;
    break;
  }

  // 允许吸附至 row = BUBBLE_GRID_ROWS（第 12 行，越界判定层）
  const snapMaxRows = BUBBLE_GRID_ROWS + 1;
  const isOccupied = (coord: BubbleGridCoord): boolean => {
    if (coord.row < 0 || coord.row >= grid.length) return false;
    return (grid[coord.row]?.[coord.col] ?? null) !== null;
  };

  let landingCell: BubbleGridCoord;

  if (hitCell !== null) {
    const emptyNeighbors = getBubbleNeighborCoords(hitCell, snapMaxRows).filter(
      (n) => !isOccupied(n),
    );
    if (emptyNeighbors.length > 0) {
      landingCell = pickClosestCandidate(emptyNeighbors, x, y);
    } else {
      landingCell = findFallbackSnapCell(grid, x, y, snapMaxRows);
    }
  } else {
    // 命中顶部天花板：在第 0 行空位中选最近列
    const topEmpties: BubbleGridCoord[] = [];
    const topCols = getBubbleRowCols(0);
    for (let col = 0; col < topCols; col++) {
      if (!isOccupied({ row: 0, col })) {
        topEmpties.push({ row: 0, col });
      }
    }
    if (topEmpties.length > 0) {
      landingCell = pickClosestCandidate(topEmpties, x, y);
    } else {
      landingCell = findFallbackSnapCell(grid, x, y, snapMaxRows);
    }
  }

  return {
    points,
    landingCell,
    landingPos: gridToBoardPos(landingCell),
    bounces,
    hitCell,
  };
}

function findFallbackSnapCell(
  grid: ReadonlyBubbleGrid,
  stopX: number,
  stopY: number,
  maxRows: number,
): BubbleGridCoord {
  const anchoredCandidates: BubbleGridCoord[] = [];
  const allEmpties: BubbleGridCoord[] = [];

  for (let row = 0; row < maxRows; row++) {
    const cols = getBubbleRowCols(row);
    for (let col = 0; col < cols; col++) {
      if ((grid[row]?.[col] ?? null) !== null) continue;
      const coord = { row, col };
      allEmpties.push(coord);
      if (
        row === 0 ||
        getBubbleNeighborCoords(coord, maxRows).some(
          (n) => (grid[n.row]?.[n.col] ?? null) !== null,
        )
      ) {
        anchoredCandidates.push(coord);
      }
    }
  }

  if (anchoredCandidates.length > 0) {
    return pickClosestCandidate(anchoredCandidates, stopX, stopY);
  }
  if (allEmpties.length > 0) {
    return pickClosestCandidate(allEmpties, stopX, stopY);
  }
  return { row: BUBBLE_GRID_ROWS, col: 3 };
}

/**
 * 六边形 6 邻接 BFS：查找从 origin 出发与 targetColor 同色（含场上残留 rainbow 万能色）的连通团块。
 */
export function findConnectedColorMatches(
  grid: ReadonlyBubbleGrid,
  origin: BubbleGridCoord,
  targetColor: BubbleColor,
): BubbleGridCoord[] {
  const maxRows = grid.length;
  const originVal = grid[origin.row]?.[origin.col] ?? null;
  if (originVal !== targetColor && originVal !== 'rainbow') {
    return [];
  }

  const visited = new Set<string>([coordKey(origin)]);
  const queue: BubbleGridCoord[] = [origin];
  const matched: BubbleGridCoord[] = [origin];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const neighbor of getBubbleNeighborCoords(current, maxRows)) {
      const key = coordKey(neighbor);
      if (visited.has(key)) continue;
      const val = grid[neighbor.row]?.[neighbor.col] ?? null;
      if (val === targetColor || val === 'rainbow') {
        visited.add(key);
        matched.push(neighbor);
        queue.push(neighbor);
      }
    }
  }

  return matched;
}

/**
 * 悬空团块 BFS 检测：从第 0 行天花板向下遍历全部连通泡泡，未连通者全部坠落。
 */
export function findFloatingBubbleCoords(
  grid: ReadonlyBubbleGrid,
): BubbleGridCoord[] {
  const maxRows = grid.length;
  const anchored = new Set<string>();
  const queue: BubbleGridCoord[] = [];

  const topRow = grid[0];
  if (topRow) {
    for (let col = 0; col < topRow.length; col++) {
      if (topRow[col] !== null && topRow[col] !== undefined) {
        const coord = { row: 0, col };
        anchored.add(coordKey(coord));
        queue.push(coord);
      }
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const neighbor of getBubbleNeighborCoords(current, maxRows)) {
      const key = coordKey(neighbor);
      if (anchored.has(key)) continue;
      const val = grid[neighbor.row]?.[neighbor.col] ?? null;
      if (val !== null) {
        anchored.add(key);
        queue.push(neighbor);
      }
    }
  }

  const floating: BubbleGridCoord[] = [];
  for (let row = 0; row < maxRows; row++) {
    const rowArr = grid[row];
    if (!rowArr) continue;
    for (let col = 0; col < rowArr.length; col++) {
      if (rowArr[col] !== null && rowArr[col] !== undefined) {
        const coord = { row, col };
        if (!anchored.has(coordKey(coord))) {
          floating.push(coord);
        }
      }
    }
  }

  return floating;
}

/**
 * 收集以 center 为中心、六边形步距 <= radius 的全部有效棋盘坐标（跨越空位，真实空间范围）。
 */
function collectHexRadiusCoords(
  center: BubbleGridCoord,
  radius: number,
  maxRows: number,
): BubbleGridCoord[] {
  const visited = new Set<string>([coordKey(center)]);
  const queue: Array<{ readonly coord: BubbleGridCoord; readonly dist: number }> =
    [{ coord: center, dist: 0 }];
  const coords: BubbleGridCoord[] = [center];

  while (queue.length > 0) {
    const { coord, dist } = queue.shift()!;
    if (dist >= radius) continue;
    for (const neighbor of getBubbleNeighborCoords(coord, maxRows)) {
      const key = coordKey(neighbor);
      if (visited.has(key)) continue;
      visited.add(key);
      coords.push(neighbor);
      queue.push({ coord: neighbor, dist: dist + 1 });
    }
  }

  return coords;
}

/**
 * 权威单发泡泡结算纯函数：
 * 1. 计算反弹轨迹与落点（含第 12 行越界层绝境救球支持）；
 * 2. 执行同色 >= 3 消除、炸弹 2 圈爆破、彩虹万能匹配、冰冻 1 圈霜爆与 6 秒减速；
 * 3. 执行悬空团块 BFS 坠落；
 * 4. 按超出 3 颗、掉落数与连击倍率换算得分与火拼攻击顶行数；
 * 5. 检测结算后是否仍有残留泡泡停留在第 12 行（越界 KO）。
 */
export function resolveBubbleShot(
  grid: ReadonlyBubbleGrid,
  shot: BubbleShotInput,
  _rng?: () => number,
): BubbleShotResolution {
  const workRows = BUBBLE_GRID_ROWS + 1;
  const workGrid = cloneBubbleGrid(grid, workRows);
  const trajectory = computeBubbleTrajectory(grid, shot.angleRad, shot.maxBounces);
  const landingCell = trajectory.landingCell;

  if (
    landingCell.row >= 0 &&
    landingCell.row < workRows &&
    landingCell.col >= 0 &&
    landingCell.col < getBubbleRowCols(landingCell.row)
  ) {
    workGrid[landingCell.row]![landingCell.col] = shot.bubble;
  }

  const poppedMap = new Map<string, BubbleCellEvent>();
  let specialTriggered: BubbleSpecialKind | null = null;
  let freezeTargetMs = 0;

  const markPopped = (coord: BubbleGridCoord): void => {
    const kind = workGrid[coord.row]?.[coord.col] ?? null;
    if (kind === null) return;
    const key = coordKey(coord);
    if (!poppedMap.has(key)) {
      poppedMap.set(key, { row: coord.row, col: coord.col, kind });
    }
  };

  if (shot.bubble === 'bomb') {
    specialTriggered = 'bomb';
    // 炸弹引爆周围 2 圈内全部泡泡（支持波及场上另一颗炸弹连锁引爆）
    const bombQueue: BubbleGridCoord[] = [landingCell];
    const detonatedBombs = new Set<string>([coordKey(landingCell)]);
    while (bombQueue.length > 0) {
      const origin = bombQueue.shift()!;
      for (const coord of collectHexRadiusCoords(origin, 2, workRows)) {
        const val = workGrid[coord.row]?.[coord.col] ?? null;
        if (val === null) continue;
        markPopped(coord);
        if (val === 'bomb') {
          const bKey = coordKey(coord);
          if (!detonatedBombs.has(bKey)) {
            detonatedBombs.add(bKey);
            bombQueue.push(coord);
          }
        }
      }
    }
  } else if (shot.bubble === 'rainbow') {
    // 彩虹：优先消除所有邻接大小 >= 2 的同色团块（与自身构成 >= 3）；
    // 若邻接均为单颗色块，则自动消除最大邻接团块；若孤立落于空天花板则留作万能块。
    const neighbors = getBubbleNeighborCoords(landingCell, workRows);
    const hasAnyOccupiedNeighbor = neighbors.some(
      (n) => (workGrid[n.row]?.[n.col] ?? null) !== null,
    );

    const clustersByColor: Array<{
      readonly color: BubbleColor;
      readonly cells: BubbleGridCoord[];
    }> = [];
    if (hasAnyOccupiedNeighbor) {
      for (const color of BUBBLE_NORMAL_COLORS) {
        // findConnectedColorMatches 从 landingCell（值为 'rainbow'）出发自动合并所有邻接该色团块（含链式彩虹）
        const connected = findConnectedColorMatches(workGrid, landingCell, color);
        const colorCells = connected.filter(
          (c) => !(c.row === landingCell.row && c.col === landingCell.col),
        );
        const hasTargetColor = colorCells.some(
          (c) => workGrid[c.row]?.[c.col] === color,
        );
        if (hasTargetColor && colorCells.length > 0) {
          clustersByColor.push({ color, cells: colorCells });
        }
      }
    }

    const qualifiedClusters = clustersByColor.filter((c) => c.cells.length >= 2);
    if (qualifiedClusters.length > 0) {
      specialTriggered = 'rainbow';
      markPopped(landingCell);
      for (const cluster of qualifiedClusters) {
        for (const c of cluster.cells) {
          markPopped(c);
        }
      }
    } else if (clustersByColor.length > 0) {
      specialTriggered = 'rainbow';
      clustersByColor.sort((a, b) => b.cells.length - a.cells.length);
      markPopped(landingCell);
      for (const c of clustersByColor[0]!.cells) {
        markPopped(c);
      }
    } else if (hasAnyOccupiedNeighbor) {
      // 邻接全部为特殊泡泡时，连同直接邻接一并炫彩消融
      specialTriggered = 'rainbow';
      markPopped(landingCell);
      for (const n of neighbors) {
        if ((workGrid[n.row]?.[n.col] ?? null) !== null) {
          markPopped(n);
        }
      }
    }
  } else if (shot.bubble === 'ice') {
    specialTriggered = 'ice';
    freezeTargetMs = BUBBLE_FREEZE_DURATION_MS;
    // 冰冻泡泡触发 1 圈寒霜碎裂并向对手发射 6 秒冰霜减速诅咒
    for (const coord of collectHexRadiusCoords(landingCell, 1, workRows)) {
      markPopped(coord);
    }
  } else {
    // 普通 6 色泡泡：同色（含场上万能彩虹）>= 3 消除
    const matches = findConnectedColorMatches(workGrid, landingCell, shot.bubble);
    if (matches.length >= BUBBLE_MIN_MATCH_COUNT) {
      for (const c of matches) {
        markPopped(c);
      }
    }
  }

  const poppedCells = sortCellEvents([...poppedMap.values()]);
  for (const popped of poppedCells) {
    workGrid[popped.row]![popped.col] = null;
  }

  // 悬空团块 BFS 坠落
  const floatingCoords = findFloatingBubbleCoords(workGrid);
  const droppedList: BubbleCellEvent[] = [];
  for (const coord of floatingCoords) {
    const kind = workGrid[coord.row]?.[coord.col] ?? null;
    if (kind !== null) {
      droppedList.push({ row: coord.row, col: coord.col, kind });
      workGrid[coord.row]![coord.col] = null;
    }
  }
  const droppedCells = sortCellEvents(droppedList);

  const cleared = poppedCells.length > 0 || droppedCells.length > 0;
  const prevCombo = Math.max(0, Math.floor(shot.currentCombo ?? 0));
  const nextCombo = cleared ? prevCombo + 1 : 0;

  const remainingCount = countBubblesInGrid(workGrid);
  const allClear = cleared && remainingCount === 0;

  const comboMultiplier = nextCombo >= 2 ? 1 + (nextCombo - 1) * 0.35 : 1;
  const baseScore =
    poppedCells.length * 100 +
    droppedCells.length * 220 +
    (specialTriggered !== null ? 150 : 0);
  const scoreDelta = cleared
    ? Math.round(baseScore * comboMultiplier) + (allClear ? 1_000 : 0)
    : 0;

  // 火拼攻击压力换算：超出 3 颗、每颗悬空掉落、连击 >= 2、清屏完美大满贯
  const extraPopped = Math.max(0, poppedCells.length - BUBBLE_MIN_MATCH_COUNT);
  const rawPressure = cleared
    ? extraPopped * 1.5 +
      droppedCells.length * 1.5 +
      (nextCombo >= 2 ? (nextCombo - 1) * 3 : 0) +
      (allClear ? 6 : 0)
    : 0;
  const attackPressure = Math.round(rawPressure * 10) / 10;
  const garbageProduced = Math.min(
    BUBBLE_MAX_GARBAGE_PER_SHOT,
    Math.floor(rawPressure / 3 + 1e-9),
  );

  // 检查第 12 行越界层是否残留任何泡泡
  const overflowRow = workGrid[BUBBLE_GRID_ROWS]!;
  const overflowed = overflowRow.some((cell) => cell !== null);
  const nextGrid = workGrid.slice(0, BUBBLE_GRID_ROWS);

  return {
    nextGrid,
    trajectory,
    landingCell,
    poppedCells,
    droppedCells,
    specialTriggered,
    overflowed,
    garbageProduced,
    attackPressure,
    scoreDelta,
    nextCombo,
    freezeTargetMs,
  };
}

/**
 * 顶部压入攻击/自然压顶行（带随机突破缺口与防三连干扰色），返回新盘面与是否越界 KO。
 */
export function applyGarbageRows(
  grid: ReadonlyBubbleGrid,
  count: number,
  seed: number,
): ApplyGarbageResult {
  const rowsToAdd = Math.max(0, Math.floor(count));
  if (rowsToAdd === 0) {
    return {
      nextGrid: cloneBubbleGrid(grid, BUBBLE_GRID_ROWS),
      overflowed: false,
      rowsAdded: 0,
    };
  }

  let overflowed = false;
  for (let row = 0; row < BUBBLE_GRID_ROWS; row++) {
    if (row + rowsToAdd < BUBBLE_GRID_ROWS) continue;
    const rowArr = grid[row];
    if (rowArr && rowArr.some((cell) => cell !== null && cell !== undefined)) {
      overflowed = true;
      break;
    }
  }

  const nextGrid = createEmptyBubbleGrid(BUBBLE_GRID_ROWS);

  // 将既有行向下平移 rowsToAdd 行，奇偶宽度切换时优先向空隙收拢，避免无谓丢失泡泡
  for (let oldRow = 0; oldRow < BUBBLE_GRID_ROWS; oldRow++) {
    const targetRow = oldRow + rowsToAdd;
    if (targetRow >= BUBBLE_GRID_ROWS) continue;
    const srcRow = grid[oldRow];
    if (!srcRow) continue;
    const dstRow = nextGrid[targetRow]!;
    const srcCols = srcRow.length;
    const dstCols = dstRow.length;

    if (srcCols <= dstCols) {
      for (let c = 0; c < srcCols; c++) {
        dstRow[c] = srcRow[c] ?? null;
      }
    } else {
      // 8 列偶行落入 7 列奇行
      const lastCell = srcRow[dstCols] ?? null;
      for (let c = 0; c < dstCols; c++) {
        dstRow[c] = srcRow[c] ?? null;
      }
      if (lastCell !== null) {
        let rightmostGap = -1;
        for (let c = dstCols - 1; c >= 0; c--) {
          if (dstRow[c] === null) {
            rightmostGap = c;
            break;
          }
        }
        if (rightmostGap !== -1) {
          for (let c = rightmostGap; c < dstCols - 1; c++) {
            dstRow[c] = dstRow[c + 1] ?? null;
          }
          dstRow[dstCols - 1] = lastCell;
        }
      }
    }
  }

  // 生成顶部新增攻击行（每行保留 1 个随机策略缺口，避免同色水平三连送分，且避开最左/最右边缘支撑位）
  const rng = createSeededRng(seed);
  const actualNewRows = Math.min(rowsToAdd, BUBBLE_GRID_ROWS);
  for (let row = 0; row < actualNewRows; row++) {
    const dstRow = nextGrid[row]!;
    const cols = dstRow.length;
    const gapCol =
      cols >= 3 ? 1 + Math.floor(rng() * (cols - 2)) : Math.floor(rng() * cols);
    for (let col = 0; col < cols; col++) {
      if (col === gapCol) {
        dstRow[col] = null;
        continue;
      }
      let colorIdx = Math.floor(rng() * BUBBLE_NORMAL_COLORS.length);
      let picked = BUBBLE_NORMAL_COLORS[colorIdx]!;
      if (
        col >= 2 &&
        dstRow[col - 1] === picked &&
        dstRow[col - 2] === picked
      ) {
        colorIdx = (colorIdx + 1) % BUBBLE_NORMAL_COLORS.length;
        picked = BUBBLE_NORMAL_COLORS[colorIdx]!;
      }
      dstRow[col] = picked;
    }
  }

  // 压行跨奇偶拓扑翻转或策略缺口可能产生无顶部支撑的孤岛泡泡：立即就地清理，绝不留给后续空枪白送塌方分与攻击行
  const orphaned = findFloatingBubbleCoords(nextGrid);
  for (const coord of orphaned) {
    const rowArr = nextGrid[coord.row];
    if (rowArr && coord.col < rowArr.length) {
      rowArr[coord.col] = null;
    }
  }

  return {
    nextGrid,
    overflowed,
    rowsAdded: rowsToAdd,
  };
}

// ============================================================
// 客户端命令载荷 Zod Schema
// ============================================================

export const bubbleDifficultySchema = z.enum(BUBBLE_BATTLE_DIFFICULTIES);

export const bubbleConfigureGamePayloadSchema = z.object({
  difficulty: bubbleDifficultySchema,
});

export type BubbleConfigureGamePayload = z.infer<
  typeof bubbleConfigureGamePayloadSchema
>;

export const bubbleStartRoundPayloadSchema = z.object({
  difficulty: bubbleDifficultySchema.optional(),
});

export type BubbleStartRoundPayload = z.infer<
  typeof bubbleStartRoundPayloadSchema
>;

export const bubbleFirePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  angleRad: z
    .number()
    .finite()
    .min(BUBBLE_MIN_AIM_ANGLE_RAD)
    .max(BUBBLE_MAX_AIM_ANGLE_RAD),
  swapHeld: z.boolean().optional(),
});

export type BubbleFirePayload = z.infer<typeof bubbleFirePayloadSchema>;

export const bubbleSwapPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
});

export type BubbleSwapPayload = z.infer<typeof bubbleSwapPayloadSchema>;

export const bubbleUpdateAimPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  angleRad: z
    .number()
    .finite()
    .min(BUBBLE_MIN_AIM_ANGLE_RAD)
    .max(BUBBLE_MAX_AIM_ANGLE_RAD),
});

export type BubbleUpdateAimPayload = z.infer<
  typeof bubbleUpdateAimPayloadSchema
>;

export const bubbleReturnToLobbyPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
});

export type BubbleReturnToLobbyPayload = z.infer<
  typeof bubbleReturnToLobbyPayloadSchema
>;
