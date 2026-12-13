/**
 * 适配自 agricuture: frontend/mobile-web/src/webrtc/transport-recovery.ts
 *
 * 严格约束：本模块是【纯只读诊断观察状态机】，绝不发出 restart-ice 或 full-rebuild 指令，
 * 避免与 LiveKit SDK 内部 PeerConnection 恢复控制循环冲突。
 *
 * 复用的核心工程语义：
 * - 代次隔离（sessionGeneration）：旧会话的延迟事件被静默忽略，绝不污染新会话状态；
 * - 断线宽限期（disconnected-grace，默认 8 秒）：瞬断不立刻报警；
 * - 健康度滞回（degradeSampleThreshold / recoverSampleThreshold）：单次抖动不抖动 UI；
 * - 隐藏标签页与夜晚服务端禁言保护：不因静音或后台节流产生误报；
 * - 区分「自己主动闭麦」与「夜晚服务端全员禁言」，保留用户主动静音意愿。
 */

import type {
  AudioHealthReading,
  ElderConnectionKind,
  TransportPath,
} from './audio-webrtc-stats.js';
import { summarizeTransportPathForElder } from './audio-webrtc-stats.js';

export const DEFAULT_DISCONNECTED_GRACE_MS = 8_000;

export type VoiceObserverLifecycle =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'disconnected-grace'
  | 'reconnecting'
  | 'connection-lost';

export type VoiceObserverHealth = 'unknown' | 'healthy' | 'suspect' | 'degraded';

export type VoiceMuteStatus = 'open' | 'user_muted' | 'server_night_muted';

export interface VoiceSessionObserverConfig {
  readonly disconnectedGraceMs: number;
  readonly degradeSampleThreshold: number;
  readonly recoverSampleThreshold: number;
}

export const DEFAULT_VOICE_OBSERVER_CONFIG: VoiceSessionObserverConfig = {
  disconnectedGraceMs: DEFAULT_DISCONNECTED_GRACE_MS,
  degradeSampleThreshold: 3,
  recoverSampleThreshold: 2,
};

export interface VoiceSessionObserverState {
  readonly lifecycle: VoiceObserverLifecycle;
  readonly sessionGeneration: number;
  readonly path: TransportPath;
  readonly health: VoiceObserverHealth;
  readonly badSamples: number;
  readonly goodSamples: number;
  readonly graceDeadlineAt: number | null;
  readonly online: boolean;
  readonly visible: boolean;
  /** 服务端当前是否允许发言（夜晚阶段为 false） */
  readonly serverCanPublish: boolean;
  /** 用户本人是否希望开麦（服务端禁言不覆盖该意愿） */
  readonly userDesiredMicEnabled: boolean;
}

type GenerationScoped = { readonly sessionGeneration?: number };

export type VoiceSessionObserverEvent =
  | { readonly type: 'START'; readonly now: number }
  | { readonly type: 'STOP'; readonly now: number }
  | ({
      readonly type: 'CONNECTED';
      readonly path: TransportPath;
      readonly now: number;
    } & GenerationScoped)
  | ({ readonly type: 'RECONNECTING'; readonly now: number } & GenerationScoped)
  | ({ readonly type: 'DISCONNECTED'; readonly now: number } & GenerationScoped)
  | ({
      readonly type: 'TELEMETRY';
      readonly path: TransportPath;
      readonly reading: AudioHealthReading;
      readonly now: number;
    } & GenerationScoped)
  | { readonly type: 'SERVER_POLICY_CHANGED'; readonly canPublish: boolean }
  | { readonly type: 'USER_MIC_INTENT_CHANGED'; readonly enabled: boolean }
  | { readonly type: 'NETWORK_CHANGED'; readonly online: boolean }
  | { readonly type: 'VISIBILITY_CHANGED'; readonly visible: boolean }
  | { readonly type: 'TICK'; readonly now: number };

/**
 * 纯只读诊断事件（供 UI 提示与诊断日志消费，不包含任何驱动 ICE/PC 的指令）。
 */
export type VoiceObservation =
  | {
      readonly kind: 'path-changed';
      readonly previousPath: TransportPath;
      readonly nextPath: TransportPath;
    }
  | {
      readonly kind: 'health-changed';
      readonly previousHealth: VoiceObserverHealth;
      readonly nextHealth: VoiceObserverHealth;
    }
  | {
      readonly kind: 'grace-expired';
      readonly at: number;
    };

export interface VoiceSessionObserverResult {
  readonly state: VoiceSessionObserverState;
  readonly observations: readonly VoiceObservation[];
}

export function createVoiceSessionObserverState(): VoiceSessionObserverState {
  return {
    lifecycle: 'idle',
    sessionGeneration: 0,
    path: 'unknown',
    health: 'unknown',
    badSamples: 0,
    goodSamples: 0,
    graceDeadlineAt: null,
    online: true,
    visible: true,
    serverCanPublish: true,
    userDesiredMicEnabled: true,
  };
}

function isStaleGeneration(
  state: VoiceSessionObserverState,
  event: VoiceSessionObserverEvent,
): boolean {
  if (!('sessionGeneration' in event) || event.sessionGeneration === undefined) {
    return false;
  }
  return event.sessionGeneration !== state.sessionGeneration;
}

function confirmedPath(
  next: TransportPath,
  previous: TransportPath,
): TransportPath {
  return next === 'unknown' ? previous : next;
}

function positiveInt(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 1 ? Math.trunc(value) : fallback;
}

export function reduceVoiceSessionObserver(
  current: VoiceSessionObserverState,
  event: VoiceSessionObserverEvent,
  config: VoiceSessionObserverConfig = DEFAULT_VOICE_OBSERVER_CONFIG,
): VoiceSessionObserverResult {
  if (isStaleGeneration(current, event)) {
    return { state: current, observations: [] };
  }

  switch (event.type) {
    case 'START':
      return {
        state: {
          ...current,
          lifecycle: 'connecting',
          sessionGeneration: current.sessionGeneration + 1,
          path: 'unknown',
          health: 'unknown',
          badSamples: 0,
          goodSamples: 0,
          graceDeadlineAt: null,
        },
        observations: [],
      };

    case 'STOP':
      return {
        state: {
          ...current,
          lifecycle: 'idle',
          path: 'unknown',
          health: 'unknown',
          badSamples: 0,
          goodSamples: 0,
          graceDeadlineAt: null,
        },
        observations: [],
      };

    case 'SERVER_POLICY_CHANGED': {
      // 进入夜晚服务端禁言时清零坏样本计数，防止禁言静默产生误报
      const resetSamples = !event.canPublish;
      return {
        state: {
          ...current,
          serverCanPublish: event.canPublish,
          badSamples: resetSamples ? 0 : current.badSamples,
          health:
            resetSamples && current.health === 'suspect'
              ? 'unknown'
              : current.health,
        },
        observations: [],
      };
    }

    case 'USER_MIC_INTENT_CHANGED':
      return {
        state: {
          ...current,
          userDesiredMicEnabled: event.enabled,
        },
        observations: [],
      };

    case 'NETWORK_CHANGED':
      return {
        state: { ...current, online: event.online },
        observations: [],
      };

    case 'VISIBILITY_CHANGED':
      return {
        state: {
          ...current,
          visible: event.visible,
          badSamples: event.visible ? current.badSamples : 0,
          goodSamples: event.visible ? current.goodSamples : 0,
          health: event.visible ? current.health : 'unknown',
        },
        observations: [],
      };

    case 'CONNECTED': {
      if (current.lifecycle === 'idle') {
        return { state: current, observations: [] };
      }
      const nextPath = confirmedPath(event.path, current.path);
      const observations: VoiceObservation[] = [];
      if (nextPath !== current.path) {
        observations.push({
          kind: 'path-changed',
          previousPath: current.path,
          nextPath,
        });
      }
      return {
        state: {
          ...current,
          lifecycle: 'connected',
          path: nextPath,
          health: current.health === 'degraded' ? 'suspect' : 'healthy',
          badSamples: 0,
          goodSamples: 0,
          graceDeadlineAt: null,
        },
        observations,
      };
    }

    case 'RECONNECTING': {
      if (current.lifecycle === 'idle') {
        return { state: current, observations: [] };
      }
      return {
        state: {
          ...current,
          lifecycle: 'reconnecting',
          health: 'suspect',
          badSamples: 0,
          goodSamples: 0,
        },
        observations: [],
      };
    }

    case 'DISCONNECTED': {
      if (current.lifecycle === 'idle') {
        return { state: current, observations: [] };
      }
      const graceMs = positiveInt(
        config.disconnectedGraceMs,
        DEFAULT_DISCONNECTED_GRACE_MS,
      );
      return {
        state: {
          ...current,
          lifecycle: 'disconnected-grace',
          health: 'suspect',
          graceDeadlineAt: event.now + graceMs,
        },
        observations: [],
      };
    }

    case 'TICK': {
      if (
        current.lifecycle === 'disconnected-grace' &&
        current.graceDeadlineAt !== null &&
        event.now >= current.graceDeadlineAt
      ) {
        const observations: VoiceObservation[] = [
          { kind: 'grace-expired', at: event.now },
        ];
        if (current.health !== 'degraded') {
          observations.push({
            kind: 'health-changed',
            previousHealth: current.health,
            nextHealth: 'degraded',
          });
        }
        return {
          state: {
            ...current,
            lifecycle: 'connection-lost',
            health: 'degraded',
            graceDeadlineAt: null,
          },
          observations,
        };
      }
      return { state: current, observations: [] };
    }

    case 'TELEMETRY': {
      if (current.lifecycle !== 'connected' || !current.visible) {
        return { state: current, observations: [] };
      }
      const nextPath = confirmedPath(event.path, current.path);
      const observations: VoiceObservation[] = [];
      if (nextPath !== current.path) {
        observations.push({
          kind: 'path-changed',
          previousPath: current.path,
          nextPath,
        });
      }

      // DTX 静音或未知采样绝不递增坏样本，也不贸然覆盖既有状态
      if (event.reading === 'unknown') {
        return {
          state: { ...current, path: nextPath },
          observations,
        };
      }

      const degradeThreshold = positiveInt(config.degradeSampleThreshold, 3);
      const recoverThreshold = positiveInt(config.recoverSampleThreshold, 2);

      if (event.reading === 'degraded') {
        const nextBad = Math.min(current.badSamples + 1, degradeThreshold);
        const nextHealth: VoiceObserverHealth =
          nextBad >= degradeThreshold ? 'degraded' : 'suspect';
        if (nextHealth !== current.health) {
          observations.push({
            kind: 'health-changed',
            previousHealth: current.health,
            nextHealth,
          });
        }
        return {
          state: {
            ...current,
            path: nextPath,
            badSamples: nextBad,
            goodSamples: 0,
            health: nextHealth,
          },
          observations,
        };
      }

      // event.reading === 'healthy'
      if (current.health === 'degraded') {
        const nextGood = current.goodSamples + 1;
        if (nextGood >= recoverThreshold) {
          observations.push({
            kind: 'health-changed',
            previousHealth: current.health,
            nextHealth: 'healthy',
          });
          return {
            state: {
              ...current,
              path: nextPath,
              badSamples: 0,
              goodSamples: 0,
              health: 'healthy',
            },
            observations,
          };
        }
        return {
          state: {
            ...current,
            path: nextPath,
            badSamples: 0,
            goodSamples: nextGood,
          },
          observations,
        };
      }

      if (current.health !== 'healthy') {
        observations.push({
          kind: 'health-changed',
          previousHealth: current.health,
          nextHealth: 'healthy',
        });
      }
      return {
        state: {
          ...current,
          path: nextPath,
          badSamples: 0,
          goodSamples: 0,
          health: 'healthy',
        },
        observations,
      };
    }
  }
}

export interface VoiceUiSummary {
  readonly transportLabelZh: ElderConnectionKind;
  readonly statusLabelZh: string;
  readonly muteStatus: VoiceMuteStatus;
  readonly muteLabelZh: string;
  readonly effectiveMicEnabled: boolean;
}

/**
 * 生成面向中文界面的语音连接与静音状态摘要。
 */
export function summarizeVoiceObserverForUi(
  state: VoiceSessionObserverState,
): VoiceUiSummary {
  const transportLabelZh = summarizeTransportPathForElder(state.path);

  let statusLabelZh: string;
  switch (state.lifecycle) {
    case 'idle':
      statusLabelZh = '语音未加入';
      break;
    case 'connecting':
      statusLabelZh = '语音连接中';
      break;
    case 'reconnecting':
    case 'disconnected-grace':
      statusLabelZh = '语音重连中';
      break;
    case 'connection-lost':
      statusLabelZh = '语音已断开';
      break;
    case 'connected':
      statusLabelZh =
        state.health === 'degraded'
          ? '语音波动'
          : state.health === 'suspect'
            ? '网络轻微抖动'
            : '语音正常';
      break;
  }

  const muteStatus: VoiceMuteStatus = !state.serverCanPublish
    ? 'server_night_muted'
    : !state.userDesiredMicEnabled
      ? 'user_muted'
      : 'open';

  const muteLabelZh =
    muteStatus === 'server_night_muted'
      ? '夜晚服务端全员禁言'
      : muteStatus === 'user_muted'
        ? '已主动闭麦'
        : '麦克风已开启';

  return {
    transportLabelZh,
    statusLabelZh,
    muteStatus,
    muteLabelZh,
    effectiveMicEnabled: state.serverCanPublish && state.userDesiredMicEnabled,
  };
}
