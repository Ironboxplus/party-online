// 火拼泡泡龙程序化音效：纯 Web Audio 即时合成，无音频文件。
// 合成经由全局音景引擎（lib/game-audio）完成：与全平台共用同一个 AudioContext、同一份「游戏音效」开关与主音量，
// 首次用户手势时由引擎静默解锁；未解锁、浏览器不支持、被挂起或关闭音效时所有音效静默跳过，合成异常吞在引擎内部。
import { getGameAudio, type GameAudio } from '../../lib/game-audio';

/** 大调五声音阶（相对根音的半音数），连击越高音越高。 */
const PENTATONIC = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];

const semitone = (root: number, steps: number) => root * Math.pow(2, steps / 12);

export interface BubbleSfx {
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
}

export function createBubbleSfx(audio: GameAudio = getGameAudio()): BubbleSfx {
  return {
    unlock: () => audio.unlock(),
    // 发射：短促上扬的「啵」
    fire: () =>
      void audio.synth((k, t) => {
        k.tone(t, { type: 'sine', from: 380, to: 920, dur: 0.09, gain: 0.32 });
        k.tone(t, { type: 'triangle', from: 760, to: 1500, dur: 0.05, gain: 0.08 });
      }),
    // 墙壁反弹：清脆的木质「嗒」
    bounce: () =>
      void audio.synth((k, t) => {
        k.tone(t, { type: 'triangle', from: 1300, to: 900, dur: 0.05, gain: 0.12 });
      }),
    // 同色消除：按连击沿五声音阶升调的三连音
    match: (combo, popped) =>
      void audio.synth((k, t) => {
        const base = 523.25;
        const start = Math.min(PENTATONIC.length - 3, Math.max(0, combo - 1));
        const notes = Math.min(3, Math.max(2, Math.ceil(popped / 3)));
        for (let i = 0; i < notes; i++) {
          const f = semitone(base, PENTATONIC[start + i] ?? 0);
          k.tone(t + i * 0.055, { type: 'sine', from: f, dur: 0.16, gain: 0.22 });
          k.tone(t + i * 0.055, { type: 'triangle', from: f * 2, dur: 0.08, gain: 0.05 });
        }
      }),
    // 悬空塌方：一串下行的叮咚
    drop: (count) =>
      void audio.synth((k, t) => {
        const n = Math.min(6, Math.max(2, Math.ceil(count / 2)));
        for (let i = 0; i < n; i++) {
          const f = semitone(1046.5, -i * 3);
          k.tone(t + i * 0.06, { type: 'sine', from: f, to: f * 0.92, dur: 0.18, gain: 0.16 });
        }
      }),
    // 炸弹：低频冲击 + 滤波噪声
    bomb: () =>
      void audio.synth((k, t) => {
        k.tone(t, { type: 'sine', from: 140, to: 38, dur: 0.45, gain: 0.7, attack: 0.004 });
        k.noise(t, { dur: 0.5, gain: 0.45, filter: 'lowpass', freq: 1800, to: 120 });
      }),
    // 冰冻：高频霜晶闪烁
    ice: () =>
      void audio.synth((k, t) => {
        for (let i = 0; i < 4; i++) {
          k.tone(t + i * 0.045, { type: 'sine', from: 2093 + i * 260, dur: 0.12, gain: 0.08 });
        }
        k.noise(t, { dur: 0.3, gain: 0.12, filter: 'highpass', freq: 5200 });
      }),
    // 攻击预警：两声方波警报
    alarm: () =>
      void audio.synth((k, t) => {
        k.tone(t, { type: 'square', from: 880, dur: 0.12, gain: 0.07 });
        k.tone(t + 0.16, { type: 'square', from: 660, dur: 0.14, gain: 0.07 });
      }),
    // 交换备用泡泡：轻快的双音
    swap: () =>
      void audio.synth((k, t) => {
        k.tone(t, { type: 'triangle', from: 660, dur: 0.06, gain: 0.1 });
        k.tone(t + 0.05, { type: 'triangle', from: 990, dur: 0.06, gain: 0.1 });
      }),
  };
}
