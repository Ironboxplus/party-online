/**
 * 免费大模型推理客户端（支持硅基流动免费 Qwen/Qwen3.5-4B 与智谱 BigModel 免费 -flash 双通道，架构级零扣费硬锁 + 并发闸门 + 自动故障回退）。
 *
 * 安全与防扣费保证：
 * - 严格白名单：硅基流动仅允许免费 `Qwen/Qwen3.5-4B`，智谱仅允许 0 元免费 `-flash` 系列，拒绝一切收费模型；
 * - 绝不传递 `tools` / `web_search` 等任何可能产生工具调用费用的参数；
 * - 优先使用 `SILICONFLOW_API_KEY`（`Qwen/Qwen3.5-4B`，同时覆盖文本与多模态看图猜词），未配置时回退 `GLM_API_KEY`；
 * - 全局并发信号量（默认最多 2 个并发在途）+ 严格超时，任何网络错误 / 未配 Key / 限流均静默返回 null，绝不卡局；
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
export type FreeLlmProvider = 'siliconflow' | 'glm';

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
  readonly maxConcurrent?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface TextJsonRequest {
  readonly difficulty: BotDifficulty;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly timeoutMs?: number;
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

export class FreeGlmClient {
  private readonly provider: FreeLlmProvider;
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly maxConcurrent: number;
  private readonly fetchImpl: typeof fetch;
  private inFlight = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(options: FreeGlmClientOptions = {}) {
    const sfEnvKey = (process.env.SILICONFLOW_API_KEY ?? '').trim();
    const glmEnvKey = (process.env.GLM_API_KEY ?? '').trim();

    if (options.provider === 'siliconflow') {
      this.provider = 'siliconflow';
      const rawKey = (options.apiKey ?? sfEnvKey).trim();
      this.apiKey = rawKey.length > 0 ? rawKey : null;
      this.baseUrl = (options.baseUrl ?? process.env.SILICONFLOW_BASE_URL ?? DEFAULT_SILICONFLOW_BASE_URL).replace(/\/+$/, '');
    } else if (options.provider === 'glm' || options.apiKey !== undefined) {
      this.provider = 'glm';
      const rawKey = (options.apiKey ?? glmEnvKey).trim();
      this.apiKey = rawKey.length > 0 ? rawKey : null;
      this.baseUrl = (options.baseUrl ?? process.env.GLM_BASE_URL ?? DEFAULT_GLM_BASE_URL).replace(/\/+$/, '');
    } else if (sfEnvKey.length > 0) {
      this.provider = 'siliconflow';
      this.apiKey = sfEnvKey;
      this.baseUrl = (options.baseUrl ?? process.env.SILICONFLOW_BASE_URL ?? DEFAULT_SILICONFLOW_BASE_URL).replace(/\/+$/, '');
    } else {
      this.provider = 'glm';
      this.apiKey = glmEnvKey.length > 0 ? glmEnvKey : null;
      this.baseUrl = (options.baseUrl ?? process.env.GLM_BASE_URL ?? DEFAULT_GLM_BASE_URL).replace(/\/+$/, '');
    }

    const defaultConcurrent = this.provider === 'siliconflow' ? 3 : 2;
    this.maxConcurrent = Math.max(1, Math.min(4, Math.trunc(options.maxConcurrent ?? defaultConcurrent)));
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getProvider(): FreeLlmProvider {
    return this.provider;
  }

  isConfigured(): boolean {
    return this.apiKey !== null;
  }

  private async acquireSlot(): Promise<boolean> {
    if (this.inFlight < this.maxConcurrent) {
      this.inFlight += 1;
      return true;
    }
    if (this.waiters.length >= 12) return false;
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    return true;
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
      return;
    }
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  private modelsForDifficulty(difficulty: BotDifficulty): readonly FreeGlmModel[] {
    if (this.provider === 'siliconflow') {
      return FREE_SILICONFLOW_MODELS;
    }
    if (difficulty === 'master') {
      return ['glm-4.5-flash', 'glm-4-flash-250414', 'glm-4-flash'];
    }
    if (difficulty === 'rookie') {
      return ['glm-4-flash-250414', 'glm-4-flash'];
    }
    return ['glm-4-flash-250414', 'glm-4-flash'];
  }

  async completeJson(req: TextJsonRequest): Promise<Record<string, unknown> | null> {
    if (!this.apiKey) return null;
    const models = this.modelsForDifficulty(req.difficulty);
    const defaultTimeout =
      this.provider === 'siliconflow'
        ? req.difficulty === 'master'
          ? 35_000
          : 28_000
        : req.difficulty === 'master'
          ? 12_000
          : 8_000;
    const timeoutMs = req.timeoutMs ?? defaultTimeout;
    const temperature = req.difficulty === 'rookie' ? 0.9 : req.difficulty === 'master' ? 0.6 : 0.72;

    const acquired = await this.acquireSlot();
    if (!acquired) return null;
    try {
      for (const model of models) {
        if (!isAllowedFreeGlmModel(model)) continue;
        const body: Record<string, unknown> = {
          model,
          temperature,
          messages: [
            { role: 'system', content: req.systemPrompt },
            { role: 'user', content: req.userPrompt },
          ],
        };
        if (this.provider === 'siliconflow') {
          const wantThink = req.difficulty === 'master';
          body.enable_thinking = wantThink;
          if (wantThink) body.thinking_budget = 256;
          body.max_tokens = wantThink ? 520 : 240;
        } else {
          const isReasoning = model === 'glm-4.5-flash' || model === 'glm-4.7-flash';
          body.max_tokens = isReasoning ? 520 : 220;
          if (isReasoning && req.difficulty !== 'master') {
            body.thinking = { type: 'disabled' };
          }
        }
        const content = await this.postChat(body, timeoutMs);
        if (!content) continue;
        const parsed = extractJsonObject(content);
        if (parsed) return parsed;
      }
      return null;
    } finally {
      this.releaseSlot();
    }
  }

  async guessImage(req: VisionGuessRequest): Promise<string | null> {
    if (!this.apiKey) return null;
    const timeoutMs = req.timeoutMs ?? (this.provider === 'siliconflow' ? 28_000 : 8_000);
    const visionModels: readonly FreeGlmModel[] =
      this.provider === 'siliconflow' ? FREE_SILICONFLOW_MODELS : FREE_GLM_VISION_MODELS;

    const acquired = await this.acquireSlot();
    if (!acquired) return null;
    try {
      for (const model of visionModels) {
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
        if (this.provider === 'siliconflow') {
          body.enable_thinking = false;
        }
        const content = await this.postChat(body, timeoutMs);
        const cleaned = content ? stripThinkBlocks(content) : '';
        if (cleaned.length > 0) {
          return cleaned;
        }
      }
      return null;
    } finally {
      this.releaseSlot();
    }
  }

  private async postChat(body: Record<string, unknown>, timeoutMs: number): Promise<string | null> {
    if (!this.apiKey) return null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const content = data?.choices?.[0]?.message?.content;
      return typeof content === 'string' && content.trim().length > 0 ? content : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
