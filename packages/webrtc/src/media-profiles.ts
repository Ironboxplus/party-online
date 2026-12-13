/**
 * 低延迟实时音视频推荐预设与弱网「语音优先」分级降级纯决策器。
 *
 * 设计原则（依据 WebRTC与弱网可靠性设计.md）：
 * 1. 语音默认启用 Opus RED（抗突发丢包）+ DTX（静音节省带宽）+ 单声道 48kHz + AEC/NS/AGC；
 * 2. 弱网时严格按「降视频帧率与码率 → 进一步降视频档位 → 暂停非必要视频 → 维持抗丢包语音并中文提示」
 *    顺序分级降级，绝不反向关闭语音；
 * 3. 网络恢复稳定后经滞回阈值逐步回升，避免在边界抖动震荡；
 * 4. 静音 DTX 期与缺测指标绝不触发降级。
 */

import type { AudioWebrtcRawStatsSample } from './audio-webrtc-stats.js';
import type { VoiceSessionObserverState } from './voice-session-observer.js';

export interface AudioCaptureProfile {
  readonly echoCancellation: boolean;
  readonly noiseSuppression: boolean;
  readonly autoGainControl: boolean;
  readonly channelCount: 1 | 2;
  readonly sampleRate: number;
}

export interface AudioPublishProfile {
  /** Opus DTX：静音期暂停发包节省带宽 */
  readonly dtx: boolean;
  /** Opus RED (RFC 2198)：带内冗余抗突发丢包 */
  readonly red: boolean;
  readonly maxBitrateBps: number;
  readonly ptimeMs: number;
}

export type VideoQualityTier = 'high' | 'medium' | 'low' | 'paused';

export interface VideoPublishProfile {
  readonly tier: VideoQualityTier;
  readonly enabled: boolean;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly maxFrameRate: number;
  readonly maxBitrateBps: number;
}

export type MediaProfileId =
  | 'voice-low-latency'
  | 'voice-weak-network'
  | 'av-high'
  | 'av-medium'
  | 'av-low'
  | 'av-audio-only-fallback';

export interface RealtimeMediaProfile {
  readonly id: MediaProfileId;
  readonly labelZh: string;
  readonly audioCapture: AudioCaptureProfile;
  readonly audioPublish: AudioPublishProfile;
  readonly videoPublish: VideoPublishProfile | null;
}

export const DEFAULT_VOICE_CAPTURE_PROFILE: AudioCaptureProfile = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
  sampleRate: 48_000,
};

export const LOW_LATENCY_AUDIO_PUBLISH_PROFILE: AudioPublishProfile = {
  dtx: true,
  red: true,
  maxBitrateBps: 32_000,
  ptimeMs: 20,
};

export const WEAK_NETWORK_AUDIO_PUBLISH_PROFILE: AudioPublishProfile = {
  dtx: true,
  red: true,
  maxBitrateBps: 20_000,
  ptimeMs: 20,
};

export const VIDEO_TIER_PROFILES: Record<VideoQualityTier, VideoPublishProfile> = {
  high: {
    tier: 'high',
    enabled: true,
    maxWidth: 1280,
    maxHeight: 720,
    maxFrameRate: 30,
    maxBitrateBps: 1_200_000,
  },
  medium: {
    tier: 'medium',
    enabled: true,
    maxWidth: 854,
    maxHeight: 480,
    maxFrameRate: 20,
    maxBitrateBps: 500_000,
  },
  low: {
    tier: 'low',
    enabled: true,
    maxWidth: 640,
    maxHeight: 360,
    maxFrameRate: 12,
    maxBitrateBps: 200_000,
  },
  paused: {
    tier: 'paused',
    enabled: false,
    maxWidth: 0,
    maxHeight: 0,
    maxFrameRate: 0,
    maxBitrateBps: 0,
  },
};

export const LOW_LATENCY_VOICE_PROFILE: RealtimeMediaProfile = {
  id: 'voice-low-latency',
  labelZh: '低延迟高清语音（Opus RED + DTX）',
  audioCapture: DEFAULT_VOICE_CAPTURE_PROFILE,
  audioPublish: LOW_LATENCY_AUDIO_PUBLISH_PROFILE,
  videoPublish: null,
};

export const WEAK_NETWORK_VOICE_PROFILE: RealtimeMediaProfile = {
  id: 'voice-weak-network',
  labelZh: '弱网抗丢包语音保底',
  audioCapture: DEFAULT_VOICE_CAPTURE_PROFILE,
  audioPublish: WEAK_NETWORK_AUDIO_PUBLISH_PROFILE,
  videoPublish: null,
};

export const AV_HIGH_PROFILE: RealtimeMediaProfile = {
  id: 'av-high',
  labelZh: '音视频高清同步',
  audioCapture: DEFAULT_VOICE_CAPTURE_PROFILE,
  audioPublish: LOW_LATENCY_AUDIO_PUBLISH_PROFILE,
  videoPublish: VIDEO_TIER_PROFILES.high,
};

export const AV_MEDIUM_PROFILE: RealtimeMediaProfile = {
  id: 'av-medium',
  labelZh: '音视频流畅降档（480p）',
  audioCapture: DEFAULT_VOICE_CAPTURE_PROFILE,
  audioPublish: LOW_LATENCY_AUDIO_PUBLISH_PROFILE,
  videoPublish: VIDEO_TIER_PROFILES.medium,
};

export const AV_LOW_PROFILE: RealtimeMediaProfile = {
  id: 'av-low',
  labelZh: '音视频极速保流畅（360p）',
  audioCapture: DEFAULT_VOICE_CAPTURE_PROFILE,
  audioPublish: LOW_LATENCY_AUDIO_PUBLISH_PROFILE,
  videoPublish: VIDEO_TIER_PROFILES.low,
};

export const AV_AUDIO_ONLY_FALLBACK_PROFILE: RealtimeMediaProfile = {
  id: 'av-audio-only-fallback',
  labelZh: '弱网已暂停视频 · 语音优先保底',
  audioCapture: DEFAULT_VOICE_CAPTURE_PROFILE,
  audioPublish: WEAK_NETWORK_AUDIO_PUBLISH_PROFILE,
  videoPublish: VIDEO_TIER_PROFILES.paused,
};

export interface MediaDegradationThresholds {
  readonly packetLossDegradeRate: number;
  readonly jitterDegradeMs: number;
  readonly concealmentDegradeRatio: number;
  readonly rttDegradeMs: number;
  readonly upgradeHealthyIntervalsRequired: number;
}

export const DEFAULT_MEDIA_DEGRADATION_THRESHOLDS: MediaDegradationThresholds = {
  packetLossDegradeRate: 0.05,
  jitterDegradeMs: 60,
  concealmentDegradeRatio: 0.08,
  rttDegradeMs: 300,
  upgradeHealthyIntervalsRequired: 5,
};

export type MediaDegradationAction =
  | 'hold'
  | 'downgrade-video'
  | 'pause-video-preserve-audio'
  | 'preserve-audio-warn'
  | 'upgrade-profile';

export interface MediaDegradationDecision {
  readonly action: MediaDegradationAction;
  readonly nextProfile: RealtimeMediaProfile;
  /** 不变量：降级策略绝不主动关闭语音通道 */
  readonly audioPreserved: true;
  readonly noticeZh: string | null;
  readonly reasonCode: string;
}

export interface MediaDegradationOptions {
  /** 连续健康采样窗口数，用于恢复升级滞回判断（默认 0） */
  readonly stableHealthyIntervals?: number;
  readonly thresholds?: Partial<MediaDegradationThresholds>;
}

function isSampleDegraded(
  sample: AudioWebrtcRawStatsSample | null,
  thresholds: MediaDegradationThresholds,
): boolean {
  if (!sample) return false;
  if (sample.dtxSilentInterval) {
    // DTX 静音期仅在 RTT 明确恶化时计为链路劣化
    return (
      sample.roundTripTime.value !== null &&
      sample.roundTripTime.value > thresholds.rttDegradeMs
    );
  }

  const loss = sample.packetLossRate.value;
  const jitter = sample.jitter.value;
  const concealment = sample.concealmentRatio.value;
  const rtt = sample.roundTripTime.value;

  return (
    (loss !== null && loss > thresholds.packetLossDegradeRate) ||
    (jitter !== null && jitter > thresholds.jitterDegradeMs) ||
    (concealment !== null && concealment > thresholds.concealmentDegradeRatio) ||
    (rtt !== null && rtt > thresholds.rttDegradeMs)
  );
}

function hasMeasuredQualityEvidence(
  sample: AudioWebrtcRawStatsSample | null,
): boolean {
  if (!sample || sample.dtxSilentInterval) return false;
  return (
    sample.packetLossRate.freshness === 'measured' ||
    sample.jitter.freshness === 'measured' ||
    sample.concealmentRatio.freshness === 'measured' ||
    sample.roundTripTime.freshness === 'measured'
  );
}

/**
 * 纯函数：结合只读语音会话观察态、最新音频统计样本与当前媒体档位，
 * 给出「语音绝对优先」的分级降级或滞回恢复决策。
 */
export function computeMediaDegradationDecision(
  observerState: VoiceSessionObserverState,
  latestSample: AudioWebrtcRawStatsSample | null,
  currentProfile: RealtimeMediaProfile,
  options: MediaDegradationOptions = {},
): MediaDegradationDecision {
  const thresholds: MediaDegradationThresholds = {
    ...DEFAULT_MEDIA_DEGRADATION_THRESHOLDS,
    ...options.thresholds,
  };
  const stableHealthyIntervals = options.stableHealthyIntervals ?? 0;

  // 非连接态或后台隐藏时保持当前配置，不贸然切换
  if (
    observerState.lifecycle === 'idle' ||
    observerState.lifecycle === 'connecting' ||
    !observerState.visible
  ) {
    return {
      action: 'hold',
      nextProfile: currentProfile,
      audioPreserved: true,
      noticeZh: null,
      reasonCode: 'observer-inactive-or-hidden',
    };
  }

  const severelyDegraded =
    observerState.health === 'degraded' ||
    observerState.lifecycle === 'connection-lost' ||
    isSampleDegraded(latestSample, thresholds);

  if (severelyDegraded) {
    const video = currentProfile.videoPublish;
    if (video && video.enabled) {
      if (video.tier === 'high') {
        return {
          action: 'downgrade-video',
          nextProfile: AV_MEDIUM_PROFILE,
          audioPreserved: true,
          noticeZh: '检测到网络波动，已将视频降至 480p 以优先保障语音通话',
          reasonCode: 'degraded-video-high-to-medium',
        };
      }
      if (video.tier === 'medium') {
        return {
          action: 'downgrade-video',
          nextProfile: AV_LOW_PROFILE,
          audioPreserved: true,
          noticeZh: '网络持续波动，已将视频降至 360p 以优先保障语音通话',
          reasonCode: 'degraded-video-medium-to-low',
        };
      }
      // low -> paused：暂停非必要视频，全力保语音
      return {
        action: 'pause-video-preserve-audio',
        nextProfile: AV_AUDIO_ONLY_FALLBACK_PROFILE,
        audioPreserved: true,
        noticeZh: '当前弱网严重，已暂停视频画面，全力保障实时语音畅通',
        reasonCode: 'degraded-video-paused-audio-preserved',
      };
    }

    // 已经处于纯语音或视频已暂停态：绝不关闭语音，切换至低码率抗丢包语音档并提示
    const nextAudioProfile =
      currentProfile.videoPublish !== null
        ? AV_AUDIO_ONLY_FALLBACK_PROFILE
        : WEAK_NETWORK_VOICE_PROFILE;
    return {
      action: 'preserve-audio-warn',
      nextProfile: nextAudioProfile,
      audioPreserved: true,
      noticeZh: '当前网络较差，正在维持低码率抗丢包语音通话',
      reasonCode: 'degraded-audio-only-preserved',
    };
  }

  // 滞回恢复升级：必须观察态为 healthy、达到连续稳定窗口数且当前有实测正常数据（非 DTX 静音/未知）
  const canUpgrade =
    observerState.lifecycle === 'connected' &&
    observerState.health === 'healthy' &&
    stableHealthyIntervals >= thresholds.upgradeHealthyIntervalsRequired &&
    hasMeasuredQualityEvidence(latestSample);

  if (canUpgrade) {
    if (currentProfile.id === 'voice-weak-network') {
      return {
        action: 'upgrade-profile',
        nextProfile: LOW_LATENCY_VOICE_PROFILE,
        audioPreserved: true,
        noticeZh: '网络已恢复稳定，已切换回高清低延迟语音',
        reasonCode: 'recovered-voice-bitrate-restored',
      };
    }
    if (currentProfile.id === 'av-audio-only-fallback') {
      return {
        action: 'upgrade-profile',
        nextProfile: AV_LOW_PROFILE,
        audioPreserved: true,
        noticeZh: '网络已恢复稳定，正在恢复低码率视频画面',
        reasonCode: 'recovered-video-resumed-low',
      };
    }
    if (currentProfile.id === 'av-low') {
      return {
        action: 'upgrade-profile',
        nextProfile: AV_MEDIUM_PROFILE,
        audioPreserved: true,
        noticeZh: '网络状况良好，视频清晰度已提升至 480p',
        reasonCode: 'recovered-video-low-to-medium',
      };
    }
    if (currentProfile.id === 'av-medium') {
      return {
        action: 'upgrade-profile',
        nextProfile: AV_HIGH_PROFILE,
        audioPreserved: true,
        noticeZh: '网络状况稳定，视频清晰度已恢复高清 720p',
        reasonCode: 'recovered-video-medium-to-high',
      };
    }
  }

  return {
    action: 'hold',
    nextProfile: currentProfile,
    audioPreserved: true,
    noticeZh: null,
    reasonCode: 'stable-hold',
  };
}
