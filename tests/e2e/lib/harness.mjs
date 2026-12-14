/**
 * 三浏览器 E2E 与真实 LiveKit 音频轨测试底座（纯 ESM，零污染根 pnpm-lock.yaml）。
 *
 * 特性：
 * - 直接导入构建后的 apps/server/dist/index.js 启动真实同源 HTTP + WS 服务（托管 apps/web/dist）；
 * - 支持通过 PLAYWRIGHT_MODULE_PATH 从独立 CI 缓存目录加载 playwright；
 * - 为每位玩家创建独立 BrowserContext（隔离 sessionStorage 与模拟麦克风音频流）；
 * - 统一采集 console.error / pageerror 与只读语音诊断钩子 window.__PARTY_ONLINE_VOICE_DEBUG__。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..', '..');
export const SERVER_DIST_ENTRY = path.join(
  REPO_ROOT,
  'apps',
  'server',
  'dist',
  'index.js',
);
export const WEB_DIST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'dist');

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 加载 Playwright 模块：优先从 PLAYWRIGHT_MODULE_PATH（CI 独立安装目录）解析，
 * 避免修改仓库唯一 pnpm-lock.yaml。
 */
export async function loadPlaywright() {
  const explicitDir = process.env.PLAYWRIGHT_MODULE_PATH?.trim();
  if (explicitDir) {
    const anchor = path.resolve(explicitDir, 'package.json');
    const req = createRequire(anchor);
    return req('playwright');
  }

  try {
    return await import('playwright');
  } catch {
    const req = createRequire(import.meta.url);
    return req('playwright');
  }
}

export async function waitUntil(
  fn,
  { timeoutMs = 15_000, intervalMs = 120, label = 'condition' } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError
    ? ` (last error: ${lastError instanceof Error ? lastError.message : String(lastError)})`
    : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

export function isLiveKitEnvConfigured() {
  return Boolean(
    process.env.LIVEKIT_URL &&
      process.env.LIVEKIT_API_KEY &&
      process.env.LIVEKIT_API_SECRET,
  );
}

/**
 * 启动真实后端服务并托管已构建的 apps/web/dist。
 */
export async function startE2eServer(options = {}) {
  if (!fs.existsSync(SERVER_DIST_ENTRY)) {
    throw new Error(
      `服务端构建产物不存在：${SERVER_DIST_ENTRY}，请先执行 pnpm build`,
    );
  }
  const webIndex = path.join(WEB_DIST_DIR, 'index.html');
  if (!fs.existsSync(webIndex)) {
    throw new Error(
      `前端构建产物不存在：${webIndex}，请先构建 apps/web`,
    );
  }

  const serverModule = await import(pathToFileURL(SERVER_DIST_ENTRY).href);
  const { createAppServer } = serverModule;

  const voiceConfig =
    options.voiceConfig ??
    (isLiveKitEnvConfigured()
      ? {
          livekitUrl: process.env.LIVEKIT_URL,
          livekitApiHost: process.env.LIVEKIT_API_HOST,
          apiKey: process.env.LIVEKIT_API_KEY,
          apiSecret: process.env.LIVEKIT_API_SECRET,
          tokenTtlSeconds: 600,
        }
      : undefined);

  const server = createAppServer({
    port: 0,
    host: '127.0.0.1',
    staticWebDir: WEB_DIST_DIR,
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? 15_000,
    timing: {
      gcIntervalMs: 0,
      ...options.timing,
    },
    voiceConfig,
    fixedDealProvider: options.fixedDealProvider,
    classicWerewolfOptions: options.classicWerewolfOptions,
    avalonOptions: options.avalonOptions,
    bubbleBattleOptions: options.bubbleBattleOptions,
    megaMinesweeperOptions: options.megaMinesweeperOptions,
    spyfallOptions: options.spyfallOptions,
    drawGuessOptions: options.drawGuessOptions,
    dashboardToken: options.dashboardToken,
    dashboardSseIntervalMs: options.dashboardSseIntervalMs,
    rng: options.rng,
  });

  const info = await server.start();
  return { server, info };
}

/**
 * 启动带模拟麦克风音频流的无头 Chromium。
 */
export async function launchAudioChromium() {
  const pw = await loadPlaywright();
  const browser = await pw.chromium.launch({
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-dev-shm-usage',
      '--no-sandbox',
    ],
  });
  return browser;
}

/**
 * 创建隔离的浏览器玩家上下文（独立 sessionStorage、麦克风授权与错误收集）。
 */
export async function createPlayerSession(
  browser,
  {
    baseUrl,
    name,
    viewport = { width: 1280, height: 800 },
  },
) {
  const origin = new URL(baseUrl).origin;
  const context = await browser.newContext({
    viewport,
    permissions: ['microphone'],
  });
  await context.grantPermissions(['microphone'], { origin });

  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err instanceof Error ? err.message : String(err));
  });

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('nickname-input').waitFor({ state: 'visible', timeout: 15_000 });

  const handle = {
    name,
    context,
    page,
    viewport,
    consoleErrors,
    pageErrors,

    async readVoiceDebug() {
      return page.evaluate(() => window.__PARTY_ONLINE_VOICE_DEBUG__ ?? null);
    },

    async waitForVoiceDebug(
      predicate,
      { timeoutMs = 15_000, intervalMs = 150, label = `${name} voice debug` } = {},
    ) {
      let lastSnapshot = null;
      return waitUntil(
        async () => {
          lastSnapshot = await handle.readVoiceDebug();
          if (lastSnapshot && predicate(lastSnapshot)) {
            return lastSnapshot;
          }
          return false;
        },
        {
          timeoutMs,
          intervalMs,
          label: `${label} (last=${JSON.stringify(lastSnapshot)})`,
        },
      );
    },

    async assertNoHorizontalOverflow(maxWidth = viewport.width) {
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(
        dims.scrollWidth <= maxWidth,
        `${name} 出现横向溢出：scrollWidth=${dims.scrollWidth} > ${maxWidth} (clientWidth=${dims.clientWidth})`,
      );
    },

    assertZeroErrors() {
      assert.deepEqual(
        pageErrors,
        [],
        `${name} 产生未捕获 pageerror: ${pageErrors.join(' | ')}`,
      );
      assert.deepEqual(
        consoleErrors,
        [],
        `${name} 产生 console.error: ${consoleErrors.join(' | ')}`,
      );
    },

    async close() {
      await context.close().catch(() => {});
    },
  };

  return handle;
}

export async function createRoomViaUi(player, { nickname, gameId }) {
  await player.page.getByTestId('nickname-input').fill(nickname);
  await player.page.getByTestId(`create-room-${gameId}`).click();
  const badge = player.page.getByTestId('room-code-badge');
  await badge.waitFor({ state: 'visible', timeout: 15_000 });
  const text = (await badge.innerText()).trim().toUpperCase();
  const match = text.match(/[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}/);
  assert.ok(match, `未能从 room-code-badge 提取 4 位房间码，实际文本：${text}`);
  return match[0];
}

export async function joinRoomViaUi(player, { nickname, roomCode }) {
  await player.page.getByTestId('nickname-input').fill(nickname);
  await player.page.getByTestId('room-code-input').fill(roomCode);
  await player.page.getByTestId('join-room-btn').click();
  const badge = player.page.getByTestId('room-code-badge');
  await badge.waitFor({ state: 'visible', timeout: 15_000 });
  await waitUntil(
    async () => (await badge.innerText()).toUpperCase().includes(roomCode),
    { timeoutMs: 10_000, label: `${player.name} roomCode=${roomCode}` },
  );
}
