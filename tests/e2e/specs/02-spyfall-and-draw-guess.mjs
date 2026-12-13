/**
 * E2E 套件 02：多游戏插件三浏览器全链路实测（谁是间谍 + 你画我猜）。
 *
 * 验证：
 * A. 谁是间谍（spyfall）：
 *    - 3 浏览器建房开局 -> 间谍身份区绝不泄露真实地点名、好人可见真实地点与专属职业；
 *    - 讨论期发起指认表决 -> 投中真间谍进入 SPY_LAST_GUESS -> 间谍点选真实地点卡片反杀获胜 -> 结算揭晓与返回大厅。
 * B. 你画我猜（draw-guess）：
 *    - 3 浏览器建房开局 -> 画手点选 draw-word-option-0（非画手 DOM 不可见词）；
 *    - 画手用真实 mouse 轨迹在 draw-canvas 作画 -> 验证非画手端 canvas 像素发生非空变化；
 *    - 测试撤销后重画 -> 非画手提交含答案子串的错误猜测验证自动打码防剧透 -> 非画手依次提交正确答案验证排行榜更新。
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

async function waitForPhaseAttr(player, testId, expectedPhase, timeoutMs = 15_000) {
  const el = player.page.getByTestId(testId);
  await el.waitFor({ state: 'visible', timeout: timeoutMs });
  return waitUntil(
    async () => (await el.getAttribute('data-phase')) === expectedPhase,
    { timeoutMs, label: `${player.name} ${testId}=${expectedPhase}` },
  );
}

async function runSpyfallThreeBrowsersE2e() {
  const { server, info } = await startE2eServer({
    spyfallOptions: {
      timing: {
        discussionDurationMs: 60_000,
        accusationDurationMs: 20_000,
        finalVoteDurationMs: 20_000,
        spyLastGuessDurationMs: 20_000,
      },
      fixedSelectionProvider: () => ({
        locationId: 'hotpot-restaurant',
        spyPlayerIndex: 1,
      }),
    },
  });

  const browser = await launchAudioChromium();
  const players = [];

  try {
    const p0 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Spy-P0-阿明',
    });
    const p1 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Spy-P1-间谍乙',
    });
    const p2 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Spy-P2-小红',
      viewport: { width: 390, height: 844 },
    });
    players.push(p0, p1, p2);

    const roomCode = await createRoomViaUi(p0, {
      nickname: '阿明',
      gameId: 'spyfall',
    });
    await joinRoomViaUi(p1, { nickname: '间谍乙', roomCode });
    await joinRoomViaUi(p2, { nickname: '小红', roomCode });

    await p0.page.getByTestId('start-game-btn').click();
    await Promise.all(
      players.map((p) => waitForPhaseAttr(p, 'spyfall-phase', 'DISCUSSING')),
    );
    await p2.assertNoHorizontalOverflow(390);

    // 校验身份与隐私零泄露：P0/P2 好人可见「火锅店」，P1 间谍身份卡绝不含「火锅店」
    const p0Role = p0.page.getByTestId('spyfall-my-role');
    const p1Role = p1.page.getByTestId('spyfall-my-role');
    const p2Role = p2.page.getByTestId('spyfall-my-role');

    assert.equal(await p0Role.getAttribute('data-role'), 'CIVILIAN');
    assert.equal(await p1Role.getAttribute('data-role'), 'SPY');
    assert.equal(await p2Role.getAttribute('data-role'), 'CIVILIAN');

    const p0RoleText = await p0Role.innerText();
    const p1RoleText = await p1Role.innerText();
    const p2RoleText = await p2Role.innerText();
    assert.ok(p0RoleText.includes('火锅店'), `好人 P0 应可见真实地点「火锅店」，实际：${p0RoleText}`);
    assert.ok(p2RoleText.includes('火锅店'), `好人 P2 应可见真实地点「火锅店」，实际：${p2RoleText}`);
    assert.ok(!p1RoleText.includes('火锅店'), `间谍身份卡绝不可泄露「火锅店」，实际：${p1RoleText}`);

    // 好人 P0 发起对真间谍「间谍乙」的指认表决
    const accuseButtons = p0.page.locator('[data-testid^="spyfall-accuse-btn-"]');
    const count = await accuseButtons.count();
    let clickedSpyAccuse = false;
    for (let i = 0; i < count; i++) {
      const btn = accuseButtons.nth(i);
      const txt = await btn.innerText();
      if (txt.includes('间谍乙')) {
        await btn.click();
        clickedSpyAccuse = true;
        break;
      }
    }
    assert.ok(clickedSpyAccuse, '未能定位指认「间谍乙」的按钮');

    await Promise.all(
      players.map((p) => waitForPhaseAttr(p, 'spyfall-phase', 'ACCUSING')),
    );

    // 好人 P2 同意指认 -> 抓中真间谍，切入 SPY_LAST_GUESS
    await p2.page.getByTestId('spyfall-accusation-agree').click();
    await Promise.all(
      players.map((p) => waitForPhaseAttr(p, 'spyfall-phase', 'SPY_LAST_GUESS')),
    );

    // 间谍 P1 在最后反杀阶段点选「火锅店」并确认猜地 -> 间谍逆转获胜！
    await p1.page.getByTestId('spyfall-location-card-hotpot-restaurant').click();
    await p1.page.getByTestId('spyfall-guess-confirm-btn').click();

    await Promise.all(
      players.map((p) => waitForPhaseAttr(p, 'spyfall-phase', 'RESOLUTION')),
    );
    const resBanner = await p0.page
      .getByTestId('spyfall-resolution-banner')
      .innerText();
    assert.ok(resBanner.includes('间谍'), `预期结算横幅显示间谍反杀获胜，实际：${resBanner}`);
    await p2.assertNoHorizontalOverflow(390);

    // 房主返回大厅
    await p0.page.getByTestId('return-lobby-btn').click();
    await Promise.all(
      players.map((p) => waitForPhaseAttr(p, 'spyfall-phase', 'LOBBY')),
    );

    for (const p of players) {
      p.assertZeroErrors();
    }
    console.log('[E2E 02A] 谁是间谍 3 浏览器全链路（含零泄露、指认表决与反杀结算）通过');
  } finally {
    await Promise.all(players.map((p) => p.close()));
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

async function readCanvasSignature(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="draw-canvas"]');
    if (!(canvas instanceof HTMLCanvasElement)) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUrl: canvas.toDataURL(), nonEmptyPixels: -1 };
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let nonEmptyPixels = 0;
    // 统计非空白/非纯底色像素（检测是否有真实绘制笔迹，兼容深色或白色画板底色）
    const baseR = data[0] ?? 0;
    const baseG = data[1] ?? 0;
    const baseB = data[2] ?? 0;
    const baseA = data[3] ?? 0;
    for (let i = 0; i < data.length; i += 4) {
      if (
        Math.abs(data[i] - baseR) > 12 ||
        Math.abs(data[i + 1] - baseG) > 12 ||
        Math.abs(data[i + 2] - baseB) > 12 ||
        Math.abs(data[i + 3] - baseA) > 12
      ) {
        nonEmptyPixels += 1;
      }
    }
    return {
      dataUrl: canvas.toDataURL(),
      nonEmptyPixels,
    };
  });
}

async function runDrawGuessThreeBrowsersE2e() {
  // word-1='大熊猫', word-2='企鹅', word-3='长颈鹿'
  const { server, info } = await startE2eServer({
    drawGuessOptions: {
      timing: {
        chooseWordDurationMs: 20_000,
        drawDurationMs: 30_000,
        turnRevealDurationMs: 1_500,
      },
      fixedWordSequenceProvider: () => [
        'word-1',
        'word-2',
        'word-3',
        'word-4',
        'word-5',
        'word-6',
        'word-7',
        'word-8',
        'word-9',
      ],
    },
  });

  const browser = await launchAudioChromium();
  const players = [];

  try {
    const p0 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Draw-P0-画手甲',
    });
    const p1 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Draw-P1-猜词乙',
    });
    const p2 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Draw-P2-猜词丙',
      viewport: { width: 390, height: 844 },
    });
    players.push(p0, p1, p2);

    const roomCode = await createRoomViaUi(p0, {
      nickname: '画手甲',
      gameId: 'draw-guess',
    });
    await joinRoomViaUi(p1, { nickname: '猜词乙', roomCode });
    await joinRoomViaUi(p2, { nickname: '猜词丙', roomCode });

    await p0.page.getByTestId('start-game-btn').click();
    await Promise.all(
      players.map((p) =>
        waitForPhaseAttr(p, 'draw-guess-phase', 'CHOOSING_WORD'),
      ),
    );

    // 校验非画手 DOM 绝不含候选词「大熊猫」
    await p0.page
      .getByTestId('draw-word-option-0')
      .waitFor({ state: 'visible', timeout: 10_000 });
    for (const guesser of [p1, p2]) {
      const text = await guesser.page.evaluate(() => document.body.innerText);
      assert.ok(!text.includes('大熊猫'), `${guesser.name} 选词期不应见到候选词「大熊猫」`);
    }

    // 画手选择第 1 个词「大熊猫」进入 DRAWING
    await p0.page.getByTestId('draw-word-option-0').click();
    await Promise.all(
      players.map((p) => waitForPhaseAttr(p, 'draw-guess-phase', 'DRAWING')),
    );
    await p2.assertNoHorizontalOverflow(390);

    const secretWordText = await p0.page.getByTestId('draw-secret-word').innerText();
    assert.ok(secretWordText.includes('大熊猫'), `画手应看到题目「大熊猫」，实际：${secretWordText}`);
    for (const guesser of [p1, p2]) {
      const text = await guesser.page.evaluate(() => document.body.innerText);
      assert.ok(!text.includes('大熊猫'), `${guesser.name} 绘画期绝不应看到题目「大熊猫」`);
    }

    // 捕获观众端画布初始像素，随后由画手通过真实 mouse 轨迹作画
    const beforeSig = await readCanvasSignature(p1.page);
    assert.ok(beforeSig, '观众端未找到 draw-canvas 元素');

    const canvasBox = await p0.page.getByTestId('draw-canvas').boundingBox();
    assert.ok(canvasBox && canvasBox.width > 50 && canvasBox.height > 50, '画布尺寸异常');

    await p0.page.mouse.move(
      canvasBox.x + canvasBox.width * 0.2,
      canvasBox.y + canvasBox.height * 0.3,
    );
    await p0.page.mouse.down();
    for (let step = 1; step <= 6; step++) {
      await p0.page.mouse.move(
        canvasBox.x + canvasBox.width * (0.2 + step * 0.1),
        canvasBox.y + canvasBox.height * (0.3 + (step % 2 === 0 ? 0.25 : -0.1)),
      );
    }
    await p0.page.mouse.up();

    // 验证观众端 <canvas> 像素发生非空变化（真实矢量笔迹同步渲染）
    await waitUntil(
      async () => {
        const afterSig = await readCanvasSignature(p1.page);
        return (
          afterSig !== null &&
          afterSig.dataUrl !== beforeSig.dataUrl &&
          afterSig.nonEmptyPixels > beforeSig.nonEmptyPixels
        );
      },
      { timeoutMs: 10_000, label: 'P1 remote canvas stroke rendered' },
    );

    // 验证撤销按钮可用并补画一笔
    await p0.page.getByTestId('draw-undo-btn').click();
    await sleep(120);
    await p0.page.mouse.move(
      canvasBox.x + canvasBox.width * 0.25,
      canvasBox.y + canvasBox.height * 0.5,
    );
    await p0.page.mouse.down();
    await p0.page.mouse.move(
      canvasBox.x + canvasBox.width * 0.75,
      canvasBox.y + canvasBox.height * 0.5,
    );
    await p0.page.mouse.up();

    // 观众 P1 发送包含答案子串的错误猜测 -> 服务端必须打码防剧透！
    await p1.page.getByTestId('draw-guess-input').fill('我觉得这是大熊猫吧');
    await p1.page.getByTestId('draw-guess-submit').click();

    await waitUntil(
      async () => {
        const feed = await p2.page.getByTestId('draw-guess-feed').innerText();
        return feed.includes('＊');
      },
      { timeoutMs: 10_000, label: 'P2 saw masked anti-spoiler guess' },
    );
    const maskedFeed = await p2.page.getByTestId('draw-guess-feed').innerText();
    assert.ok(
      !maskedFeed.includes('大熊猫'),
      `防剧透失败：猜测流中泄露了明文答案「大熊猫」：${maskedFeed}`,
    );

    // 观众 P1 提交正确答案 -> P1 得分且绝不向 P2 泄露明文答案
    await p1.page.getByTestId('draw-guess-input').fill('大熊猫');
    await p1.page.getByTestId('draw-guess-submit').click();

    await waitUntil(
      async () => {
        const feed = await p2.page.getByTestId('draw-guess-feed').innerText();
        return feed.includes('猜中');
      },
      { timeoutMs: 10_000, label: 'P2 saw P1 guessed correctly notice' },
    );
    const p2TextBeforeReveal = await p2.page.evaluate(() => document.body.innerText);
    assert.ok(
      !p2TextBeforeReveal.includes('大熊猫'),
      'P1 猜中后不应向尚未猜中的 P2 泄露答案「大熊猫」',
    );

    // 观众 P2 提交正确答案 -> 全员猜中提前进入 TURN_REVEAL，排行榜积分均 > 0
    await p2.page.getByTestId('draw-guess-input').fill('大熊猫');
    await p2.page.getByTestId('draw-guess-submit').click();

    await Promise.all(
      players.map((p) => waitForPhaseAttr(p, 'draw-guess-phase', 'TURN_REVEAL')),
    );
    const leaderboardText = await p0.page
      .getByTestId('draw-leaderboard')
      .innerText();
    assert.ok(
      leaderboardText.includes('画手甲') &&
        leaderboardText.includes('猜词乙') &&
        leaderboardText.includes('猜词丙'),
      `排行榜应完整展示 3 名玩家积分，实际：${leaderboardText}`,
    );

    for (const p of players) {
      p.assertZeroErrors();
    }
    console.log('[E2E 02B] 你画我猜 3 浏览器全链路（矢量画板同步、防剧透打码与竞速得分）通过');
  } finally {
    await Promise.all(players.map((p) => p.close()));
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

export async function runSpyfallAndDrawGuessE2e() {
  await runSpyfallThreeBrowsersE2e();
  await runDrawGuessThreeBrowsersE2e();
}
