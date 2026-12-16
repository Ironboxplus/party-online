// 第二层端侧本地 AI 语音运行时 & 第一层预烘焙音频资产完整性校验。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { backendLabelZh, createEdgeTtsRuntime, detectEdgeTtsCapabilities } from '../src/lib/edge-tts-runtime';
import { CUE_IDS } from '../src/lib/game-audio';
import { GAME_PRELOAD_MAP, VOICE_CLIP_IDS } from '../src/lib/voice-catalog';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_AUDIO = path.resolve(__dirname, '../public/audio');

describe('第一层离线预烘焙音频资产完整性', () => {
  it('全部 102 条 AI 法官语音文件均已落盘且非空', () => {
    expect(VOICE_CLIP_IDS.length).toBe(102);
    expect(new Set(VOICE_CLIP_IDS).size).toBe(VOICE_CLIP_IDS.length);
    for (const id of VOICE_CLIP_IDS) {
      const p = path.join(PUBLIC_AUDIO, 'voice', `${id}.mp3`);
      expect(fs.existsSync(p), `缺少语音文件 ${id}.mp3`).toBe(true);
      expect(fs.statSync(p).size, `语音文件过小 ${id}.mp3`).toBeGreaterThan(1000);
    }
  });

  it('全部 26 个真实 CC0 音效文件均已落盘且非空', () => {
    expect(CUE_IDS.length).toBe(26);
    for (const id of CUE_IDS) {
      const p = path.join(PUBLIC_AUDIO, 'sfx', `${id}.mp3`);
      expect(fs.existsSync(p), `缺少音效文件 ${id}.mp3`).toBe(true);
      expect(fs.statSync(p).size, `音效文件过小 ${id}.mp3`).toBeGreaterThan(500);
    }
  });

  it('全 7 款游戏的预热清单均只引用合法音效与语音 ID', () => {
    const validVoice = new Set<string>(VOICE_CLIP_IDS);
    const validSfx = new Set<string>(CUE_IDS);
    for (const plan of Object.values(GAME_PRELOAD_MAP)) {
      for (const s of plan.sfx) expect(validSfx.has(s)).toBe(true);
      for (const v of plan.voice) expect(validVoice.has(v)).toBe(true);
    }
  });
});

describe('第二层端侧本地 AI 语音运行时', () => {
  it('硬件能力探测按 WebNN -> WebGPU -> WASM 排序，且手机端默认不推荐', () => {
    const desktopNpu = detectEdgeTtsCapabilities({
      nav: { ml: {}, gpu: {}, userAgent: 'Mozilla/5.0 (Windows NT 10.0)', deviceMemory: 8 },
      hasWorker: true,
      hasWasm: true,
      viewportWidth: 1440,
    });
    expect(desktopNpu.bestBackend).toBe('webnn');
    expect(desktopNpu.recommended).toBe(true);
    expect(backendLabelZh(desktopNpu.bestBackend)).toBe('神经引擎加速');

    const desktopGpu = detectEdgeTtsCapabilities({
      nav: { gpu: {}, userAgent: 'Mozilla/5.0 (Windows NT 10.0)', deviceMemory: 8 },
      hasWorker: true,
      hasWasm: true,
      viewportWidth: 1440,
    });
    expect(desktopGpu.bestBackend).toBe('webgpu');
    expect(desktopGpu.recommended).toBe(true);
    expect(backendLabelZh(desktopGpu.bestBackend)).toBe('显卡硬件加速');

    const mobile = detectEdgeTtsCapabilities({
      nav: { gpu: {}, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile', deviceMemory: 6 },
      hasWorker: true,
      hasWasm: true,
      viewportWidth: 390,
    });
    expect(mobile.mobile).toBe(true);
    expect(mobile.recommended).toBe(false);
    expect(backendLabelZh('wasm')).toBe('通用兼容加速');
  });

  it('未调用 start() 前绝不创建 Worker；start -> progress -> ready -> synthesize -> stop 全周期正确', async () => {
    let created = 0;
    let terminated = 0;
    const workerStub = {
      onmessage: null as ((ev: MessageEvent) => void) | null,
      onerror: null as (() => void) | null,
      postMessage(msg: { type: string; requestId?: number }) {
        if (msg.type === 'init') {
          queueMicrotask(() => {
            workerStub.onmessage?.({ data: { type: 'progress', percent: 50, stageZh: '下载中' } } as MessageEvent);
            workerStub.onmessage?.({ data: { type: 'ready', backend: 'webnn', cached: false } } as MessageEvent);
          });
        } else if (msg.type === 'synthesize' && msg.requestId !== undefined) {
          queueMicrotask(() => {
            workerStub.onmessage?.({
              data: { type: 'audio', requestId: msg.requestId, pcm: new Float32Array([0.1, -0.1, 0.2]), sampleRate: 24000 },
            } as MessageEvent);
          });
        }
      },
      terminate: () => {
        terminated += 1;
      },
    };

    const rt = createEdgeTtsRuntime({
      capabilities: { webnn: true, webgpu: true, wasm: true, supported: true, mobile: false, recommended: true, bestBackend: 'webnn' },
      workerFactory: () => {
        created += 1;
        return workerStub as unknown as Worker;
      },
    });

    expect(created).toBe(0);
    expect(await rt.synthesize('测试', 'suspense')).toBeNull();

    rt.start();
    expect(created).toBe(1);
    await vi.waitFor(() => expect(rt.getSnapshot().status).toBe('ready'));
    expect(rt.getSnapshot().backend).toBe('webnn');

    const audio = await rt.synthesize('昨夜豆包出局', 'suspense');
    expect(audio?.sampleRate).toBe(24000);
    expect(audio?.pcm.length).toBe(3);

    rt.stop();
    expect(terminated).toBe(1);
    expect(rt.getSnapshot().status).toBe('idle');
  });

  it('Worker 崩溃触发 onerror 后销毁旧线程，重试时重建新线程并恢复就绪', async () => {
    let created = 0;
    let terminated = 0;
    let lastWorker: { onmessage: ((ev: MessageEvent) => void) | null; onerror: (() => void) | null } | null = null;
    const rt = createEdgeTtsRuntime({
      capabilities: { webnn: false, webgpu: true, wasm: true, supported: true, mobile: false, recommended: true, bestBackend: 'webgpu' },
      workerFactory: () => {
        created += 1;
        const w = {
          onmessage: null as ((ev: MessageEvent) => void) | null,
          onerror: null as (() => void) | null,
          postMessage(msg: { type: string }) {
            if (msg.type === 'init' && created >= 2) {
              queueMicrotask(() => w.onmessage?.({ data: { type: 'ready', backend: 'webgpu', cached: false } } as MessageEvent));
            }
          },
          terminate: () => {
            terminated += 1;
          },
        };
        lastWorker = w;
        return w as unknown as Worker;
      },
    });

    rt.start();
    expect(created).toBe(1);
    lastWorker!.onerror?.();
    expect(terminated).toBe(1);
    expect(rt.getSnapshot().status).toBe('error');

    // 点击重试：应重建第 2 个 Worker 并就绪
    rt.start();
    expect(created).toBe(2);
    await vi.waitFor(() => expect(rt.getSnapshot().status).toBe('ready'));
  });
});
