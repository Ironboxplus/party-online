import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISCONNECTED_GRACE_MS,
  createVoiceSessionObserverState,
  reduceVoiceSessionObserver,
  summarizeVoiceObserverForUi,
} from '../src/voice-session-observer.js';

describe('voice-session-observer 纯只读诊断观察状态机', () => {
  it('严格执行代次隔离：旧会话代次的延迟事件被忽略', () => {
    let state = createVoiceSessionObserverState();
    state = reduceVoiceSessionObserver(state, { type: 'START', now: 1_000 }).state;
    expect(state.sessionGeneration).toBe(1);

    // 开启第二代会话
    state = reduceVoiceSessionObserver(state, { type: 'START', now: 2_000 }).state;
    expect(state.sessionGeneration).toBe(2);

    // 收到第 1 代的过时 CONNECTED / DISCONNECTED 事件 -> 必须忽略
    const staleRes = reduceVoiceSessionObserver(state, {
      type: 'CONNECTED',
      path: 'relay',
      now: 2_100,
      sessionGeneration: 1,
    });
    expect(staleRes.state).toEqual(state);
    expect(staleRes.observations).toEqual([]);

    // 当前代次事件生效
    const freshRes = reduceVoiceSessionObserver(state, {
      type: 'CONNECTED',
      path: 'direct',
      now: 2_200,
      sessionGeneration: 2,
    });
    expect(freshRes.state.lifecycle).toBe('connected');
    expect(freshRes.state.path).toBe('direct');
  });

  it('健康度滞回：偶发单次劣化不立即报警，连续 3 次劣化才变 degraded，连续 2 次正常才恢复', () => {
    let state = createVoiceSessionObserverState();
    state = reduceVoiceSessionObserver(state, { type: 'START', now: 0 }).state;
    state = reduceVoiceSessionObserver(state, {
      type: 'CONNECTED',
      path: 'direct',
      now: 100,
    }).state;

    // 1 次劣化 -> suspect（非 degraded）
    state = reduceVoiceSessionObserver(state, {
      type: 'TELEMETRY',
      path: 'direct',
      reading: 'degraded',
      now: 1_000,
    }).state;
    expect(state.health).toBe('suspect');

    // 中间出现 DTX 静音（unknown）-> 不增加坏样本也不报警
    state = reduceVoiceSessionObserver(state, {
      type: 'TELEMETRY',
      path: 'direct',
      reading: 'unknown',
      now: 2_000,
    }).state;
    expect(state.badSamples).toBe(1);
    expect(state.health).toBe('suspect');

    // 第 2、3 次劣化 -> 进入 degraded
    state = reduceVoiceSessionObserver(state, {
      type: 'TELEMETRY',
      path: 'direct',
      reading: 'degraded',
      now: 3_000,
    }).state;
    expect(state.health).toBe('suspect');

    const third = reduceVoiceSessionObserver(state, {
      type: 'TELEMETRY',
      path: 'direct',
      reading: 'degraded',
      now: 4_000,
    });
    state = third.state;
    expect(state.health).toBe('degraded');
    expect(third.observations).toContainEqual({
      kind: 'health-changed',
      previousHealth: 'suspect',
      nextHealth: 'degraded',
    });

    // 仅 1 次恢复样本仍在滞回中
    state = reduceVoiceSessionObserver(state, {
      type: 'TELEMETRY',
      path: 'direct',
      reading: 'healthy',
      now: 5_000,
    }).state;
    expect(state.health).toBe('degraded');
    expect(state.goodSamples).toBe(1);

    // 第 2 次正常样本正式恢复 healthy
    state = reduceVoiceSessionObserver(state, {
      type: 'TELEMETRY',
      path: 'direct',
      reading: 'healthy',
      now: 6_000,
    }).state;
    expect(state.health).toBe('healthy');
  });

  it('断线宽限期内不报 connection-lost，超时后仅产出只读 grace-expired 观察事件（绝不驱动 ICE restart）', () => {
    let state = createVoiceSessionObserverState();
    state = reduceVoiceSessionObserver(state, { type: 'START', now: 0 }).state;
    state = reduceVoiceSessionObserver(state, {
      type: 'CONNECTED',
      path: 'relay',
      now: 100,
    }).state;

    state = reduceVoiceSessionObserver(state, {
      type: 'DISCONNECTED',
      now: 1_000,
    }).state;
    expect(state.lifecycle).toBe('disconnected-grace');
    expect(state.graceDeadlineAt).toBe(1_000 + DEFAULT_DISCONNECTED_GRACE_MS);

    // 未到宽限期
    const before = reduceVoiceSessionObserver(state, {
      type: 'TICK',
      now: 8_999,
    });
    expect(before.state.lifecycle).toBe('disconnected-grace');
    expect(before.observations).toEqual([]);

    // 到达宽限期
    const expired = reduceVoiceSessionObserver(before.state, {
      type: 'TICK',
      now: 9_000,
    });
    expect(expired.state.lifecycle).toBe('connection-lost');
    expect(expired.observations.map((o) => o.kind)).toContain('grace-expired');
    expect(summarizeVoiceObserverForUi(expired.state).statusLabelZh).toBe(
      '语音已断开',
    );
  });

  it('严格分离「夜晚服务端禁言」与「自己主动闭麦」，天亮后保留用户闭麦意愿', () => {
    let state = createVoiceSessionObserverState();
    state = reduceVoiceSessionObserver(state, { type: 'START', now: 0 }).state;
    state = reduceVoiceSessionObserver(state, {
      type: 'CONNECTED',
      path: 'direct',
      now: 100,
    }).state;

    // 白天：用户主动闭麦
    state = reduceVoiceSessionObserver(state, {
      type: 'USER_MIC_INTENT_CHANGED',
      enabled: false,
    }).state;
    expect(summarizeVoiceObserverForUi(state)).toMatchObject({
      muteStatus: 'user_muted',
      muteLabelZh: '已主动闭麦',
      effectiveMicEnabled: false,
    });

    // 进入夜晚：服务端禁言覆盖生效，但用户意愿仍保持 false
    state = reduceVoiceSessionObserver(state, {
      type: 'SERVER_POLICY_CHANGED',
      canPublish: false,
    }).state;
    expect(summarizeVoiceObserverForUi(state)).toMatchObject({
      muteStatus: 'server_night_muted',
      muteLabelZh: '夜晚服务端全员禁言',
      effectiveMicEnabled: false,
    });
    expect(state.userDesiredMicEnabled).toBe(false);

    // 天亮恢复 canPublish=true：因用户之前主动闭麦，仍保持闭麦不擅自开麦！
    state = reduceVoiceSessionObserver(state, {
      type: 'SERVER_POLICY_CHANGED',
      canPublish: true,
    }).state;
    expect(summarizeVoiceObserverForUi(state)).toMatchObject({
      muteStatus: 'user_muted',
      effectiveMicEnabled: false,
    });

    // 用户手动开麦后才真正恢复开麦
    state = reduceVoiceSessionObserver(state, {
      type: 'USER_MIC_INTENT_CHANGED',
      enabled: true,
    }).state;
    expect(summarizeVoiceObserverForUi(state)).toMatchObject({
      muteStatus: 'open',
      muteLabelZh: '麦克风已开启',
      effectiveMicEnabled: true,
    });
  });
});
