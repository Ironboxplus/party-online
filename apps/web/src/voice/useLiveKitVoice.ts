/**
 * LiveKit v2 实时语音 + @online/webrtc 只读诊断。
 *
 * 职责边界：
 * - livekit-client 只在 ./livekit-runtime 中运行期导入，并在真正准备连接时才动态加载（大厅首屏不含 LiveKit 分包）；
 * - 连接恢复完全交给 LiveKit SDK；这里只用 @online/webrtc 的纯观察状态机记录生命周期与健康度，
 *   绝不自写第二个 ICE 重连控制器。SDK 放弃重连（Disconnected）后进入 error，由用户点「重新连接语音」重新申请语音凭证建新会话；
 * - 发言权由两个权威共同决定：WS 房间媒体策略（夜晚 canPublishAudio=false）与 LiveKit 本端麦克风发布权限，
 *   两者都放行才允许开麦；用户自己的开 / 闭麦意愿由服务端成员字段 voiceMutedByUser 保存，刷新后可恢复；
 *   只有权限 / 设备类永久失败才把意愿改写为闭麦，临时异常保留意愿；
 * - 1 秒一次按音轨 / SSRC 采集真实 RTCStatsReport，结果写入外部 VoiceStatsStore，只有订阅者（诊断浮层、观测钩子）刷新。
 */
import {
  browserIceConfiguration,
  createVoiceSessionObserverState,
  reduceVoiceSessionObserver,
  relayRouteAvailable,
  summarizeVoiceObserverForUi,
  validateIceServers,
  type ConnectionRoute,
  type IceServerConfig,
  type TransportPath,
  type VoiceSessionObserverEvent,
  type VoiceSessionObserverState,
  type VoiceUiSummary,
} from '@online/webrtc';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchVoiceEnabled, requestVoiceToken } from '../net/api';
import type { LiveKitSession } from './livekit-runtime';
import { micFailureOf } from './voice-rules';
import { EMPTY_STATS_STATE, stepVoiceStats, type DebugLatestStats } from './voice-stats';
import { VoiceStatsStore } from './voice-stats-store';

export type VoiceAvailability = 'idle' | 'checking' | 'disabled' | 'error' | 'active';

export interface VoiceSessionKey {
  readonly roomCode: string;
  readonly playerId: string;
  readonly recoveryToken: string;
}

export interface UseLiveKitVoiceParams {
  readonly session: VoiceSessionKey | null;
  /** WS 房间媒体策略是否允许发布音频（null 视为允许，大厅默认开麦）。 */
  readonly policyCanPublishAudio: boolean | null;
  /** 用户本人开麦意愿（服务端成员字段 voiceMutedByUser 取反）。 */
  readonly userDesiredMicEnabled: boolean;
  /** 把用户开 / 闭麦意愿同步给服务端。 */
  readonly onSetUserMuted: (muted: boolean) => void;
}

export interface LiveKitVoice {
  readonly availability: VoiceAvailability;
  readonly availabilityZh: string | null;
  readonly observer: VoiceSessionObserverState;
  readonly summary: VoiceUiSummary;
  readonly route: ConnectionRoute;
  readonly relayAvailable: boolean | null;
  readonly activeSpeakerIds: ReadonlySet<string>;
  /** 1Hz 统计的外部订阅源；只有诊断浮层通过 useVoiceStats 订阅。 */
  readonly statsStore: VoiceStatsStore;
  readonly micErrorZh: string | null;
  readonly audioBlocked: boolean;
  readonly reconnectCount: number;
  readonly isLocalAudioPublished: boolean;
  changeRoute(next: ConnectionRoute): ConnectionRoute;
  toggleMic(): void;
  resumeAudio(): void;
  /** 语音进入 error 后由用户触发：重新申请语音凭证并建立新的 LiveKit 会话。 */
  reconnect(): void;
}

export interface VoiceDebugSnapshot {
  readonly enabled: boolean;
  readonly lifecycle: VoiceSessionObserverState['lifecycle'];
  readonly connected: boolean;
  readonly roomName: string | null;
  readonly serverCanPublish: boolean;
  readonly userDesiredMicEnabled: boolean;
  readonly effectiveMicEnabled: boolean;
  readonly isLocalAudioPublished: boolean;
  readonly remoteAudioTrackCount: number;
  readonly activeSpeakerIds: readonly string[];
  readonly transportPath: TransportPath;
  readonly route: ConnectionRoute;
  readonly reconnectCount: number;
  readonly statsSampleCount: number;
  readonly latestStats: DebugLatestStats | null;
}

type DebugBase = Omit<VoiceDebugSnapshot, 'statsSampleCount' | 'latestStats'>;

declare global {
  interface Window {
    __PARTY_ONLINE_VOICE_DEBUG__?: VoiceDebugSnapshot;
  }
}

const STATS_INTERVAL_MS = 1_000;

/** 浏览器 RTCIceServer 不再声明 credentialType，按 DOM 类型投影。 */
function toRtcIceServers(servers: readonly IceServerConfig[]): RTCIceServer[] {
  return servers.map((s) => {
    const out: RTCIceServer = { urls: s.urls };
    if (s.username !== undefined) out.username = s.username;
    if (s.credential !== undefined) out.credential = s.credential;
    return out;
  });
}

/** 观察状态机对遥测等事件总会返回新对象；字段全部相同则视为未变化，避免无意义的整树重渲染。 */
function sameObserverState(a: VoiceSessionObserverState, b: VoiceSessionObserverState): boolean {
  if (a === b) return true;
  const ka = Object.keys(a) as (keyof VoiceSessionObserverState)[];
  return ka.length === Object.keys(b).length && ka.every((k) => Object.is(a[k], b[k]));
}

export function useLiveKitVoice(params: UseLiveKitVoiceParams): LiveKitVoice {
  const { session, policyCanPublishAudio, userDesiredMicEnabled, onSetUserMuted } = params;
  const roomCode = session?.roomCode ?? null;
  const playerId = session?.playerId ?? null;
  const recoveryToken = session?.recoveryToken ?? null;

  const obsRef = useRef<VoiceSessionObserverState>(createVoiceSessionObserverState());
  const [observer, setObserver] = useState(obsRef.current);
  const dispatch = useCallback((event: VoiceSessionObserverEvent) => {
    const next = reduceVoiceSessionObserver(obsRef.current, event).state;
    if (sameObserverState(next, obsRef.current)) return;
    obsRef.current = next;
    setObserver(next);
  }, []);

  const [statsStore] = useState(() => new VoiceStatsStore());
  const [availability, setAvailability] = useState<VoiceAvailability>('idle');
  const [availabilityZh, setAvailabilityZh] = useState<string | null>(null);
  const [route, setRoute] = useState<ConnectionRoute>('auto');
  const [attempt, setAttempt] = useState(0);
  const [relayAvailable, setRelayAvailable] = useState<boolean | null>(null);
  const [lkCanPublish, setLkCanPublish] = useState<boolean | null>(null);
  const [activeSpeakerIds, setActiveSpeakerIds] = useState<ReadonlySet<string>>(() => new Set());
  const [micErrorZh, setMicErrorZh] = useState<string | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [reconnectCount, setReconnectCount] = useState(0);
  const [isLocalAudioPublished, setLocalPublished] = useState(false);
  const [remoteAudioTrackCount, setRemoteAudioTrackCount] = useState(0);
  const [roomName, setRoomName] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);

  const sessionRef = useRef<LiveKitSession | null>(null);
  const micBusy = useRef(false);
  const micDirty = useRef(false);
  const onSetUserMutedRef = useRef(onSetUserMuted);
  onSetUserMutedRef.current = onSetUserMuted;

  const refreshLocalPublished = useCallback(() => {
    setLocalPublished(sessionRef.current?.isLocalAudioPublished() ?? false);
  }, []);

  /** 让本端麦克风发布状态收敛到「服务端放行 && 用户希望开麦」。 */
  const reconcileMic = useCallback(async () => {
    if (micBusy.current) {
      micDirty.current = true;
      return;
    }
    micBusy.current = true;
    try {
      do {
        micDirty.current = false;
        const s = sessionRef.current;
        if (!s || !s.isConnected()) break;
        const want = obsRef.current.serverCanPublish && obsRef.current.userDesiredMicEnabled;
        if (s.isMicrophoneEnabled() === want) continue;
        try {
          await s.setMicrophoneEnabled(want);
          if (want) setMicErrorZh(null);
        } catch (err) {
          if (!want) continue;
          const failure = micFailureOf(err);
          setMicErrorZh(failure.textZh);
          // 只有权限 / 设备类永久失败才改写用户意愿；临时异常保留开麦意愿，重连后再次收敛
          if (failure.permanent) onSetUserMutedRef.current(true);
          break;
        }
      } while (micDirty.current);
    } finally {
      micBusy.current = false;
      refreshLocalPublished();
    }
  }, [refreshLocalPublished]);

  // ---------------------------------------------------------------- 发言权与开麦意愿

  const serverCanPublish = (policyCanPublishAudio ?? true) && (lkCanPublish ?? true);

  useEffect(() => {
    dispatch({ type: 'SERVER_POLICY_CHANGED', canPublish: serverCanPublish });
    void reconcileMic();
  }, [serverCanPublish, dispatch, reconcileMic]);

  useEffect(() => {
    dispatch({ type: 'USER_MIC_INTENT_CHANGED', enabled: userDesiredMicEnabled });
    void reconcileMic();
  }, [userDesiredMicEnabled, dispatch, reconcileMic]);

  // ---------------------------------------------------------------- 网络 / 可见性 / 宽限期计时

  useEffect(() => {
    const onOnline = () => dispatch({ type: 'NETWORK_CHANGED', online: true });
    const onOffline = () => dispatch({ type: 'NETWORK_CHANGED', online: false });
    const onVisibility = () =>
      dispatch({ type: 'VISIBILITY_CHANGED', visible: document.visibilityState !== 'hidden' });
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    const tick = setInterval(() => dispatch({ type: 'TICK', now: Date.now() }), 1_000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(tick);
    };
  }, [dispatch]);

  // ---------------------------------------------------------------- 连接生命周期（选路变化或用户重连即重建）

  useEffect(() => {
    if (!roomCode || !playerId || !recoveryToken) {
      setAvailability('idle');
      setAvailabilityZh(null);
      return;
    }
    const abort = new AbortController();
    let cancelled = false;
    let statsTimer: ReturnType<typeof setInterval> | null = null;
    let lk: LiveKitSession | null = null;

    const stopStats = () => {
      if (statsTimer !== null) clearInterval(statsTimer);
      statsTimer = null;
    };

    const run = async () => {
      setAvailability('checking');
      setAvailabilityZh('语音连接中');
      const enabled = await fetchVoiceEnabled(abort.signal).catch(() => false);
      if (cancelled) return;
      if (!enabled) {
        setAvailability('disabled');
        setAvailabilityZh('当前未启用语音服务');
        return;
      }
      const token = await requestVoiceToken(roomCode, playerId, recoveryToken, abort.signal);
      if (cancelled) return;
      if (token.kind !== 'ok') {
        setAvailability(token.kind === 'disabled' ? 'disabled' : 'error');
        setAvailabilityZh(token.messageZh);
        return;
      }

      let ice: IceServerConfig[];
      try {
        ice = validateIceServers(token.data.iceServers);
      } catch (err) {
        setAvailability('error');
        setAvailabilityZh(err instanceof Error ? err.message : '语音线路配置无效');
        return;
      }
      setRelayAvailable(relayRouteAvailable(ice));
      const iceConfig = browserIceConfiguration(route, ice);
      const rtcConfig: RTCConfiguration = {
        iceServers: toRtcIceServers(iceConfig.iceServers),
        iceTransportPolicy: iceConfig.iceTransportPolicy,
      };

      const runtime = await import('./livekit-runtime');
      if (cancelled) return;

      const generation = () => obsRef.current.sessionGeneration;
      const s = runtime.createLiveKitSession({
        remoteAudioCountChanged: setRemoteAudioTrackCount,
        activeSpeakersChanged: setActiveSpeakerIds,
        publishPermissionChanged: setLkCanPublish,
        localPublicationChanged: refreshLocalPublished,
        audioPlaybackChanged: setAudioBlocked,
        reconnecting: () => {
          setReconnectCount((n) => n + 1);
          setConnected(false);
          dispatch({ type: 'RECONNECTING', now: Date.now(), sessionGeneration: generation() });
        },
        reconnected: () => {
          setConnected(true);
          dispatch({ type: 'CONNECTED', path: 'unknown', now: Date.now(), sessionGeneration: generation() });
          void reconcileMic();
        },
        disconnected: () => {
          if (cancelled) return;
          stopStats();
          setConnected(false);
          setLocalPublished(false);
          setRemoteAudioTrackCount(0);
          setActiveSpeakerIds(new Set());
          statsStore.reset();
          setAvailability('error');
          setAvailabilityZh('语音连接已断开，可点击「重新连接语音」');
          dispatch({ type: 'DISCONNECTED', now: Date.now(), sessionGeneration: generation() });
        },
      });
      lk = s;
      sessionRef.current = s;

      dispatch({ type: 'START', now: Date.now() });
      const gen = generation();
      try {
        await s.connect({ url: token.data.url, token: token.data.token, rtcConfig });
      } catch {
        if (cancelled) return;
        setAvailability('error');
        setAvailabilityZh('语音连接失败，可重新连接或在诊断面板切换线路');
        dispatch({ type: 'DISCONNECTED', now: Date.now(), sessionGeneration: gen });
        return;
      }
      if (cancelled) return;

      setAvailability('active');
      setAvailabilityZh(null);
      setRoomName(token.data.roomName);
      setConnected(true);
      setAudioBlocked(s.isAudioBlocked());
      setLkCanPublish(s.publishPermission() ?? token.data.canPublish);
      dispatch({ type: 'CONNECTED', path: 'unknown', now: Date.now(), sessionGeneration: gen });
      void reconcileMic();

      let statsState = EMPTY_STATS_STATE;
      let sampling = false;
      statsTimer = setInterval(() => {
        if (sampling || cancelled || !s.isConnected()) return;
        sampling = true;
        void (async () => {
          try {
            const reports = await s.collectStatsReports();
            if (cancelled) return;
            const now = Date.now();
            const step = stepVoiceStats(statsState, reports, now);
            statsState = step.state;
            statsStore.set(step.view);
            dispatch({
              type: 'TELEMETRY',
              path: step.view.transportPath,
              reading: step.view.reading,
              now,
              sessionGeneration: gen,
            });
            refreshLocalPublished();
          } finally {
            sampling = false;
          }
        })();
      }, STATS_INTERVAL_MS);
    };

    void run().catch(() => {
      if (cancelled) return;
      setAvailability('error');
      setAvailabilityZh('语音服务暂时不可用，游戏对局不受影响');
    });

    return () => {
      cancelled = true;
      abort.abort();
      stopStats();
      if (sessionRef.current === lk) sessionRef.current = null;
      lk?.close();
      setConnected(false);
      setLocalPublished(false);
      setRemoteAudioTrackCount(0);
      setActiveSpeakerIds(new Set());
      setLkCanPublish(null);
      statsStore.reset();
      setRoomName(null);
      dispatch({ type: 'STOP', now: Date.now() });
    };
  }, [roomCode, playerId, recoveryToken, route, attempt, dispatch, reconcileMic, refreshLocalPublished, statsStore]);

  // ---------------------------------------------------------------- 对外操作

  const summary = useMemo(() => summarizeVoiceObserverForUi(observer), [observer]);

  const changeRoute = useCallback(
    (next: ConnectionRoute) => {
      const prev = route;
      if (next !== prev) setRoute(next);
      return prev;
    },
    [route],
  );

  const toggleMic = useCallback(() => {
    setMicErrorZh(null);
    onSetUserMutedRef.current(obsRef.current.userDesiredMicEnabled);
  }, []);

  const resumeAudio = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    void s.resumeAudio().then(setAudioBlocked, () => setAudioBlocked(true));
  }, []);

  const reconnect = useCallback(() => setAttempt((n) => n + 1), []);

  // ---------------------------------------------------------------- 只读 E2E 观测钩子（不含凭证、密钥与地址）

  const debugBase = useRef<DebugBase | null>(null);
  const publishDebug = useCallback(() => {
    const base = debugBase.current;
    if (!base) return;
    const stats = statsStore.get();
    window.__PARTY_ONLINE_VOICE_DEBUG__ = { ...base, statsSampleCount: stats.sampleCount, latestStats: stats.latest };
  }, [statsStore]);

  useEffect(() => statsStore.subscribe(publishDebug), [statsStore, publishDebug]);

  useEffect(() => {
    debugBase.current = {
      enabled: availability === 'active' || availability === 'checking',
      lifecycle: observer.lifecycle,
      connected,
      roomName,
      serverCanPublish: observer.serverCanPublish,
      userDesiredMicEnabled: observer.userDesiredMicEnabled,
      effectiveMicEnabled: summary.effectiveMicEnabled,
      isLocalAudioPublished,
      remoteAudioTrackCount,
      activeSpeakerIds: [...activeSpeakerIds],
      transportPath: observer.path,
      route,
      reconnectCount,
    };
    publishDebug();
  }, [
    availability,
    observer,
    connected,
    roomName,
    summary,
    isLocalAudioPublished,
    remoteAudioTrackCount,
    activeSpeakerIds,
    route,
    reconnectCount,
    publishDebug,
  ]);

  return useMemo(
    () => ({
      availability,
      availabilityZh,
      observer,
      summary,
      route,
      relayAvailable,
      activeSpeakerIds,
      statsStore,
      micErrorZh,
      audioBlocked,
      reconnectCount,
      isLocalAudioPublished,
      changeRoute,
      toggleMic,
      resumeAudio,
      reconnect,
    }),
    [
      availability,
      availabilityZh,
      observer,
      summary,
      route,
      relayAvailable,
      activeSpeakerIds,
      statsStore,
      micErrorZh,
      audioBlocked,
      reconnectCount,
      isLocalAudioPublished,
      changeRoute,
      toggleMic,
      resumeAudio,
      reconnect,
    ],
  );
}
