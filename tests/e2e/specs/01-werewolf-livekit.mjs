/**
 * E2E 套件 01：三人一夜狼人杀全链路 + 真实 LiveKit v1.14.0 音频轨 +
 * 夜晚服务端强制禁言 + 保留用户静音意愿 + 真实 Chromium RTCStats 提取 +
 * 夜晚/投票中途刷新重连 + 390px 手机端零横向溢出 + 零 console/page 错误。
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

const FORBIDDEN_LOBBY_SUBSTRINGS = [
  'SEAT_0',
  'CENTER_0',
  'PHASE_WEREWOLVES',
  'STRAT_VILLAGE',
  'LONE_WOLF_PEEK',
  '卡牌',
  '扑克',
  '牌背',
  '手牌',
  '发牌',
];

async function waitForWerewolfPhase(
  player,
  expectedPhase,
  expectedNightPhase = null,
  timeoutMs = 20_000,
) {
  const locator = player.page.getByTestId('werewolf-phase');
  await locator.waitFor({ state: 'visible', timeout: timeoutMs });
  return waitUntil(
    async () => {
      const phase = await locator.getAttribute('data-phase');
      const nightPhase = await locator.getAttribute('data-night-phase');
      if (phase !== expectedPhase) return false;
      if (expectedNightPhase !== null && nightPhase !== expectedNightPhase) {
        return false;
      }
      return { phase, nightPhase };
    },
    {
      timeoutMs,
      label: `${player.name} werewolf phase=${expectedPhase}${expectedNightPhase ? `/${expectedNightPhase}` : ''}`,
    },
  );
}

export async function runWerewolfLiveKitE2e() {
  const livekitEnabled = isLiveKitEnvConfigured();
  const deals = [
    // 第 1 局：P0=孤狼, P1=预言家, P2=强盗, 中央=[捣蛋鬼, 狼人, 村民]
    ['WEREWOLF', 'SEER', 'ROBBER', 'TROUBLEMAKER', 'WEREWOLF', 'VILLAGER'],
    // 第 2 局：验证 return-lobby-btn 再开一局状态干净重置
    ['TROUBLEMAKER', 'WEREWOLF', 'SEER', 'ROBBER', 'WEREWOLF', 'VILLAGER'],
  ];
  let dealIndex = 0;

  const { server, info } = await startE2eServer({
    timing: {
      nightPhaseDurationMs: 4_500,
      dayDurationMs: 60_000,
      votingDurationMs: 60_000,
      hostDisconnectTimeoutMs: 30_000,
    },
    fixedDealProvider: () => deals[dealIndex++] ?? deals[0],
  });

  const browser = await launchAudioChromium();
  const players = [];

  try {
    // P0、P1 为桌面视口；P2 全程采用 390x844 手机视口以覆盖全阶段窄屏零溢出断言
    const p0 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'P0-阿明',
      viewport: { width: 1280, height: 800 },
    });
    const p1 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'P1-小红',
      viewport: { width: 1280, height: 800 },
    });
    const p2 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'P2-大壮(390px)',
      viewport: { width: 390, height: 844 },
    });
    players.push(p0, p1, p2);

    // 1. 首页大厅文案审计：展示 3 款游戏、零内部 ID、零扑克卡牌词、390px 零横向溢出
    await p0.page
      .getByTestId('create-room-one-night-werewolf')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p0.page
      .getByTestId('create-room-spyfall')
      .waitFor({ state: 'visible', timeout: 10_000 });
    await p0.page
      .getByTestId('create-room-draw-guess')
      .waitFor({ state: 'visible', timeout: 10_000 });

    const lobbyText = await p0.page.evaluate(() => document.body.innerText);
    for (const forbidden of FORBIDDEN_LOBBY_SUBSTRINGS) {
      assert.ok(
        !lobbyText.includes(forbidden),
        `大厅首页不应出现禁止文案/内部标识「${forbidden}」`,
      );
    }
    await p2.assertNoHorizontalOverflow(390);

    // 2. 房主建房 + 2 位玩家凭房间码加入并准备
    const roomCode = await createRoomViaUi(p0, {
      nickname: '阿明',
      gameId: 'one-night-werewolf',
    });
    await joinRoomViaUi(p1, { nickname: '小红', roomCode });
    await joinRoomViaUi(p2, { nickname: '大壮', roomCode });

    await p1.page.getByTestId('toggle-ready-btn').click();
    await p2.page.getByTestId('toggle-ready-btn').click();
    await p2.assertNoHorizontalOverflow(390);

    // 3. 真实 LiveKit SFU 语音建链验证 + P2 准备期主动闭麦
    if (livekitEnabled) {
      await Promise.all(
        players.map((p) =>
          p.waitForVoiceDebug(
            (d) =>
              d.enabled === true &&
              d.connected === true &&
              d.serverCanPublish === true &&
              d.isLocalAudioPublished === true &&
              d.remoteAudioTrackCount >= 1,
            { timeoutMs: 25_000, label: `${p.name} LiveKit lobby audio ready` },
          ),
        ),
      );

      // P2 在入夜前主动点击闭麦，检验其主动静音意愿在入夜禁言与天亮解禁后仍被忠实保留
      await p2.page.getByTestId('voice-mic-toggle').click();
      await waitUntil(
        async () =>
          (await p2.page
            .getByTestId('voice-mic-toggle')
            .getAttribute('data-mute-status')) === 'user_muted',
        { timeoutMs: 10_000, label: 'P2 user_muted in lobby' },
      );
      await p2.waitForVoiceDebug(
        (d) =>
          d.userDesiredMicEnabled === false && d.effectiveMicEnabled === false,
        { timeoutMs: 10_000, label: 'P2 userDesiredMicEnabled=false' },
      );
    }

    // 4. 房主开局进入 NIGHT -> 校验全员服务端强制禁言与 DOM 零泄露
    await p0.page.getByTestId('start-game-btn').click();
    await Promise.all(
      players.map((p) => waitForWerewolfPhase(p, 'NIGHT', 'PHASE_WEREWOLVES')),
    );
    await p2.assertNoHorizontalOverflow(390);

    // 校验 3 端仅见自己的初始身份且无泄露字段
    const expectedRoles = ['WEREWOLF', 'SEER', 'ROBBER'];
    for (let i = 0; i < players.length; i++) {
      const roleEl = players[i].page.getByTestId('my-initial-role');
      await roleEl.waitFor({ state: 'visible', timeout: 10_000 });
      const roleAttr = await roleEl.getAttribute('data-role');
      assert.equal(
        roleAttr,
        expectedRoles[i],
        `${players[i].name} 初始身份应为 ${expectedRoles[i]}，实际 ${roleAttr}`,
      );
      const html = await players[i].page.content();
      assert.ok(!html.includes('actingPlayerId'), `${players[i].name} DOM 泄露 actingPlayerId`);
      assert.ok(!html.includes('player_acted'), `${players[i].name} DOM 泄露 player_acted`);
    }

    // 校验真实 LiveKit 夜晚服务端强制禁言对全部 3 端生效
    if (livekitEnabled) {
      await Promise.all(
        players.map(async (p) => {
          await waitUntil(
            async () =>
              (await p.page
                .getByTestId('voice-mic-toggle')
                .getAttribute('data-mute-status')) === 'server_night_muted',
            { timeoutMs: 10_000, label: `${p.name} UI server_night_muted` },
          );
          await p.waitForVoiceDebug(
            (d) =>
              d.serverCanPublish === false &&
              d.effectiveMicEnabled === false &&
              d.isLocalAudioPublished === false,
            { timeoutMs: 12_000, label: `${p.name} LiveKit server mute enforced` },
          );
        }),
      );
    }

    // 5. 夜晚技能真实点击：孤狼查验中央封印石 -> 预言家查验席位 -> 中途刷新 P2 -> 强盗与狼人交换
    await p0.page.getByTestId('seal-CENTER_0').click();

    // 等待切入预言家回合
    await Promise.all([
      waitForWerewolfPhase(p0, 'NIGHT', 'PHASE_SEER'),
      waitForWerewolfPhase(p1, 'NIGHT', 'PHASE_SEER'),
    ]);
    await p1.page.getByTestId('seat-SEAT_0').click();

    // 夜晚中途对 P2 执行真实浏览器 page.reload()，验证自动重连恢复身份并能在强盗回合操作
    await p2.page.reload({ waitUntil: 'domcontentloaded' });
    await waitForWerewolfPhase(p2, 'NIGHT');
    const p2RecoveredRole = await p2.page
      .getByTestId('my-initial-role')
      .getAttribute('data-role');
    assert.equal(p2RecoveredRole, 'ROBBER', 'P2 夜晚刷新重连后应恢复 ROBBER 身份');

    // 强盗回合：P2（已重连恢复）点击 SEAT_0 交换狼人身份
    await waitForWerewolfPhase(p2, 'NIGHT', 'PHASE_ROBBER');
    await p2.page.getByTestId('seat-SEAT_0').click();

    // 6. 等待夜晚完整走完进入 DAY -> 校验语音自动解禁、P2 保留主动闭麦与真实 WebRTC 音频统计
    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'DAY', null, 25_000)));
    await p2.assertNoHorizontalOverflow(390);

    if (livekitEnabled) {
      // P0 与 P1（此前未主动闭麦）自动恢复开麦推流
      await Promise.all(
        [p0, p1].map(async (p) => {
          await waitUntil(
            async () =>
              (await p.page
                .getByTestId('voice-mic-toggle')
                .getAttribute('data-mute-status')) === 'open',
            { timeoutMs: 12_000, label: `${p.name} UI restored open mic` },
          );
          await p.waitForVoiceDebug(
            (d) =>
              d.serverCanPublish === true &&
              d.userDesiredMicEnabled === true &&
              d.effectiveMicEnabled === true &&
              d.isLocalAudioPublished === true,
            { timeoutMs: 15_000, label: `${p.name} LiveKit restored audio publish` },
          );
        }),
      );

      // P2（准备期主动闭麦）天亮后服务端放行 canPublish=true，但必须忠实保留 user_muted 不擅自开麦！
      await waitUntil(
        async () =>
          (await p2.page
            .getByTestId('voice-mic-toggle')
            .getAttribute('data-mute-status')) === 'user_muted',
        { timeoutMs: 10_000, label: 'P2 preserved user_muted on DAY' },
      );
      await p2.waitForVoiceDebug(
        (d) =>
          d.serverCanPublish === true &&
          d.userDesiredMicEnabled === false &&
          d.effectiveMicEnabled === false,
        { timeoutMs: 10_000, label: 'P2 preserved userDesiredMicEnabled=false on DAY' },
      );

      // 打开音频诊断 Popover 并验证真实 Chromium RTCStatsReport 采集到非空音频数据
      await p0.page.getByTestId('voice-diag-trigger').click();
      await p0.page
        .getByTestId('voice-diag-popover')
        .waitFor({ state: 'visible', timeout: 10_000 });
      await p0.page.getByTestId('route-btn-auto').waitFor({ state: 'visible' });
      await p0.page.getByTestId('route-btn-direct').waitFor({ state: 'visible' });
      await p0.page.getByTestId('route-btn-relay').waitFor({ state: 'visible' });

      const statsDebug = await p0.waitForVoiceDebug(
        (d) =>
          d.statsSampleCount >= 1 &&
          d.latestStats !== null &&
          typeof d.latestStats.audioBytesReceived === 'number' &&
          d.latestStats.audioBytesReceived > 0 &&
          typeof d.latestStats.packetsReceived === 'number' &&
          d.latestStats.packetsReceived > 0 &&
          d.transportPath === 'direct',
        { timeoutMs: 20_000, label: 'P0 real Chromium audio RTCStats extraction' },
      );
      console.log(
        `[E2E 01] 真实 Chromium 音频统计验证通过: samples=${statsDebug.statsSampleCount}, bytesRecv=${statsDebug.latestStats.audioBytesReceived}, pktsRecv=${statsDebug.latestStats.packetsReceived}, rttMs=${statsDebug.latestStats.roundTripTimeMs}, path=${statsDebug.transportPath}`,
      );

      // 关闭诊断 Popover
      await p0.page.getByTestId('voice-diag-trigger').click();
    }

    // 7. 白天就绪 -> 投票（不可投自己 + 中途刷新 P1 恢复）-> 结算
    await p0.page.getByTestId('ready-to-vote-btn').click();
    await p1.page.getByTestId('ready-to-vote-btn').click();
    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'VOTING')));
    await p2.assertNoHorizontalOverflow(390);

    // 验证 P0 不可投自己（点击自身席位不会解锁确认按钮或自身席位呈禁用态）
    const p0SelfSeat = p0.page.getByTestId('seat-SEAT_0');
    assert.equal(await p0SelfSeat.getAttribute('data-is-me'), 'true');
    const selfDisabled = await p0SelfSeat.isDisabled().catch(() => false);
    if (!selfDisabled) {
      await p0SelfSeat.click({ force: true });
      const confirmStillDisabled = await p0.page
        .getByTestId('confirm-vote-btn')
        .isDisabled();
      assert.equal(
        confirmStillDisabled,
        true,
        '投票期选择自己席位绝不能允许确认投票',
      );
    }

    // P0 投票给 SEAT_2（强盗换成了真狼人！）
    await p0.page.getByTestId('seat-SEAT_2').click();
    await p0.page.getByTestId('confirm-vote-btn').click();

    // 投票中途对 P1 执行真实 page.reload() 验证重连恢复后仍可正常锁票
    await p1.page.reload({ waitUntil: 'domcontentloaded' });
    await waitForWerewolfPhase(p1, 'VOTING');

    await p1.page.getByTestId('seat-SEAT_2').click();
    await p1.page.getByTestId('confirm-vote-btn').click();

    await p2.page.getByTestId('seat-SEAT_0').click();
    await p2.page.getByTestId('confirm-vote-btn').click();

    // 8. 真相结算：全部 6 身份可见、胜负横幅展示、390px 零溢出
    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'RESOLUTION')));
    await p2.assertNoHorizontalOverflow(390);

    const bannerText = await p0.page.getByTestId('resolution-banner').innerText();
    assert.ok(bannerText.includes('好人'), `预期好人阵营获胜横幅，实际：${bannerText}`);

    for (const seatId of ['seat-SEAT_0', 'seat-SEAT_1', 'seat-SEAT_2', 'seal-CENTER_0', 'seal-CENTER_1', 'seal-CENTER_2']) {
      await p0.page.getByTestId(seatId).waitFor({ state: 'visible', timeout: 5_000 });
    }

    // 9. 返回大厅并开启第 2 局验证轮次重置
    await p0.page.getByTestId('return-lobby-btn').click();
    await Promise.all(players.map((p) => waitForWerewolfPhase(p, 'LOBBY')));

    await p0.page.getByTestId('start-game-btn').click();
    await waitForWerewolfPhase(p0, 'NIGHT', 'PHASE_WEREWOLVES');
    const round2Role = await p0.page
      .getByTestId('my-initial-role')
      .getAttribute('data-role');
    assert.equal(round2Role, 'TROUBLEMAKER', '第 2 局应刷新为全新角色 TROUBLEMAKER');

    await sleep(150);
    for (const p of players) {
      p.assertZeroErrors();
    }
  } finally {
    await Promise.all(players.map((p) => p.close()));
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
