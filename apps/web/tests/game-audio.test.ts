// 全局音景引擎：偏好读写、静音切换、法官播报（字幕 / 打断 / 排队 / 看门狗 / 去重）、音效路由与节流、无能力环境静默降级。
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_PREFS_KEY,
  CUE_IDS,
  DEFAULT_AUDIO_PREFS,
  createGameAudio,
  hasCue,
  loadAudioPrefs,
  pickEdgeNaturalVoice,
  pickNarratorVoice,
  saveAudioPrefs,
  type NarrationLine,
  type SpeechDriver,
  type VoiceLike,
} from '../src/lib/game-audio';
import { createEdgeTtsRuntime } from '../src/lib/edge-tts-runtime';
import type { KeyValueStorage } from '../src/net/credentials';

function memoryStorage(init: Record<string, string> = {}): KeyValueStorage & { readonly data: Map<string, string> } {
  const data = new Map(Object.entries(init));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

/** 万能假节点：任意属性都是它自己、任意调用都返回它自己、任意赋值都接受——足够跑通全部合成代码。 */
function universalNode(): unknown {
  const proxy: unknown = new Proxy(function node() {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : proxy),
    set: () => true,
    apply: () => proxy,
  });
  return proxy;
}

function fakeAudio(state: AudioContextState = 'running') {
  const calls = { created: 0, resumed: 0 };
  const factory = (): AudioContext => {
    calls.created += 1;
    const node = universalNode();
    return new Proxy(
      {},
      {
        get(_t, prop) {
          switch (prop) {
            case 'state':
              return state;
            case 'currentTime':
              return 0;
            case 'sampleRate':
              return 8000;
            case 'destination':
              return node;
            case 'resume':
              return () => {
                calls.resumed += 1;
                return Promise.resolve();
              };
            case 'createBuffer':
              return (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
            default:
              return () => node;
          }
        },
      },
    ) as AudioContext;
  };
  return { factory, calls };
}

interface Spoken {
  readonly text: string;
  readonly voice: VoiceLike | null;
  readonly volume: number;
  readonly onDone: () => void;
}

function fakeSpeech(voices: VoiceLike[] = []) {
  const spoken: Spoken[] = [];
  const counts = { cancel: 0, prime: 0 };
  let throwOnSpeak = false;
  const driver: SpeechDriver = {
    voices: () => voices,
    onVoicesChanged: () => undefined,
    speak(text, o) {
      if (throwOnSpeak) throw new Error('语音合成失败');
      spoken.push({ text, ...o });
    },
    cancel: () => void (counts.cancel += 1),
    prime: () => void (counts.prime += 1),
  };
  return {
    driver,
    spoken,
    counts,
    failNext: () => {
      throwOnSpeak = true;
    },
  };
}

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('声音偏好', () => {
  it('默认开启法官语音与游戏音效，端侧本地扩展默认关闭，主音量 0.75', () => {
    expect(DEFAULT_AUDIO_PREFS).toEqual({ voiceEnabled: true, sfxEnabled: true, volume: 0.75, edgeTtsEnabled: false });
    expect(loadAudioPrefs(memoryStorage())).toEqual(DEFAULT_AUDIO_PREFS);
  });

  it('读写往返；损坏或缺字段时回落默认值；音量钳在 0..1', () => {
    const storage = memoryStorage();
    saveAudioPrefs(storage, { voiceEnabled: false, sfxEnabled: true, volume: 0.3, edgeTtsEnabled: true });
    expect(loadAudioPrefs(storage)).toEqual({ voiceEnabled: false, sfxEnabled: true, volume: 0.3, edgeTtsEnabled: true });

    expect(loadAudioPrefs(memoryStorage({ [AUDIO_PREFS_KEY]: '{坏掉的' }))).toEqual(DEFAULT_AUDIO_PREFS);
    expect(loadAudioPrefs(memoryStorage({ [AUDIO_PREFS_KEY]: JSON.stringify({ sfxEnabled: false }) }))).toEqual({ ...DEFAULT_AUDIO_PREFS, sfxEnabled: false });
    expect(loadAudioPrefs(memoryStorage({ [AUDIO_PREFS_KEY]: JSON.stringify({ volume: 7 }) })).volume).toBe(1);
    expect(loadAudioPrefs(memoryStorage({ [AUDIO_PREFS_KEY]: JSON.stringify({ volume: -1 }) })).volume).toBe(0);
  });

  it('存储写入抛错时静默忽略', () => {
    const storage: KeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('存储已满');
      },
      removeItem: () => undefined,
    };
    expect(() => saveAudioPrefs(storage, DEFAULT_AUDIO_PREFS)).not.toThrow();
    const audio = createGameAudio({ storage, audioFactory: null, speech: null });
    expect(() => audio.setPrefs({ volume: 0.2 })).not.toThrow();
    expect(audio.getPrefs().volume).toBe(0.2);
  });

  it('切换静音会持久化并通知订阅者；相同取值不重复通知', () => {
    const storage = memoryStorage();
    const audio = createGameAudio({ storage, audioFactory: null, speech: null });
    const seen: boolean[] = [];
    const off = audio.subscribePrefs(() => seen.push(audio.getPrefs().sfxEnabled));
    audio.setPrefs({ sfxEnabled: false });
    audio.setPrefs({ sfxEnabled: false });
    audio.setPrefs({ sfxEnabled: true });
    off();
    audio.setPrefs({ sfxEnabled: false });
    expect(seen).toEqual([false, true]);
    expect(JSON.parse(storage.data.get(AUDIO_PREFS_KEY) ?? '{}')).toMatchObject({ sfxEnabled: false });
    // 新引擎读到同一份偏好
    expect(createGameAudio({ storage, audioFactory: null, speech: null }).getPrefs().sfxEnabled).toBe(false);
  });
});

describe('音效路由与节流', () => {
  it('目录里每个音效都有合法配方', () => {
    expect(new Set(CUE_IDS).size).toBe(CUE_IDS.length);
    for (const id of CUE_IDS) expect(hasCue(id)).toBe(true);
    expect(hasCue('not_a_cue')).toBe(false);
  });

  it('解锁后每个音效都能在假音频上下文上完整合成', () => {
    const { factory, calls } = fakeAudio();
    const t = clock();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: factory, speech: null, now: t.now });
    expect(audio.playCue('ui_tap')).toBe(false); // 尚未解锁
    audio.unlock();
    audio.unlock();
    expect(calls.created).toBe(1);
    for (const id of CUE_IDS) expect(audio.playCue(id, { strength: 40 })).toBe(true);
    expect(audio.synth((k, at) => k.bell(at, 440, 1, 0.1))).toBe(true);
  });

  it('同一音效在最小间隔内只响一次（公屏提示音 600ms 节流）', () => {
    const { factory } = fakeAudio();
    const t = clock();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: factory, speech: null, now: t.now });
    audio.unlock();
    expect(audio.playCue('chat_pop')).toBe(true);
    t.advance(300);
    expect(audio.playCue('chat_pop')).toBe(false);
    expect(audio.playCue('ui_tap')).toBe(true); // 不同音效互不影响
    t.advance(301);
    expect(audio.playCue('chat_pop')).toBe(true);
  });

  it('关闭游戏音效与语音后不出声、也不创建音频上下文；重新打开时借这次点击解锁', () => {
    const { factory, calls } = fakeAudio();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: factory, speech: null, fetchBuffer: null });
    audio.setPrefs({ sfxEnabled: false, voiceEnabled: false });
    audio.unlock();
    expect(calls.created).toBe(0);
    expect(audio.playCue('ui_confirm')).toBe(false);
    expect(audio.synth(() => undefined)).toBe(false);
    audio.setPrefs({ sfxEnabled: true });
    expect(calls.created).toBe(1);
    expect(audio.playCue('ui_confirm')).toBe(true);
  });

  it('真实音效缓冲命中时直接播放音频缓冲，未命中时自动降级合成', async () => {
    const started: unknown[] = [];
    const fakeBuf = { duration: 0.4 } as AudioBuffer;
    const factory = (): AudioContext => {
      const node = universalNode();
      return new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'state') return 'running';
            if (prop === 'currentTime') return 0;
            if (prop === 'sampleRate') return 24000;
            if (prop === 'destination') return node;
            if (prop === 'resume') return () => Promise.resolve();
            if (prop === 'createBuffer') return (_c: number, len: number) => ({ getChannelData: () => new Float32Array(len) });
            if (prop === 'createBufferSource') {
              return () => {
                const src: { buffer: unknown; playbackRate: { value: number }; onended: (() => void) | null; connect: () => void; disconnect: () => void; start: () => void; stop: () => void } = {
                  buffer: null,
                  playbackRate: { value: 1 },
                  onended: null,
                  connect: () => undefined,
                  disconnect: () => undefined,
                  start: () => {
                    started.push(src.buffer);
                    queueMicrotask(() => src.onended?.());
                  },
                  stop: () => undefined,
                };
                return src;
              };
            }
            return () => node;
          },
        },
      ) as AudioContext;
    };
    const fetchedUrls: string[] = [];
    const audio = createGameAudio({
      storage: memoryStorage(),
      audioFactory: factory,
      speech: null,
      fetchBuffer: async (url) => {
        fetchedUrls.push(url);
        return fakeBuf;
      },
      edgeTts: null,
    });
    audio.unlock();
    audio.preloadGame('classic-werewolf');
    await vi.waitFor(() => expect(fetchedUrls.some((u) => u.endsWith('/audio/sfx/night_fall.mp3'))).toBe(true));
    expect(audio.playCue('night_fall')).toBe(true);
    expect(started).toContain(fakeBuf);
  });

  it('上下文被挂起时静默跳过并尝试恢复', () => {
    const { factory, calls } = fakeAudio('suspended');
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: factory, speech: null });
    audio.unlock();
    expect(calls.resumed).toBe(1);
    expect(audio.playCue('gunshot')).toBe(false);
  });

  it('没有 AudioContext 的环境：解锁与全部音效 0 抛错、0 控制台报错', () => {
    const errors = vi.spyOn(console, 'error');
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: null });
    expect(() => audio.unlock()).not.toThrow();
    for (const id of CUE_IDS) expect(audio.playCue(id)).toBe(false);
    expect(audio.audioAvailable()).toBe(false);
    expect(errors).not.toHaveBeenCalled();
  });

  it('测试环境（jsdom，无 AudioContext 与语音合成）下按浏览器默认能力创建也安全降级', () => {
    const errors = vi.spyOn(console, 'error');
    const audio = createGameAudio({ storage: memoryStorage() });
    expect(() => audio.unlock()).not.toThrow();
    for (const id of CUE_IDS) expect(() => audio.playCue(id)).not.toThrow();
    expect(audio.speakNarrator('天黑请闭眼')?.text).toBe('天黑请闭眼');
    expect(errors).not.toHaveBeenCalled();
  });

  it('创建 AudioContext 抛错时不抛出，且之后不再反复重试', () => {
    let attempts = 0;
    const audio = createGameAudio({
      storage: memoryStorage(),
      audioFactory: () => {
        attempts += 1;
        throw new Error('环境禁止音频');
      },
      speech: null,
    });
    expect(() => audio.unlock()).not.toThrow();
    expect(() => audio.unlock()).not.toThrow();
    expect(attempts).toBe(1);
    expect(audio.audioAvailable()).toBe(false);
    expect(audio.playCue('mine_explode')).toBe(false);
  });

  it('合成过程中抛错被吞在引擎内部', () => {
    const { factory } = fakeAudio();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: factory, speech: null });
    audio.unlock();
    expect(
      audio.synth(() => {
        throw new Error('合成失败');
      }),
    ).toBe(false);
  });
});

describe('法官语音播报', () => {
  it('无语音合成能力时安全降级，但仍推送字幕事件', () => {
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: null });
    const lines: NarrationLine[] = [];
    audio.subscribeNarration((l) => lines.push(l));
    expect(audio.speechAvailable()).toBe(false);
    expect(() => audio.speakNarrator('天亮了，请睁眼', { interrupt: true, tone: 'dawn' })).not.toThrow();
    expect(lines.map((l) => [l.text, l.tone])).toEqual([['天亮了，请睁眼', 'dawn']]);
  });

  it('关闭法官语音时只显示字幕、不朗读；关闭会清掉正在播的台词', () => {
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver });
    const lines: string[] = [];
    audio.subscribeNarration((l) => lines.push(l.text));
    audio.speakNarrator('狼人请睁眼');
    expect(speech.spoken.map((s) => s.text)).toEqual(['狼人请睁眼']);
    audio.setPrefs({ voiceEnabled: false });
    expect(speech.counts.cancel).toBeGreaterThan(0);
    audio.speakNarrator('预言家请睁眼');
    expect(speech.spoken).toHaveLength(1);
    expect(lines).toEqual(['狼人请睁眼', '预言家请睁眼']);
  });

  it('按顺序排队朗读；朗读结束后自动播下一句', () => {
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver });
    audio.speakNarrator('天黑请闭眼');
    audio.speakNarrator('狼人请睁眼');
    expect(speech.spoken.map((s) => s.text)).toEqual(['天黑请闭眼']);
    speech.spoken[0]!.onDone();
    expect(speech.spoken.map((s) => s.text)).toEqual(['天黑请闭眼', '狼人请睁眼']);
  });

  it('打断：取消旧播报、清空排队，立即播新台词；被取消台词的迟到结束回调不会插队', () => {
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver });
    audio.speakNarrator('第一句');
    audio.speakNarrator('第二句');
    audio.speakNarrator('天亮了', { interrupt: true });
    expect(speech.counts.cancel).toBe(1);
    expect(speech.spoken.map((s) => s.text)).toEqual(['第一句', '天亮了']);
    speech.spoken[0]!.onDone(); // 第一句被取消后迟到的结束事件
    expect(speech.spoken).toHaveLength(2);
    speech.spoken[1]!.onDone();
    expect(speech.spoken).toHaveLength(2); // 第二句已随打断清掉
  });

  it('同一句台词短时间内重复只播一次（防快照重放轰炸）', () => {
    const t = clock();
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver, now: t.now });
    const lines: string[] = [];
    audio.subscribeNarration((l) => lines.push(l.text));
    expect(audio.speakNarrator('请投出你怀疑的对象')).not.toBeNull();
    expect(audio.speakNarrator('请投出你怀疑的对象')).toBeNull();
    t.advance(1600);
    speech.spoken[0]!.onDone();
    expect(audio.speakNarrator('请投出你怀疑的对象')).not.toBeNull();
    expect(lines).toHaveLength(2);
    expect(audio.speakNarrator('   ')).toBeNull();
  });

  it('排队太久的台词过期丢弃', () => {
    const t = clock();
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver, now: t.now });
    audio.speakNarrator('很长的一句');
    audio.speakNarrator('过时的一句');
    t.advance(8000);
    speech.spoken[0]!.onDone();
    expect(speech.spoken.map((s) => s.text)).toEqual(['很长的一句']);
  });

  it('看门狗：挂起不结束的播报超时后被取消，继续下一句', () => {
    vi.useFakeTimers();
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver });
    audio.speakNarrator('卡住的播报');
    audio.speakNarrator('下一句');
    vi.advanceTimersByTime(20_000);
    expect(speech.counts.cancel).toBeGreaterThan(0);
    expect(speech.spoken.map((s) => s.text)).toEqual(['卡住的播报', '下一句']);
  });

  it('驱动抛错时不抛出，后续台词照常尝试', () => {
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver });
    speech.failNext();
    expect(() => audio.speakNarrator('会失败的一句')).not.toThrow();
  });

  it('朗读音量跟随主音量；解锁时预热一次语音', () => {
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver });
    audio.unlock();
    audio.unlock();
    expect(speech.counts.prime).toBe(1);
    audio.setPrefs({ volume: 0.4 });
    audio.speakNarrator('试听');
    expect(speech.spoken[0]!.volume).toBe(0.4);
  });

  it('字幕订阅方抛错不影响播报', () => {
    const speech = fakeSpeech();
    const audio = createGameAudio({ storage: memoryStorage(), audioFactory: null, speech: speech.driver });
    audio.subscribeNarration(() => {
      throw new Error('订阅方异常');
    });
    expect(() => audio.speakNarrator('照常朗读')).not.toThrow();
    expect(speech.spoken).toHaveLength(1);
  });
});

describe('普通话语音挑选', () => {
  const voice = (name: string, lang: string, extra: Partial<VoiceLike> = {}): VoiceLike => ({ name, lang, ...extra });

  it('优先大陆普通话自然语音，其次普通话，再其次台湾国语，粤语最后', () => {
    const voices = [
      voice('Google US English', 'en-US', { default: true }),
      voice('Microsoft Hanhan - Chinese (Taiwan)', 'zh-TW'),
      voice('Sin-ji', 'zh-HK'),
      voice('Ting-Ting', 'zh-CN'),
      voice('Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)', 'zh-CN'),
    ];
    expect(pickNarratorVoice(voices)?.name).toBe('Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)');
    expect(pickNarratorVoice(voices.slice(0, 4))?.name).toBe('Ting-Ting');
    expect(pickNarratorVoice(voices.slice(0, 3))?.name).toBe('Microsoft Hanhan - Chinese (Taiwan)');
    expect(pickNarratorVoice([voice('Sin-ji', 'zh_HK')])?.lang).toBe('zh_HK');
  });

  it('没有中文语音时返回空（交给浏览器按中文自行匹配），且严格识别 Edge 云端神经语音', () => {
    expect(pickNarratorVoice([voice('Alex', 'en-US'), voice('Thomas', 'fr-FR')])).toBeNull();
    expect(pickNarratorVoice([])).toBeNull();
    expect(
      pickEdgeNaturalVoice([
        voice('Microsoft Huihui - Chinese (Simplified)', 'zh-CN'),
        voice('Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)', 'zh-CN'),
      ])?.name,
    ).toBe('Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)');
    expect(pickEdgeNaturalVoice([voice('Microsoft Huihui - Chinese (Simplified)', 'zh-CN')])).toBeNull();
  });

  it('双层播报：固定句走第一层预烘焙片段；动态句在端侧就绪时优先端侧合成，否则回退预烘焙通用主句', async () => {
    const fetchedClips: string[] = [];
    const synthesized: string[] = [];
    const playedSources: number[] = [];
    const fakeBuf = { duration: 0.3 } as AudioBuffer;

    const factory = (): AudioContext => {
      const node = universalNode();
      return new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'state') return 'running';
            if (prop === 'currentTime') return 0;
            if (prop === 'sampleRate') return 24000;
            if (prop === 'destination') return node;
            if (prop === 'resume') return () => Promise.resolve();
            if (prop === 'createBuffer') {
              return (_c: number, len: number) => ({
                length: len,
                getChannelData: () => new Float32Array(len),
              });
            }
            if (prop === 'createBufferSource') {
              return () => {
                const src: { buffer: { length?: number } | null; onended: (() => void) | null; connect: () => void; disconnect: () => void; start: () => void; stop: () => void } = {
                  buffer: null,
                  onended: null,
                  connect: () => undefined,
                  disconnect: () => undefined,
                  start: () => {
                    playedSources.push(src.buffer?.length ?? 0);
                    queueMicrotask(() => src.onended?.());
                  },
                  stop: () => undefined,
                };
                return src;
              };
            }
            return () => node;
          },
        },
      ) as AudioContext;
    };

    const fakeWorker = {
      onmessage: null as ((ev: MessageEvent) => void) | null,
      onerror: null as (() => void) | null,
      postMessage(msg: { type: string; requestId?: number; text?: string }) {
        if (msg.type === 'init') {
          queueMicrotask(() => fakeWorker.onmessage?.({ data: { type: 'ready', backend: 'webgpu', cached: true } } as MessageEvent));
        } else if (msg.type === 'synthesize' && msg.requestId !== undefined) {
          synthesized.push(msg.text ?? '');
          // 构造有效非静音正弦测试波形，验证 PCM 清洗与播放通路
          const pcm = new Float32Array(1200);
          for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.sin(i * 0.15) * 0.5;
          queueMicrotask(() =>
            fakeWorker.onmessage?.({ data: { type: 'audio', requestId: msg.requestId, pcm, sampleRate: 24000 } } as MessageEvent),
          );
        }
      },
      terminate: () => undefined,
    };

    const edgeTts = createEdgeTtsRuntime({
      capabilities: { webnn: false, webgpu: true, wasm: true, supported: true, mobile: false, recommended: true, bestBackend: 'webgpu' },
      workerFactory: () => fakeWorker as unknown as Worker,
    });

    const audio = createGameAudio({
      storage: memoryStorage(),
      audioFactory: factory,
      speech: null,
      fetchBuffer: async (url) => {
        if (url.startsWith('/audio/voice/')) fetchedClips.push(url);
        return fakeBuf;
      },
      edgeTts,
    });
    audio.unlock();

    // 1. 固定台词顺序拼接第一层预烘焙片段
    audio.speakNarrator('狼人请闭眼。预言家请睁眼', {
      clips: ['onw_close_werewolves', 'onw_wake_seer'],
    });
    await vi.waitFor(() =>
      expect(fetchedClips).toEqual(['/audio/voice/onw_close_werewolves.mp3', '/audio/voice/onw_wake_seer.mp3']),
    );

    // 2. 动态句在未开启端侧扩展时，自动播放第一层通用主句（绝不卡死）
    audio.speakNarrator('天亮了，昨夜豆包出局', {
      clips: ['cw_dawn_dead'],
      dynamic: true,
      interrupt: true,
    });
    await vi.waitFor(() => expect(fetchedClips).toContain('/audio/voice/cw_dawn_dead.mp3'));
    expect(synthesized).toEqual([]);

    // 3. 开启端侧扩展并就绪后，动态句优先走第二层端侧实时合成
    audio.setPrefs({ edgeTtsEnabled: true });
    await vi.waitFor(() => expect(edgeTts.getSnapshot().status).toBe('ready'));
    audio.speakNarrator('第1轮任务，请队长林夕提名2人车队', {
      clips: ['av_propose_1'],
      dynamic: true,
      interrupt: true,
    });
    await vi.waitFor(() => expect(synthesized).toEqual(['第1轮任务，请队长林夕提名2人车队']));
    await vi.waitFor(() => expect(playedSources.some((len) => len >= 64)).toBe(true));

    // 4. 关闭法官语音开关时必须同步终止端侧 Worker（杜绝后台偷跑与占内存）
    audio.setPrefs({ voiceEnabled: false });
    expect(edgeTts.getSnapshot().status).toBe('idle');
  });

  it('端侧合成失败或返回空时自动回退第一层预烘焙通用主句，且拉取失败仅冷却不过期拉黑', async () => {
    const t = clock();
    let failFirst = true;
    const fetchedClips: string[] = [];
    const fakeBuf = { duration: 0.25 } as AudioBuffer;
    const factory = (): AudioContext => {
      const node = universalNode();
      return new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'state') return 'running';
            if (prop === 'currentTime') return 0;
            if (prop === 'sampleRate') return 24000;
            if (prop === 'destination') return node;
            if (prop === 'resume') return () => Promise.resolve();
            if (prop === 'createBuffer') return (_c: number, len: number) => ({ getChannelData: () => new Float32Array(len) });
            if (prop === 'createBufferSource') {
              return () => {
                const src: { buffer: unknown; onended: (() => void) | null; connect: () => void; disconnect: () => void; start: () => void; stop: () => void } = {
                  buffer: null,
                  onended: null,
                  connect: () => undefined,
                  disconnect: () => undefined,
                  start: () => queueMicrotask(() => src.onended?.()),
                  stop: () => undefined,
                };
                return src;
              };
            }
            return () => node;
          },
        },
      ) as AudioContext;
    };

    const brokenEdge = createEdgeTtsRuntime({
      capabilities: { webnn: false, webgpu: true, wasm: true, supported: true, mobile: false, recommended: true, bestBackend: 'webgpu' },
      workerFactory: () => {
        const w = {
          onmessage: null as ((ev: MessageEvent) => void) | null,
          onerror: null as (() => void) | null,
          postMessage(msg: { type: string; requestId?: number }) {
            if (msg.type === 'init') {
              queueMicrotask(() => w.onmessage?.({ data: { type: 'ready', backend: 'webgpu', cached: true } } as MessageEvent));
            } else if (msg.type === 'synthesize' && msg.requestId !== undefined) {
              queueMicrotask(() => w.onmessage?.({ data: { type: 'error', requestId: msg.requestId, messageZh: '推理失败' } } as MessageEvent));
            }
          },
          terminate: () => undefined,
        };
        return w as unknown as Worker;
      },
    });

    const audio = createGameAudio({
      storage: memoryStorage(),
      audioFactory: factory,
      speech: null,
      now: t.now,
      edgeTts: brokenEdge,
      fetchBuffer: async (url) => {
        if (!url.startsWith('/audio/voice/')) return fakeBuf;
        fetchedClips.push(url);
        if (failFirst) {
          failFirst = false;
          return null;
        }
        return fakeBuf;
      },
    });
    audio.unlock();
    audio.setPrefs({ edgeTtsEnabled: true });
    await vi.waitFor(() => expect(brokenEdge.getSnapshot().status).toBe('ready'));

    // 第一次动态句：端侧失败 -> 回退 Tier 1，恰逢短暂断网失败
    audio.speakNarrator('昨夜豆包出局', { clips: ['cw_dawn_dead'], dynamic: true, interrupt: true });
    await vi.waitFor(() => expect(fetchedClips).toHaveLength(1));

    // 冷却期过后再播同一片段：允许重新拉取并成功播放
    t.advance(50_000);
    audio.speakNarrator('昨夜林夕出局', { clips: ['cw_dawn_dead'], dynamic: true, interrupt: true });
    await vi.waitFor(() => expect(fetchedClips).toHaveLength(2));
  });
});
