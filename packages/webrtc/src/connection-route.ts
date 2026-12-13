/**
 * 复用自 homeassitant: apps/dashboard/src/domain/camera/connection-route.ts
 * 改造目的：适配语音房间 LiveKit rtcConfig 的自动/直连/中继线路切换与可用性判定。
 */

import type { IceServerConfig, IceTransportPolicy } from './types.js';
export type { IceServerConfig, IceTransportPolicy };

export const CONNECTION_ROUTES = ['auto', 'direct', 'relay'] as const;
export type ConnectionRoute = (typeof CONNECTION_ROUTES)[number];

export const CONNECTION_ROUTE_LABELS_ZH: Record<ConnectionRoute, string> = {
  auto: '自动',
  direct: '直连',
  relay: '中继',
};

export function isConnectionRoute(value: unknown): value is ConnectionRoute {
  return (
    typeof value === 'string' &&
    (CONNECTION_ROUTES as readonly string[]).includes(value)
  );
}

function isTurnUrl(url: string): boolean {
  return /^turns?:/i.test(url.trim());
}

/**
 * 将用户所选线路与服务端下发的 ICE 列表转换为浏览器 RTCPeerConnection / LiveKit rtcConfig。
 * - auto: 保留全部 STUN/TURN，iceTransportPolicy = 'all'
 * - direct: 剔除全部 TURN 中继服务器，仅保留非中继路径，iceTransportPolicy = 'all'
 * - relay: 保留全部服务器并强制 iceTransportPolicy = 'relay'
 */
export function browserIceConfiguration(
  route: ConnectionRoute,
  servers: readonly IceServerConfig[],
): { iceServers: IceServerConfig[]; iceTransportPolicy: IceTransportPolicy } {
  if (route === 'relay') {
    return { iceServers: [...servers], iceTransportPolicy: 'relay' };
  }
  if (route === 'auto') {
    return { iceServers: [...servers], iceTransportPolicy: 'all' };
  }

  const withoutTurn: IceServerConfig[] = [];
  for (const server of servers) {
    const rawUrls = Array.isArray(server.urls) ? server.urls : [server.urls];
    const filtered = rawUrls.filter((url) => !isTurnUrl(url));
    if (filtered.length > 0) {
      withoutTurn.push({ urls: filtered });
    }
  }
  return { iceServers: withoutTurn, iceTransportPolicy: 'all' };
}

/**
 * 判断当前 ICE 配置中是否至少包含一个可用 TURN 中继地址。
 */
export function relayRouteAvailable(servers: readonly IceServerConfig[]): boolean {
  return servers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some(isTurnUrl);
  });
}
