/**
 * 浏览器与纯 Node 共享的轻量 WebRTC 结构化类型定义。
 * 与 DOM 标准 RTCIceServer / RTCIceTransportPolicy / RTCStatsReport 结构兼容，
 * 无需强依赖 DOM lib 即可在 Node 与前端共用。
 */

export type IceTransportPolicy = 'all' | 'relay';

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
  credentialType?: 'password';
}

export interface RTCStatsEntryLike {
  readonly id: string;
  readonly type: string;
  readonly timestamp: number;
  readonly [key: string]: unknown;
}

export interface RTCStatsReportLike {
  values(): IterableIterator<RTCStatsEntryLike>;
}
