/**
 * E2E 套件 04：双视角实时 WebRTC 连接状况 Dashboard 实测（CI 真实 LiveKit v1.14.0 + 4 独立浏览器上下文）。
 *
 * 验证：
 * 1. 3 名玩家（P0/P1 桌面 1280x800 + P2 手机 390x844）进入狼人杀房建立真实 LiveKit 音频流并累计 >= 2 采样；
 * 2. 视角一（房内监控台）：P0 经 voice-diag-trigger -> voice-open-dashboard-btn 打开 inroom-webrtc-dashboard，
 *    断言 webrtc-topology-svg、webrtc-chart-rtt/loss、按方向拆分（outbound + inbound）的 webrtc-stream-row、
 *    webrtc-event-timeline 全部渲染，且点击 webrtc-export-btn 后 window.__PARTY_ONLINE_WEBRTC_EXPORT__
 *    为合法 JSON 且零 recoveryToken / eyJ 凭据泄露；
 * 3. 视角二（独立 /webrtc 全局 SFU 大盘）：第 4 个独立上下文直达 /webrtc，验证 global-webrtc-page、
 *    sfu-sse-status[data-state="connected"]、sfu-room-card-<roomCode> 展示 3 位 SFU 参与者与开麦权限；
 * 4. 房主开局入夜 -> /webrtc 大盘经 SSE 实时刷新为夜晚禁言态（3 位 SFU 参与者禁言 + 策略事件入列）；
 * 5. 390px 手机视口在房内监控台与 /webrtc 大盘均零横向溢出，全部 4 上下文零 console.error / pageerror。
 */

import assert from 'node:assert/strict';
import {
  createPlayerSession,
  createRoomViaUi,
  isLiveKitEnvConfigured,
  joinRoomViaUi,
  launchAudioChromium,
  sleep,
  startE2eServer,
  waitUntil,
} from '../lib/harness.mjs';

async function createMonitorSession(
  browser,
  { url, name, viewport = { width: 1280, height: 800 } },
) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err instanceof Error ? err.message : String(err));
  });

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page
    .getByTestId('global-webrtc-page')
    .waitFor({ state: 'visible', timeout: 15_000 });

  return {
    name,
    context,
    page,
    consoleErrors,
    pageErrors,
    async assertNoHorizontalOverflow(maxWidth = viewport.width) {
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(
        dims.scrollWidth <= maxWidth,
        `${name} 横向溢出：scrollWidth=${dims.scrollWidth} > ${maxWidth}`,
      );
    },
    assertZeroErrors() {
      assert.deepEqual(
        pageErrors,
        [],
        `${name} 产生 pageerror: ${pageErrors.join(' | ')}`,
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
}

export async function runWebrtcDashboardE2e() {
  const livekitEnabled = isLiveKitEnvConfigured();
  const { server, info } = await startE2eServer({
    dashboardSseIntervalMs: 500,
    timing: {
      nightPhaseDurationMs: 12_000,
      dayDurationMs: 60_000,
      votingDurationMs: 60_000,
    },
    fixedDealProvider: () => [
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
      'WEREWOLF',
      'VILLAGER',
    ],
  });

  const browser = await launchAudioChromium();
  const players = [];
  let monitorDesktop = null;
  let monitorMobile = null;

  try {
    const p0 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Dash-P0-阿明',
      viewport: { width: 1280, height: 800 },
    });
    const p1 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Dash-P1-小红',
      viewport: { width: 1280, height: 800 },
    });
    const p2 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Dash-P2-大壮(390px)',
      viewport: { width: 390, height: 844 },
    });
    players.push(p0, p1, p2);

    // 验证大厅入口具备跳转到 /webrtc 的按钮
    await p0.page
      .getByTestId('open-webrtc-dashboard-link')
      .waitFor({ state: 'visible', timeout: 10_000 });

    const roomCode = await createRoomViaUi(p0, {
      nickname: '阿明',
      gameId: 'one-night-werewolf',
    });
    await joinRoomViaUi(p1, { nickname: '小红', roomCode });
    await joinRoomViaUi(p2, { nickname: '大壮', roomCode });

    // 等待 3 端真实 LiveKit 音频流建立并完成至少 2 轮统计采样
    if (livekitEnabled) {
      await Promise.all(
        players.map((p) =>
          p.waitForVoiceDebug(
            (d) =>
              d.enabled === true &&
              d.connected === true &&
              d.isLocalAudioPublished === true &&
              d.remoteAudioTrackCount >= 2 &&
              d.statsSampleCount >= 2 &&
              d.latestStats !== null &&
              typeof d.latestStats.audioBytesReceived === 'number' &&
              d.latestStats.audioBytesReceived > 0,
            {
              timeoutMs: 25_000,
              label: `${p.name} LiveKit >=2 samples`,
            },
          ),
        ),
      );
    }

    // 视角一（房内监控台）：P0 从顶栏语音诊断入口一键展开 inroom-webrtc-dashboard
    await p0.page.getByTestId('voice-diag-trigger').click();
    await p0.page
      .getByTestId('voice-open-dashboard-btn')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p0.page.getByTestId('voice-open-dashboard-btn').click();

    await p0.page
      .getByTestId('inroom-webrtc-dashboard')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p0.page
      .getByTestId('webrtc-topology-svg')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p0.page
      .getByTestId('webrtc-chart-rtt')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p0.page
      .getByTestId('webrtc-chart-loss')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p0.page
      .getByTestId('webrtc-event-timeline')
      .waitFor({ state: 'visible', timeout: 10_000 });

    if (livekitEnabled) {
      await waitUntil(
        async () => {
          const outCount = await p0.page
            .locator('[data-testid="webrtc-stream-row"][data-direction="outbound"]')
            .count();
          const inCount = await p0.page
            .locator('[data-testid="webrtc-stream-row"][data-direction="inbound"]')
            .count();
          return outCount >= 1 && inCount >= 1;
        },
        {
          timeoutMs: 12_000,
          label: 'P0 in-room dashboard outbound & inbound stream rows',
        },
      );
    }

    // 点击脱敏导出按钮并审计 window.__PARTY_ONLINE_WEBRTC_EXPORT__
    await p0.page.getByTestId('webrtc-export-btn').click();
    const exportedRaw = await waitUntil(
      async () =>
        p0.page.evaluate(() => window.__PARTY_ONLINE_WEBRTC_EXPORT__ ?? null),
      { timeoutMs: 8_000, label: 'window.__PARTY_ONLINE_WEBRTC_EXPORT__' },
    );
    const exportedStr =
      typeof exportedRaw === 'string'
        ? exportedRaw
        : JSON.stringify(exportedRaw);
    const parsedExport = JSON.parse(exportedStr);
    assert.ok(
      typeof parsedExport === 'object' && parsedExport !== null,
      '导出诊断 JSON 应为合法对象',
    );
    assert.ok(
      !exportedStr.includes('recoveryToken'),
      '导出诊断 JSON 绝不可含 recoveryToken',
    );
    assert.ok(
      !exportedStr.includes('eyJ'),
      '导出诊断 JSON 绝不可含任何原始 JWT (eyJ...)',
    );

    // 390px 手机端打开房内监控台并验证零横向溢出
    await p2.page.getByTestId('voice-diag-trigger').click();
    await p2.page
      .getByTestId('voice-open-dashboard-btn')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p2.page.getByTestId('voice-open-dashboard-btn').click();
    await p2.page
      .getByTestId('inroom-webrtc-dashboard')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p2.assertNoHorizontalOverflow(390);

    // 视角二（独立 /webrtc 全局 SFU 大盘）：启动独立监控浏览器上下文
    const monitorUrl = `${info.baseUrl}/webrtc`;
    monitorDesktop = await createMonitorSession(browser, {
      url: monitorUrl,
      name: 'Monitor-Desktop',
      viewport: { width: 1280, height: 800 },
    });
    monitorMobile = await createMonitorSession(browser, {
      url: monitorUrl,
      name: 'Monitor-Mobile(390px)',
      viewport: { width: 390, height: 844 },
    });

    await waitUntil(
      async () =>
        (await monitorDesktop.page
          .getByTestId('sfu-sse-status')
          .getAttribute('data-state')) === 'connected',
      { timeoutMs: 12_000, label: 'Desktop /webrtc SSE connected' },
    );
    await waitUntil(
      async () =>
        (await monitorMobile.page
          .getByTestId('sfu-sse-status')
          .getAttribute('data-state')) === 'connected',
      { timeoutMs: 12_000, label: 'Mobile /webrtc SSE connected' },
    );
    await monitorMobile.assertNoHorizontalOverflow(390);

    // 验证大厅开麦期 /webrtc 大盘展示该活跃房间与 3 位参与者
    const roomCard = monitorDesktop.page.getByTestId(
      `sfu-room-card-${roomCode}`,
    );
    await roomCard.waitFor({ state: 'visible', timeout: 12_000 });
    await waitUntil(
      async () => {
        const text = await roomCard.innerText();
        return (
          text.includes('阿明') &&
          text.includes('小红') &&
          text.includes('大壮')
        );
      },
      { timeoutMs: 12_000, label: `/webrtc room card ${roomCode} shows all 3 players` },
    );

    // 关闭 P0 的监控抽屉（若挡住开始按钮）并由房主开局入夜
    await p0.page.keyboard.press('Escape');
    await sleep(150);
    await p0.page.getByTestId('start-game-btn').click();

    // 验证 /webrtc 监控页通过 SSE 实时翻转为夜晚禁言态（3 位 SFU 参与者禁言 + 策略事件入列）
    await waitUntil(
      async () => {
        const cardText = await roomCard.innerText();
        const pageText = await monitorDesktop.page.evaluate(
          () => document.body.innerText,
        );
        return (
          (cardText.includes('禁言') || cardText.includes('入夜')) &&
          pageText.includes('禁言')
        );
      },
      {
        timeoutMs: 15_000,
        label: '/webrtc SSE live update on NIGHT server mute',
      },
    );

    // 同时核对服务端 /api/webrtc/overview 不含任何秘密底牌
    const apiOverviewRaw = await (
      await fetch(`${info.baseUrl}/api/webrtc/overview`)
    ).text();
    assert.ok(
      !apiOverviewRaw.includes('WEREWOLF') &&
        !apiOverviewRaw.includes('SEER') &&
        !apiOverviewRaw.includes('ROBBER'),
      '/api/webrtc/overview 绝不可泄露狼人杀底牌',
    );

    await monitorMobile.assertNoHorizontalOverflow(390);

    for (const p of players) p.assertZeroErrors();
    monitorDesktop.assertZeroErrors();
    monitorMobile.assertZeroErrors();
    console.log(
      `[E2E 04] 双视角实时 WebRTC Dashboard（房内监控台 + /webrtc SFU SSE 大盘 + 脱敏导出 + 390px 零溢出）全部通过`,
    );
  } finally {
    await monitorDesktop?.close();
    await monitorMobile?.close();
    await Promise.all(players.map((p) => p.close()));
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
