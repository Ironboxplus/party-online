/**
 * 复用自 agricuture: frontend/mobile-web/src/ice/config.ts
 * 改造目的：纯函数 fail-closed 校验服务端下发或配置的 ICE / TURN 列表，面向用户输出中文错误。
 */

import type { IceServerConfig } from './types.js';

const ICE_URL_SCHEME_PATTERN = /^(stuns?|turns?):/i;
const TURN_URL_SCHEME_PATTERN = /^turns?:/i;

function isValidIceUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!ICE_URL_SCHEME_PATTERN.test(trimmed)) return false;
  const rest = trimmed.replace(ICE_URL_SCHEME_PATTERN, '');
  // 必须包含非空主机部分，且不得含空白字符
  return rest.length > 0 && !/\s/.test(rest);
}

function normalizeUrls(urls: unknown): string[] {
  if (typeof urls === 'string') {
    if (!isValidIceUrl(urls)) {
      throw new Error('ICE 配置包含无效的服务器地址');
    }
    return [urls.trim()];
  }
  if (Array.isArray(urls) && urls.length > 0) {
    const normalized: string[] = [];
    for (const item of urls) {
      if (!isValidIceUrl(item)) {
        throw new Error('ICE 配置包含无效的服务器地址');
      }
      normalized.push(item.trim());
    }
    return normalized;
  }
  throw new Error('ICE 配置缺少有效的服务器地址列表');
}

/**
 * 校验单条 ICE 服务器配置：
 * - 所有 URL 必须为合法 stun:/stuns:/turn:/turns: 地址；
 * - 若包含任何 turn:/turns: 地址，则必须同时携带非空 username 与 credential（fail-closed）。
 */
export function validateIceServer(server: unknown): IceServerConfig {
  if (typeof server !== 'object' || server === null) {
    throw new Error('ICE 服务器配置必须是对象');
  }
  const candidate = server as Record<string, unknown>;
  const urls = normalizeUrls(candidate.urls);
  const containsTurn = urls.some((url) => TURN_URL_SCHEME_PATTERN.test(url));

  const username = candidate.username;
  const credential = candidate.credential;

  if (containsTurn) {
    if (
      typeof username !== 'string' ||
      username.trim().length === 0 ||
      typeof credential !== 'string' ||
      credential.trim().length === 0
    ) {
      throw new Error('TURN 中继服务器缺少有效的认证凭证');
    }
  }

  const normalized: IceServerConfig = { urls };
  if (typeof username === 'string' && username.trim().length > 0) {
    normalized.username = username.trim();
  }
  if (typeof credential === 'string' && credential.trim().length > 0) {
    normalized.credential = credential.trim();
  }
  if (candidate.credentialType === 'password') {
    normalized.credentialType = 'password';
  }
  return normalized;
}

/**
 * 判断 ICE 列表是否包含至少一个携带有效凭据的 TURN 中继项。
 */
export function hasAuthenticatedTurnServer(
  servers: readonly IceServerConfig[],
): boolean {
  return servers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return (
      urls.some((url) => TURN_URL_SCHEME_PATTERN.test(url)) &&
      typeof server.username === 'string' &&
      server.username.trim().length > 0 &&
      typeof server.credential === 'string' &&
      server.credential.trim().length > 0
    );
  });
}

/**
 * 校验整组 ICE 服务器列表；若 requireRelay 为 true，则必须存在至少一个带凭证的 TURN 中继。
 */
export function validateIceServers(
  servers: unknown,
  options?: { requireRelay?: boolean },
): IceServerConfig[] {
  if (!Array.isArray(servers)) {
    throw new Error('ICE 配置响应缺少 iceServers 数组');
  }
  const validated = servers.map((entry) => validateIceServer(entry));
  if (options?.requireRelay && !hasAuthenticatedTurnServer(validated)) {
    throw new Error('ICE 配置缺少 TURN 中继凭证');
  }
  return validated;
}

/**
 * 强校验需要中继兜底的 ICE 服务器列表。
 */
export function requireRelayCapableIceServers(servers: unknown): IceServerConfig[] {
  return validateIceServers(servers, { requireRelay: true });
}
