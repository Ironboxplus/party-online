/**
 * livekit-client 运行时封装：唯一在运行期导入 livekit-client 的模块。
 * useLiveKitVoice 只在真正准备连接语音时 `await import('./livekit-runtime')`，大厅首屏不加载 LiveKit 分包。
 *
 * 职责：创建 Room、绑定 SDK 事件并转译为与 SDK 无关的回调、挂载 / 卸载远端音频元素、按音轨采集 RTCStatsReport。
 * 断线恢复完全交给 LiveKit SDK 内置重连；SDK 放弃后只上报 disconnected，由上层重新申请语音凭证建新会话。
 */
import { LOW_LATENCY_VOICE_PROFILE } from '@online/webrtc';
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
import { micPublishAllowed } from './voice-rules';
import type { TrackStatsReport } from './voice-stats';

setLogLevel(LogLevel.warn);

export interface LiveKitSessionEvents {
  readonly remoteAudioCountChanged: (count: number) => void;
  readonly activeSpeakersChanged: (identities: ReadonlySet<string>) => void;
  /** LiveKit 下发的本端麦克风发布权限（null = 未下发）。 */
  readonly publishPermissionChanged: (allowed: boolean | null) => void;
  /** 本端音轨发布 / 静音状态可能变化，调用方据此重新读取 isLocalAudioPublished()。 */
  readonly localPublicationChanged: () => void;
  readonly audioPlaybackChanged: (blocked: boolean) => void;
  readonly reconnecting: () => void;
  readonly reconnected: () => void;
  /** SDK 已断开且不再自动重连（内部重连耗尽、被服务端移出等）。 */
  readonly disconnected: () => void;
}

export interface LiveKitConnectParams {
  readonly url: string;
  readonly token: string;
  readonly rtcConfig: RTCConfiguration;
}

export interface LiveKitSession {
  connect(params: LiveKitConnectParams): Promise<void>;
  isConnected(): boolean;
  isMicrophoneEnabled(): boolean;
  setMicrophoneEnabled(enabled: boolean): Promise<void>;
  isLocalAudioPublished(): boolean;
  publishPermission(): boolean | null;
  isAudioBlocked(): boolean;
  /** 用户手势内恢复被浏览器拦截的自动播放；返回恢复后是否仍被拦截。 */
  resumeAudio(): Promise<boolean>;
  /** 每条远端音轨各一份订阅端报告 + 本端麦克风一份发布端报告；均附带所属成员 identity。 */
  collectStatsReports(): Promise<TrackStatsReport[]>;
  /** 解绑事件、移除音频元素并断开；之后不再触发任何回调。 */
  close(): void;
}

function audioSink(): HTMLElement {
  let el = document.getElementById('voice-audio-sink');
  if (!el) {
    el = document.createElement('div');
    el.id = 'voice-audio-sink';
    el.setAttribute('aria-hidden', 'true');
    // 视觉隐藏而非 display:none，避免 iOS Safari / WKWebView 拦截隐藏 <audio> 播放
    el.style.cssText = 'position:fixed;width:0;height:0;opacity:0;pointer-events:none;overflow:hidden;';
    document.body.appendChild(el);
  }
  return el;
}

export function createLiveKitSession(events: LiveKitSessionEvents): LiveKitSession {
  const room = new Room({
    adaptiveStream: true,
    dynacast: true,
    stopLocalTrackOnUnpublish: true,
    audioCaptureDefaults: { ...LOW_LATENCY_VOICE_PROFILE.audioCapture },
    publishDefaults: {
      dtx: LOW_LATENCY_VOICE_PROFILE.audioPublish.dtx,
      red: LOW_LATENCY_VOICE_PROFILE.audioPublish.red,
      audioPreset: AudioPresets.speech,
    },
  });
  /** 远端音轨 → 播放元素与所属成员 identity（统计报告据此关联到具体玩家）。 */
  const attached = new Map<string, { track: RemoteTrack; elements: HTMLMediaElement[]; identity: string }>();
  let unsubscribedSeq = 0;
  let closed = false;

  const detach = (track: RemoteTrack, elements: readonly HTMLMediaElement[]) => {
    for (const el of track.detach()) el.remove();
    for (const el of elements) el.remove();
  };
  const publication = () => room.localParticipant.getTrackPublication(Track.Source.Microphone);

  room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
    if (track.kind !== Track.Kind.Audio) return;
    const key = track.sid ?? `unsid-${++unsubscribedSeq}`;
    if (attached.has(key)) return;
    const el = track.attach();
    if ('playsInline' in el) (el as HTMLVideoElement).playsInline = true;
    audioSink().appendChild(el);
    attached.set(key, { track, elements: [el], identity: participant.identity });
    events.remoteAudioCountChanged(attached.size);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    for (const [key, entry] of attached) {
      if (entry.track !== track) continue;
      detach(track, entry.elements);
      attached.delete(key);
      events.remoteAudioCountChanged(attached.size);
      return;
    }
  });
  room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
    events.activeSpeakersChanged(new Set(speakers.map((p) => p.identity)));
  });
  room.on(RoomEvent.ParticipantPermissionsChanged, (_prev, participant) => {
    if (participant !== room.localParticipant) return;
    events.publishPermissionChanged(micPublishAllowed(participant.permissions));
    events.localPublicationChanged();
  });
  room.on(RoomEvent.LocalTrackPublished, events.localPublicationChanged);
  room.on(RoomEvent.LocalTrackUnpublished, events.localPublicationChanged);
  room.on(RoomEvent.TrackMuted, (_pub, participant) => {
    if (participant === room.localParticipant) events.localPublicationChanged();
  });
  room.on(RoomEvent.TrackUnmuted, (_pub, participant) => {
    if (participant === room.localParticipant) events.localPublicationChanged();
  });
  room.on(RoomEvent.AudioPlaybackStatusChanged, () => events.audioPlaybackChanged(!room.canPlaybackAudio));
  room.on(RoomEvent.Reconnecting, events.reconnecting);
  room.on(RoomEvent.Reconnected, events.reconnected);
  room.on(RoomEvent.Disconnected, () => {
    for (const { track, elements } of attached.values()) detach(track, elements);
    attached.clear();
    if (!closed) events.disconnected();
  });

  return {
    async connect({ url, token, rtcConfig }) {
      await room.connect(url, token, { rtcConfig, autoSubscribe: true });
    },
    isConnected: () => room.state === ConnectionState.Connected,
    isMicrophoneEnabled: () => room.localParticipant.isMicrophoneEnabled,
    async setMicrophoneEnabled(enabled) {
      if (!enabled) {
        // 真正停止并取消发布底层硬件麦克风轨道，释放系统录音独占权，避免手机输入法「语音转文字」报麦克风被占用
        const pub = publication();
        if (pub?.track) {
          await room.localParticipant.unpublishTrack(pub.track, true);
        } else {
          await room.localParticipant.setMicrophoneEnabled(false);
        }
        return;
      }
      try {
        await room.localParticipant.setMicrophoneEnabled(true);
      } catch (err) {
        const name = (err as { name?: string })?.name ?? '';
        // 蓝牙 HFP / 老旧设备不支持 48kHz 时自动降级宽松采集约束重试一次
        if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
          await room.localParticipant.setMicrophoneEnabled(true, {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          });
          return;
        }
        throw err;
      }
    },
    isLocalAudioPublished() {
      const pub = publication();
      return Boolean(pub && pub.track && !pub.isMuted);
    },
    publishPermission: () => micPublishAllowed(room.localParticipant.permissions),
    isAudioBlocked: () => !room.canPlaybackAudio,
    async resumeAudio() {
      await room.startAudio();
      return !room.canPlaybackAudio;
    },
    async collectStatsReports() {
      const pending = [...attached.entries()].map(async ([trackKey, { track, identity }]): Promise<TrackStatsReport | null> => {
        const report = await track.getRTCStatsReport().catch(() => undefined);
        return report ? { trackKey, direction: 'inbound', report, participantIdentity: identity } : null;
      });
      const local = publication()?.track;
      if (local) {
        const identity = room.localParticipant.identity;
        pending.push(
          local
            .getRTCStatsReport()
            .then((report): TrackStatsReport | null =>
              report ? { trackKey: local.sid ?? 'local-mic', direction: 'outbound', report, participantIdentity: identity } : null,
            )
            .catch(() => null),
        );
      }
      const reports = await Promise.all(pending);
      return reports.filter((r): r is TrackStatsReport => r !== null);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const { track, elements } of attached.values()) detach(track, elements);
      attached.clear();
      room.removeAllListeners();
      void room.disconnect();
    },
  };
}
