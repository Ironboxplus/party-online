/**
 * LiveKit v2 实时语音 + @online/webrtc 只读诊断。
 *
 * 职责边界：
 * - 连接恢复完全交给 LiveKit SDK；这里只用 @online/webrtc 的纯观察状态机记录生命周期与健康度，
 *   绝不自写第二个 ICE 重连控制器；
 * - 发言权由两个权威共同决定：WS 房间媒体策略（夜晚 canPublishAudio=false）与 LiveKit 本端发布权限，
 *   两者都放行才允许开麦；用户自己的开 / 闭麦意愿由服务端成员字段 voiceMutedByUser 保存，刷新后可恢复；
 * - 1 秒一次合并远端 / 本端音轨的真实 RTCStatsReport，交给 @online/webrtc 解析、差分与健康评估。
 */
import {
  browserIceConfiguration,
  createVoiceSessionObserverState,
  LOW_LATENCY_VOICE_PROFILE,
  reduceVoiceSessionObserver,
  relayRouteAvailable,
  summarizeVoiceObserverForUi,
  validateIceServers,
  type AudioHealthReading,
  type ConnectionRoute,
  type IceServerConfig,
  type TransportPath,
  type VoiceSessionObserverEvent,
  type VoiceSessionObserverState,
  type VoiceUiSummary,
} from '@online/webrtc';
import {
  AudioPresets,
  ConnectionState,
  LogLevel,
  Room,
  RoomEvent,
  setLogLevel,
  Track,
  type Participant,
  type RemoteTrack,
} from 'livekit-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchVoiceEnabled, requestVoiceToken } from '../net/api';
import {
  countSamples,
  debugStatsFrom,
  EMPTY_METERS,
  emptyStatsSeries,
  mergeStatsReports,
  metersFromSample,
  stepStatsSeries,
  type DebugLatestStats,
  type DiagnosticsMeters,
} from './voice-stats';

setLogLevel(LogLevel.warn);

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

export interface VoiceStatsView {
  readonly sampleCount: number;
  readonly meters: DiagnosticsMeters;
  readonly latest: DebugLatestStats | null;
  readonly reading: AudioHealthReading;
  readonly transportPath: TransportPath;
}

export interface LiveKitVoice {
  readonly availability: VoiceAvailability;
  readonly availabilityZh: string | null;
  readonly observer: VoiceSessionObserverState;
  readonly summary: VoiceUiSummary;
  readonly route: ConnectionRoute;
  readonly relayAvailable: boolean | null;
  readonly activeSpeakerIds: ReadonlySet<string>;
  readonly stats: VoiceStatsView;
  readonly micErrorZh: string | null;
  readonly audioBlocked: boolean;
  readonly reconnectCount: number;
  readonly isLocalAudioPublished: boolean;
  changeRoute(next: ConnectionRoute): ConnectionRoute;
  toggleMic(): void;
  resumeAudio(): void;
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

declare global {
  interface Window {
    __PARTY_ONLINE_VOICE_DEBUG__?: VoiceDebugSnapshot;
  }
}

const EMPTY_STATS_VIEW: VoiceStatsView = {
  sampleCount: 0,
  meters: EMPTY_METERS,
  latest: null,
  reading: 'unknown',
  transportPath: 'unknown',
};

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

function audioSink(): HTMLElement {
  let el = document.getElementById('voice-audio-sink');
  if (!el) {
    el = document.createElement('div');
    el.id = 'voice-audio-sink';
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

function micErrorText(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '浏览器未授予麦克风权限，已为你保持闭麦；在地址栏允许后可重新开麦';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return '没有找到可用的麦克风设备，已为你保持闭麦';
  }
  return '暂时无法开启麦克风，请稍后再试';
}

export function useLiveKitVoice(params: UseLiveKitVoiceParams): LiveKitVoice {
  const { session, policyCanPublishAudio, userDesiredMicEnabled, onSetUserMuted } = params;
  const roomCode = session?.roomCode ?? null;
  const playerId = session?.playerId ?? null;
  const recoveryToken = session?.recoveryToken ?? null;

  const obsRef = useRef<VoiceSessionObserverState>(createVoiceSessionObserverState());
  const [observer, setObserver] = useState(obsRef.current);
  const dispatch = useCallback((event: VoiceSessionObserverEvent) => {
    const result = reduceVoiceSessionObserver(obsRef.current, event);
    if (result.state !== obsRef.current) {
      obsRef.current = result.state;
      setObserver(result.state);
    }
  }, []);

  const [availability, setAvailability] = useState<VoiceAvailability>('idle');
  const [availabilityZh, setAvailabilityZh] = useState<string | null>(null);
  const [route, setRoute] = useState<ConnectionRoute>('auto');
  const [relayAvailable, setRelayAvailable] = useState<boolean | null>(null);
  const [lkCanPublish, setLkCanPublish] = useState<boolean | null>(null);
  const [activeSpeakerIds, setActiveSpeakerIds] = useState<ReadonlySet<string>>(() => new Set());
  const [stats, setStats] = useState<VoiceStatsView>(EMPTY_STATS_VIEW);
  const [micErrorZh, setMicErrorZh] = useState<string | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [reconnectCount, setReconnectCount] = useState(0);
  const [isLocalAudioPublished, setLocalPublished] = useState(false);
  const [remoteAudioTrackCount, setRemoteAudioTrackCount] = useState(0);
  const [roomName, setRoomName] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);

  const roomRef = useRef<Room | null>(null);
  const micBusy = useRef(false);
  const micDirty = useRef(false);
  const onSetUserMutedRef = useRef(onSetUserMuted);
  onSetUserMutedRef.current = onSetUserMuted;

  const refreshLocalPublished = useCallback(() => {
    const room = roomRef.current;
    const pub = room?.localParticipant.getTrackPublication(Track.Source.Microphone);
    setLocalPublished(Boolean(pub && pub.track && !pub.isMuted));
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
        const room = roomRef.current;
        if (!room || room.state !== ConnectionState.Connected) break;
        const want = obsRef.current.serverCanPublish && obsRef.current.userDesiredMicEnabled;
        if (room.localParticipant.isMicrophoneEnabled === want) continue;
        try {
          await room.localParticipant.setMicrophoneEnabled(want);
          if (want) setMicErrorZh(null);
        } catch (err) {
          if (!want) continue;
          setMicErrorZh(micErrorText(err));
          onSetUserMutedRef.current(true);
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

  // ---------------------------------------------------------------- 连接生命周期（选路变化即重建）

  useEffect(() => {
    if (!roomCode || !playerId || !recoveryToken) {
      setAvailability('idle');
      setAvailabilityZh(null);
      return;
    }
    const abort = new AbortController();
    let cancelled = false;
    let statsTimer: ReturnType<typeof setInterval> | null = null;
    const attached = new Map<string, { track: RemoteTrack; elements: HTMLMediaElement[] }>();
    let room: Room | null = null;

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

      const r = new Room({
        adaptiveStream: true,
        dynacast: true,
        audioCaptureDefaults: { ...LOW_LATENCY_VOICE_PROFILE.audioCapture },
        publishDefaults: {
          dtx: LOW_LATENCY_VOICE_PROFILE.audioPublish.dtx,
          red: LOW_LATENCY_VOICE_PROFILE.audioPublish.red,
          audioPreset: AudioPresets.speech,
        },
      });
      room = r;
      roomRef.current = r;

      const countRemote = () => setRemoteAudioTrackCount(attached.size);
      r.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind !== Track.Kind.Audio || attached.has(track.sid ?? '')) return;
        const el = track.attach();
        audioSink().appendChild(el);
        attached.set(track.sid ?? `t-${attached.size}`, { track, elements: [el] });
        countRemote();
      });
      r.on(RoomEvent.TrackUnsubscribed, (track) => {
        const key = track.sid ?? '';
        const entry = attached.get(key);
        if (!entry) return;
        for (const el of track.detach()) el.remove();
        for (const el of entry.elements) el.remove();
        attached.delete(key);
        countRemote();
      });
      r.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        setActiveSpeakerIds(new Set(speakers.map((p) => p.identity)));
      });
      r.on(RoomEvent.ParticipantPermissionsChanged, (_prev, participant) => {
        if (participant !== r.localParticipant) return;
        const can = participant.permissions?.canPublish;
        setLkCanPublish(typeof can === 'boolean' ? can : null);
        refreshLocalPublished();
      });
      r.on(RoomEvent.LocalTrackPublished, refreshLocalPublished);
      r.on(RoomEvent.LocalTrackUnpublished, refreshLocalPublished);
      r.on(RoomEvent.TrackMuted, refreshLocalPublished);
      r.on(RoomEvent.TrackUnmuted, refreshLocalPublished);
      r.on(RoomEvent.AudioPlaybackStatusChanged, () => setAudioBlocked(!r.canPlaybackAudio));
      r.on(RoomEvent.Reconnecting, () => {
        setReconnectCount((n) => n + 1);
        setConnected(false);
        dispatch({ type: 'RECONNECTING', now: Date.now(), sessionGeneration: obsRef.current.sessionGeneration });
      });
      r.on(RoomEvent.Reconnected, () => {
        setConnected(true);
        dispatch({ type: 'CONNECTED', path: 'unknown', now: Date.now(), sessionGeneration: obsRef.current.sessionGeneration });
        void reconcileMic();
      });
      r.on(RoomEvent.Disconnected, () => {
        if (cancelled) return;
        setConnected(false);
        setLocalPublished(false);
        dispatch({ type: 'DISCONNECTED', now: Date.now(), sessionGeneration: obsRef.current.sessionGeneration });
      });

      dispatch({ type: 'START', now: Date.now() });
      const generation = obsRef.current.sessionGeneration;
      try {
        await r.connect(token.data.url, token.data.token, { rtcConfig, autoSubscribe: true });
      } catch {
        if (cancelled) return;
        setAvailability('error');
        setAvailabilityZh('语音连接失败，可在诊断面板切换线路重试');
        dispatch({ type: 'DISCONNECTED', now: Date.now(), sessionGeneration: generation });
        return;
      }
      if (cancelled) return;

      setAvailability('active');
      setAvailabilityZh(null);
      setRoomName(token.data.roomName);
      setConnected(true);
      setAudioBlocked(!r.canPlaybackAudio);
      const can = r.localParticipant.permissions?.canPublish;
      setLkCanPublish(typeof can === 'boolean' ? can : token.data.canPublish);
      dispatch({ type: 'CONNECTED', path: 'unknown', now: Date.now(), sessionGeneration: generation });
      void reconcileMic();

      let series = emptyStatsSeries(`${token.data.roomName}:${playerId}:${generation}`);
      let sampling = false;
      statsTimer = setInterval(() => {
        if (sampling || cancelled || r.state !== ConnectionState.Connected) return;
        sampling = true;
        void (async () => {
          try {
            const remote = [...attached.entries()]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([, v]) => v.track.getRTCStatsReport());
            const localTrack = r.localParticipant.getTrackPublication(Track.Source.Microphone)?.track;
            const reports = await Promise.all([...remote, localTrack ? localTrack.getRTCStatsReport() : undefined]);
            if (cancelled) return;
            const present = reports.filter((x): x is RTCStatsReport => x !== undefined);
            const step = stepStatsSeries(series, mergeStatsReports(present), Date.now());
            series = step.series;
            setStats({
              sampleCount: countSamples(series),
              meters: metersFromSample(step.sample),
              latest: debugStatsFrom(step.snapshot, step.sample),
              reading: step.reading,
              transportPath: step.snapshot.transportPath,
            });
            dispatch({
              type: 'TELEMETRY',
              path: step.snapshot.transportPath,
              reading: step.reading,
              now: Date.now(),
              sessionGeneration: generation,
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
      if (statsTimer !== null) clearInterval(statsTimer);
      for (const { track, elements } of attached.values()) {
        for (const el of track.detach()) el.remove();
        for (const el of elements) el.remove();
      }
      attached.clear();
      if (roomRef.current === room) roomRef.current = null;
      if (room) {
        room.removeAllListeners();
        void room.disconnect();
      }
      setConnected(false);
      setLocalPublished(false);
      setRemoteAudioTrackCount(0);
      setActiveSpeakerIds(new Set());
      setLkCanPublish(null);
      setStats(EMPTY_STATS_VIEW);
      setRoomName(null);
      dispatch({ type: 'STOP', now: Date.now() });
    };
  }, [roomCode, playerId, recoveryToken, route, dispatch, reconcileMic, refreshLocalPublished]);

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
    const r = roomRef.current;
    if (!r) return;
    void r.startAudio().then(
      () => setAudioBlocked(!r.canPlaybackAudio),
      () => setAudioBlocked(true),
    );
  }, []);

  // ---------------------------------------------------------------- 只读 E2E 观测钩子（不含凭证、密钥与地址）

  useEffect(() => {
    window.__PARTY_ONLINE_VOICE_DEBUG__ = {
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
      statsSampleCount: stats.sampleCount,
      latestStats: stats.latest,
    };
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
    stats,
  ]);

  return {
    availability,
    availabilityZh,
    observer,
    summary,
    route,
    relayAvailable,
    activeSpeakerIds,
    stats,
    micErrorZh,
    audioBlocked,
    reconnectCount,
    isLocalAudioPublished,
    changeRoute,
    toggleMic,
    resumeAudio,
  };
}
