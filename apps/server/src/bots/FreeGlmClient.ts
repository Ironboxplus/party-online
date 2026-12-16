/**
 * 智谱 BigModel 纯免费模型客户端（架构级零扣费硬锁 + 并发闸门 + 自动故障回退）。
 *
 * 安全与防扣费保证：
 * - 严格白名单：仅允许调用官方文档标注 0 元免费的 `-flash` 系列模型，拒绝任何 `-air`/`-plus`/`-max` 模型；
 * - 绝不传递 `tools` / `web_search` 等任何可能产生工具调用费用的参数；
 * - 全局并发信号量（默认最多 2 个并发在途）+ 429 自动切换备选免费模型 + 严格超时，
 *   任何网络错误 / 未配 Key / 限流均静默返回 null，由各游戏驱动平滑回退本地启发式规则，绝不卡局；
 * - 绝不在任何日志或错误中打印 API Key。
 */

import type { BotDifficulty } from '@online/shared';

export const FREE_GLM_TEXT_MODELS = [
  'glm-4-flash-250414',
  'glm-4-flash',
  'glm-4.5-flash',
  'glm-4.7-flash',
] as const;

export const FREE_GLM_VISION_MODELS = ['glm-4v-flash', 'glm-4.6v-flash'] as const;

export type FreeGlmTextModel = (typeof FREE_GLM_TEXT_MODELS)[number];
export type FreeGlmVisionModel = (typeof FREE_GLM_VISION_MODELS)[number];
export type FreeGlmModel = FreeGlmTextModel | FreeGlmVisionModel;

const ALL_FREE_MODELS = new Set<string>([...FREE_GLM_TEXT_MODELS, ...FREE_GLM_VISION_MODELS]);

export function isAllowedFreeGlmModel(model: string): model is FreeGlmModel {
  return ALL_FREE_MODELS.has(model);
}

export interface FreeGlmClientOptions {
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

const DEFAULT_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4';

/** 从模型输出中宽容提取 JSON 对象（兼容 ```json 代码块或前后杂文）。 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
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
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly maxConcurrent: number;
  private readonly fetchImpl: typeof fetch;
  private inFlight = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(options: FreeGlmClientOptions = {}) {
    const rawKey = (options.apiKey ?? process.env.GLM_API_KEY ?? '').trim();
    this.apiKey = rawKey.length > 0 ? rawKey : null;
    this.baseUrl = (options.baseUrl ?? process.env.GLM_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.maxConcurrent = Math.max(1, Math.min(4, Math.trunc(options.maxConcurrent ?? 2)));
    this.fetchImpl = options.fetchImpl ?? fetch;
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

  private modelsForDifficulty(difficulty: BotDifficulty): readonly FreeGlmTextModel[] {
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
    const timeoutMs = req.timeoutMs ?? (req.difficulty === 'master' ? 11_000 : 7_500);
    const temperature = req.difficulty === 'rookie' ? 0.92 : req.difficulty === 'master' ? 0.55 : 0.72;

    const acquired = await this.acquireSlot();
    if (!acquired) return null;
    try {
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
    const timeoutMs = req.timeoutMs ?? 7_500;

    const acquired = await this.acquireSlot();
    if (!acquired) return null;
    try {
      for (const model of FREE_GLM_VISION_MODELS) {
        if (!isAllowedFreeGlmModel(model)) continue;
        const content = await this.postChat(
          {
            model,
            temperature: 0.4,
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
          },
          timeoutMs,
        );
        if (content && content.trim().length > 0) {
          return content.trim();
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
