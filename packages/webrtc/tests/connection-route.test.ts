import { describe, expect, it } from 'vitest';
import {
  CONNECTION_ROUTES,
  CONNECTION_ROUTE_LABELS_ZH,
  browserIceConfiguration,
  isConnectionRoute,
  relayRouteAvailable,
  type IceServerConfig,
} from '../src/connection-route.js';

// RFC 5737 TEST-NET-2 示例地址，严禁使用真实公网或内网 IP
const SAMPLE_SERVERS: IceServerConfig[] = [
  { urls: ['stun:198.51.100.10:3478'] },
  {
    urls: [
      'turn:198.51.100.10:3478?transport=udp',
      'turn:198.51.100.10:3478?transport=tcp',
    ],
    username: 'test-user',
    credential: 'test-credential',
    credentialType: 'password',
  },
];

describe('connection-route', () => {
  it('auto 保留全部 STUN/TURN 且使用 all 策略', () => {
    expect(browserIceConfiguration('auto', SAMPLE_SERVERS)).toEqual({
      iceServers: SAMPLE_SERVERS,
      iceTransportPolicy: 'all',
    });
  });

  it('direct 过滤掉全部 TURN 地址，仅保留直连探测服务器', () => {
    const config = browserIceConfiguration('direct', SAMPLE_SERVERS);
    expect(config.iceTransportPolicy).toBe('all');
    expect(config.iceServers).toEqual([{ urls: ['stun:198.51.100.10:3478'] }]);
  });

  it('relay 保留服务器列表并强制 iceTransportPolicy 为 relay', () => {
    expect(browserIceConfiguration('relay', SAMPLE_SERVERS)).toEqual({
      iceServers: SAMPLE_SERVERS,
      iceTransportPolicy: 'relay',
    });
  });

  it('relayRouteAvailable 正确识别是否存在 TURN 中继', () => {
    expect(relayRouteAvailable(SAMPLE_SERVERS)).toBe(true);
    expect(relayRouteAvailable([{ urls: 'turns:turn.example.com:5349' }])).toBe(
      true,
    );
    expect(relayRouteAvailable([{ urls: 'stun:stun.example.com:3478' }])).toBe(
      false,
    );
    expect(relayRouteAvailable([])).toBe(false);
  });

  it('isConnectionRoute 与中文标签仅接受三种合法线路', () => {
    expect(CONNECTION_ROUTES).toEqual(['auto', 'direct', 'relay']);
    expect(CONNECTION_ROUTE_LABELS_ZH).toEqual({
      auto: '自动',
      direct: '直连',
      relay: '中继',
    });
    expect(isConnectionRoute('auto')).toBe(true);
    expect(isConnectionRoute('direct')).toBe(true);
    expect(isConnectionRoute('relay')).toBe(true);
    expect(isConnectionRoute('turn')).toBe(false);
    expect(isConnectionRoute(null)).toBe(false);
  });
});
