// 第二层端侧本地 AI 语音主线程控制器：
// - 硬件能力探测（WebNN -> WebGPU -> WASM），桌面具硬件加速时标记为推荐，手机默认不强推；
// - 严格按需懒启动 Web Worker（默认不创建、不下载模型，零首屏开销）；
// - 提供合成超时保护与缓存清理能力，任何异常自动回退第一层离线预烘焙语音，绝不阻塞游戏。
import { useSyncExternalStore } from 'react';
import type { EdgeTtsBackend, WorkerInMessage, WorkerOutMessage } from './edge-tts.worker';
import type { VoicePersona } from './voice-catalog';

export type EdgeTtsStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface EdgeTtsCapabilities {
  readonly webnn: boolean;
  readonly webgpu: boolean;
  readonly wasm: boolean;
  readonly supported: boolean;
  readonly mobile: boolean;
  readonly recommended: boolean;
  readonly bestBackend: EdgeTtsBackend | null;
}

export interface EdgeTtsSnapshot {
  readonly status: EdgeTtsStatus;
  readonly progress: number;
  readonly stageZh: string;
  readonly backend: EdgeTtsBackend | null;
  readonly cached: boolean;
  readonly errorZh: string | null;
  readonly capabilities: EdgeTtsCapabilities;
}

export interface EdgeTtsAudioResult {
  readonly pcm: Float32Array;
  readonly sampleRate: number;
}

export function detectEdgeTtsCapabilities(env?: {
  readonly nav?: Partial<Navigator> & { readonly ml?: unknown; readonly gpu?: unknown; readonly deviceMemory?: number };
  readonly hasWorker?: boolean;
  readonly hasWasm?: boolean;
  readonly viewportWidth?: number;
}): EdgeTtsCapabilities {
  const nav = env?.nav ?? (typeof navigator !== 'undefined' ? (navigator as Navigator & { ml?: unknown; gpu?: unknown; deviceMemory?: number }) : undefined);
  const hasWorker = env?.hasWorker ?? typeof Worker === 'function';
  const hasWasm = env?.hasWasm ?? typeof WebAssembly === 'object';
  const webnn = Boolean(nav && 'ml' in nav && nav.ml);
  const webgpu = Boolean(nav && 'gpu' in nav && nav.gpu);
  const wasm = hasWasm;
  const supported = hasWorker && (webnn || webgpu || wasm);
  const ua = typeof nav?.userAgent === 'string' ? nav.userAgent : '';
  const vw = env?.viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const lowMem = typeof nav?.deviceMemory === 'number' && nav.deviceMemory <= 4;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || vw < 768;
  const bestBackend: EdgeTtsBackend | null = webnn ? 'webnn' : webgpu ? 'webgpu' : wasm ? 'wasm' : null;
  const recommended = supported && !mobile && !lowMem && (webnn || webgpu);
  return { webnn, webgpu, wasm, supported, mobile, recommended, bestBackend };
}

export function backendLabelZh(backend: EdgeTtsBackend | null): string {
  if (backend === 'webnn') return '神经引擎加速';
  if (backend === 'webgpu') return '显卡硬件加速';
  if (backend === 'wasm') return '通用兼容加速';
  return '暂不支持';
}

export interface EdgeTtsRuntime {
  readonly getSnapshot: () => EdgeTtsSnapshot;
  readonly subscribe: (fn: () => void) => () => void;
  readonly start: () => void;
  readonly stop: () => void;
  readonly clearCache: () => Promise<void>;
  readonly synthesize: (text: string, persona: VoicePersona, timeoutMs?: number) => Promise<EdgeTtsAudioResult | null>;
}

const SYNTH_CACHE_MAX = 40;

export function createEdgeTtsRuntime(deps?: {
  readonly capabilities?: EdgeTtsCapabilities;
  readonly workerFactory?: () => Worker;
}): EdgeTtsRuntime {
  const capabilities = deps?.capabilities ?? detectEdgeTtsCapabilities();
  const makeWorker =
    deps?.workerFactory ??
    (() => new Worker(new URL('./edge-tts.worker.ts', import.meta.url), { type: 'module' }));

  let state: EdgeTtsSnapshot = {
    status: 'idle',
    progress: 0,
    stageZh: '未启用（按需下载）',
    backend: null,
    cached: false,
    errorZh: null,
    capabilities,
  };

  let worker: Worker | null = null;
  let reqSeq = 0;
  const listeners = new Set<() => void>();
  const pending = new Map<number, { resolve: (r: EdgeTtsAudioResult | null) => void; timer: ReturnType<typeof setTimeout> }>();
  const clearCacheWaiters: Array<() => void> = [];
  const pcmCache = new Map<string, EdgeTtsAudioResult>();

  const emit = (patch: Partial<EdgeTtsSnapshot>) => {
    state = { ...state, ...patch };
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch {
        /* 订阅者异常不影响状态广播 */
      }
    }
  };

  const failAllPending = () => {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.resolve(null);
    }
    pending.clear();
  };

  const attachWorker = (): Worker | null => {
    if (!capabilities.supported) {
      emit({ status: 'error', errorZh: '当前浏览器不支持端侧本地推理' });
      return null;
    }
    if (worker) return worker;
    try {
      const w = makeWorker();
      w.onmessage = (ev: MessageEvent<WorkerOutMessage>) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === 'progress') {
          emit({ status: 'loading', progress: msg.percent, stageZh: msg.stageZh, errorZh: null });
        } else if (msg.type === 'ready') {
          emit({
            status: 'ready',
            progress: 100,
            stageZh: `已就绪 · ${backendLabelZh(msg.backend)}`,
            backend: msg.backend,
            cached: msg.cached,
            errorZh: null,
          });
        } else if (msg.type === 'audio') {
          const waiter = pending.get(msg.requestId);
          if (waiter) {
            clearTimeout(waiter.timer);
            pending.delete(msg.requestId);
            waiter.resolve({ pcm: msg.pcm, sampleRate: msg.sampleRate });
          }
        } else if (msg.type === 'error') {
          if (msg.requestId !== undefined) {
            const waiter = pending.get(msg.requestId);
            if (waiter) {
              clearTimeout(waiter.timer);
              pending.delete(msg.requestId);
              waiter.resolve(null);
            }
          } else {
            emit({ status: 'error', progress: 0, stageZh: '加载失败，已使用默认剧场语音', errorZh: msg.messageZh });
          }
        } else if (msg.type === 'cache_cleared') {
          pcmCache.clear();
          while (clearCacheWaiters.length > 0) clearCacheWaiters.shift()?.();
          emit({ status: 'idle', progress: 0, stageZh: '本地模型缓存已清理', backend: null, cached: false, errorZh: null });
        }
      };
      w.onerror = () => {
        failAllPending();
        while (clearCacheWaiters.length > 0) clearCacheWaiters.shift()?.();
        // 销毁崩溃的 Worker，确保用户点击「重试」时能新建干净线程
        if (worker === w) worker = null;
        try {
          w.terminate();
        } catch {
          /* 忽略 */
        }
        emit({ status: 'error', progress: 0, stageZh: '推理线程异常', errorZh: '端侧推理线程发生错误，已自动回退剧场语音' });
      };
      worker = w;
      return w;
    } catch {
      emit({ status: 'error', errorZh: '无法启动端侧推理线程' });
      return null;
    }
  };

  const start = () => {
    if (state.status === 'loading' || state.status === 'ready') return;
    const w = attachWorker();
    if (!w) return;
    emit({ status: 'loading', progress: 1, stageZh: '正在启动端侧语音引擎…', errorZh: null });
    const msg: WorkerInMessage = { type: 'init' };
    w.postMessage(msg);
  };

  const stop = () => {
    failAllPending();
    if (worker) {
      try {
        worker.terminate();
      } catch {
        /* 忽略 */
      }
      worker = null;
    }
    emit({ status: 'idle', progress: 0, stageZh: '未启用（按需下载）', backend: null, errorZh: null });
  };

  const clearCache = async () => {
    pcmCache.clear();
    if (worker) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1500);
        clearCacheWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
        const msg: WorkerInMessage = { type: 'clear_cache' };
        try {
          worker?.postMessage(msg);
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    } else if (typeof caches !== 'undefined') {
      try {
        await caches.delete('tongyou-edge-tts-v1');
      } catch {
        /* 忽略 */
      }
      emit({ status: 'idle', progress: 0, stageZh: '本地模型缓存已清理', backend: null, cached: false, errorZh: null });
    }
  };

  const synthesize = async (text: string, persona: VoicePersona, timeoutMs = 4500): Promise<EdgeTtsAudioResult | null> => {
    if (state.status !== 'ready' || !worker) return null;
    const key = `${persona}:${text.trim()}`;
    const hit = pcmCache.get(key);
    if (hit) return hit;

    const requestId = ++reqSeq;
    const result = await new Promise<EdgeTtsAudioResult | null>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        resolve(null);
      }, timeoutMs);
      pending.set(requestId, { resolve, timer });
      const msg: WorkerInMessage = {
        type: 'synthesize',
        requestId,
        text,
        persona,
        speed: persona === 'suspense' ? 0.94 : 1.03,
      };
      try {
        worker?.postMessage(msg);
      } catch {
        clearTimeout(timer);
        pending.delete(requestId);
        resolve(null);
      }
    });

    if (result) {
      if (pcmCache.size >= SYNTH_CACHE_MAX) {
        const oldest = pcmCache.keys().next().value;
        if (oldest) pcmCache.delete(oldest);
      }
      pcmCache.set(key, result);
    }
    return result;
  };

  return {
    getSnapshot: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    start,
    stop,
    clearCache,
    synthesize,
  };
}

let singleton: EdgeTtsRuntime | null = null;
export function getEdgeTtsRuntime(): EdgeTtsRuntime {
  if (!singleton) singleton = createEdgeTtsRuntime();
  return singleton;
}

export function useEdgeTtsState(): EdgeTtsSnapshot {
  const rt = getEdgeTtsRuntime();
  return useSyncExternalStore(rt.subscribe, rt.getSnapshot, rt.getSnapshot);
}
