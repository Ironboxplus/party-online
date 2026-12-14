/**
 * E2E 套件 05：全游戏玩法教程 + 房间公屏文字聊天 + 一夜终极 5 人局（新角色）+
 * 经典多夜狼人杀 6 人局（狼队私聊零泄露 + 夜晚选刀/查验/女巫 + 出局亡灵禁言禁公屏 + 屠边终局）。
 */

import assert from 'node:assert/strict';
import {
  createPlayerSession,
  createRoomViaUi,
  joinRoomViaUi,
  launchAudioChromium,
  startE2eServer,
  waitUntil,
} from '../lib/harness.mjs';

async function waitForWerewolfPhase(player, expectedPhase, timeoutMs = 25_000) {
  const loc = player.page.getByTestId('werewolf-phase');
  await loc.waitFor({ state: 'visible', timeout: timeoutMs });
  return waitUntil(
    async () => {
      const phase = await loc.getAttribute('data-phase');
      return phase === expectedPhase ? phase : false;
    },
    { timeoutMs, label: `${player.name} one-night phase=${expectedPhase}` },
  );
}

async function waitForClassicPhase(player, expectedPhase, timeoutMs = 25_000) {
  const loc = player.page.getByTestId('classic-werewolf-phase');
  await loc.waitFor({ state: 'visible', timeout: timeoutMs });
  return waitUntil(
    async () => {
      const phase = await loc.getAttribute('data-phase');
      return phase === expectedPhase ? phase : false;
    },
    { timeoutMs, label: `${player.name} classic phase=${expectedPhase}` },
  );
}

async function waitForClassicNightStep(player, expectedStep, timeoutMs = 20_000) {
  const loc = player.page.getByTestId('classic-werewolf-phase');
  return waitUntil(
    async () => {
      const phase = await loc.getAttribute('data-phase');
      const step = await loc.getAttribute('data-night-step');
      if (phase !== 'NIGHT') return false;
      return step === expectedStep ? step : false;
    },
    { timeoutMs, label: `${player.name} classic nightStep=${expectedStep}` },
  );
}

async function verifyGuidesAndFivePlayerOneNight(browser) {
  const deal5p = [
    'WEREWOLF',
    'MINION',
    'DRUNK',
    'INSOMNIAC',
    'TANNER',
    'SEER',
    'ROBBER',
    'VILLAGER',
  ];

  const { server, info } = await startE2eServer({
    timing: {
      nightPhaseDurationMs: 1_400,
      dayDurationMs: 60_000,
      votingDurationMs: 60_000,
      hostDisconnectTimeoutMs: 30_000,
    },
    fixedDealProvider: () => deal5p,
  });

  const players = [];
  try {
    for (let i = 0; i < 5; i++) {
      players.push(
        await createPlayerSession(browser, {
          baseUrl: info.baseUrl,
          name: `五人${i + 1}`,
          viewport: i === 4 ? { width: 390, height: 844 } : { width: 1280, height: 800 },
        }),
      );
    }
    const [p0, p1, p2, p3, p4] = players;

    // 1. 大厅玩法教程抽屉（桌面 + 390px 手机端零横向溢出，切换全 4 个分页）
    for (const targetPlayer of [p0, p4]) {
      await targetPlayer.page.getByTestId('lobby-guide-one-night-werewolf').click();
      await targetPlayer.page
        .getByTestId('game-guide-sheet')
        .waitFor({ state: 'visible', timeout: 10_000 });
      for (const tab of ['steps', 'roles', 'rules', 'voice']) {
        await targetPlayer.page.getByTestId(`game-guide-tab-${tab}`).click();
        const activeTab = await targetPlayer.page
          .getByTestId('game-guide-panel')
          .getAttribute('data-tab');
        assert.equal(activeTab, tab);
      }
      if (targetPlayer === p4) {
        await p4.assertNoHorizontalOverflow(390);
      }
      await targetPlayer.page.getByTestId('game-guide-close').click();
      await targetPlayer.page
        .getByTestId('game-guide-sheet')
        .waitFor({ state: 'hidden', timeout: 10_000 });
    }

    // 也验证经典狼人杀大厅教程可打开
    await p0.page.getByTestId('lobby-guide-classic-werewolf').click();
    const classicGuideGameId = await p0.page
      .getByTestId('game-guide-sheet')
      .getAttribute('data-game-id');
    assert.equal(classicGuideGameId, 'classic-werewolf');
    await p0.page.getByTestId('game-guide-close').click();

    // 2. 创建 5 人一夜终极狼人杀房间并按序加入（保证 SEAT_0..SEAT_4 对应 p0..p4）
    const roomCode = await createRoomViaUi(p0, {
      nickname: p0.name,
      gameId: 'one-night-werewolf',
    });
    for (const p of [p1, p2, p3, p4]) {
      await joinRoomViaUi(p, { nickname: p.name, roomCode });
    }

    // 验证房内顶栏常驻教程入口可正常打开且不退出房间
    await p4.page.getByTestId('header-guide-btn').click();
    await p4.page.getByTestId('game-guide-sheet').waitFor({ state: 'visible', timeout: 10_000 });
    await p4.assertNoHorizontalOverflow(390);
    await p4.page.getByTestId('game-guide-close').click();
    await p4.page.getByTestId('game-guide-sheet').waitFor({ state: 'hidden', timeout: 10_000 });

    // 3. 验证房间公屏文字聊天（大厅发送 -> 手机端收到）
    await p0.page.getByTestId('room-chat-toggle').click();
    await p0.page.getByTestId('room-chat-input').fill('五人局大厅公屏测试');
    await p0.page.getByTestId('room-chat-send').click();

    await p4.page.getByTestId('room-chat-toggle').click();
    await waitUntil(
      async () =>
        (await p4.page.getByTestId('room-chat-list').innerText()).includes(
          '五人局大厅公屏测试',
        ),
      { timeoutMs: 10_000, label: 'P4 receives lobby room chat message' },
    );
    await p4.assertNoHorizontalOverflow(390);
    await p0.page.getByTestId('room-chat-toggle').click();
    await p4.page.getByTestId('room-chat-toggle').click();

    // 4. 非房主准备并由房主开局（5 人局含爪牙/酒鬼/失眠者/皮匠）
    await Promise.all([p1, p2, p3, p4].map((p) => p.page.getByTestId('toggle-ready-btn').click()));
    await waitUntil(
      async () => !(await p0.page.getByTestId('start-game-btn').isDisabled()),
      { timeoutMs: 10_000, label: '5p one-night start button enabled' },
    );
    await p0.page.getByTestId('start-game-btn').click();

    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'NIGHT')));
    await p4.assertNoHorizontalOverflow(390);

    // 验证夜晚期间公屏被服务端策略联动禁言
    await p0.page.getByTestId('room-chat-toggle').click();
    await p0.page
      .getByTestId('room-chat-muted-banner')
      .waitFor({ state: 'visible', timeout: 8_000 });
    assert.equal(
      await p0.page.getByTestId('room-chat-muted-banner').getAttribute('data-mute-reason'),
      'night',
    );
    assert.equal(await p0.page.getByTestId('room-chat-input').isDisabled(), true);
    await p0.page.getByTestId('room-chat-toggle').click();

    // 等待全部 8 角色固定夜序走完进入 DAY
    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'DAY', 30_000)));

    // 白天公屏恢复可用并互发消息
    await p4.page.getByTestId('room-chat-toggle').click();
    await waitUntil(
      async () => !(await p4.page.getByTestId('room-chat-input').isDisabled()),
      { timeoutMs: 8_000, label: 'P4 room chat re-enabled on DAY' },
    );
    await p4.page.getByTestId('room-chat-input').fill('天亮开始盘逻辑');
    await p4.page.getByTestId('room-chat-send').click();
    await p4.page.getByTestId('room-chat-toggle').click();

    // 多数（ceil(5 * 2 / 3) = 4 人）点准备投票进入 VOTING
    for (const p of [p0, p1, p2, p3]) {
      await p.page.getByTestId('ready-to-vote-btn').click();
    }
    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'VOTING')));

    // 集火投出 SEAT_4（P4 皮匠）触发皮匠独立胜利！
    for (const voter of [p0, p1, p2, p3]) {
      await voter.page.getByTestId('seat-SEAT_4').click();
      await voter.page.getByTestId('confirm-vote-btn').click();
    }
    await p4.page.getByTestId('seat-SEAT_0').click();
    await p4.page.getByTestId('confirm-vote-btn').click();

    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'RESOLUTION')));
    const bannerText = await p0.page.getByTestId('resolution-banner').innerText();
    assert.match(bannerText, /皮匠/, `期望 5 人局结算包含皮匠胜利，实际: ${bannerText}`);
    await p4.assertNoHorizontalOverflow(390);

    for (const p of players) {
      p.assertZeroErrors();
    }
    console.log('[E2E 05-A] 玩法教程 + 房间公屏禁言恢复 + 5 人一夜终极狼人杀（皮匠胜）通过');
  } finally {
    await Promise.allSettled(players.map((p) => p.close()));
    await server.close();
  }
}

async function verifySixPlayerClassicWerewolf(browser) {
  // 6 人标准板子（2 狼 2 神 2 民）：P0/P1 狼人、P2 预言家、P3 女巫、P4/P5 平民
  const classicDeal = [
    'WEREWOLF',
    'WEREWOLF',
    'SEER',
    'WITCH',
    'VILLAGER',
    'VILLAGER',
  ];

  const { server, info } = await startE2eServer({
    voiceConfig: {},
    classicWerewolfOptions: {
      fixedDealProvider: () => classicDeal,
      timing: {
        nightStepDurationMs: 20_000,
        sheriffSignupDurationMs: 10_000,
        sheriffVoteDurationMs: 10_000,
        dawnDurationMs: 1_000,
        hunterShootDurationMs: 12_000,
        sheriffTransferDurationMs: 12_000,
        dayDiscussDurationMs: 60_000,
        dayVoteDurationMs: 60_000,
        pkVoteDurationMs: 60_000,
      },
    },
  });

  const players = [];
  try {
    for (let i = 0; i < 6; i++) {
      players.push(
        await createPlayerSession(browser, {
          baseUrl: info.baseUrl,
          name: `经典${i + 1}`,
          viewport: i === 5 ? { width: 390, height: 844 } : { width: 1280, height: 800 },
        }),
      );
    }
    const [p0, p1, p2, p3, p4, p5] = players;

    const roomCode = await createRoomViaUi(p0, {
      nickname: p0.name,
      gameId: 'classic-werewolf',
    });
    for (const p of [p1, p2, p3, p4, p5]) {
      await joinRoomViaUi(p, { nickname: p.name, roomCode });
    }

    // 房主关闭首日警长竞选（直接走主线昼夜流程），全员准备开局
    const sheriffToggle = p0.page.getByTestId('classic-sheriff-toggle');
    if ((await sheriffToggle.getAttribute('aria-checked')) === 'true') {
      await sheriffToggle.click();
    }

    await Promise.all([p1, p2, p3, p4, p5].map((p) => p.page.getByTestId('toggle-ready-btn').click()));
    await waitUntil(
      async () => !(await p0.page.getByTestId('start-game-btn').isDisabled()),
      { timeoutMs: 10_000, label: '6p classic start button enabled' },
    );
    await p0.page.getByTestId('start-game-btn').click();

    await Promise.all(players.map((p) => waitForClassicPhase(p, 'NIGHT')));
    await p5.assertNoHorizontalOverflow(390);

    // 校验各玩家私有身份徽标
    assert.equal(await p0.page.getByTestId('classic-my-role').getAttribute('data-role'), 'WEREWOLF');
    assert.equal(await p1.page.getByTestId('classic-my-role').getAttribute('data-role'), 'WEREWOLF');
    assert.equal(await p2.page.getByTestId('classic-my-role').getAttribute('data-role'), 'SEER');
    assert.equal(await p3.page.getByTestId('classic-my-role').getAttribute('data-role'), 'WITCH');

    // 1. 狼队夜间私聊零泄露：P0 发送 -> P1 收到 -> P2（预言家）绝不可见
    const wolfSecret = '狼队暗语刀三号预言家';
    await p0.page.getByTestId('classic-wolf-chat-input').fill(wolfSecret);
    await p0.page.getByTestId('classic-wolf-chat-send').click();
    await waitUntil(
      async () =>
        (await p1.page.getByTestId('classic-wolf-chat').innerText()).includes(wolfSecret),
      { timeoutMs: 10_000, label: 'P1 wolf ally sees wolf chat' },
    );
    assert.equal(await p2.page.getByTestId('classic-wolf-chat').count(), 0);
    const p2Text = await p2.page.evaluate(() => document.body.innerText);
    assert.equal(p2Text.includes(wolfSecret), false, '预言家页面不得泄露狼队私聊');

    // 2. 第 1 夜：双狼一致刀 3 号（P2 预言家），预言家查验 1 号（P0）
    await p0.page.getByTestId('classic-seat-3').click();
    await p0.page.getByTestId('classic-confirm-btn').click();
    await p1.page.getByTestId('classic-seat-3').click();
    await p1.page.getByTestId('classic-confirm-btn').click();

    await p2.page.getByTestId('classic-seat-1').click();
    await p2.page.getByTestId('classic-confirm-btn').click();

    // 进入女巫步骤 -> 女巫看到遇袭提示并选择不用药
    await waitForClassicNightStep(p3, 'WITCH');
    const attackedText = await p3.page.getByTestId('classic-witch-attacked').innerText();
    assert.match(attackedText, /经典3/, `女巫应看到经典3遇袭，实际: ${attackedText}`);
    await p3.page.getByTestId('classic-witch-skip-btn').click();

    // 3. 天亮进入 DAY_DISCUSS：P2 已出局，必须展示亡灵观战静音横幅且公屏输入禁用！
    await Promise.all(players.map((p) => waitForClassicPhase(p, 'DAY_DISCUSS')));
    await p2.page
      .getByTestId('classic-ghost-banner')
      .waitFor({ state: 'visible', timeout: 8_000 });

    await p2.page.getByTestId('room-chat-toggle').click();
    await p2.page
      .getByTestId('room-chat-muted-banner')
      .waitFor({ state: 'visible', timeout: 8_000 });
    assert.equal(
      await p2.page.getByTestId('room-chat-muted-banner').getAttribute('data-mute-reason'),
      'dead',
    );
    assert.equal(await p2.page.getByTestId('room-chat-input').isDisabled(), true);
    await p2.page.getByTestId('room-chat-toggle').click();

    // 存活玩家（P5 手机端）公屏保持可用
    await p5.page.getByTestId('room-chat-toggle').click();
    assert.equal(await p5.page.getByTestId('room-chat-input').isDisabled(), false);
    await p5.page.getByTestId('room-chat-input').fill('三号倒牌大家注意');
    await p5.page.getByTestId('room-chat-send').click();
    await p5.page.getByTestId('room-chat-toggle').click();
    await p5.assertNoHorizontalOverflow(390);

    // 4. 存活多数（3/5）准备投票 -> DAY_VOTE -> 集火投出唯一平民 6 号（P5）触发屠民胜！
    for (const p of [p0, p1, p3]) {
      await p.page.getByTestId('classic-ready-vote-btn').click();
    }
    await Promise.all(players.map((p) => waitForClassicPhase(p, 'DAY_VOTE')));

    for (const voter of [p0, p1, p3, p4]) {
      await voter.page.getByTestId('classic-seat-6').click();
      await voter.page.getByTestId('classic-confirm-btn').click();
    }
    await p5.page.getByTestId('classic-seat-1').click();
    await p5.page.getByTestId('classic-confirm-btn').click();

    await Promise.all(players.map((p) => waitForClassicPhase(p, 'GAME_OVER')));
    const winner = await p0.page.getByTestId('classic-game-over').getAttribute('data-winner');
    assert.equal(winner, 'WEREWOLF');
    await p5.assertNoHorizontalOverflow(390);

    // 验证房主可返回大厅重开
    await p0.page.getByTestId('return-lobby-btn').click();
    await Promise.all(players.map((p) => waitForClassicPhase(p, 'LOBBY')));

    for (const p of players) {
      p.assertZeroErrors();
    }
    console.log('[E2E 05-B] 6 人经典多夜狼人杀（狼聊零泄露 + 女巫 + 亡灵禁言 + 屠民终局 + 返回大厅）通过');
  } finally {
    await Promise.allSettled(players.map((p) => p.close()));
    await server.close();
  }
}

export async function runWerewolfSuiteAndGuidesE2e() {
  const browser = await launchAudioChromium();
  try {
    await verifyGuidesAndFivePlayerOneNight(browser);
    await verifySixPlayerClassicWerewolf(browser);
  } finally {
    await browser.close();
  }
}
