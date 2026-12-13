import {
  browserIceConfiguration,
  type ConnectionRoute,
  type IceServerConfig,
} from '@online/webrtc';

/**
 * 语音发言权、开麦失败与 LiveKit RTCConfiguration 的纯规则
 * （不依赖 livekit-client 运行时，便于单测、也不打断懒加载分包）。
 */

/**
 * LiveKit 协议枚举 TrackSource.MICROPHONE 的线上取值（@livekit/protocol 生成代码：`MICROPHONE = 2`）。
 * livekit-client 未再导出该枚举，而 @livekit/protocol 不是本包的直接依赖，因此按协议常量引用。
 */
export const PROTO_TRACK_SOURCE_MICROPHONE = 2;

/** LiveKit ParticipantPermission 中与发布相关的字段（结构化子集）。 */
export interface PublishPermissionLike {
  readonly canPublish?: boolean;
  readonly canPublishSources?: readonly number[];
}

/**
 * 本端是否被 LiveKit 允许发布麦克风；权限尚未下发时返回 null（由调用方回退到语音凭证中的声明）。
 * 与 livekit-client LocalParticipant 发布前的判定一致：
 * canPublish 为真，且 canPublishSources 为空（不限来源）或包含 MICROPHONE。
 */
export function micPublishAllowed(permissions: PublishPermissionLike | undefined | null): boolean | null {
  if (!permissions || typeof permissions.canPublish !== 'boolean') return null;
  if (!permissions.canPublish) return false;
  const sources = permissions.canPublishSources;
  if (!sources || sources.length === 0) return true;
  return sources.includes(PROTO_TRACK_SOURCE_MICROPHONE);
}

export interface MicFailure {
  readonly textZh: string;
  /** 是否属于需要用户介入的永久性失败（权限 / 设备）：只有这类失败才把用户意愿改写为闭麦。 */
  readonly permanent: boolean;
}

const PERMANENT_MIC_ERRORS = new Set(['NotAllowedError', 'SecurityError', 'NotFoundError', 'OverconstrainedError']);

export function micFailureOf(err: unknown): MicFailure {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return { textZh: '浏览器未授予麦克风权限，已为你保持闭麦；在地址栏允许后可重新开麦', permanent: true };
  }
  if (PERMANENT_MIC_ERRORS.has(name)) {
    return { textZh: '没有找到可用的麦克风设备，已为你保持闭麦', permanent: true };
  }
  return { textZh: '暂时无法开启麦克风，已保留你的开麦意愿，语音重连后会自动重试', permanent: false };
}

/** 浏览器 RTCIceServer 不再声明 credentialType，按 DOM 类型投影。 */
export function toRtcIceServers(servers: readonly IceServerConfig[]): RTCIceServer[] {
  return servers.map((s) => {
    const out: RTCIceServer = { urls: s.urls };
    if (s.username !== undefined) out.username = s.username;
    if (s.credential !== undefined) out.credential = s.credential;
    return out;
  });
}

/**
 * 组装传给 LiveKit SDK 的 RTCConfiguration：
 * - 仅当控制面显式下发 ICE 服务器或用户强制选择「直连(direct)」时才设置 `iceServers`；
 * - 当 `servers` 为空且线路为 `auto` / `relay` 时省略 `iceServers`（保持 `undefined`），
 *   避免传空数组 `[]` 屏蔽 LiveKit SFU `JoinResponse.iceServers` 下发的内置 TURN/TLS 凭证。
 */
export function buildLiveKitRtcConfig(
  route: ConnectionRoute,
  servers: readonly IceServerConfig[],
): RTCConfiguration {
  const iceConfig = browserIceConfiguration(route, servers);
  if (iceConfig.iceServers.length > 0 || route === 'direct') {
    return {
      iceServers: toRtcIceServers(iceConfig.iceServers),
      iceTransportPolicy: iceConfig.iceTransportPolicy,
    };
  }
  return {
    iceTransportPolicy: iceConfig.iceTransportPolicy,
  };
}
