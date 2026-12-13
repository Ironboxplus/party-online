import { describe, expect, it } from 'vitest';
import {
  metric,
  type AudioWebrtcRawStatsSample,
} from '../src/audio-webrtc-stats.js';
import {
  AV_AUDIO_ONLY_FALLBACK_PROFILE,
  AV_HIGH_PROFILE,
  AV_LOW_PROFILE,
  AV_MEDIUM_PROFILE,
  LOW_LATENCY_VOICE_PROFILE,
  WEAK_NETWORK_VOICE_PROFILE,
  computeMediaDegradationDecision,
} from '../src/media-profiles.js';
import {
  createVoiceSessionObserverState,
  reduceVoiceSessionObserver,
  type VoiceSessionObserverState,
} from '../src/voice-session-observer.js';

function makeConnectedObserver(
  health: VoiceSessionObserverState['health'] = 'healthy',
): VoiceSessionObserverState {
  let state = createVoiceSessionObserverState();
  state = reduceVoiceSessionObserver(state, { type: 'START', now: 0 }).state;
  state = reduceVoiceSessionObserver(state, {
    type: 'CONNECTED',
    path: 'direct',
    now: 100,
  }).state;
  return { ...state, health };
}

function makeRawSample(
  overrides: Partial<{
    rttMs: number | null;
    lossRate: number | null;
    jitterMs: number | null;
    concealment: number | null;
    dtxSilent: boolean;
  }> = {},
): AudioWebrtcRawStatsSample {
  const at = 2_000;
  return {
    sampleAt: at,
    transportPath: 'direct',
    elderSummary: '直连',
    localCandidateType: 'host',
    remoteCandidateType: 'srflx',
    localProtocol: 'udp',
    remoteProtocol: 'udp',
    roundTripTime: metric(overrides.rttMs ?? 35, 'ms', at),
    availableOutgoingBitrate: metric(500_000, 'bps', at),
    audioReceiveBitrate: metric(32_000, 'bps', at),
    audioSendBitrate: metric(32_000, 'bps', at),
    packetsLost: metric(0, 'count', at),
    packetsReceived: metric(100, 'count', at),
    packetLossRate: metric(overrides.lossRate ?? 0.005, 'ratio', at),
    jitter: metric(overrides.jitterMs ?? 8, 'ms', at),
    concealedSamples: metric(0, 'count', at),
    totalSamplesReceived: metric(48_000, 'count', at),
    concealmentRatio: metric(overrides.concealment ?? 0.005, 'ratio', at),
    jitterBufferDelayPerSample: metric(20, 'ms', at),
    dtxSilentInterval: overrides.dtxSilent ?? false,
  };
}

describe('media-profiles 低延迟预设与语音优先分级降级', () => {
  it('低延迟语音预设开启 Opus RED + DTX + AEC/NS/AGC + 单声道优先', () => {
    expect(LOW_LATENCY_VOICE_PROFILE.audioPublish).toEqual({
      dtx: true,
      red: true,
      maxBitrateBps: 32_000,
      ptimeMs: 20,
    });
    expect(LOW_LATENCY_VOICE_PROFILE.audioCapture).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
      sampleRate: 48_000,
    });
  });

  it('视频场景持续弱网按 high -> medium -> low -> paused(纯语音) 分级降级，绝不关闭语音', () => {
    const degradedObs = makeConnectedObserver('degraded');
    const badSample = makeRawSample({ lossRate: 0.12, concealment: 0.15 });

    const step1 = computeMediaDegradationDecision(
      degradedObs,
      badSample,
      AV_HIGH_PROFILE,
    );
    expect(step1.action).toBe('downgrade-video');
    expect(step1.nextProfile.id).toBe('av-medium');
    expect(step1.audioPreserved).toBe(true);
    expect(step1.noticeZh).toMatch(/480p/);

    const step2 = computeMediaDegradationDecision(
      degradedObs,
      badSample,
      step1.nextProfile,
    );
    expect(step2.action).toBe('downgrade-video');
    expect(step2.nextProfile.id).toBe('av-low');
    expect(step2.audioPreserved).toBe(true);

    const step3 = computeMediaDegradationDecision(
      degradedObs,
      badSample,
      step2.nextProfile,
    );
    expect(step3.action).toBe('pause-video-preserve-audio');
    expect(step3.nextProfile.id).toBe('av-audio-only-fallback');
    expect(step3.nextProfile.videoPublish?.enabled).toBe(false);
    expect(step3.nextProfile.audioPublish.red).toBe(true);
    expect(step3.audioPreserved).toBe(true);
    expect(step3.noticeZh).toMatch(/暂停视频/);

    // 已经暂停视频后继续弱网 -> 依然维持语音并给中文提示，绝不反向关麦
    const step4 = computeMediaDegradationDecision(
      degradedObs,
      badSample,
      step3.nextProfile,
    );
    expect(step4.action).toBe('preserve-audio-warn');
    expect(step4.audioPreserved).toBe(true);
    expect(step4.nextProfile.audioPublish.maxBitrateBps).toBe(20_000);
    expect(step4.noticeZh).toMatch(/语音通话/);
  });

  it('纯语音场景弱网切至抗丢包低码率语音档且绝不关闭语音，稳定恢复后滞回升档', () => {
    const degradedObs = makeConnectedObserver('degraded');
    const badSample = makeRawSample({ jitterMs: 95 });

    const degraded = computeMediaDegradationDecision(
      degradedObs,
      badSample,
      LOW_LATENCY_VOICE_PROFILE,
    );
    expect(degraded.action).toBe('preserve-audio-warn');
    expect(degraded.nextProfile.id).toBe('voice-weak-network');
    expect(degraded.audioPreserved).toBe(true);

    const healthyObs = makeConnectedObserver('healthy');
    const goodSample = makeRawSample({ rttMs: 30, lossRate: 0, jitterMs: 5 });

    // 未达到连续稳定阈值（如 3 < 5）-> 保持，避免震荡
    const holding = computeMediaDegradationDecision(
      healthyObs,
      goodSample,
      WEAK_NETWORK_VOICE_PROFILE,
      { stableHealthyIntervals: 3 },
    );
    expect(holding.action).toBe('hold');
    expect(holding.nextProfile.id).toBe('voice-weak-network');

    // 达到连续稳定阈值（5）-> 平滑升回低延迟高清语音
    const recovered = computeMediaDegradationDecision(
      healthyObs,
      goodSample,
      WEAK_NETWORK_VOICE_PROFILE,
      { stableHealthyIntervals: 5 },
    );
    expect(recovered.action).toBe('upgrade-profile');
    expect(recovered.nextProfile.id).toBe('voice-low-latency');

    // 视频暂停态稳定后逐级恢复（paused -> low -> medium -> high）
    const resumeLow = computeMediaDegradationDecision(
      healthyObs,
      goodSample,
      AV_AUDIO_ONLY_FALLBACK_PROFILE,
      { stableHealthyIntervals: 5 },
    );
    expect(resumeLow.nextProfile.id).toBe('av-low');

    const resumeMed = computeMediaDegradationDecision(
      healthyObs,
      goodSample,
      AV_LOW_PROFILE,
      { stableHealthyIntervals: 5 },
    );
    expect(resumeMed.nextProfile.id).toBe('av-medium');

    const resumeHigh = computeMediaDegradationDecision(
      healthyObs,
      goodSample,
      AV_MEDIUM_PROFILE,
      { stableHealthyIntervals: 5 },
    );
    expect(resumeHigh.nextProfile.id).toBe('av-high');
  });

  it('DTX 静音间隔且 RTT 正常时绝不触发误降级或误升级', () => {
    const obs = makeConnectedObserver('healthy');
    const silentSample = makeRawSample({
      rttMs: 40,
      lossRate: null,
      concealment: null,
      dtxSilent: true,
    });
    const decision = computeMediaDegradationDecision(
      obs,
      silentSample,
      AV_MEDIUM_PROFILE,
      { stableHealthyIntervals: 10 },
    );
    expect(decision.action).toBe('hold');
    expect(decision.nextProfile.id).toBe('av-medium');
  });
});
