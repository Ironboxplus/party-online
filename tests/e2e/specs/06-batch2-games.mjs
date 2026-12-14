/**
 * E2E 套件 06：Batch 2 三款新游戏全链路 + 手机/电脑双端操控 + 身份焦点条与点击说明浮层实测：
 * 1. 火拼泡泡龙（bubble-battle）：2 浏览器（桌面 + 390px 手机），教程、难度切换、Canvas 渲染、换泡/瞄准/发射、音效切换、390px 零溢出；
 * 2. 大屏多人竞技扫雷（mega-minesweeper）：2 浏览器（桌面 + 390px 手机），教程、共享阵地战 Canvas 翻格占领计分、手机三态触控工具栏（翻开/插旗/拖动）+ 缩放控制、零溢出；
 * 3. 阿瓦隆（avalon）：5 浏览器（4 桌面 + 1 手机 390px），教程、身份焦点条与点击圆章弹出说明浮层、完整 3 轮任务蓝方获胜 + 蓝方禁投失败 + 终局刺客刺中梅林逆转 + 投票历史矩阵 + 返回大厅 + 390px 零溢出。
 */

import assert from 'node:assert/strict';
import {
  createPlayerSession,
  createRoomViaUi,
  joinRoomViaUi,
  launchAudioChromium,
  sleep,
  startE2eServer,
  waitUntil,
} from '../lib/harness.mjs';

async function waitForTestIdAttr(player, testId, attr, expected, timeoutMs = 20_000) {
  const loc = player.page.getByTestId(testId);
  await loc.waitFor({ state: 'visible', timeout: timeoutMs });
  return waitUntil(
    async () => {
      const val = await loc.getAttribute(attr);
      return val === expected ? val : false;
    },
    { timeoutMs, label: `${player.name} ${testId}[${attr}=${expected}]` },
  );
}

async function verifyLobbyGuide(player, gameId, checkMobileWidth = null) {
  await player.page.getByTestId(`lobby-guide-${gameId}`).click();
  await player.page.getByTestId('game-guide-sheet').waitFor({ state: 'visible', timeout: 10_000 });
  const id = await player.page.getByTestId('game-guide-sheet').getAttribute('data-game-id');
  assert.equal(id, gameId);
  for (const tab of ['steps', 'roles', 'rules', 'voice']) {
    await player.page.getByTestId(`game-guide-tab-${tab}`).click();
  }
  if (checkMobileWidth) {
    await player.assertNoHorizontalOverflow(checkMobileWidth);
  }
  await player.page.getByTestId('game-guide-close').click();
  await player.page.getByTestId('game-guide-sheet').waitFor({ state: 'hidden', timeout: 10_000 });
}

async function verifyBubbleBattleE2e(browser) {
  const { server, info } = await startE2eServer({});
  const players = [];
  try {
    const p0 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: '泡泡甲',
      viewport: { width: 1280, height: 800 },
    });
    const p1 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: '泡泡乙',
      viewport: { width: 390, height: 844 },
    });
    players.push(p0, p1);

    // 验证大厅火拼泡泡龙教程（390px 零溢出）
    await verifyLobbyGuide(p1, 'bubble-battle', 390);

    const roomCode = await createRoomViaUi(p0, { nickname: p0.name, gameId: 'bubble-battle' });
    await joinRoomViaUi(p1, { nickname: p1.name, roomCode });

    await p0.page.getByTestId('bubble-difficulty-classic').click();
    await p1.page.getByTestId('toggle-ready-btn').click();
    await waitUntil(
      async () => !(await p0.page.getByTestId('start-game-btn').isDisabled()),
      { timeoutMs: 10_000, label: 'bubble-battle start enabled' },
    );
    await p0.page.getByTestId('start-game-btn').click();

    await Promise.all(
      players.map((p) => waitForTestIdAttr(p, 'bubble-battle-phase', 'data-phase', 'PLAYING')),
    );

    // 验证桌面与 390px 手机端画布渲染、触控按钮、对手条与零溢出
    const box0 = await p0.page.getByTestId('bubble-canvas').boundingBox();
    const box1 = await p1.page.getByTestId('bubble-canvas').boundingBox();
    assert.ok(box0 && box0.width >= 200 && box0.height >= 250, '桌面泡泡画布尺寸应有效');
    assert.ok(box1 && box1.width >= 180 && box1.height >= 200, '手机泡泡画布尺寸应有效');
    await p1.page.getByTestId('bubble-opponent-strip').waitFor({ state: 'visible', timeout: 8_000 });
    await p1.assertNoHorizontalOverflow(390);

    // 双方测试换泡、微调瞄准、发射与静音切换
    await p0.page.getByTestId('bubble-swap-btn').click();
    await p0.page.getByTestId('bubble-fire-btn').click();
    await p1.page.getByTestId('bubble-aim-left').click();
    await p1.page.getByTestId('bubble-fire-btn').click();
    await p1.page.getByTestId('bubble-sfx-toggle').click();
    await sleep(450);
    await p0.page.getByTestId('bubble-fire-btn').click();

    await p1.assertNoHorizontalOverflow(390);
    for (const p of players) p.assertZeroErrors();
    console.log('[E2E 06-A] 火拼泡泡龙（桌面+390px 手机双端画布操控、换泡发射、教程与零溢出）通过');
  } finally {
    await Promise.allSettled(players.map((p) => p.close()));
    await server.close();
  }
}

async function verifyMegaMinesweeperE2e(browser) {
  const { server, info } = await startE2eServer({});
  const players = [];
  try {
    const p0 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: '扫雷甲',
      viewport: { width: 1280, height: 800 },
    });
    const p1 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: '扫雷乙',
      viewport: { width: 390, height: 844 },
    });
    players.push(p0, p1);

    await verifyLobbyGuide(p1, 'mega-minesweeper', 390);

    const roomCode = await createRoomViaUi(p0, { nickname: p0.name, gameId: 'mega-minesweeper' });
    await joinRoomViaUi(p1, { nickname: p1.name, roomCode });

    await p0.page.getByTestId('minesweeper-mode-territory').click();
    await p1.page.getByTestId('toggle-ready-btn').click();
    await waitUntil(
      async () => !(await p0.page.getByTestId('start-game-btn').isDisabled()),
      { timeoutMs: 10_000, label: 'mega-minesweeper start enabled' },
    );
    await p0.page.getByTestId('start-game-btn').click();

    await Promise.all(
      players.map((p) => waitForTestIdAttr(p, 'minesweeper-phase', 'data-phase', 'PLAYING')),
    );

    // 验证手机端三态触控工具（翻开/插旗/拖动）+ 缩放控制 + 零横向溢出
    for (const tid of [
      'minesweeper-tool-reveal',
      'minesweeper-tool-flag',
      'minesweeper-tool-pan',
      'minesweeper-zoom-in',
      'minesweeper-zoom-out',
      'minesweeper-zoom-reset',
    ]) {
      await p1.page.getByTestId(tid).waitFor({ state: 'visible', timeout: 8_000 });
    }
    await p1.assertNoHorizontalOverflow(390);

    // P0 点击雷盘中心（首击 3x3 安全区保证得分 > 0！）
    const canvasBox = await p0.page.getByTestId('minesweeper-canvas').boundingBox();
    assert.ok(canvasBox && canvasBox.width >= 240 && canvasBox.height >= 180, '扫雷大屏画布应有效渲染');
    await p0.page.mouse.click(
      canvasBox.x + canvasBox.width / 2,
      canvasBox.y + canvasBox.height / 2,
    );

    await waitUntil(
      async () => {
        const bar = await p0.page.getByTestId('minesweeper-territory-bar').innerText();
        const pct = Number.parseInt(bar.replace(/[^0-9]/g, ''), 10);
        return Number.isFinite(pct) && pct > 0;
      },
      { timeoutMs: 10_000, label: 'minesweeper territory progress > 0% after safe first click' },
    );

    // 手机端测试切换插旗/拖动工具与缩放
    await p1.page.getByTestId('minesweeper-tool-flag').click();
    assert.equal(await p1.page.getByTestId('minesweeper-tool-flag').getAttribute('aria-pressed'), 'true');
    await p1.page.getByTestId('minesweeper-zoom-in').click();
    await p1.page.getByTestId('minesweeper-zoom-reset').click();
    await p1.assertNoHorizontalOverflow(390);

    for (const p of players) p.assertZeroErrors();
    console.log('[E2E 06-B] 大屏多人竞技扫雷（共享大雷区首击占领计分 + 手机触控工具/缩放 + 390px 零溢出）通过');
  } finally {
    await Promise.allSettled(players.map((p) => p.close()));
    await server.close();
  }
}

async function verifyAvalonAndPopoversE2e(browser) {
  // 5 人局：P0 梅林, P1 派西维尔, P2 亚瑟忠臣, P3 刺客, P4 莫甘娜（390px 手机）
  const fixedRoles = ['MERLIN', 'PERCIVAL', 'LOYAL_SERVANT', 'ASSASSIN', 'MORGANA'];
  const { server, info } = await startE2eServer({
    avalonOptions: {
      fixedRoleProvider: () => fixedRoles,
      fixedInitialLeaderIndex: 0,
    },
  });
  const players = [];
  try {
    for (let i = 0; i < 5; i++) {
      players.push(
        await createPlayerSession(browser, {
          baseUrl: info.baseUrl,
          name: `阿瓦${i + 1}`,
          viewport: i === 4 ? { width: 390, height: 844 } : { width: 1280, height: 800 },
        }),
      );
    }
    const [p0, p1, p2, p3, p4] = players;

    await verifyLobbyGuide(p4, 'avalon', 390);

    const roomCode = await createRoomViaUi(p0, { nickname: p0.name, gameId: 'avalon' });
    for (const p of [p1, p2, p3, p4]) {
      await joinRoomViaUi(p, { nickname: p.name, roomCode });
    }

    for (const p of [p1, p2, p3, p4]) {
      await p.page.getByTestId('toggle-ready-btn').click();
    }
    await waitUntil(
      async () => !(await p0.page.getByTestId('start-game-btn').isDisabled()),
      { timeoutMs: 10_000, label: 'avalon 5p start enabled' },
    );
    await p0.page.getByTestId('start-game-btn').click();

    await Promise.all(
      players.map((p) => waitForTestIdAttr(p, 'avalon-phase', 'data-phase', 'TEAM_PROPOSE')),
    );

    // 验证全新「我的身份焦点条」与手机端点击身份圆章弹出说明浮层（且零横向溢出）
    await p0.page.getByTestId('avalon-identity-focus').waitFor({ state: 'visible', timeout: 8_000 });
    await p4.page.getByTestId('avalon-identity-focus').waitFor({ state: 'visible', timeout: 8_000 });
    assert.equal(await p0.page.getByTestId('avalon-my-role').getAttribute('data-role'), 'MERLIN');
    assert.equal(await p4.page.getByTestId('avalon-my-role').getAttribute('data-role'), 'MORGANA');

    await p4.page.getByTestId('avalon-my-role').click();
    const popText = await p4.page.getByTestId('info-popover-content').innerText();
    assert.match(popText, /莫甘娜/, `点击角色圆章应弹出莫甘娜说明，实际: ${popText}`);
    await p4.assertNoHorizontalOverflow(390);
    await p4.page.keyboard.press('Escape');

    // 连续跑完 3 轮蓝方全员任务成功（5 人局出车人数：2, 3, 2）
    const quests = [
      { leader: p0, teamSeats: [1, 2], teamPlayers: [p0, p1] },
      { leader: p1, teamSeats: [1, 2, 3], teamPlayers: [p0, p1, p2] },
      { leader: p2, teamSeats: [1, 3], teamPlayers: [p0, p2] },
    ];

    for (let qi = 0; qi < quests.length; qi++) {
      const q = quests[qi];
      await Promise.all(
        players.map((p) => waitForTestIdAttr(p, 'avalon-phase', 'data-phase', 'TEAM_PROPOSE')),
      );
      for (const seatNo of q.teamSeats) {
        await q.leader.page.getByTestId(`avalon-seat-${seatNo}`).click();
      }
      await q.leader.page.getByTestId('avalon-propose-btn').click();

      await Promise.all(
        players.map((p) => waitForTestIdAttr(p, 'avalon-phase', 'data-phase', 'TEAM_VOTE')),
      );
      await Promise.all(players.map((p) => p.page.getByTestId('avalon-vote-approve').click()));

      await Promise.all(
        players.map((p) => waitForTestIdAttr(p, 'avalon-phase', 'data-phase', 'QUEST_VOTE')),
      );
      if (qi === 0) {
        // 验证蓝方梅林不能投失败且给出清晰提示
        assert.equal(await p0.page.getByTestId('avalon-quest-fail').isDisabled(), true);
        await p0.page.getByTestId('avalon-quest-fail-reason').waitFor({ state: 'visible' });
      }
      await Promise.all(q.teamPlayers.map((p) => p.page.getByTestId('avalon-quest-success').click()));
    }

    // 蓝方连胜 3 轮 -> 刺杀梅林阶段（P3 刺客刺杀 1 号梅林 P0 -> 红方逆转！）
    await Promise.all(
      players.map((p) => waitForTestIdAttr(p, 'avalon-phase', 'data-phase', 'ASSASSINATE')),
    );
    await p3.page.getByTestId('avalon-seat-1').click();
    await p3.page.getByTestId('avalon-assassinate-btn').click();

    await Promise.all(
      players.map((p) => waitForTestIdAttr(p, 'avalon-phase', 'data-phase', 'GAME_OVER')),
    );
    assert.equal(await p0.page.getByTestId('avalon-game-over').getAttribute('data-winner'), 'evil');

    // 验证投票历史矩阵抽屉（390px 零横向溢出）
    await p4.page.getByTestId('avalon-history-btn').click();
    await p4.page.getByTestId('avalon-vote-matrix').waitFor({ state: 'visible', timeout: 8_000 });
    await p4.assertNoHorizontalOverflow(390);
    await p4.page.keyboard.press('Escape');

    // 返回大厅重开
    await p0.page.getByTestId('return-lobby-btn').click();
    await Promise.all(
      players.map((p) => waitForTestIdAttr(p, 'avalon-phase', 'data-phase', 'LOBBY')),
    );

    for (const p of players) p.assertZeroErrors();
    console.log('[E2E 06-C] 阿瓦隆 5 人全链路（身份焦点条/点击说明浮层/蓝方禁失败/刺杀梅林逆转/投票矩阵/390px 零溢出）通过');
  } finally {
    await Promise.allSettled(players.map((p) => p.close()));
    await server.close();
  }
}

export async function runBatch2GamesE2e() {
  const browser = await launchAudioChromium();
  try {
    await verifyBubbleBattleE2e(browser);
    await verifyMegaMinesweeperE2e(browser);
    await verifyAvalonAndPopoversE2e(browser);
  } finally {
    await browser.close();
  }
}
