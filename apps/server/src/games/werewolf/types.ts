/**
 * 一夜狼人杀服务端内部领域类型定义（三层身份严格隔离）。
 */

import type {
  ErrorCode,
  GamePhase,
  KnowledgeRecord,
  NightPhaseId,
  PlayerSeatId,
  ResolutionResult,
  RoleId,
  SeatId,
  SwapHistoryEntry,
} from '@online/shared';

export interface GameSessionMemberInfo {
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly isConnected: boolean;
  readonly isHost: boolean;
}

export interface InternalSeat {
  readonly seatId: SeatId;
  readonly isCenter: boolean;
  readonly occupantPlayerId: string | null;
  /** 可变当前底牌（仅服务端内部与结算可见，绝不提前发往前端）。 */
  currentRoleId: RoleId;
}

export interface NightPhaseRuntimeEntry {
  readonly phaseId: NightPhaseId;
  /** 按发牌初始身份 initialRoles 确定的本阶段合法行动者列表。 */
  readonly eligiblePlayerIds: readonly string[];
  readonly submittedPlayerIds: Set<string>;
  /** 固定公开时长，绝不随在场人数或孤狼动态延长/缩短。 */
  readonly durationMs: number;
}

export interface WerewolfRoundState {
  readonly roundId: string;
  phase: Exclude<GamePhase, 'LOBBY'>;
  readonly deck: readonly RoleId[];
  /** 本局实际启用的玩家座位列表（SEAT_0 .. SEAT_{N-1}，3–10 人）。 */
  readonly activePlayerSeatIds: readonly PlayerSeatId[];
  /** 第一层：发牌瞬间冻结的初始身份，全局只读，绝不因换牌改写。 */
  readonly initialRoles: ReadonlyMap<SeatId, RoleId>;
  /** 第二层：牌桌 N+3 个座位当前持有的真实底牌（强盗/捣蛋鬼/酒鬼仅改写此层）。 */
  readonly seats: Map<SeatId, InternalSeat>;
  readonly playerSeatMap: ReadonlyMap<string, PlayerSeatId>;
  /** 第三层：每位玩家独立的本夜记忆线索日志（追加写，互不可见，不被后续换牌回溯覆盖）。 */
  readonly privateKnowledge: Map<string, KnowledgeRecord[]>;
  readonly publicNightSchedule: readonly NightPhaseId[];
  readonly nightEntries: readonly NightPhaseRuntimeEntry[];
  currentNightPhaseIndex: number | null;
  phaseStartedAt: number | null;
  phaseEndsAt: number | null;
  readonly swapHistory: SwapHistoryEntry[];
  readonly readyToVotePlayerIds: Set<string>;
  readonly votes: Map<string, PlayerSeatId>;
  resolutionResult: ResolutionResult | null;
}

export type GameCommandOutcome =
  | { readonly ok: true; readonly messageZh?: string }
  | { readonly ok: false; readonly code: ErrorCode; readonly messageZh: string };
