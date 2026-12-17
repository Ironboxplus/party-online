/**
 * 陪玩大模型推理客户端：
 * - 优先使用用户自建 OpenAI 兼容端点（`CUSTOM_LLM_BASE_URL` + `CUSTOM_LLM_API_KEY`，支持 `CUSTOM_LLM_MODEL=auto` 自动探测 `/models`，换模型免重启）；
 * - 主通道不可达/超时或自建纯文本模型遇到看图猜词时，自动故障转移至智谱免费 `-flash` / `glm-4v-flash`；
 * - 商业云通道（硅基流动 / 智谱）保持架构级 0 元免费白名单硬锁，绝不触发收费模型或收费工具；
 * - 绝不在任何日志或错误中打印 API Key。
 */

import type { BotDifficulty } from '@online/shared';

export const FREE_SILICONFLOW_MODELS = ['Qwen/Qwen3.5-4B'] as const;

export const FREE_GLM_TEXT_MODELS = [
  'glm-4-flash-250414',
  'glm-4-flash',
  'glm-4.5-flash',
  'glm-4.7-flash',
] as const;

export const FREE_GLM_VISION_MODELS = ['glm-4v-flash', 'glm-4.6v-flash'] as const;

export type FreeSiliconFlowModel = (typeof FREE_SILICONFLOW_MODELS)[number];
export type FreeGlmTextModel = (typeof FREE_GLM_TEXT_MODELS)[number];
export type FreeGlmVisionModel = (typeof FREE_GLM_VISION_MODELS)[number];
export type FreeGlmModel = FreeSiliconFlowModel | FreeGlmTextModel | FreeGlmVisionModel;
export type FreeLlmProvider = 'custom' | 'siliconflow' | 'glm';

const ALL_FREE_MODELS = new Set<string>([
  ...FREE_SILICONFLOW_MODELS,
  ...FREE_GLM_TEXT_MODELS,
  ...FREE_GLM_VISION_MODELS,
]);

export function isAllowedFreeGlmModel(model: string): model is FreeGlmModel {
  return ALL_FREE_MODELS.has(model);
}

export interface FreeGlmClientOptions {
  readonly provider?: FreeLlmProvider;
  readonly apiKey?: string | null;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly fallbackGlmApiKey?: string | null;
  readonly maxConcurrent?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface TextJsonRequest {
  readonly difficulty: BotDifficulty;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly timeoutMs?: number;
  /** 必做动作（投票/提名/技能）设为 high，优先于普通闲聊反应拿到推理槽，杜绝倒计时内漏投。 */
  readonly priority?: 'high' | 'normal';
}

export interface VisionGuessRequest {
  readonly pngDataUrl: string;
  readonly prompt: string;
  readonly timeoutMs?: number;
}

const DEFAULT_SILICONFLOW_BASE_URL = 'https://api.siliconflow.cn/v1';
const DEFAULT_GLM_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4';

/** 剥离推理模型可能附带的 <think>...</think> 思考块。 */
function stripThinkBlocks(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/** 从模型输出中宽容提取 JSON 对象（兼容 <think> 思考块、```json 代码块或前后杂文）。 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = stripThinkBlocks(raw);
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const CUSTOM_MODEL_CACHE_TTL_MS = 60_000;

export class FreeGlmClient {
  private readonly provider: FreeLlmProvider;
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly configuredModel: string;
  private readonly fallbackGlmApiKey: string | null;
  private readonly fallbackGlmBaseUrl: string;
  private readonly maxConcurrent: number;
  private readonly fetchImpl: typeof fetch;
  private cachedCustomModel: { readonly id: string; readonly fetchedAt: number } | null = null;
  private inFlight = 0;
  private readonly waiters: Array<{
    readonly priority: 'high' | 'normal';
    readonly resolve: (granted: boolean) => void;
    timer: ReturnType<typeof setTimeout> | null;
  }> = [];

  constructor(options: FreeGlmClientOptions = {}) {
    const customEnvUrl = (process.env.CUSTOM_LLM_BASE_URL ?? '').trim();
    const customEnvKey = (process.env.CUSTOM_LLM_API_KEY ?? '').trim();
    const customEnvModel = (process.env.CUSTOM_LLM_MODEL ?? 'auto').trim();
    const sfEnvKey = (process.env.SILICONFLOW_API_KEY ?? '').trim();
    const glmEnvKey = (process.env.GLM_API_KEY ?? '').trim();

    if (options.provider === 'custom') {
      this.provider = 'custom';
      this.baseUrl = (options.baseUrl ?? customEnvUrl).replace(/\/+$/, '');
      const rawKey = (options.apiKey ?? customEnvKey).trim();
      this.apiKey = rawKey.length > 0 ? rawKey : null;
      this.configuredModel = (options.model ?? customEnvModel).trim() || 'auto';
    } else if (options.provider === 'siliconflow') {
      this.provider = 'siliconflow';
      const rawKey = (options.apiKey ?? sfEnvKey).trim();
      this.apiKey = rawKey.length > 0 ? rawKey : null;
      this.baseUrl = (options.baseUrl ?? process.env.SILICONFLOW_BASE_URL ?? DEFAULT_SILICONFLOW_BASE_URL).replace(/\/+$/, '');
      this.configuredModel = '';
    } else if (options.provider === 'glm' || options.apiKey !== undefined) {
      this.provider = 'glm';
      const rawKey = (options.apiKey ?? glmEnvKey).trim();
      this.apiKey = rawKey.length > 0 ? rawKey : null;
      this.baseUrl = (options.baseUrl ?? process.env.GLM_BASE_URL ?? DEFAULT_GLM_BASE_URL).replace(/\/+$/, '');
      this.configuredModel = '';
    } else if (customEnvUrl.length > 0) {
      this.provider = 'custom';
      this.baseUrl = (options.baseUrl ?? customEnvUrl).replace(/\/+$/, '');
      this.apiKey = customEnvKey.length > 0 ? customEnvKey : null;
      this.configuredModel = (options.model ?? customEnvModel).trim() || 'auto';
    } else if (sfEnvKey.length > 0) {
      this.provider = 'siliconflow';
      this.apiKey = sfEnvKey;
      this.baseUrl = (options.baseUrl ?? process.env.SILICONFLOW_BASE_URL ?? DEFAULT_SILICONFLOW_BASE_URL).replace(/\/+$/, '');
      this.configuredModel = '';
    } else {
      this.provider = 'glm';
      this.apiKey = glmEnvKey.length > 0 ? glmEnvKey : null;
      this.baseUrl = (options.baseUrl ?? process.env.GLM_BASE_URL ?? DEFAULT_GLM_BASE_URL).replace(/\/+$/, '');
      this.configuredModel = '';
    }

    if (options.fallbackGlmApiKey !== undefined) {
      const fb = (options.fallbackGlmApiKey ?? '').trim();
      this.fallbackGlmApiKey = fb.length > 0 ? fb : null;
    } else if (options.apiKey === undefined && this.provider !== 'glm' && glmEnvKey.length > 0) {
      this.fallbackGlmApiKey = glmEnvKey;
    } else {
      this.fallbackGlmApiKey = null;
    }
    this.fallbackGlmBaseUrl = (process.env.GLM_BASE_URL ?? DEFAULT_GLM_BASE_URL).replace(/\/+$/, '');

    const defaultConcurrent = this.provider === 'siliconflow' ? 3 : 2;
    this.maxConcurrent = Math.max(1, Math.min(4, Math.trunc(options.maxConcurrent ?? defaultConcurrent)));
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getProvider(): FreeLlmProvider {
    return this.provider;
  }

  isConfigured(): boolean {
    if (this.provider === 'custom') {
      return this.baseUrl.length > 0 || this.fallbackGlmApiKey !== null;
    }
    return this.apiKey !== null || this.fallbackGlmApiKey !== null;
  }

  private async resolveCustomModel(forceRefresh = false): Promise<string | null> {
    if (!this.baseUrl) return null;
    if (!forceRefresh && this.configuredModel && this.configuredModel.toLowerCase() !== 'auto') {
      return this.configuredModel;
    }
    const now = Date.now();
    if (!forceRefresh && this.cachedCustomModel && now - this.cachedCustomModel.fetchedAt < CUSTOM_MODEL_CACHE_TTL_MS) {
      return this.cachedCustomModel.id;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5_000);
    try {
      const headers: Record<string, string> = {};
      if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
      const res = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers,
        signal: ctl.signal,
      });
      if (!res.ok) return this.cachedCustomModel?.id ?? (this.configuredModel !== 'auto' ? this.configuredModel : null);
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      const id = data?.data?.find((m) => typeof m?.id === 'string' && m.id.trim().length > 0)?.id?.trim() ?? null;
      if (id) {
        this.cachedCustomModel = { id, fetchedAt: Date.now() };
        return id;
      }
      return this.cachedCustomModel?.id ?? null;
    } catch {
      return this.cachedCustomModel?.id ?? (this.configuredModel !== 'auto' ? this.configuredModel : null);
    } finally {
      clearTimeout(timer);
    }
  }

  private async acquireSlot(priority: 'high' | 'normal' = 'normal', waitTimeoutMs = 20_000): Promise<boolean> {
    if (this.inFlight < this.maxConcurrent) {
      this.inFlight += 1;
      return true;
    }
    if (this.waiters.length >= 32) {
      if (priority !== 'high') return false;
      // 高优必做动作遇队满时淘汰队尾普通闲聊，确保投票/技能不被饿死
      let dropIdx = -1;
      for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
        if (this.waiters[i]?.priority === 'normal') {
          dropIdx = i;
          break;
        }
      }
      if (dropIdx === -1) return false;
      const [evicted] = this.waiters.splice(dropIdx, 1);
      if (evicted) {
        if (evicted.timer) clearTimeout(evicted.timer);
        evicted.resolve(false);
      }
    }
    return await new Promise<boolean>((resolve) => {
      const entry: {
        readonly priority: 'high' | 'normal';
        readonly resolve: (granted: boolean) => void;
        timer: ReturnType<typeof setTimeout> | null;
      } = { priority, resolve, timer: null };

      if (waitTimeoutMs > 0) {
        entry.timer = setTimeout(() => {
          const idx = this.waiters.indexOf(entry);
          if (idx !== -1) {
            this.waiters.splice(idx, 1);
            resolve(false);
          }
        }, waitTimeoutMs);
      }

      if (priority === 'high') {
        const firstNormal = this.waiters.findIndex((w) => w.priority === 'normal');
        if (firstNormal === -1) this.waiters.push(entry);
        else this.waiters.splice(firstNormal, 0, entry);
      } else {
        this.waiters.push(entry);
      }
    });
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) {
      if (next.timer) clearTimeout(next.timer);
      next.resolve(true);
      return;
    }
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  private async callGlmTextFallback(
    req: TextJsonRequest,
    temperature: number,
    apiKey: string,
    baseUrl: string,
    overrideTimeoutMs?: number,
  ): Promise<Record<string, unknown> | null> {
    const models: readonly FreeGlmTextModel[] =
      req.difficulty === 'master'
        ? ['glm-4-flash-250414', 'glm-4.5-flash', 'glm-4-flash']
        : ['glm-4-flash-250414', 'glm-4-flash'];
    const timeoutMs = overrideTimeoutMs ?? req.timeoutMs ?? (req.difficulty === 'master' ? 12_000 : 8_000);
    for (const model of models) {
      if (!isAllowedFreeGlmModel(model)) continue;
      const isReasoning = model === 'glm-4.5-flash' || model === 'glm-4.7-flash';
      const body: Record<string, unknown> = {
        model,
        temperature,
        max_tokens: isReasoning ? 520 : 220,
        messages: [
          { role: 'system', content: req.systemPrompt },
          { role: 'user', content: req.userPrompt },
        ],
      };
      if (isReasoning && req.difficulty !== 'master') {
        body.thinking = { type: 'disabled' };
      }
      const res = await this.postChatAt(baseUrl, apiKey, body, timeoutMs);
      if (!res.content) continue;
      const parsed = extractJsonObject(res.content);
      if (parsed) return parsed;
    }
    return null;
  }

  async completeJson(req: TextJsonRequest): Promise<Record<string, unknown> | null> {
    if (!this.isConfigured()) return null;
    const temperature = req.difficulty === 'rookie' ? 0.9 : req.difficulty === 'master' ? 0.6 : 0.72;
    const totalBudgetMs =
      req.timeoutMs ??
      (this.provider === 'custom'
        ? req.difficulty === 'master'
          ? 36_000
          : 28_000
        : this.provider === 'siliconflow'
          ? req.difficulty === 'master'
            ? 35_000
            : 28_000
          : req.difficulty === 'master'
            ? 12_000
            : 8_000);
    const startedAt = Date.now();
    const queueWaitMs = Math.max(1_000, totalBudgetMs - 2_500);

    const acquired = await this.acquireSlot(req.priority ?? 'normal', queueWaitMs);
    if (!acquired) return null;
    const remainingMs = (): number => totalBudgetMs - (Date.now() - startedAt);
    try {
      if (req.timeoutMs !== undefined && remainingMs() < 1_500) {
        return null;
      }
      if (this.provider === 'custom' && this.baseUrl) {
        // 给予充裕思考空间，同时通过 reasoning_budget_tokens 严格预留 640~768 token 给最终 JSON 回答，杜绝只思考不回答
        const maxTokens = req.difficulty === 'master' ? 3072 : req.difficulty === 'rookie' ? 1536 : 2560;
        const reasoningBudget = req.difficulty === 'master' ? 2304 : req.difficulty === 'rookie' ? 896 : 1792;
        let model = await this.resolveCustomModel(false);
        if (model) {
          const buildBody = (m: string): Record<string, unknown> => ({
            model: m,
            temperature,
            max_tokens: maxTokens,
            reasoning_budget_tokens: reasoningBudget,
            messages: [
              { role: 'system', content: req.systemPrompt },
              { role: 'user', content: req.userPrompt },
            ],
          });
          const primaryTimeout = Math.max(2_000, remainingMs());
          let result = await this.postChatAt(this.baseUrl, this.apiKey, buildBody(model), primaryTimeout);
          if (!result.content && (result.status === 400 || result.status === 404) && remainingMs() >= 2_000) {
            // 仅在 HTTP 400/404（模型名变更/下线）时强制刷新 /models 并重试，避免 HTTP 200 空答白白重拉 /models
            this.cachedCustomModel = null;
            const refreshed = await this.resolveCustomModel(true);
            if (refreshed && refreshed !== model && remainingMs() >= 2_000) {
              model = refreshed;
              result = await this.postChatAt(this.baseUrl, this.apiKey, buildBody(model), Math.max(2_000, remainingMs()));
            }
          }
          if (result.content) {
            const parsed = extractJsonObject(result.content);
            if (parsed) return parsed;
          }
        }
        if (this.fallbackGlmApiKey && remainingMs() >= 2_500) {
          return await this.callGlmTextFallback(
            req,
            temperature,
            this.fallbackGlmApiKey,
            this.fallbackGlmBaseUrl,
            Math.min(8_000, remainingMs()),
          );
        }
        return null;
      }

      if (this.provider === 'siliconflow' && this.apiKey) {
        const timeoutMs = Math.max(2_000, remainingMs());
        for (const model of FREE_SILICONFLOW_MODELS) {
          if (!isAllowedFreeGlmModel(model)) continue;
          const wantThink = req.difficulty === 'master';
          const body: Record<string, unknown> = {
            model,
            temperature,
            enable_thinking: wantThink,
            ...(wantThink ? { thinking_budget: 256 } : {}),
            max_tokens: wantThink ? 520 : 240,
            messages: [
              { role: 'system', content: req.systemPrompt },
              { role: 'user', content: req.userPrompt },
            ],
          };
          const result = await this.postChatAt(this.baseUrl, this.apiKey, body, timeoutMs);
          if (!result.content) continue;
          const parsed = extractJsonObject(result.content);
          if (parsed) return parsed;
        }
        if (this.fallbackGlmApiKey && remainingMs() >= 2_500) {
          return await this.callGlmTextFallback(
            req,
            temperature,
            this.fallbackGlmApiKey,
            this.fallbackGlmBaseUrl,
            Math.min(8_000, remainingMs()),
          );
        }
        return null;
      }

      if (this.apiKey) {
        return await this.callGlmTextFallback(req, temperature, this.apiKey, this.baseUrl, Math.max(2_000, remainingMs()));
      }
      return null;
    } finally {
      this.releaseSlot();
    }
  }

  private async callGlmVision(
    req: VisionGuessRequest,
    apiKey: string,
    baseUrl: string,
    timeoutMs: number,
  ): Promise<string | null> {
    for (const model of FREE_GLM_VISION_MODELS) {
      if (!isAllowedFreeGlmModel(model)) continue;
      const body: Record<string, unknown> = {
        model,
        temperature: 0.35,
        max_tokens: 48,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: req.pngDataUrl } },
              { type: 'text', text: req.prompt },
            ],
          },
        ],
      };
      const res = await this.postChatAt(baseUrl, apiKey, body, timeoutMs);
      const cleaned = res.content ? stripThinkBlocks(res.content) : '';
      if (cleaned.length > 0) return cleaned;
    }
    return null;
  }

  async guessImage(req: VisionGuessRequest): Promise<string | null> {
    if (!this.isConfigured()) return null;

    const acquired = await this.acquireSlot('normal', req.timeoutMs ?? 8_000);
    if (!acquired) return null;
    try {
      if (this.provider === 'custom') {
        // 自建纯文本模型不走图像请求，自动使用智谱免费视觉模型完成你画我猜看图猜词
        if (this.fallbackGlmApiKey) {
          return await this.callGlmVision(req, this.fallbackGlmApiKey, this.fallbackGlmBaseUrl, req.timeoutMs ?? 8_000);
        }
        return null;
      }
      if (this.provider === 'siliconflow' && this.apiKey) {
        const sfTimeout = req.timeoutMs ?? 28_000;
        for (const model of FREE_SILICONFLOW_MODELS) {
          if (!isAllowedFreeGlmModel(model)) continue;
          const body: Record<string, unknown> = {
            model,
            temperature: 0.35,
            max_tokens: 48,
            enable_thinking: false,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image_url', image_url: { url: req.pngDataUrl } },
                  { type: 'text', text: req.prompt },
                ],
              },
            ],
          };
          const res = await this.postChatAt(this.baseUrl, this.apiKey, body, sfTimeout);
          const cleaned = res.content ? stripThinkBlocks(res.content) : '';
          if (cleaned.length > 0) return cleaned;
        }
        if (this.fallbackGlmApiKey) {
          return await this.callGlmVision(req, this.fallbackGlmApiKey, this.fallbackGlmBaseUrl, req.timeoutMs ?? 8_000);
        }
        return null;
      }
      if (this.apiKey) {
        return await this.callGlmVision(req, this.apiKey, this.baseUrl, req.timeoutMs ?? 8_000);
      }
      return null;
    } finally {
      this.releaseSlot();
    }
  }

  private async postChatAt(
    baseUrl: string,
    apiKey: string | null,
    body: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<{ readonly status: number; readonly content: string | null }> {
    if (!baseUrl) return { status: 0, content: null };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const res = await this.fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      if (!res.ok) return { status: res.status, content: null };
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = data?.choices?.[0]?.message?.content;
      return {
        status: res.status,
        content: typeof content === 'string' && content.trim().length > 0 ? content : null,
      };
    } catch {
      return { status: 0, content: null };
    } finally {
      clearTimeout(timer);
    }
  }
}
