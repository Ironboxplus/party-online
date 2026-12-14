// 火拼泡泡龙程序化音效：纯 Web Audio 即时合成，无音频文件。
// - 首次用户手势（按下 / 按键）时 unlock() 创建或恢复 AudioContext；未解锁、浏览器不支持或被策略挂起时所有音效静默跳过；
// - 任何合成异常都被吞在本模块内部（音效属于可有可无的反馈，绝不影响对局操作）；
// - 静音开关只影响本机，偏好存 localStorage。
import { browserLocalStorage, type KeyValueStorage } from '../../net/credentials';

const MUTE_KEY = 'tongyou.bubble.sfxMuted';

type AudioCtor = typeof AudioContext;

function audioCtor(): AudioCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** 大调五声音阶（相对根音的半音数），连击越高音越高。 */
const PENTATONIC = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];

const semitone = (root: number, steps: number) => root * Math.pow(2, steps / 12);

export interface BubbleSfx {
  readonly muted: () => boolean;
  readonly setMuted: (muted: boolean) => void;
  /** 在用户手势里调用：创建 / 恢复音频上下文。 */
  readonly unlock: () => void;
  readonly fire: () => void;
  readonly bounce: () => void;
  readonly match: (combo: number, popped: number) => void;
  readonly drop: (count: number) => void;
  readonly bomb: () => void;
  readonly ice: () => void;
  readonly alarm: () => void;
  readonly swap: () => void;
  readonly dispose: () => void;
}

export function createBubbleSfx(storage: KeyValueStorage = browserLocalStorage()): BubbleSfx {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let noise: AudioBuffer | null = null;
  let muted = storage.getItem(MUTE_KEY) === '1';

  const ready = (): AudioContext | null => {
    if (muted || !ctx || !master || ctx.state !== 'running') return null;
    return ctx;
  };

  /** 安全执行一次合成：上下文不可用或合成抛错时静默跳过。 */
  const play = (build: (ac: AudioContext, out: GainNode, t: number) => void) => {
    const ac = ready();
    if (!ac || !master) return;
    try {
      build(ac, master, ac.currentTime + 0.005);
    } catch {
      /* 音效失败不影响对局 */
    }
  };

  const tone = (ac: AudioContext, out: AudioNode, t: number, o: { type: OscillatorType; from: number; to?: number; dur: number; gain: number; attack?: number }) => {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = o.type;
    osc.frequency.setValueAtTime(o.from, t);
    if (o.to !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t + o.dur);
    const attack = o.attack ?? 0.005;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(o.gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + o.dur + 0.02);
  };

  const noiseBurst = (ac: AudioContext, out: AudioNode, t: number, o: { dur: number; gain: number; filter: BiquadFilterType; freq: number; to?: number }) => {
    if (!noise) return;
    const src = ac.createBufferSource();
    src.buffer = noise;
    const f = ac.createBiquadFilter();
    f.type = o.filter;
    f.frequency.setValueAtTime(o.freq, t);
    if (o.to !== undefined) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), t + o.dur);
    const g = ac.createGain();
    g.gain.setValueAtTime(o.gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
    src.connect(f).connect(g).connect(out);
    src.start(t);
    src.stop(t + o.dur + 0.02);
  };

  return {
    muted: () => muted,
    setMuted(next) {
      muted = next;
      storage.setItem(MUTE_KEY, next ? '1' : '0');
    },
    unlock() {
      try {
        if (!ctx) {
          const Ctor = audioCtor();
          if (!Ctor) return;
          ctx = new Ctor();
          master = ctx.createGain();
          master.gain.value = 0.55;
          master.connect(ctx.destination);
          const len = Math.floor(ctx.sampleRate * 0.6);
          noise = ctx.createBuffer(1, len, ctx.sampleRate);
          const data = noise.getChannelData(0);
          for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        }
        if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      } catch {
        ctx = null;
        master = null;
      }
    },
    // 发射：短促上扬的「啵」
    fire: () =>
      play((ac, out, t) => {
        tone(ac, out, t, { type: 'sine', from: 380, to: 920, dur: 0.09, gain: 0.32 });
        tone(ac, out, t, { type: 'triangle', from: 760, to: 1500, dur: 0.05, gain: 0.08 });
      }),
    // 墙壁反弹：清脆的木质「嗒」
    bounce: () =>
      play((ac, out, t) => {
        tone(ac, out, t, { type: 'triangle', from: 1300, to: 900, dur: 0.05, gain: 0.12 });
      }),
    // 同色消除：按连击沿五声音阶升调的三连音
    match: (combo, popped) =>
      play((ac, out, t) => {
        const base = 523.25;
        const start = Math.min(PENTATONIC.length - 3, Math.max(0, combo - 1));
        const notes = Math.min(3, Math.max(2, Math.ceil(popped / 3)));
        for (let i = 0; i < notes; i++) {
          const f = semitone(base, PENTATONIC[start + i] ?? 0);
          tone(ac, out, t + i * 0.055, { type: 'sine', from: f, dur: 0.16, gain: 0.22 });
          tone(ac, out, t + i * 0.055, { type: 'triangle', from: f * 2, dur: 0.08, gain: 0.05 });
        }
      }),
    // 悬空塌方：一串下行的叮咚
    drop: (count) =>
      play((ac, out, t) => {
        const n = Math.min(6, Math.max(2, Math.ceil(count / 2)));
        for (let i = 0; i < n; i++) {
          const f = semitone(1046.5, -i * 3);
          tone(ac, out, t + i * 0.06, { type: 'sine', from: f, to: f * 0.92, dur: 0.18, gain: 0.16 });
        }
      }),
    // 炸弹：低频冲击 + 滤波噪声
    bomb: () =>
      play((ac, out, t) => {
        tone(ac, out, t, { type: 'sine', from: 140, to: 38, dur: 0.45, gain: 0.7, attack: 0.004 });
        noiseBurst(ac, out, t, { dur: 0.5, gain: 0.45, filter: 'lowpass', freq: 1800, to: 120 });
      }),
    // 冰冻：高频霜晶闪烁
    ice: () =>
      play((ac, out, t) => {
        for (let i = 0; i < 4; i++) {
          tone(ac, out, t + i * 0.045, { type: 'sine', from: 2093 + i * 260, dur: 0.12, gain: 0.08 });
        }
        noiseBurst(ac, out, t, { dur: 0.3, gain: 0.12, filter: 'highpass', freq: 5200 });
      }),
    // 攻击预警：两声方波警报
    alarm: () =>
      play((ac, out, t) => {
        tone(ac, out, t, { type: 'square', from: 880, dur: 0.12, gain: 0.07 });
        tone(ac, out, t + 0.16, { type: 'square', from: 660, dur: 0.14, gain: 0.07 });
      }),
    // 交换备用泡泡：轻快的双音
    swap: () =>
      play((ac, out, t) => {
        tone(ac, out, t, { type: 'triangle', from: 660, dur: 0.06, gain: 0.1 });
        tone(ac, out, t + 0.05, { type: 'triangle', from: 990, dur: 0.06, gain: 0.1 });
      }),
    dispose() {
      const c = ctx;
      ctx = null;
      master = null;
      noise = null;
      if (c) void c.close().catch(() => undefined);
    },
  };
}
