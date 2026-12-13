/**
 * /webrtc 全局监控数据源：先以 REST 快照探测（区分口令缺失 / 错误的 401 与服务异常），
 * 通过后改用原生 EventSource 接收 `event: overview` 实时推送。
 *
 * 失败契约：
 * - EventSource 处于 CONNECTING（网络抖动）时由浏览器按 SSE 规范自动重连，这里只把状态标成「连接中」；
 * - EventSource 被关闭（服务端返回非 200，例如口令已轮换导致 401，或进程重启）时浏览器不会再重连：
 *   重新走一次 REST 探测以判明是否需要口令，非鉴权失败按指数退避（1s 起、上限 15s）重试；
 * - 每帧数据都经 @online/shared 的 Zod Schema 校验，格式不符的帧丢弃并标出，不污染已显示的数据。
 */
import { webrtcDashboardOverviewSchema, type WebrtcDashboardOverview } from '@online/shared';
import { useEffect, useState } from 'react';

export type SseState = 'connecting' | 'connected' | 'auth-required' | 'error';

export interface OverviewStream {
  readonly state: SseState;
  readonly overview: WebrtcDashboardOverview | null;
  /** 已提交口令但被服务端拒绝。 */
  readonly tokenRejected: boolean;
  /** 最近一帧推送未通过格式校验。 */
  readonly invalidFrame: boolean;
}

const OVERVIEW_URL = '/api/webrtc/overview';
const STREAM_URL = '/api/webrtc/stream';
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 15_000;

export function useWebrtcOverview(token: string | null): OverviewStream {
  const [state, setState] = useState<SseState>('connecting');
  const [overview, setOverview] = useState<WebrtcDashboardOverview | null>(null);
  const [tokenRejected, setTokenRejected] = useState(false);
  const [invalidFrame, setInvalidFrame] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    let cancelled = false;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;

    const accept = (body: unknown): boolean => {
      const parsed = webrtcDashboardOverviewSchema.safeParse(body);
      if (!parsed.success) {
        setInvalidFrame(true);
        return false;
      }
      setInvalidFrame(false);
      setOverview(parsed.data);
      return true;
    };

    const scheduleRetry = () => {
      if (cancelled) return;
      setState('error');
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** failures);
      failures += 1;
      retryTimer = setTimeout(() => void probe(), delay);
    };

    const openStream = () => {
      const source = new EventSource(token ? `${STREAM_URL}?token=${encodeURIComponent(token)}` : STREAM_URL);
      es = source;
      source.addEventListener('open', () => {
        failures = 0;
        setState('connected');
      });
      source.addEventListener('overview', (ev) => {
        let body: unknown = null;
        try {
          body = JSON.parse((ev as MessageEvent<string>).data);
        } catch {
          setInvalidFrame(true);
          return;
        }
        if (accept(body)) setState('connected');
      });
      source.addEventListener('error', () => {
        if (cancelled || es !== source) return;
        if (source.readyState === EventSource.CLOSED) {
          source.close();
          es = null;
          scheduleRetry();
        } else {
          setState('connecting');
        }
      });
    };

    const probe = async () => {
      setState('connecting');
      let res: Response;
      try {
        res = await fetch(OVERVIEW_URL, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: ac.signal,
          cache: 'no-store',
        });
      } catch {
        scheduleRetry();
        return;
      }
      if (cancelled) return;
      if (res.status === 401) {
        setState('auth-required');
        setTokenRejected(token !== null);
        return;
      }
      if (!res.ok) {
        scheduleRetry();
        return;
      }
      setTokenRejected(false);
      const body: unknown = await res.json().catch(() => null);
      if (cancelled) return;
      accept(body);
      openStream();
    };

    void probe();
    return () => {
      cancelled = true;
      ac.abort();
      es?.close();
      es = null;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [token]);

  return { state, overview, tokenRejected, invalidFrame };
}
