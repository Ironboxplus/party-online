import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createTurnRestCredential,
  issueTurnIceServer,
} from '../src/turn-rest.js';

const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const FIXED_NOW = new Date('2023-11-14T22:13:20.000Z');
const KNOWN_VECTOR_SECRET = 'turn-shared-secret-for-known-vector';

describe('turn-rest Coturn HMAC-SHA1 凭证签发', () => {
  it('与已知 Coturn use-auth-secret HMAC-SHA1 测试向量完全一致', () => {
    const credential = createTurnRestCredential(
      KNOWN_VECTOR_SECRET,
      FIXED_NOW,
      600,
      SESSION_ID,
      'opera',
    );
    expect(credential.expiresAt.toISOString()).toBe('2023-11-14T22:23:20.000Z');
    expect(credential.username).toBe(
      '1700000600:opera:11111111-2222-4333-8444-555555555555',
    );
    expect(credential.credential).toBe('aQ6gaLJbEI3OM0j3tvjEG0w2jug=');
  });

  it('从本地密钥文件签发短期 TURN IceServer 配置（仅使用 RFC 5737 示例地址）', () => {
    const root = mkdtempSync(join(tmpdir(), 'online-turn-rest-test-'));
    const secretFile = join(root, 'coturn.secret');
    try {
      writeFileSync(secretFile, `${KNOWN_VECTOR_SECRET}\n`, { mode: 0o600 });
      const server = issueTurnIceServer({
        urls: [
          'turn:198.51.100.10:3478?transport=udp',
          'turns:turn.example.com:5349?transport=tcp',
        ],
        secretFile,
        ttlSeconds: 300,
        sessionId: SESSION_ID,
        usernamePrefix: 'voice',
        now: FIXED_NOW,
      });
      expect(server.urls).toEqual([
        'turn:198.51.100.10:3478?transport=udp',
        'turns:turn.example.com:5349?transport=tcp',
      ]);
      expect(server.username).toBe(`1700000300:voice:${SESSION_ID}`);
      expect(server.credentialType).toBe('password');
      expect(typeof server.credential).toBe('string');
      expect(server.credential!.length).toBeGreaterThan(10);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fail-closed 拒绝缺失密钥文件、非 TURN 地址、非法 TTL 或非法 sessionId', () => {
    expect(() =>
      issueTurnIceServer({
        urls: ['turn:198.51.100.10:3478?transport=udp'],
        secretFile: join(tmpdir(), 'does-not-exist-turn-secret-file'),
        ttlSeconds: 300,
        sessionId: SESSION_ID,
        now: FIXED_NOW,
      }),
    ).toThrow(/密钥不可用/);

    expect(() =>
      issueTurnIceServer({
        urls: ['stun:stun.example.com:3478'],
        secret: KNOWN_VECTOR_SECRET,
        ttlSeconds: 300,
        sessionId: SESSION_ID,
        now: FIXED_NOW,
      }),
    ).toThrow(/turn:/i);

    expect(() =>
      createTurnRestCredential(KNOWN_VECTOR_SECRET, FIXED_NOW, 120, SESSION_ID),
    ).toThrow(/300 至 600/);

    expect(() =>
      createTurnRestCredential(KNOWN_VECTOR_SECRET, FIXED_NOW, 300, 'not-a-uuid'),
    ).toThrow(/UUID/);
  });
});
