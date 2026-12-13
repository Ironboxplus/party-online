/**
 * 平台 HTTP 接口：游戏目录、健康检查（语音是否启用）与语音凭证。
 * 响应结构一律用 @online/shared 的 Zod Schema 校验，不在前端重复定义。
 */
import {
  voiceTokenResponseSchema,
  type GamePluginMetadata,
  type VoiceTokenResponse,
} from '@online/shared';
import { presentServerError } from './server-text';

export async function fetchGameCatalog(signal?: AbortSignal): Promise<GamePluginMetadata[]> {
  const res = await fetch('/api/games', { signal });
  if (!res.ok) throw new Error('游戏目录加载失败，请刷新页面重试');
  const body = (await res.json()) as { games?: unknown };
  return Array.isArray(body.games) ? (body.games as GamePluginMetadata[]) : [];
}

/** 读取服务端是否配置了语音服务；未配置时前端不再请求凭证（避免无意义的 503）。 */
export async function fetchVoiceEnabled(signal?: AbortSignal): Promise<boolean> {
  const res = await fetch('/api/health', { signal });
  if (!res.ok) return false;
  const body = (await res.json()) as { voiceEnabled?: unknown };
  return body.voiceEnabled === true;
}

export type VoiceTokenResult =
  | { readonly kind: 'ok'; readonly data: VoiceTokenResponse }
  | { readonly kind: 'disabled'; readonly messageZh: string }
  | { readonly kind: 'error'; readonly messageZh: string };

export async function requestVoiceToken(
  roomCode: string,
  playerId: string,
  recoveryToken: string,
  signal?: AbortSignal,
): Promise<VoiceTokenResult> {
  let res: Response;
  try {
    res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/voice-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId, recoveryToken }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    return { kind: 'error', messageZh: '语音服务暂时无法连接，游戏对局不受影响' };
  }

  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const b = (body ?? {}) as { code?: unknown; messageZh?: unknown };
    const code = typeof b.code === 'string' ? b.code : '';
    const messageZh = presentServerError(code, typeof b.messageZh === 'string' ? b.messageZh : undefined);
    if (res.status === 503 || code === 'VOICE_NOT_CONFIGURED') {
      return { kind: 'disabled', messageZh: '当前未启用语音服务' };
    }
    return { kind: 'error', messageZh };
  }

  const parsed = voiceTokenResponseSchema.safeParse(body);
  if (!parsed.success) {
    return { kind: 'error', messageZh: '语音凭证格式异常，游戏对局不受影响' };
  }
  return { kind: 'ok', data: parsed.data };
}
