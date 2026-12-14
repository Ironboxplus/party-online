/**
 * 服务端全局时序与资源回收配置（支持测试注入短时长，避免测试空等）。
 */

export interface ServerTimingConfig {
  /** 每个公开夜晚阶段的固定时长（ms），无论场上 0/1/2 名行动者均走满此时长。 */
  readonly nightPhaseDurationMs: number;
  /** 白天讨论阶段时长（ms）。 */
  readonly dayDurationMs: number;
  /** 投票阶段时长（ms）。 */
  readonly votingDurationMs: number;
  /** 房主断线后自动顺延新房主的等待时长（ms）；绝不暂停夜晚。 */
  readonly hostDisconnectTimeoutMs: number;
  /** 空闲房间过期回收阈值（ms）。 */
  readonly roomIdleTtlMs: number;
  /** 定期 GC 扫描间隔（ms）。 */
  readonly gcIntervalMs: number;
}

export const DEFAULT_SERVER_TIMING_CONFIG: ServerTimingConfig = {
  nightPhaseDurationMs: 15_000,
  dayDurationMs: 300_000,
  votingDurationMs: 60_000,
  hostDisconnectTimeoutMs: 30_000,
  roomIdleTtlMs: 3_600_000,
  gcIntervalMs: 60_000,
};

export function resolveTimingConfig(
  overrides?: Partial<ServerTimingConfig>,
): ServerTimingConfig {
  return {
    ...DEFAULT_SERVER_TIMING_CONFIG,
    ...overrides,
  };
}
