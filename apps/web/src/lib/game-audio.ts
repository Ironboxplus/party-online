// 全局音景引擎：中文法官语音播报（speechSynthesis）+ 程序化多质感音效（Web Audio 即时合成，零音频文件、零第三方音频库）。
// - 偏好：法官语音 / 游戏音效 / 主音量三项，全平台共用一份，存 localStorage（不可用时退化为内存）；
// - 音效：全平台只建一个 AudioContext，在用户手势（pointerdown / touchend / keydown）里静默创建或恢复；
//   未解锁、浏览器不支持或被系统挂起时一律静默跳过；每个音效有最小间隔，防止高频事件轰炸；
// - 语音：自动挑选普通话语音；重要阶段可打断旧播报；排队台词过期即丢弃；挂起不结束的播报由看门狗清理；
// - 字幕：每次 speakNarrator 都同步推送字幕事件——无语音能力或关闭语音时字幕照常出现；
// - 只在本机播放，不触碰麦克风或 LiveKit 音轨；任何异常都吞在本模块内部（声音是可有可无的反馈，绝不影响对局）。
// 合成手法沿用火拼泡泡龙原有音效模块（振荡器包络 + 滤波噪声），泡泡龙音效现在也经由本引擎的 synth() 播放。
import { useSyncExternalStore } from 'react';
import { browserLocalStorage, type KeyValueStorage } from '../net/credentials';

// ------------------------------------------------------------------ 偏好

export interface AudioPrefs {
  /** 法官语音播报。 */
  readonly voiceEnabled: boolean;
  /** 游戏音效。 */
  readonly sfxEnabled: boolean;
  /** 主音量 0..1（同时作用于音效与语音）。 */
  readonly volume: number;
}

export const DEFAULT_AUDIO_PREFS: AudioPrefs = { voiceEnabled: true, sfxEnabled: true, volume: 0.75 };
export const AUDIO_PREFS_KEY = 'tongyou.audio.prefs';

const clampVolume = (v: number) => Math.min(1, Math.max(0, v));

export function loadAudioPrefs(storage: KeyValueStorage): AudioPrefs {
  let raw: string | null;
  try {
    raw = storage.getItem(AUDIO_PREFS_KEY);
  } catch {
    raw = null;
  }
  if (!raw) return DEFAULT_AUDIO_PREFS;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return DEFAULT_AUDIO_PREFS;
    const o = v as Record<string, unknown>;
    return {
      voiceEnabled: typeof o.voiceEnabled === 'boolean' ? o.voiceEnabled : DEFAULT_AUDIO_PREFS.voiceEnabled,
      sfxEnabled: typeof o.sfxEnabled === 'boolean' ? o.sfxEnabled : DEFAULT_AUDIO_PREFS.sfxEnabled,
      volume: typeof o.volume === 'number' && Number.isFinite(o.volume) ? clampVolume(o.volume) : DEFAULT_AUDIO_PREFS.volume,
    };
  } catch {
    return DEFAULT_AUDIO_PREFS;
  }
}

export function saveAudioPrefs(storage: KeyValueStorage, prefs: AudioPrefs): void {
  try {
    storage.setItem(AUDIO_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 存储写满或被禁用：本次会话内仍生效 */
  }
}

// ------------------------------------------------------------------ 音效目录

export const CUE_IDS = [
  // 通用
  'ui_tap',
  'ui_confirm',
  'chat_pop',
  'countdown_tick',
  'victory_fanfare',
  'defeat_toll',
  // 狼人杀
  'night_fall',
  'wolf_howl',
  'role_wake',
  'dawn_break',
  'potion_bubble',
  'shield_clang',
  'gunshot',
  'vote_lock',
  // 阿瓦隆
  'roundtable_bell',
  'sword_vote',
  'quest_success',
  'quest_fail',
  'assassin_blade',
  // 大屏扫雷
  'mine_reveal',
  'mine_cascade',
  'mine_flag',
  'mine_wrong_flag',
  'mine_explode',
  // 谁是间谍 / 你画我猜
  'guess_hit',
  'spy_alert',
] as const;

export type CueId = (typeof CUE_IDS)[number];

export interface CueOptions {
  /** 强度（例如扫雷泛洪翻开的格数），由各音效自行解释。 */
  readonly strength?: number;
}

// ------------------------------------------------------------------ 合成工具箱

export interface ToneOpts {
  readonly type: OscillatorType;
  readonly from: number;
  readonly to?: number;
  readonly dur: number;
  readonly gain: number;
  readonly attack?: number;
  readonly detune?: number;
  /** 经过低通滤波（赫兹），让锯齿 / 方波更温润。 */
  readonly lowpass?: number;
  /** 送入空间回声的比例（0..1）。 */
  readonly wet?: number;
}

export interface NoiseOpts {
  readonly dur: number;
  readonly gain: number;
  readonly filter: BiquadFilterType;
  readonly freq: number;
  readonly to?: number;
  readonly q?: number;
  readonly attack?: number;
  readonly wet?: number;
}

export interface GlideOpts {
  readonly type: OscillatorType;
  /** [相对起点的秒数, 频率] 折线，依次线性滑动。 */
  readonly points: readonly (readonly [number, number])[];
  readonly dur: number;
  readonly gain: number;
  readonly attack?: number;
  readonly release?: number;
  readonly vibrato?: { readonly rate: number; readonly depth: number; readonly delay?: number };
  readonly bandpass?: number;
  readonly q?: number;
  readonly wet?: number;
}

/** 合成工具箱：所有时间参数都是 AudioContext 时间（秒）。 */
export interface SynthKit {
  tone(at: number, o: ToneOpts): void;
  noise(at: number, o: NoiseOpts): void;
  glide(at: number, o: GlideOpts): void;
  /** 钟：非谐泛音叠加，低泛音长、高泛音短。 */
  bell(at: number, freq: number, dur: number, gain: number, wet?: number): void;
  /** 金属撞击：稀疏非谐泛音 + 撞击噪声。 */
  metal(at: number, freq: number, dur: number, gain: number, wet?: number): void;
  /** 拨弦：三角波主音 + 八度泛音，快起慢落。 */
  pluck(at: number, freq: number, dur: number, gain: number, wet?: number): void;
  /** 铜管：两路微失谐锯齿波经过张开的低通滤波。 */
  brass(at: number, freq: number, dur: number, gain: number, wet?: number): void;
}

export type SynthBuild = (kit: SynthKit, t: number) => void;

interface AudioGraph {
  readonly ctx: AudioContext;
  readonly master: GainNode;
  readonly space: GainNode;
  readonly noise: AudioBuffer;
}

/** 主音量换算到增益：留出余量，交给压缩器收住峰值。 */
const MASTER_SCALE = 0.9;
const NOISE_SECONDS = 2;

function buildGraph(make: () => AudioContext, volume: number): AudioGraph {
  const ctx = make();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 12;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.22;
  comp.connect(ctx.destination);

  const master = ctx.createGain();
  master.gain.value = volume * MASTER_SCALE;
  master.connect(comp);

  // 空间回声：反馈延迟 + 低通阻尼，给钟声、和弦留一点大厅尾音
  const space = ctx.createGain();
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.21;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.34;
  const damp = ctx.createBiquadFilter();
  damp.type = 'lowpass';
  damp.frequency.value = 2400;
  space.connect(delay);
  delay.connect(damp);
  damp.connect(feedback);
  feedback.connect(delay);
  damp.connect(master);

  const len = Math.floor(ctx.sampleRate * NOISE_SECONDS);
  const noise = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

  return { ctx, master, space, noise };
}

const BELL_PARTIALS: readonly (readonly [ratio: number, gain: number, decay: number])[] = [
  [0.5, 0.35, 1],
  [1, 1, 0.8],
  [1.19, 0.45, 0.55],
  [1.5, 0.35, 0.45],
  [2, 0.5, 0.35],
  [2.74, 0.25, 0.22],
  [3, 0.2, 0.18],
  [4.07, 0.12, 0.12],
];

const METAL_PARTIALS: readonly (readonly [ratio: number, gain: number, decay: number])[] = [
  [1, 1, 1],
  [2.32, 0.7, 0.8],
  [4.25, 0.5, 0.6],
  [6.63, 0.35, 0.45],
  [8.9, 0.2, 0.3],
];

function makeKit(g: AudioGraph): SynthKit {
  const { ctx } = g;
  const MIN = 0.0001;

  const disconnectAll = (nodes: readonly (AudioNode | null | undefined)[]) => {
    for (const n of nodes) {
      if (!n) continue;
      try {
        n.disconnect();
      } catch {
        /* 忽略已断开节点 */
      }
    }
  };

  const route = (node: AudioNode, wet = 0): GainNode | null => {
    node.connect(g.master);
    if (wet > 0) {
      const send = ctx.createGain();
      send.gain.value = wet;
      node.connect(send);
      send.connect(g.space);
      return send;
    }
    return null;
  };

  /** 指数包络：静音 → 峰值 → 静音；起音不超过时长的六成。 */
  const envelope = (param: AudioParam, at: number, peak: number, attack: number, end: number) => {
    const a = Math.min(attack, (end - at) * 0.6);
    param.setValueAtTime(MIN, at);
    param.exponentialRampToValueAtTime(Math.max(MIN * 2, peak), at + a);
    param.exponentialRampToValueAtTime(MIN, end);
  };

  const tone: SynthKit['tone'] = (at, o) => {
    const osc = ctx.createOscillator();
    osc.type = o.type;
    osc.frequency.setValueAtTime(o.from, at);
    if (o.to !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), at + o.dur);
    if (o.detune) osc.detune.value = o.detune;
    const amp = ctx.createGain();
    envelope(amp.gain, at, o.gain, o.attack ?? 0.005, at + o.dur);
    let filter: BiquadFilterNode | null = null;
    if (o.lowpass) {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = o.lowpass;
      osc.connect(filter);
      filter.connect(amp);
    } else {
      osc.connect(amp);
    }
    const send = route(amp, o.wet);
    osc.onended = () => disconnectAll([osc, filter, amp, send]);
    osc.start(at);
    osc.stop(at + o.dur + 0.05);
  };

  const noise: SynthKit['noise'] = (at, o) => {
    const src = ctx.createBufferSource();
    src.buffer = g.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.filter;
    f.frequency.setValueAtTime(o.freq, at);
    if (o.to !== undefined) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), at + o.dur);
    if (o.q !== undefined) f.Q.value = o.q;
    const amp = ctx.createGain();
    envelope(amp.gain, at, o.gain, o.attack ?? 0.002, at + o.dur);
    src.connect(f);
    f.connect(amp);
    const send = route(amp, o.wet);
    src.onended = () => disconnectAll([src, f, amp, send]);
    src.start(at, Math.random() * (NOISE_SECONDS - 0.5));
    src.stop(at + o.dur + 0.05);
  };

  const glide: SynthKit['glide'] = (at, o) => {
    const osc = ctx.createOscillator();
    osc.type = o.type;
    const [first, ...rest] = o.points;
    osc.frequency.setValueAtTime(first ? first[1] : 440, at + (first ? first[0] : 0));
    for (const [dt, f] of rest) osc.frequency.linearRampToValueAtTime(f, at + dt);
    const end = at + o.dur;
    let lfo: OscillatorNode | null = null;
    let depth: GainNode | null = null;
    if (o.vibrato) {
      lfo = ctx.createOscillator();
      lfo.frequency.value = o.vibrato.rate;
      depth = ctx.createGain();
      const from = at + (o.vibrato.delay ?? 0);
      depth.gain.setValueAtTime(0, at);
      depth.gain.linearRampToValueAtTime(o.vibrato.depth, Math.min(end, from + 0.2));
      lfo.connect(depth);
      depth.connect(osc.frequency);
      lfo.start(at);
      lfo.stop(end + 0.05);
    }
    const amp = ctx.createGain();
    const attack = Math.min(o.attack ?? 0.05, o.dur * 0.5);
    const release = Math.min(o.release ?? 0.3, o.dur - attack);
    amp.gain.setValueAtTime(MIN, at);
    amp.gain.exponentialRampToValueAtTime(Math.max(MIN * 2, o.gain), at + attack);
    amp.gain.setValueAtTime(Math.max(MIN * 2, o.gain), end - release);
    amp.gain.exponentialRampToValueAtTime(MIN, end);
    let filter: BiquadFilterNode | null = null;
    if (o.bandpass) {
      filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = o.bandpass;
      filter.Q.value = o.q ?? 2;
      osc.connect(filter);
      filter.connect(amp);
    } else {
      osc.connect(amp);
    }
    const send = route(amp, o.wet);
    osc.onended = () => disconnectAll([osc, lfo, depth, filter, amp, send]);
    osc.start(at);
    osc.stop(end + 0.05);
  };

  const partials = (
    table: readonly (readonly [number, number, number])[],
    at: number,
    freq: number,
    dur: number,
    gain: number,
    wet: number,
  ) => {
    for (const [ratio, rel, decay] of table) {
      const f = freq * ratio;
      if (f > 16000) continue;
      tone(at, { type: 'sine', from: f, dur: Math.max(0.05, dur * decay), gain: gain * rel, attack: 0.003, wet });
    }
  };

  return {
    tone,
    noise,
    glide,
    bell(at, freq, dur, gain, wet = 0.3) {
      partials(BELL_PARTIALS, at, freq, dur, gain, wet);
      noise(at, { dur: 0.03, gain: gain * 0.4, filter: 'bandpass', freq: Math.min(9000, freq * 2), q: 1.2 });
    },
    metal(at, freq, dur, gain, wet = 0.2) {
      partials(METAL_PARTIALS, at, freq, dur, gain, wet);
      noise(at, { dur: 0.05, gain: gain * 1.6, filter: 'highpass', freq: 3000 });
    },
    pluck(at, freq, dur, gain, wet = 0.3) {
      tone(at, { type: 'triangle', from: freq, dur, gain, attack: 0.002, wet });
      tone(at, { type: 'sine', from: freq * 2, dur: dur * 0.5, gain: gain * 0.35, attack: 0.002, wet });
    },
    brass(at, freq, dur, gain, wet = 0.2) {
      const end = at + dur;
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.Q.value = 1.2;
      f.frequency.setValueAtTime(600, at);
      f.frequency.exponentialRampToValueAtTime(2800, at + Math.min(0.08, dur * 0.4));
      f.frequency.exponentialRampToValueAtTime(1400, end);
      const amp = ctx.createGain();
      const attack = Math.min(0.045, dur * 0.3);
      amp.gain.setValueAtTime(MIN, at);
      amp.gain.exponentialRampToValueAtTime(Math.max(MIN * 2, gain), at + attack);
      amp.gain.setValueAtTime(Math.max(MIN * 2, gain), at + dur * 0.6);
      amp.gain.exponentialRampToValueAtTime(MIN, end);
      const oscs: OscillatorNode[] = [];
      for (const cents of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        osc.detune.value = cents;
        osc.connect(f);
        oscs.push(osc);
      }
      f.connect(amp);
      const send = route(amp, wet);
      const lastOsc = oscs[oscs.length - 1];
      if (lastOsc) lastOsc.onended = () => disconnectAll([...oscs, f, amp, send]);
      for (const osc of oscs) {
        osc.start(at);
        osc.stop(end + 0.05);
      }
    },
  };
}

// ------------------------------------------------------------------ 音效配方

interface CueSpec {
  /** 同一音效的最小触发间隔（毫秒），防高频事件轰炸。 */
  readonly gapMs: number;
  readonly build: (k: SynthKit, t: number, o: CueOptions) => void;
}

const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
const semi = (root: number, steps: number) => root * Math.pow(2, steps / 12);
/** 确定性的伪随机序列（同一音效每次听感一致又不呆板）。 */
const jitter = (i: number, salt: number) => {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

const CUES: Record<CueId, CueSpec> = {
  // 温润石板轻触
  ui_tap: {
    gapMs: 60,
    build: (k, t) => {
      k.tone(t, { type: 'sine', from: 520, to: 360, dur: 0.07, gain: 0.16 });
      k.noise(t, { dur: 0.03, gain: 0.05, filter: 'bandpass', freq: 2200, q: 1.2 });
    },
  },
  // 清亮金钟确认
  ui_confirm: {
    gapMs: 120,
    build: (k, t) => {
      k.tone(t, { type: 'sine', from: 659.25, dur: 0.35, gain: 0.1 });
      k.tone(t + 0.07, { type: 'sine', from: 987.77, dur: 0.4, gain: 0.08 });
      k.bell(t + 0.07, 1318.5, 0.9, 0.06, 0.25);
    },
  },
  // 公屏新消息轻铃
  chat_pop: {
    gapMs: 600,
    build: (k, t) => {
      k.tone(t, { type: 'sine', from: 1567.98, dur: 0.09, gain: 0.08 });
      k.tone(t + 0.075, { type: 'sine', from: 2093, dur: 0.14, gain: 0.07 });
    },
  },
  // 心跳两拍 + 秒针滴答
  countdown_tick: {
    gapMs: 350,
    build: (k, t) => {
      k.tone(t, { type: 'sine', from: 78, to: 48, dur: 0.16, gain: 0.5, attack: 0.004 });
      k.tone(t + 0.17, { type: 'sine', from: 66, to: 44, dur: 0.14, gain: 0.32, attack: 0.004 });
      k.noise(t, { dur: 0.02, gain: 0.12, filter: 'highpass', freq: 5200 });
      k.tone(t, { type: 'square', from: 2600, dur: 0.014, gain: 0.025 });
    },
  },
  // 层次感温暖管弦和弦胜利号角
  victory_fanfare: {
    gapMs: 1500,
    build: (k, t) => {
      const arp = [261.63, 329.63, 392, 523.25];
      arp.forEach((f, i) => k.brass(t + i * 0.13, f, 0.3, 0.07));
      const hit = t + 0.56;
      for (const f of [261.63, 329.63, 392, 523.25, 659.25]) k.brass(hit, f, 1.7, 0.05, 0.3);
      k.tone(hit, { type: 'sine', from: 98, to: 82, dur: 0.6, gain: 0.32, attack: 0.004 });
      k.bell(hit + 0.05, 2093, 1.3, 0.04, 0.35);
    },
  },
  // 低沉幽远铜钟
  defeat_toll: {
    gapMs: 1500,
    build: (k, t) => {
      k.bell(t, 110, 3.4, 0.3, 0.45);
      k.tone(t, { type: 'sine', from: 55, dur: 2.8, gain: 0.16, attack: 0.02 });
      k.bell(t + 1.3, 103.83, 2.8, 0.18, 0.45);
    },
  },
  // 夜风低频过滤白噪 + 沉闷月蚀钟声
  night_fall: {
    gapMs: 1500,
    build: (k, t) => {
      k.noise(t, { dur: 2.6, gain: 0.22, filter: 'lowpass', freq: 560, to: 150, attack: 0.7 });
      k.noise(t + 0.2, { dur: 2.2, gain: 0.07, filter: 'bandpass', freq: 760, to: 360, q: 8, attack: 0.6 });
      k.tone(t, { type: 'triangle', from: 49, dur: 2.6, gain: 0.12, attack: 0.5 });
      k.bell(t + 0.35, 98, 3, 0.26, 0.45);
    },
  },
  // 低沉合成狼啸泛音
  wolf_howl: {
    gapMs: 1800,
    build: (k, t) => {
      const points = [
        [0, 250],
        [0.35, 455],
        [1, 505],
        [1.75, 370],
      ] as const;
      const vibrato = { rate: 5.4, depth: 9, delay: 0.4 };
      k.glide(t, { type: 'sawtooth', points, dur: 1.9, gain: 0.22, attack: 0.3, release: 0.6, vibrato, bandpass: 860, q: 3, wet: 0.45 });
      k.glide(t, { type: 'triangle', points: points.map(([dt, f]) => [dt, f / 2] as const), dur: 1.9, gain: 0.08, attack: 0.35, release: 0.6, vibrato, wet: 0.3 });
      k.noise(t + 0.05, { dur: 1.6, gain: 0.03, filter: 'bandpass', freq: 1600, q: 5, attack: 0.4 });
    },
  },
  // 神秘星盘竖琴滑音
  role_wake: {
    gapMs: 900,
    build: (k, t) => {
      const notes = [293.66, 349.23, 440, 523.25, 587.33, 698.46, 880, 1046.5];
      notes.forEach((f, i) => k.pluck(t + i * 0.05, f, 0.9, 0.075 - i * 0.005, 0.38));
    },
  },
  // 温暖明亮晨钟破晓和弦
  dawn_break: {
    gapMs: 1500,
    build: (k, t) => {
      for (const f of [261.63, 329.63, 392, 493.88, 587.33]) k.tone(t, { type: 'triangle', from: f, dur: 2.2, gain: 0.05, attack: 0.6, lowpass: 2200, wet: 0.3 });
      k.noise(t, { dur: 1.4, gain: 0.035, filter: 'highpass', freq: 6000, attack: 0.8 });
      k.bell(t + 0.5, 784, 2.2, 0.11, 0.35);
      k.bell(t + 0.9, 1046.5, 1.8, 0.07, 0.35);
    },
  },
  // 女巫魔药冒泡晶体音
  potion_bubble: {
    gapMs: 500,
    build: (k, t) => {
      for (let i = 0; i < 7; i++) {
        const at = t + i * 0.06 + jitter(i, 1) * 0.03;
        const from = 260 + jitter(i, 2) * 220;
        k.tone(at, { type: 'sine', from, to: from * 3, dur: 0.07, gain: 0.11 });
      }
      k.bell(t + 0.45, 2637, 0.8, 0.045, 0.3);
    },
  },
  // 守卫金属盾鸣
  shield_clang: {
    gapMs: 300,
    build: (k, t) => {
      k.metal(t, 520, 0.9, 0.12, 0.3);
      k.tone(t, { type: 'sine', from: 180, to: 90, dur: 0.12, gain: 0.3 });
    },
  },
  // 猎人短促震撼低频爆破 + 回响
  gunshot: {
    gapMs: 600,
    build: (k, t) => {
      k.noise(t, { dur: 0.32, gain: 0.9, filter: 'lowpass', freq: 5000, to: 300, attack: 0.001 });
      k.tone(t, { type: 'sine', from: 140, to: 32, dur: 0.45, gain: 0.8, attack: 0.002 });
      k.noise(t + 0.22, { dur: 0.35, gain: 0.22, filter: 'lowpass', freq: 1800, to: 200 });
      k.noise(t + 0.48, { dur: 0.4, gain: 0.09, filter: 'lowpass', freq: 1200, to: 150 });
    },
  },
  // 木槌 / 印章盖落
  vote_lock: {
    gapMs: 250,
    build: (k, t) => {
      k.tone(t, { type: 'sine', from: 190, to: 70, dur: 0.12, gain: 0.5, attack: 0.002 });
      k.noise(t, { dur: 0.06, gain: 0.2, filter: 'bandpass', freq: 900, q: 1.5 });
      k.tone(t + 0.005, { type: 'triangle', from: 420, to: 300, dur: 0.06, gain: 0.08 });
    },
  },
  // 圆桌庄严圣杯钟声
  roundtable_bell: {
    gapMs: 1200,
    build: (k, t) => {
      k.tone(t, { type: 'triangle', from: 196, dur: 1.8, gain: 0.05, attack: 0.2, wet: 0.3 });
      k.bell(t, 392, 2.6, 0.18, 0.45);
      k.bell(t + 0.55, 523.25, 2.4, 0.13, 0.45);
    },
  },
  // 双剑交鸣表决
  sword_vote: {
    gapMs: 500,
    build: (k, t) => {
      for (const [dt, f] of [
        [0, 1750],
        [0.14, 1960],
      ] as const) {
        k.metal(t + dt, f, 0.55, 0.08, 0.25);
        k.noise(t + dt, { dur: 0.12, gain: 0.16, filter: 'highpass', freq: 3600 });
      }
    },
  },
  // 明亮圣歌升调和弦
  quest_success: {
    gapMs: 1200,
    build: (k, t) => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
        k.tone(t + i * 0.09, { type: 'sine', from: f, dur: 1.4, gain: 0.07, attack: 0.08, wet: 0.35 });
        k.tone(t + i * 0.09, { type: 'sine', from: f, dur: 1.4, gain: 0.04, attack: 0.1, detune: 8, wet: 0.35 });
      });
      k.bell(t + 0.36, 2093, 1.2, 0.05, 0.35);
    },
  },
  // 暗红玻璃碎裂 + 不协和低音
  quest_fail: {
    gapMs: 1200,
    build: (k, t) => {
      k.noise(t, { dur: 0.45, gain: 0.28, filter: 'highpass', freq: 2800, to: 6000 });
      for (let i = 0; i < 9; i++) {
        const at = t + i * 0.016 + jitter(i, 3) * 0.02;
        k.tone(at, { type: 'sine', from: 2500 + jitter(i, 4) * 4000, dur: 0.18 + jitter(i, 5) * 0.17, gain: 0.05 });
      }
      k.tone(t, { type: 'sine', from: 80, to: 45, dur: 0.5, gain: 0.38 });
      k.tone(t + 0.05, { type: 'sawtooth', from: 110, dur: 1.4, gain: 0.08, attack: 0.03, lowpass: 700 });
      k.tone(t + 0.05, { type: 'sawtooth', from: 116.54, dur: 1.4, gain: 0.08, attack: 0.03, lowpass: 700 });
    },
  },
  // 刺客利刃破空斩击
  assassin_blade: {
    gapMs: 800,
    build: (k, t) => {
      k.noise(t, { dur: 0.28, gain: 0.28, filter: 'bandpass', freq: 500, to: 5200, q: 2.5, attack: 0.18 });
      const hit = t + 0.27;
      k.noise(hit, { dur: 0.09, gain: 0.32, filter: 'highpass', freq: 4500 });
      k.metal(hit, 2400, 0.7, 0.07, 0.3);
      k.tone(hit, { type: 'sine', from: 160, to: 50, dur: 0.3, gain: 0.38 });
    },
  },
  // 干脆石板翻开
  mine_reveal: {
    gapMs: 40,
    build: (k, t) => {
      k.noise(t, { dur: 0.035, gain: 0.16, filter: 'bandpass', freq: 1400, q: 1.4 });
      k.tone(t, { type: 'triangle', from: 640, to: 420, dur: 0.05, gain: 0.07 });
    },
  },
  // 零格大片泛洪：清脆阶梯琶音，格数越多台阶越长
  mine_cascade: {
    gapMs: 150,
    build: (k, t, o) => {
      const count = Math.max(5, o.strength ?? 5);
      const n = Math.min(10, Math.max(5, Math.round(3 + Math.log2(count))));
      for (let i = 0; i < n; i++) {
        const at = t + i * 0.035;
        k.pluck(at, semi(783.99, PENTA[i] ?? 24), 0.28, 0.06, 0.2);
        k.noise(at, { dur: 0.02, gain: 0.05, filter: 'bandpass', freq: 1800 + i * 160, q: 1.5 });
      }
    },
  },
  // 金属旗杆精准落锁
  mine_flag: {
    gapMs: 60,
    build: (k, t) => {
      k.tone(t, { type: 'square', from: 1400, to: 900, dur: 0.02, gain: 0.04 });
      k.tone(t + 0.012, { type: 'sine', from: 260, to: 140, dur: 0.07, gain: 0.24 });
      k.metal(t + 0.015, 1250, 0.32, 0.06, 0.15);
    },
  },
  // 沉闷警报双音
  mine_wrong_flag: {
    gapMs: 250,
    build: (k, t) => {
      k.tone(t, { type: 'square', from: 233.08, dur: 0.13, gain: 0.07, lowpass: 1400 });
      k.tone(t + 0.16, { type: 'square', from: 196, dur: 0.18, gain: 0.07, lowpass: 1400 });
    },
  },
  // 震撼低频爆炸 + 短暂高频眩晕耳鸣
  mine_explode: {
    gapMs: 400,
    build: (k, t) => {
      k.tone(t, { type: 'sine', from: 110, to: 28, dur: 0.9, gain: 0.95, attack: 0.003 });
      k.noise(t, { dur: 1.1, gain: 0.75, filter: 'lowpass', freq: 3200, to: 90, attack: 0.002 });
      k.noise(t + 0.02, { dur: 0.25, gain: 0.28, filter: 'highpass', freq: 2000 });
      k.tone(t + 0.15, { type: 'sine', from: 4186, dur: 2.6, gain: 0.022, attack: 0.25 });
    },
  },
  // 欢快上扬叮咚
  guess_hit: {
    gapMs: 200,
    build: (k, t) => {
      k.tone(t, { type: 'sine', from: 1046.5, dur: 0.22, gain: 0.12 });
      k.tone(t + 0.1, { type: 'sine', from: 1567.98, dur: 0.38, gain: 0.12 });
      k.bell(t + 0.1, 3136, 0.5, 0.025, 0.2);
    },
  },
  // 悬疑低音鼓点
  spy_alert: {
    gapMs: 1200,
    build: (k, t) => {
      for (const dt of [0, 0.16, 0.55, 0.71]) {
        k.tone(t + dt, { type: 'sine', from: 95, to: 48, dur: 0.22, gain: 0.5, attack: 0.003 });
        k.noise(t + dt, { dur: 0.08, gain: 0.1, filter: 'lowpass', freq: 500 });
      }
      k.tone(t, { type: 'sawtooth', from: 73.42, dur: 1.3, gain: 0.045, attack: 0.3, lowpass: 420 });
      k.tone(t, { type: 'sawtooth', from: 77.78, dur: 1.3, gain: 0.045, attack: 0.3, lowpass: 420 });
    },
  },
};

export function hasCue(id: string): id is CueId {
  return Object.prototype.hasOwnProperty.call(CUES, id);
}

// ------------------------------------------------------------------ 法官语音

export interface VoiceLike {
  readonly name: string;
  readonly lang: string;
  readonly default?: boolean;
}

/** 语音合成驱动：浏览器实现包装 window.speechSynthesis，单测注入假驱动。 */
export interface SpeechDriver {
  voices(): readonly VoiceLike[];
  onVoicesChanged(fn: () => void): void;
  /** 朗读一句；结束、出错或被取消时必须调用 onDone（可能不调用，由引擎看门狗兜底）。 */
  speak(text: string, o: { readonly voice: VoiceLike | null; readonly volume: number; readonly onDone: () => void }): void;
  cancel(): void;
  /** 在用户手势里静音预热（iOS Safari 需要首次 speak 发生在手势内）。 */
  prime(): void;
}

const NATURAL_VOICE = /natural|neural|online|enhanced|premium|高音质|自然/i;
const KNOWN_MANDARIN = /xiaoxiao|xiaoyi|xiaochen|xiaohan|xiaomo|xiaoxuan|yunxi|yunjian|yunyang|yunxia|huihui|kangkang|yaoyao|tingting|ting-ting|lili|yu-?shu|meijia|普通话|國語|国语|mandarin/i;

/** 挑选最适合法官播报的普通话语音；没有中文语音时返回 null（交给浏览器按 zh-CN 自行匹配）。 */
export function pickNarratorVoice(voices: readonly VoiceLike[]): VoiceLike | null {
  let best: VoiceLike | null = null;
  let bestScore = 0;
  for (const v of voices) {
    const lang = v.lang.toLowerCase().replace(/_/g, '-');
    const named = /chinese|中文|普通话|mandarin/i.test(v.name);
    if (!lang.startsWith('zh') && !lang.startsWith('cmn') && !named) continue;
    let score = 10;
    if (lang === 'zh-cn' || lang === 'zh-hans-cn' || lang === 'cmn-hans-cn' || lang === 'zh-hans' || lang === 'cmn-cn') score += 50;
    else if (lang.includes('hk') || lang.startsWith('yue')) score += 2;
    else if (lang.includes('tw') || lang.includes('hant')) score += 20;
    else score += 30;
    if (NATURAL_VOICE.test(v.name)) score += 25;
    if (KNOWN_MANDARIN.test(v.name)) score += 15;
    if (v.default) score += 2;
    if (score > bestScore) {
      best = v;
      bestScore = score;
    }
  }
  return best;
}

export type NarrationTone = 'neutral' | 'night' | 'dawn' | 'danger' | 'victory';

export interface NarrationLine {
  readonly id: number;
  readonly text: string;
  readonly tone: NarrationTone;
  readonly at: number;
}

export interface SpeakOptions {
  /** 打断正在播的旧台词并清空队列（天黑 / 天亮 / 投票 / 结算等重要阶段）。 */
  readonly interrupt?: boolean;
  readonly tone?: NarrationTone;
}

/** 同一句台词在这段时间内重复出现视为重复事件（例如快照重放），直接忽略。 */
const NARRATION_DEDUPE_MS = 1500;
/** 排队超过这段时间还没轮到的台词已经过时，丢弃。 */
const NARRATION_STALE_MS = 7000;
/** 最多排队的台词数，超出丢弃最早的。 */
const NARRATION_QUEUE_MAX = 3;

/** 估计一句中文朗读时长，用作看门狗：超时仍未结束的播报视为挂起。 */
const narrationBudgetMs = (text: string) => Math.min(15000, 2000 + text.length * 320);

// ------------------------------------------------------------------ 引擎

export interface GameAudio {
  getPrefs(): AudioPrefs;
  setPrefs(patch: Partial<AudioPrefs>): void;
  subscribePrefs(fn: () => void): () => void;
  /** 在用户手势里调用：创建 / 恢复音频上下文，预热语音。 */
  unlock(): void;
  /** 播放目录里的音效；未播放（关闭、未解锁、不支持、节流）返回 false。 */
  playCue(id: CueId, options?: CueOptions): boolean;
  /** 播放自定义合成（各游戏的专属音效），同样受音效开关与主音量控制。 */
  synth(build: SynthBuild): boolean;
  /** 法官播报：总是推送字幕；语音开启且可用时朗读。重复台词返回 null。 */
  speakNarrator(text: string, options?: SpeakOptions): NarrationLine | null;
  stopNarration(): void;
  subscribeNarration(fn: (line: NarrationLine) => void): () => void;
  speechAvailable(): boolean;
  audioAvailable(): boolean;
}

export interface GameAudioDeps {
  readonly storage?: KeyValueStorage;
  /** 创建 AudioContext；null 表示环境不支持。 */
  readonly audioFactory?: (() => AudioContext) | null;
  /** 语音驱动；null 表示环境不支持。 */
  readonly speech?: SpeechDriver | null;
  readonly now?: () => number;
}

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;

function browserAudioFactory(): (() => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  return Ctor ? () => new Ctor({ latencyHint: 'interactive' }) : null;
}

function browserSpeechDriver(): SpeechDriver | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { speechSynthesis?: SpeechSynthesis; SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance };
  const synth = w.speechSynthesis;
  const Utterance = w.SpeechSynthesisUtterance;
  if (!synth || typeof Utterance !== 'function') return null;
  // 持有活跃 Utterance 强引用防 Chrome/Safari 提前回收导致 onend 丢失，且规避 cancel() 后同步 speak() 吞句
  let activeUtterance: SpeechSynthesisUtterance | null = null;
  let deferredSpeak: ReturnType<typeof setTimeout> | null = null;
  let justCanceledAt = 0;
  const clearDeferred = () => {
    if (deferredSpeak !== null) {
      clearTimeout(deferredSpeak);
      deferredSpeak = null;
    }
  };
  return {
    voices: () => synth.getVoices(),
    onVoicesChanged: (fn) => synth.addEventListener('voiceschanged', fn),
    speak(text, o) {
      clearDeferred();
      const u = new Utterance(text);
      u.lang = o.voice?.lang ?? 'zh-CN';
      // 浏览器给出的语音对象原样传回
      if (o.voice) u.voice = o.voice as SpeechSynthesisVoice;
      u.volume = o.volume;
      u.rate = 1;
      u.pitch = 0.95;
      const finish = () => {
        if (activeUtterance === u) activeUtterance = null;
        o.onDone();
      };
      u.onend = finish;
      u.onerror = finish;
      activeUtterance = u;
      const fire = () => {
        if (activeUtterance !== u) return;
        if (synth.paused) synth.resume();
        synth.speak(u);
      };
      const sinceCancel = Date.now() - justCanceledAt;
      if (sinceCancel < 35) {
        deferredSpeak = setTimeout(() => {
          deferredSpeak = null;
          fire();
        }, 35 - sinceCancel);
      } else {
        fire();
      }
    },
    cancel() {
      clearDeferred();
      activeUtterance = null;
      if (synth.speaking || synth.pending) {
        justCanceledAt = Date.now();
        synth.cancel();
      }
    },
    prime() {
      if (synth.speaking || synth.pending) return;
      const u = new Utterance(' ');
      u.volume = 0;
      synth.speak(u);
    },
  };
}

export function createGameAudio(deps: GameAudioDeps = {}): GameAudio {
  const storage = deps.storage ?? browserLocalStorage();
  const audioFactory = deps.audioFactory === undefined ? browserAudioFactory() : deps.audioFactory;
  const speech = deps.speech === undefined ? browserSpeechDriver() : deps.speech;
  const now = deps.now ?? (() => Date.now());

  let prefs = loadAudioPrefs(storage);
  const prefListeners = new Set<() => void>();
  const narrationListeners = new Set<(line: NarrationLine) => void>();

  let graph: AudioGraph | null = null;
  let kit: SynthKit | null = null;
  let audioBroken = false;
  const lastPlayed = new Map<CueId, number>();

  // 语音状态
  let voice: VoiceLike | null = null;
  let voicesLoaded = false;
  let primed = false;
  let lineSeq = 0;
  let lastLine: { text: string; at: number } | null = null;
  let queue: { text: string; queuedAt: number }[] = [];
  let speakToken = 0;
  let speaking = false;
  let watchdog: ReturnType<typeof setTimeout> | null = null;

  const refreshVoice = () => {
    if (!speech) return;
    try {
      const list = speech.voices();
      if (list.length > 0) voicesLoaded = true;
      voice = pickNarratorVoice(list);
    } catch {
      voice = null;
    }
  };
  if (speech) {
    refreshVoice();
    try {
      speech.onVoicesChanged(refreshVoice);
    } catch {
      /* 不支持语音列表变化事件：用首次读取的结果 */
    }
  }

  const clearWatchdog = () => {
    if (watchdog !== null) clearTimeout(watchdog);
    watchdog = null;
  };

  const cancelSpeech = () => {
    speakToken += 1;
    speaking = false;
    clearWatchdog();
    if (!speech) return;
    try {
      speech.cancel();
    } catch {
      /* 忽略 */
    }
  };

  const pump = () => {
    if (speaking || !speech || !prefs.voiceEnabled) return;
    let next = queue.shift();
    while (next && now() - next.queuedAt > NARRATION_STALE_MS) next = queue.shift();
    if (!next) return;
    if (!voicesLoaded) refreshVoice();
    const token = ++speakToken;
    const done = () => {
      if (token !== speakToken) return;
      speaking = false;
      clearWatchdog();
      pump();
    };
    speaking = true;
    watchdog = setTimeout(() => {
      if (token !== speakToken) return;
      // 播报挂起（部分浏览器长句或后台标签页不触发结束事件）：取消并继续下一句
      cancelSpeech();
      pump();
    }, narrationBudgetMs(next.text));
    try {
      speech.speak(next.text, { voice, volume: prefs.volume, onDone: done });
    } catch {
      speakToken += 1;
      speaking = false;
      clearWatchdog();
    }
  };

  const applyVolume = () => {
    if (!graph) return;
    try {
      graph.master.gain.setTargetAtTime(prefs.volume * MASTER_SCALE, graph.ctx.currentTime, 0.03);
    } catch {
      /* 忽略 */
    }
  };

  const unlock = () => {
    if (prefs.sfxEnabled && audioFactory && !audioBroken) {
      try {
        if (!graph) {
          graph = buildGraph(audioFactory, prefs.volume);
          kit = makeKit(graph);
        }
        if (graph.ctx.state !== 'running' && graph.ctx.state !== 'closed') void graph.ctx.resume().catch(() => undefined);
      } catch {
        // 创建失败（环境限制等）：不在每次手势里反复重试
        audioBroken = true;
        graph = null;
        kit = null;
      }
    }
    if (prefs.voiceEnabled && speech && !primed) {
      primed = true;
      try {
        speech.prime();
      } catch {
        /* 忽略 */
      }
    }
  };

  const run = (build: (k: SynthKit, t: number) => void): boolean => {
    if (!prefs.sfxEnabled || !graph || !kit || graph.ctx.state !== 'running') return false;
    try {
      build(kit, graph.ctx.currentTime + 0.01);
      return true;
    } catch {
      return false;
    }
  };

  const engine: GameAudio = {
    getPrefs: () => prefs,
    setPrefs(patch) {
      const next: AudioPrefs = {
        voiceEnabled: patch.voiceEnabled ?? prefs.voiceEnabled,
        sfxEnabled: patch.sfxEnabled ?? prefs.sfxEnabled,
        volume: patch.volume === undefined || !Number.isFinite(patch.volume) ? prefs.volume : clampVolume(patch.volume),
      };
      if (next.voiceEnabled === prefs.voiceEnabled && next.sfxEnabled === prefs.sfxEnabled && next.volume === prefs.volume) return;
      const turnedOn = (next.sfxEnabled && !prefs.sfxEnabled) || (next.voiceEnabled && !prefs.voiceEnabled);
      prefs = next;
      saveAudioPrefs(storage, prefs);
      applyVolume();
      if (!prefs.voiceEnabled) {
        queue = [];
        cancelSpeech();
      }
      // 设置改动来自用户点击，正好借这次手势完成解锁
      if (turnedOn) unlock();
      for (const fn of [...prefListeners]) fn();
    },
    subscribePrefs(fn) {
      prefListeners.add(fn);
      return () => prefListeners.delete(fn);
    },
    unlock,
    playCue(id, options) {
      const spec = CUES[id];
      if (!spec) return false;
      const t = now();
      const last = lastPlayed.get(id);
      if (last !== undefined && t - last < spec.gapMs) return false;
      const played = run((k, at) => spec.build(k, at, options ?? {}));
      if (played) lastPlayed.set(id, t);
      return played;
    },
    synth: (build) => run(build),
    speakNarrator(text, options = {}) {
      const line = text.trim();
      if (!line) return null;
      const t = now();
      if (lastLine && lastLine.text === line && t - lastLine.at < NARRATION_DEDUPE_MS) return null;
      lastLine = { text: line, at: t };
      const entry: NarrationLine = { id: ++lineSeq, text: line, tone: options.tone ?? 'neutral', at: t };
      for (const fn of [...narrationListeners]) {
        try {
          fn(entry);
        } catch {
          /* 字幕订阅方异常不影响播报 */
        }
      }
      if (!speech || !prefs.voiceEnabled) return entry;
      if (options.interrupt) {
        queue = [];
        cancelSpeech();
      }
      queue.push({ text: line, queuedAt: t });
      if (queue.length > NARRATION_QUEUE_MAX) queue.splice(0, queue.length - NARRATION_QUEUE_MAX);
      pump();
      return entry;
    },
    stopNarration() {
      queue = [];
      cancelSpeech();
    },
    subscribeNarration(fn) {
      narrationListeners.add(fn);
      return () => narrationListeners.delete(fn);
    },
    speechAvailable: () => speech !== null,
    audioAvailable: () => audioFactory !== null && !audioBroken,
  };
  return engine;
}

// ------------------------------------------------------------------ 全局单例与手势解锁

let shared: GameAudio | null = null;

/** 全平台唯一的音景引擎；首次取用时挂上手势监听，在用户第一次点按 / 按键时静默解锁。 */
export function getGameAudio(): GameAudio {
  if (!shared) {
    const engine = createGameAudio();
    shared = engine;
    if (typeof window !== 'undefined') {
      const onGesture = () => engine.unlock();
      // iOS Safari 语音解锁需落在 touchend/click，触摸 pointerdown 留给随后的 touchend 避免过早消耗 primed
      const onPointerDown = (e: PointerEvent) => {
        if (e.pointerType !== 'touch') engine.unlock();
      };
      const opts: AddEventListenerOptions = { capture: true, passive: true };
      window.addEventListener('pointerdown', onPointerDown, opts);
      window.addEventListener('touchend', onGesture, opts);
      window.addEventListener('click', onGesture, opts);
      window.addEventListener('keydown', onGesture, opts);
    }
  }
  return shared;
}

/** 订阅声音偏好（顶栏声音设置、泡泡龙快捷静音键共用）。 */
export function useAudioPrefs(): AudioPrefs {
  const audio = getGameAudio();
  return useSyncExternalStore(audio.subscribePrefs, audio.getPrefs, audio.getPrefs);
}
