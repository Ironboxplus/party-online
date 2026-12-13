import { describe, expect, it } from 'vitest';
import {
  hasAuthenticatedTurnServer,
  requireRelayCapableIceServers,
  validateIceServer,
  validateIceServers,
} from '../src/ice-validation.js';

describe('ice-validation', () => {
  it('校验合法的 STUN 与带凭证 TURN 配置', () => {
    const servers = validateIceServers([
      { urls: 'stun:stun.example.com:3478' },
      {
        urls: [
          'turn:203.0.113.10:3478?transport=udp',
          'turns:turn.example.com:5349?transport=tcp',
        ],
        username: '1700000600:voice:11111111-2222-4333-8444-555555555555',
        credential: 'sample-hmac-credential',
        credentialType: 'password',
      },
    ]);
    expect(servers).toHaveLength(2);
    expect(hasAuthenticatedTurnServer(servers)).toBe(true);
    expect(requireRelayCapableIceServers(servers)).toEqual(servers);
  });

  it('fail-closed 拒绝非法协议、空 URL 或缺少凭证的 TURN 配置', () => {
    expect(() => validateIceServer(null)).toThrow(/对象/);
    expect(() => validateIceServer({ urls: 'https://example.com' })).toThrow(
      /无效/,
    );
    expect(() => validateIceServer({ urls: [] })).toThrow(/缺少有效/);
    expect(() =>
      validateIceServer({ urls: 'turn:turn.example.com:3478' }),
    ).toThrow(/认证凭证/);
    expect(() =>
      validateIceServer({
        urls: 'turn:turn.example.com:3478',
        username: 'u',
        credential: '   ',
      }),
    ).toThrow(/认证凭证/);
  });

  it('requireRelayCapableIceServers 在仅有 STUN 或空数组时报错', () => {
    expect(() =>
      requireRelayCapableIceServers([{ urls: 'stun:stun.example.com:3478' }]),
    ).toThrow(/TURN 中继凭证/);
    expect(() => requireRelayCapableIceServers([])).toThrow(/TURN 中继凭证/);
    expect(() => validateIceServers('not-an-array')).toThrow(/iceServers/);
  });
});
