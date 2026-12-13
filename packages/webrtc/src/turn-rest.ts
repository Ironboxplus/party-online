/**
 * 复用自 homeassitant: apps/dashboard/src/server/opera/turn-rest.ts
 * 改造目的：移除 Next.js 专属 `server-only` 导入使其可在纯 Node 服务端运行，
 * 保留 Coturn use-auth-secret HMAC-SHA1 短有效期凭证签发与 fail-closed 语义。
 */

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IceServerConfig } from './types.js';

export type TurnRestCredential = {
  username: string;
  credential: string;
  expiresAt: Date;
};

const USERNAME_PREFIX_PATTERN = /^[a-z][a-z0-9-]{0,15}$/;
const UUID_PATTERN = /^[0-9a-f-]{36}$/i;

/**
 * 生成 Coturn `use-auth-secret` 模式短期 REST 凭证：
 * username = `${unixExpiry}:${usernamePrefix}:${sessionId}`
 * credential = base64(HMAC-SHA1(secret, username))
 */
export function createTurnRestCredential(
  secret: string,
  now: Date,
  ttlSeconds: number,
  sessionId: string,
  usernamePrefix = 'voice',
): TurnRestCredential {
  if (!secret || secret.trim().length === 0) {
    throw new Error('TURN 共享密钥不可用');
  }
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 300 || ttlSeconds > 600) {
    throw new Error('TURN 凭证有效期必须在 300 至 600 秒之间');
  }
  if (!UUID_PATTERN.test(sessionId)) {
    throw new Error('TURN 凭证需要合法的 UUID 会话标识');
  }
  if (!USERNAME_PREFIX_PATTERN.test(usernamePrefix)) {
    throw new Error('TURN 凭证用户名前缀必须是短小写字母数字标识');
  }

  const expiresAt = new Date(now.getTime() + ttlSeconds * 1_000);
  const expiry = Math.floor(expiresAt.getTime() / 1_000);
  const username = `${expiry}:${usernamePrefix}:${sessionId}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');

  return { username, credential, expiresAt };
}

export interface IssueTurnIceServerInput {
  urls: string[];
  secretFile?: string;
  secret?: string;
  ttlSeconds: number;
  sessionId: string;
  usernamePrefix?: string;
  now?: Date;
}

/**
 * 签发带有短期密码凭证的 Coturn TURN IceServerConfig。
 * 严格 fail-closed：URL 非 turn:/turns: 或密钥不可读/为空时直接抛出错误。
 */
export function issueTurnIceServer(input: IssueTurnIceServerInput): IceServerConfig {
  if (
    input.urls.length === 0 ||
    input.urls.some((url) => !/^turns?:/i.test(url.trim()))
  ) {
    throw new Error('TURN 服务配置必须提供显式的 turn: 或 turns: 地址');
  }

  let resolvedSecret = input.secret?.trim() ?? '';
  if (!resolvedSecret && input.secretFile) {
    try {
      resolvedSecret = readFileSync(input.secretFile, 'utf8').trim();
    } catch {
      throw new Error('TURN 共享密钥不可用');
    }
  }
  if (!resolvedSecret) {
    throw new Error('TURN 共享密钥不可用');
  }

  const credential = createTurnRestCredential(
    resolvedSecret,
    input.now ?? new Date(),
    input.ttlSeconds,
    input.sessionId,
    input.usernamePrefix ?? 'voice',
  );

  return {
    urls: input.urls.map((url) => url.trim()),
    username: credential.username,
    credential: credential.credential,
    credentialType: 'password',
  };
}
