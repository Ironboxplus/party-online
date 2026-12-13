import { describe, expect, it } from 'vitest';
import {
  PROTO_TRACK_SOURCE_MICROPHONE,
  buildLiveKitRtcConfig,
  micFailureOf,
  micPublishAllowed,
} from '../src/voice/voice-rules';

const CAMERA = 1;
const SCREEN_SHARE = 3;

describe('LiveKit 麦克风发布权限', () => {
  it('权限未下发时返回 null，交由调用方回退到令牌声明', () => {
    expect(micPublishAllowed(undefined)).toBeNull();
    expect(micPublishAllowed(null)).toBeNull();
    expect(micPublishAllowed({})).toBeNull();
  });

  it('canPublish=false 一律不允许，无论来源列表如何', () => {
    expect(micPublishAllowed({ canPublish: false, canPublishSources: [] })).toBe(false);
    expect(micPublishAllowed({ canPublish: false, canPublishSources: [PROTO_TRACK_SOURCE_MICROPHONE] })).toBe(false);
  });

  it('canPublish=true 且来源列表为空 / 缺省表示不限来源', () => {
    expect(micPublishAllowed({ canPublish: true, canPublishSources: [] })).toBe(true);
    expect(micPublishAllowed({ canPublish: true })).toBe(true);
  });

  it('显式来源列表必须包含 MICROPHONE', () => {
    expect(micPublishAllowed({ canPublish: true, canPublishSources: [CAMERA, SCREEN_SHARE] })).toBe(false);
    expect(micPublishAllowed({ canPublish: true, canPublishSources: [CAMERA, PROTO_TRACK_SOURCE_MICROPHONE] })).toBe(true);
  });
});

describe('开麦失败分类', () => {
  const domError = (name: string) => new DOMException('x', name);

  it('权限 / 设备类失败为永久失败（改写用户意愿为闭麦）', () => {
    for (const name of ['NotAllowedError', 'SecurityError', 'NotFoundError', 'OverconstrainedError']) {
      expect(micFailureOf(domError(name)).permanent).toBe(true);
    }
    expect(micFailureOf(domError('NotAllowedError')).textZh).toContain('权限');
    expect(micFailureOf(domError('NotFoundError')).textZh).toContain('设备');
  });

  it('临时异常（网络 / 发布超时 / 未知）不改写用户意愿', () => {
    for (const err of [domError('AbortError'), domError('NotReadableError'), new Error('publish timeout'), 'boom', undefined]) {
      const f = micFailureOf(err);
      expect(f.permanent).toBe(false);
      expect(f.textZh).toContain('保留');
    }
  });
});

describe('LiveKit RTCConfiguration 构造', () => {
  it('控制面未下发 ICE 且为 auto 模式时省略 iceServers，允许接收 LiveKit SFU 内置 TURN', () => {
    const cfg = buildLiveKitRtcConfig('auto', []);
    expect(cfg.iceTransportPolicy).toBe('all');
    expect('iceServers' in cfg).toBe(false);
  });

  it('用户选择 direct 直连时显式传空数组以禁用中继', () => {
    const cfg = buildLiveKitRtcConfig('direct', []);
    expect(cfg.iceTransportPolicy).toBe('all');
    expect(cfg.iceServers).toEqual([]);
  });

  it('控制面下发自定义 STUN/TURN 时按线路过滤并透传', () => {
    const servers = [
      { urls: 'stun:stun.example.org:3478' },
      { urls: 'turns:turn.example.org:443?transport=tcp', username: 'u', credential: 'p' },
    ];
    expect(buildLiveKitRtcConfig('auto', servers)).toEqual({
      iceTransportPolicy: 'all',
      iceServers: servers,
    });
    expect(buildLiveKitRtcConfig('direct', servers)).toEqual({
      iceTransportPolicy: 'all',
      iceServers: [{ urls: ['stun:stun.example.org:3478'] }],
    });
    expect(buildLiveKitRtcConfig('relay', servers)).toEqual({
      iceTransportPolicy: 'relay',
      iceServers: servers,
    });
  });
});
