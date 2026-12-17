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
 * - 1 秒一次按音轨 / SSRC 采集真实 RTCStatsReport，结果写入外部 VoiceStatsStore，只有订阅者（诊断浮层、监控台、观测钩子）刷新；
 *   每条音轨按 LiveKit identity（= playerId）映射到房间成员的中文昵称与固定身份色；
 * - 重连、发言许可变化、手动换线与 ICE 切路写入监控台时间线；导出诊断快照一律经 @online/webrtc 脱敏。
 */
import {
  buildSanitizedDiagnosticsExport,
  CONNECTION_ROUTE_LABELS_ZH,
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
import { copyText, downloadTextFile } from '../lib/clipboard';
import { fetchVoiceEnabled, requestVoiceToken } from '../net/api';
import type { LiveKitSession } from './livekit-runtime';
import { buildLiveKitRtcConfig, micFailureOf } from './voice-rules';
import { EMPTY_STATS_STATE, stepVoiceStats, type DebugLatestStats, type TrackStatsReport } from './voice-stats';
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
  /** 临时让出硬件麦克风（例如手机端聚焦公屏输入框使用输入法语音转文字时），不改写服务端闭麦意愿。 */
  readonly suspendMic?: boolean;
  /** 把用户开 / 闭麦意愿同步给服务端。 */
  readonly onSetUserMuted: (muted: boolean) => void;
  /** 房间成员表：LiveKit identity（playerId）→ 中文昵称与固定身份色，用于把每条音轨关联到具体玩家。 */
  readonly memberDirectory?: ReadonlyMap<string, VoiceMemberInfo>;
}

export interface VoiceMemberInfo {
  readonly nickname: string;
  readonly color: string;
}

export interface DiagnosticsExportResult {
  /** 脱敏后的诊断 JSON 文本。 */
  readonly json: string;
  readonly copied: boolean;
  readonly downloaded: boolean;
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
  /**
   * 生成脱敏诊断快照：写入只读 window.__PARTY_ONLINE_WEBRTC_EXPORT__，并尝试复制到剪贴板、下载为文件。
   */
  exportDiagnosticsJson(): Promise<DiagnosticsExportResult>;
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
    /** 最近一次导出的脱敏诊断 JSON（只读，供 E2E 审计零凭证泄露）。 */
    readonly __PARTY_ONLINE_WEBRTC_EXPORT__?: string;
  }
}

const STATS_INTERVAL_MS = 1_000;

/** 观察状态机对遥测等事件总会返回新对象；字段全部相同则视为未变化，避免无意义的整树重渲染。 */
function sameObserverState(a: VoiceSessionObserverState, b: VoiceSessionObserverState): boolean {
  if (a === b) return true;
  const ka = Object.keys(a) as (keyof VoiceSessionObserverState)[];
  return ka.length === Object.keys(b).length && ka.every((k) => Object.is(a[k], b[k]));
}

/** 两位数补零的本地时间戳，用作导出文件名。 */
function fileStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function useLiveKitVoice(params: UseLiveKitVoiceParams): LiveKitVoice {
  const { session, policyCanPublishAudio, userDesiredMicEnabled, suspendMic = false, onSetUserMuted, memberDirectory } = params;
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
  const directoryRef = useRef(memberDirectory);
  directoryRef.current = memberDirectory;
  const policyRef = useRef(policyCanPublishAudio);
  policyRef.current = policyCanPublishAudio;
  const suspendMicRef = useRef(suspendMic);
  suspendMicRef.current = suspendMic;

  /** 按 identity 补上成员昵称与身份色（成员表随房间快照更新，采样时读取最新值）。 */
  const withMember = useCallback((r: TrackStatsReport): TrackStatsReport => {
    const member = r.participantIdentity === undefined ? undefined : directoryRef.current?.get(r.participantIdentity);
    return member ? { ...r, participantLabel: member.nickname, participantColor: member.color } : r;
  }, []);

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
        const want = !suspendMicRef.current && obsRef.current.serverCanPublish && obsRef.current.userDesiredMicEnabled;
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

  // 发言许可翻转写入监控台时间线（首次取值不算事件）
  const lastCanPublish = useRef<boolean | null>(null);
  useEffect(() => {
    const prev = lastCanPublish.current;
    lastCanPublish.current = serverCanPublish;
    if (prev === null || prev === serverCanPublish) return;
    if (serverCanPublish) statsStore.recordEvent('open-mic', '服务端恢复发言许可');
    else statsStore.recordEvent('night-mute', policyRef.current === false ? '房间入夜，服务端收回全员发言许可' : '语音转发服务收回本端发言许可');
  }, [serverCanPublish, statsStore]);

  useEffect(() => {
    dispatch({ type: 'USER_MIC_INTENT_CHANGED', enabled: userDesiredMicEnabled });
    void reconcileMic();
  }, [userDesiredMicEnabled, dispatch, reconcileMic]);

  useEffect(() => {
    void reconcileMic();
  }, [suspendMic, reconcileMic]);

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
      const rtcConfig = buildLiveKitRtcConfig(route, ice);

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
          statsStore.recordEvent('reconnecting', '与语音转发服务的连接中断，正在自动恢复');
          dispatch({ type: 'RECONNECTING', now: Date.now(), sessionGeneration: generation() });
        },
        reconnected: () => {
          setConnected(true);
          const perm = s.publishPermission();
          setLkCanPublish(perm);
          setAudioBlocked(s.isAudioBlocked());
          dispatch({
            type: 'SERVER_POLICY_CHANGED',
            canPublish: (policyRef.current ?? true) && (perm ?? true),
          });
          statsStore.recordEvent('reconnected', '语音链路已自动恢复');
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
      const initialLkPerm = s.publishPermission() ?? token.data.canPublish;
      setLkCanPublish(initialLkPerm);
      // 同步更新 obsRef 发言权，彻底消除夜晚刷新恢复进房时 reconcileMic 抢跑开麦的竞态
      dispatch({
        type: 'SERVER_POLICY_CHANGED',
        canPublish: (policyRef.current ?? true) && (initialLkPerm ?? true),
      });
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
            const step = stepVoiceStats(statsState, reports.map(withMember), now);
            statsState = step.state;
            statsStore.publish(step);
            dispatch({
              type: 'TELEMETRY',
              path: step.view.transportPath,
              reading: step.view.reading,
              now,
              sessionGeneration: gen,
            });
            refreshLocalPublished();
          } catch {
            // 切网或音轨瞬时卸载时静默跳过本拍统计，避免 Unhandled Promise Rejection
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
      setAudioBlocked(false);
      setMicErrorZh(null);
      setRelayAvailable(null);
      statsStore.reset();
      setRoomName(null);
      dispatch({ type: 'STOP', now: Date.now() });
    };
  }, [roomCode, playerId, recoveryToken, route, attempt, dispatch, reconcileMic, refreshLocalPublished, statsStore, withMember]);

  // 当浏览器拦截远端语音自动播放时，借下一次任意用户手势自动恢复播放（尤其改善 iOS Safari 体验）
  useEffect(() => {
    if (!audioBlocked) return;
    const onGesture = () => {
      const s = sessionRef.current;
      if (!s) return;
      void s.resumeAudio().then(setAudioBlocked, () => undefined);
    };
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('pointerdown', onGesture, opts);
    window.addEventListener('touchend', onGesture, opts);
    window.addEventListener('click', onGesture, opts);
    window.addEventListener('keydown', onGesture, opts);
    return () => {
      window.removeEventListener('pointerdown', onGesture, opts);
      window.removeEventListener('touchend', onGesture, opts);
      window.removeEventListener('click', onGesture, opts);
      window.removeEventListener('keydown', onGesture, opts);
    };
  }, [audioBlocked]);

  // ---------------------------------------------------------------- 对外操作

  const summary = useMemo(() => summarizeVoiceObserverForUi(observer), [observer]);

  const changeRoute = useCallback(
    (next: ConnectionRoute) => {
      const prev = route;
      if (next !== prev) {
        setRoute(next);
        statsStore.recordEvent('route-change', `${CONNECTION_ROUTE_LABELS_ZH[prev]} → ${CONNECTION_ROUTE_LABELS_ZH[next]}`);
      }
      return prev;
    },
    [route, statsStore],
  );

  const toggleMic = useCallback(() => {
    const hadErr = micErrorZh !== null;
    setMicErrorZh(null);
    // 若用户原本意愿为开麦但因临时错误未发布，点按优先直接重试收敛而非误切为闭麦
    if (hadErr && obsRef.current.userDesiredMicEnabled && !isLocalAudioPublished) {
      void reconcileMic();
      return;
    }
    onSetUserMutedRef.current(obsRef.current.userDesiredMicEnabled);
  }, [isLocalAudioPublished, micErrorZh, reconcileMic]);

  const resumeAudio = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    void s.resumeAudio().then(setAudioBlocked, () => setAudioBlocked(true));
  }, []);

  const reconnect = useCallback(() => setAttempt((n) => n + 1), []);

  const exportDiagnosticsJson = useCallback(async (): Promise<DiagnosticsExportResult> => {
    const now = new Date();
    const payload = buildSanitizedDiagnosticsExport(
      {
        availability,
        route,
        relayAvailable,
        lifecycle: observer.lifecycle,
        statusZh: summary.statusLabelZh,
        muteZh: summary.muteLabelZh,
        voice: window.__PARTY_ONLINE_VOICE_DEBUG__ ?? null,
        dashboard: statsStore.getDashboard(),
      },
      now,
    );
    const json = JSON.stringify(payload, null, 2);
    Object.defineProperty(window, '__PARTY_ONLINE_WEBRTC_EXPORT__', {
      value: json,
      writable: false,
      enumerable: false,
      configurable: true,
    });
    const copied = await copyText(json).then(
      () => true,
      () => false,
    );
    const downloaded = downloadTextFile(json, `同游-语音诊断-${fileStamp(now)}.json`, 'application/json');
    return { json, copied, downloaded };
  }, [availability, route, relayAvailable, observer.lifecycle, summary, statsStore]);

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
      exportDiagnosticsJson,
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
      exportDiagnosticsJson,
    ],
  );
}
