// 第二层端侧本地 AI 语音推理 Worker（WebNN -> WebGPU -> WASM 严格单后端 + 冒烟自检回退链）：
// - 连接/分块读流均带 AbortController 超时，杜绝弱网或慢镜像卡死在 5%；
// - 兼容 HTTP content-encoding 自动解压（仅无压缩时校验 exact Content-Length），消除冗余 120MB 拷贝降内存峰值；
// - 创建硬件加速会话后必须通过短音素冒烟推理 + 有效有限值波形 + 耗时自检，不达标自动释放并降级至 WASM；
// - 全部 ort.Tensor 在 finally 中显式 dispose() 防显存/堆泄漏；非 WASM 推理异常时自动重建 WASM 会话。
import * as ort from 'onnxruntime-web/all';
import { textToKokoroTokenIds } from './kokoro-zh-g2p';
import type { VoicePersona } from './voice-catalog';

export type EdgeTtsBackend = 'webnn' | 'webgpu' | 'wasm';

export type WorkerInMessage =
  | { readonly type: 'init' }
  | { readonly type: 'synthesize'; readonly requestId: number; readonly text: string; readonly persona: VoicePersona; readonly speed?: number }
  | { readonly type: 'clear_cache' };

export type WorkerOutMessage =
  | { readonly type: 'progress'; readonly percent: number; readonly stageZh: string }
  | { readonly type: 'ready'; readonly backend: EdgeTtsBackend; readonly cached: boolean }
  | { readonly type: 'audio'; readonly requestId: number; readonly pcm: Float32Array; readonly sampleRate: number }
  | { readonly type: 'error'; readonly requestId?: number; readonly messageZh: string }
  | { readonly type: 'cache_cleared' };

const CACHE_NAME = 'tongyou-edge-tts-v1';
const MODEL_REPO = 'onnx-community/Kokoro-82M-v1.1-zh-ONNX';
const MODEL_REL_PATH = 'onnx/model_uint8.onnx';
const VOICE_PATHS: Record<VoicePersona, string> = {
  suspense: 'voices/zm_010.bin',
  party: 'voices/zf_001.bin',
};
const MODEL_MIRRORS = ['https://hf-mirror.com', 'https://huggingface.co'] as const;
const ORT_WASM_MIRRORS = [
  'https://fastly.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/',
  'https://unpkg.com/onnxruntime-web@1.31.1/dist/',
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/',
] as const;
const SAMPLE_RATE = 24000;
const STYLE_DIM = 256;
const CONNECT_TIMEOUT_MS = 12_000;
const CHUNK_IDLE_TIMEOUT_MS = 15_000;

let session: ort.InferenceSession | null = null;
let activeBackend: EdgeTtsBackend | null = null;
const voiceBank: Partial<Record<VoicePersona, Float32Array>> = {};
let initPromise: Promise<void> | null = null;
let opChain: Promise<void> = Promise.resolve();
let latestSynthId = 0;

const post = (msg: WorkerOutMessage, transfer?: Transferable[]) => {
  if (transfer && transfer.length > 0) self.postMessage(msg, { transfer });
  else self.postMessage(msg);
};

const cacheKeyFor = (relPath: string) => `https://local.edge-tts.cache/${MODEL_REPO}/${relPath}`;

async function openCacheSafe(): Promise<Cache | null> {
  try {
    if ('caches' in self) return await caches.open(CACHE_NAME);
  } catch {
    /* 隐私模式或存储受限 */
  }
  return null;
}

async function putCacheSafe(relPath: string, data: Uint8Array): Promise<void> {
  const cache = await openCacheSafe();
  if (!cache || data.byteLength <= 1024) return;
  try {
    // 直接包装视图构造 Blob 写入 Cache API，避免额外分配 120MB 拷贝
    const view = new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
    await cache.put(cacheKeyFor(relPath), new Response(new Blob([view], { type: 'application/octet-stream' })));
  } catch {
    /* 存储配额不足时忽略 */
  }
}

async function deleteCacheEntrySafe(relPath: string): Promise<void> {
  const cache = await openCacheSafe();
  if (!cache) return;
  try {
    await cache.delete(cacheKeyFor(relPath));
  } catch {
    /* 忽略 */
  }
}

async function fetchAssetWithCache(
  relPath: string,
  options: {
    readonly skipCache?: boolean;
    readonly persistImmediately?: boolean;
    readonly minBytes?: number;
    readonly onProgress?: (loaded: number, total: number) => void;
  } = {},
): Promise<{ data: Uint8Array; fromCache: boolean }> {
  const minBytes = options.minBytes ?? 1024;
  if (!options.skipCache) {
    const cache = await openCacheSafe();
    if (cache) {
      const hit = await cache.match(cacheKeyFor(relPath));
      if (hit) {
        const buf = new Uint8Array(await hit.arrayBuffer());
        if (buf.byteLength >= minBytes) {
          options.onProgress?.(buf.byteLength, buf.byteLength);
          return { data: buf, fromCache: true };
        }
        await deleteCacheEntrySafe(relPath);
      }
    }
  }

  let lastErr: unknown = null;
  for (const mirror of MODEL_MIRRORS) {
    const url = `${mirror}/${MODEL_REPO}/resolve/main/${relPath}`;
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => ctl.abort(), CONNECT_TIMEOUT_MS);
    const resetIdle = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => ctl.abort(), CHUNK_IDLE_TIMEOUT_MS);
    };
    try {
      const res = await fetch(url, { mode: 'cors', signal: ctl.signal });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        lastErr = new Error('镜像返回异常网页');
        continue;
      }
      const encoded = Boolean(res.headers.get('content-encoding'));
      const total = Number(res.headers.get('content-length') || 0);
      const reader = res.body?.getReader();
      let merged: Uint8Array;
      if (reader) {
        const chunks: Uint8Array[] = [];
        let loaded = 0;
        while (true) {
          resetIdle();
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            options.onProgress?.(loaded, total || loaded);
          }
        }
        merged = new Uint8Array(loaded);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        // 立刻释放分块引用，降低峰值内存
        chunks.length = 0;
      } else {
        resetIdle();
        merged = new Uint8Array(await res.arrayBuffer());
        options.onProgress?.(merged.byteLength, merged.byteLength);
      }

      if (merged.byteLength < minBytes || (!encoded && total > 0 && merged.byteLength !== total)) {
        lastErr = new Error('下载内容不完整');
        continue;
      }
      if (options.persistImmediately) {
        await putCacheSafe(relPath, merged);
      }
      return { data: merged, fromCache: false };
    } catch (err) {
      lastErr = err;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('模型下载失败');
}

async function resolveOrtWasmMirror(): Promise<string> {
  for (const base of ORT_WASM_MIRRORS) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 3500);
    try {
      const res = await fetch(`${base}ort-wasm-simd-threaded.jsep.mjs`, { method: 'HEAD', mode: 'cors', signal: ctl.signal });
      if (res.ok) return base;
    } catch {
      /* 尝试下一镜像 */
    } finally {
      clearTimeout(t);
    }
  }
  return ORT_WASM_MIRRORS[0];
}

async function configureOrtEnv(): Promise<void> {
  ort.env.wasm.wasmPaths = await resolveOrtWasmMirror();
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  ort.env.wasm.simd = true;
}

function isValidWaveform(data: Float32Array): boolean {
  if (data.length < 128) return false;
  let peak = 0;
  for (let i = 0; i < data.length; i += 1) {
    const v = data[i]!;
    if (!Number.isFinite(v)) return false;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  return peak >= 1e-4;
}

function disposeTensorRecord(rec: Record<string, ort.Tensor>): void {
  for (const t of Object.values(rec)) {
    try {
      t.dispose();
    } catch {
      /* 忽略 */
    }
  }
}

/** 对新建会话执行短音素冒烟推理，确认该后端不会在运行期抛错或输出全零/NaN。 */
async function verifySessionSmoke(sess: ort.InferenceSession): Promise<boolean> {
  const voice = voiceBank.suspense ?? voiceBank.party;
  if (!voice || voice.length < STYLE_DIM) return true;
  const style = new Float32Array(STYLE_DIM);
  style.set(voice.subarray(0, STYLE_DIM));
  const feeds: Record<string, ort.Tensor> = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from([0n, 43n, 171n, 0n]), [1, 4]),
    style: new ort.Tensor('float32', style, [1, STYLE_DIM]),
    speed: new ort.Tensor('float32', Float32Array.of(1.0), [1]),
  };
  let output: Record<string, ort.Tensor> | null = null;
  try {
    const t0 = Date.now();
    output = await sess.run(feeds);
    const elapsed = Date.now() - t0;
    const outName = sess.outputNames[0] ?? 'waveform';
    const tensor = output[outName];
    if (!tensor || !(tensor.data instanceof Float32Array)) return false;
    return isValidWaveform(tensor.data) && elapsed < 5000;
  } catch {
    return false;
  } finally {
    disposeTensorRecord(feeds);
    if (output) disposeTensorRecord(output);
  }
}

/** 严格单目标 EP + 冒烟自检回退链：WebNN(NPU) -> WebNN(GPU) -> WebGPU -> WASM。 */
async function createSessionWithFallback(
  modelBytes: Uint8Array,
  wasmOnly = false,
): Promise<{ sess: ort.InferenceSession; backend: EdgeTtsBackend }> {
  const nav = navigator as Navigator & { ml?: unknown; gpu?: unknown };
  const candidates: Array<{ name: EdgeTtsBackend; eps: ort.InferenceSession.ExecutionProviderConfig[] }> = [];
  if (!wasmOnly) {
    if (nav.ml) {
      candidates.push({ name: 'webnn', eps: [{ name: 'webnn', deviceType: 'npu' }] });
      candidates.push({ name: 'webnn', eps: [{ name: 'webnn', deviceType: 'gpu' }] });
    }
    if (nav.gpu) {
      candidates.push({ name: 'webgpu', eps: ['webgpu'] });
    }
  }
  candidates.push({ name: 'wasm', eps: ['wasm'] });

  let lastErr: unknown = null;
  for (const c of candidates) {
    let sess: ort.InferenceSession | null = null;
    try {
      sess = await ort.InferenceSession.create(modelBytes, {
        executionProviders: c.eps,
        graphOptimizationLevel: 'all',
      });
      // 非 WASM 后端必须通过冒烟推理验证，杜绝“假就绪、真哑火”
      if (c.name !== 'wasm') {
        const ok = await verifySessionSmoke(sess);
        if (!ok) {
          await sess.release().catch(() => undefined);
          continue;
        }
      }
      return { sess, backend: c.name };
    } catch (err) {
      lastErr = err;
      if (sess) await sess.release().catch(() => undefined);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('端侧推理后端初始化失败');
}

async function ensureInitialized(wasmOnly = false): Promise<void> {
  if (session && activeBackend && (!wasmOnly || activeBackend === 'wasm')) {
    post({ type: 'ready', backend: activeBackend, cached: true });
    return;
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      post({ type: 'progress', percent: 2, stageZh: '正在检测运行时镜像与本地缓存…' });
      await configureOrtEnv();

      const [suspenseVoice, partyVoice] = await Promise.all([
        fetchAssetWithCache(VOICE_PATHS.suspense, { persistImmediately: true, minBytes: STYLE_DIM * 4 }),
        fetchAssetWithCache(VOICE_PATHS.party, { persistImmediately: true, minBytes: STYLE_DIM * 4 }),
      ]);
      voiceBank.suspense = new Float32Array(
        suspenseVoice.data.buffer,
        suspenseVoice.data.byteOffset,
        Math.floor(suspenseVoice.data.byteLength / 4),
      );
      voiceBank.party = new Float32Array(
        partyVoice.data.buffer,
        partyVoice.data.byteOffset,
        Math.floor(partyVoice.data.byteLength / 4),
      );

      let lastReported = 5;
      const reportProgress = (loaded: number, total: number) => {
        const ratio = total > 0 ? Math.min(1, loaded / total) : 0;
        const pct = Math.min(90, Math.round(5 + ratio * 85));
        if (pct - lastReported >= 2 || pct === 90) {
          lastReported = pct;
          post({
            type: 'progress',
            percent: pct,
            stageZh: total > 0 ? `正在下载模型（${Math.round(loaded / 1048576)} / ${Math.round(total / 1048576)} 兆）…` : '正在下载模型…',
          });
        }
      };

      post({ type: 'progress', percent: 5, stageZh: '正在下载端侧中文语音模型…' });
      let model = await fetchAssetWithCache(MODEL_REL_PATH, { minBytes: 1024 * 1024, onProgress: reportProgress });

      post({ type: 'progress', percent: 94, stageZh: '正在初始化与自检硬件加速引擎…' });
      let created: { sess: ort.InferenceSession; backend: EdgeTtsBackend };
      try {
        created = await createSessionWithFallback(model.data, wasmOnly);
      } catch (firstErr) {
        if (!model.fromCache) throw firstErr;
        await deleteCacheEntrySafe(MODEL_REL_PATH);
        lastReported = 5;
        post({ type: 'progress', percent: 5, stageZh: '本地缓存校验异常，正在重新下载…' });
        model = await fetchAssetWithCache(MODEL_REL_PATH, { skipCache: true, minBytes: 1024 * 1024, onProgress: reportProgress });
        post({ type: 'progress', percent: 94, stageZh: '正在重新初始化推理引擎…' });
        created = await createSessionWithFallback(model.data, wasmOnly);
      }

      if (!model.fromCache) {
        await putCacheSafe(MODEL_REL_PATH, model.data);
      }

      session = created.sess;
      activeBackend = created.backend;
      post({ type: 'progress', percent: 100, stageZh: '端侧语音已就绪' });
      post({ type: 'ready', backend: activeBackend, cached: model.fromCache });
    } catch (err) {
      initPromise = null;
      const msg = err instanceof Error ? err.message : '未知错误';
      post({ type: 'error', messageZh: `端侧模型加载失败，已自动保持默认剧场语音（${msg}）` });
    }
  })();

  return initPromise;
}

async function runInferenceOnce(sess: ort.InferenceSession, tokenIds: number[], voice: Float32Array, speed: number): Promise<Float32Array | null> {
  const padded = new BigInt64Array(tokenIds.length + 2);
  padded[0] = 0n;
  for (let i = 0; i < tokenIds.length; i += 1) {
    padded[i + 1] = BigInt(tokenIds[i]!);
  }
  padded[padded.length - 1] = 0n;

  const maxRow = Math.max(0, Math.floor(voice.length / STYLE_DIM) - 1);
  const row = Math.min(tokenIds.length, maxRow);
  const style = new Float32Array(STYLE_DIM);
  style.set(voice.subarray(row * STYLE_DIM, (row + 1) * STYLE_DIM));

  const feeds: Record<string, ort.Tensor> = {
    input_ids: new ort.Tensor('int64', padded, [1, padded.length]),
    style: new ort.Tensor('float32', style, [1, STYLE_DIM]),
    speed: new ort.Tensor('float32', Float32Array.of(speed), [1]),
  };
  let output: Record<string, ort.Tensor> | null = null;
  try {
    output = await sess.run(feeds);
    const outName = sess.outputNames[0] ?? 'waveform';
    const tensor = output[outName];
    if (!tensor || !(tensor.data instanceof Float32Array) || !isValidWaveform(tensor.data)) return null;
    const pcm = new Float32Array(tensor.data.length);
    pcm.set(tensor.data);
    return pcm;
  } finally {
    disposeTensorRecord(feeds);
    if (output) disposeTensorRecord(output);
  }
}

async function runSynthesizeSerial(reqId: number, text: string, persona: VoicePersona, speed = 0.96) {
  if (reqId < latestSynthId) {
    post({ type: 'error', requestId: reqId, messageZh: '已被新播报覆盖' });
    return;
  }
  try {
    if (!session) await ensureInitialized(false);
    if (!session || reqId < latestSynthId) {
      post({ type: 'error', requestId: reqId, messageZh: '端侧语音未就绪或已取消' });
      return;
    }
    const tokenIds = textToKokoroTokenIds(text);
    if (tokenIds.length === 0) {
      post({ type: 'error', requestId: reqId, messageZh: '无可合成音素' });
      return;
    }
    const voice = voiceBank[persona] ?? voiceBank.suspense;
    if (!voice || voice.length < STYLE_DIM) {
      post({ type: 'error', requestId: reqId, messageZh: '缺少音色向量' });
      return;
    }

    let pcm: Float32Array | null = null;
    try {
      pcm = await runInferenceOnce(session, tokenIds, voice, speed);
    } catch {
      pcm = null;
    }

    // 非 WASM 后端运行期异常或输出无效波形：自动降级重建 WASM 会话重试一次
    if (!pcm && activeBackend && activeBackend !== 'wasm') {
      try {
        await session.release();
      } catch {
        /* 忽略 */
      }
      session = null;
      activeBackend = null;
      initPromise = null;
      await ensureInitialized(true);
      if (session && reqId >= latestSynthId) {
        pcm = await runInferenceOnce(session, tokenIds, voice, speed);
      }
    }

    if (!pcm) {
      post({ type: 'error', requestId: reqId, messageZh: '未输出有效音频波形' });
      return;
    }
    post({ type: 'audio', requestId: reqId, pcm, sampleRate: SAMPLE_RATE }, [pcm.buffer]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '推理失败';
    post({ type: 'error', requestId: reqId, messageZh: msg });
  }
}

async function runClearCacheSerial() {
  try {
    if ('caches' in self) await caches.delete(CACHE_NAME);
  } catch {
    /* 忽略 */
  }
  try {
    await session?.release();
  } catch {
    /* 忽略 */
  }
  session = null;
  activeBackend = null;
  initPromise = null;
  voiceBank.suspense = undefined;
  voiceBank.party = undefined;
  post({ type: 'cache_cleared' });
}

const enqueueOp = (task: () => Promise<void>) => {
  opChain = opChain.then(task, task);
};

self.onmessage = (ev: MessageEvent<WorkerInMessage>) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.type === 'init') {
    enqueueOp(() => ensureInitialized(false));
  } else if (msg.type === 'synthesize') {
    latestSynthId = Math.max(latestSynthId, msg.requestId);
    enqueueOp(() => runSynthesizeSerial(msg.requestId, msg.text, msg.persona, msg.speed));
  } else if (msg.type === 'clear_cache') {
    latestSynthId += 1;
    enqueueOp(() => runClearCacheSerial());
  }
};
