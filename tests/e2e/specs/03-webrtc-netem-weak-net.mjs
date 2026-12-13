/**
 * E2E 套件 03：Linux CI 真实 `tc netem` 弱网模拟矩阵 + LiveKit 音频轨恢复与禁言实测。
 *
 * 严格约束：
 * - 仅在 Linux 且 NETEM_ENABLED=1 时操控 lo 网卡 qdisc，try/finally 必清理 `tc qdisc del dev lo root`；
 * - 实测 4 个真实网络档位：
 *   1. baseline（0% 丢包）
 *   2. mild_loss（delay 40ms 10ms loss 3%，持续 5s：断言无重连风暴 reconnectCount===0）
 *   3. heavy_loss（delay 60ms 15ms loss 10%，持续 5s：采集真实丢包/补偿统计，无崩溃无重复音轨）
 *   4. burst_outage（loss 100% 持续 500ms 后恢复：自动恢复、无重复音轨、恢复后夜晚禁言依然生效）
 * - 将完整非敏感实测结果输出至 tests/e2e/weak-net-report.json 供 CI 上传 artifact。
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const WEAK_NET_REPORT_PATH = path.resolve(
  THIS_DIR,
  '..',
  'weak-net-report.json',
);

function checkTcAvailable() {
  try {
    execFileSync('tc', ['-V'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function clearNetemLo() {
  try {
    execFileSync('sudo', ['tc', 'qdisc', 'del', 'dev', 'lo', 'root'], {
      stdio: 'ignore',
    });
  } catch {
    // 若 lo 当前无 root netem 规则，del 返回非零属正常情况
  }
}

function applyNetemLo(args) {
  execFileSync(
    'sudo',
    ['tc', 'qdisc', 'replace', 'dev', 'lo', 'root', 'netem', ...args],
    { stdio: 'pipe' },
  );
}

async function sampleVoiceWindow(players, durationMs, intervalMs = 1_000) {
  const samples = [];
  const iterations = Math.max(1, Math.ceil(durationMs / intervalMs));
  for (let i = 0; i < iterations; i++) {
    await sleep(intervalMs);
    const snapshot = await Promise.all(
      players.map(async (p) => {
        const dbg = await p.readVoiceDebug();
        return {
          player: p.name,
          connected: dbg?.connected ?? false,
          lifecycle: dbg?.lifecycle ?? 'unknown',
          serverCanPublish: dbg?.serverCanPublish ?? null,
          isLocalAudioPublished: dbg?.isLocalAudioPublished ?? false,
          remoteAudioTrackCount: dbg?.remoteAudioTrackCount ?? 0,
          transportPath: dbg?.transportPath ?? 'unknown',
          reconnectCount: dbg?.reconnectCount ?? 0,
          statsSampleCount: dbg?.statsSampleCount ?? 0,
          latestStats: dbg?.latestStats ?? null,
        };
      }),
    );
    samples.push({ atOffsetMs: (i + 1) * intervalMs, peers: snapshot });
  }
  return samples;
}

export async function runWebrtcNetemMatrix() {
  if (process.platform !== 'linux' || process.env.NETEM_ENABLED !== '1') {
    const skippedReport = {
      status: 'skipped',
      reason:
        process.platform !== 'linux'
          ? '非 Linux 环境跳过 tc netem 矩阵'
          : '未设置 NETEM_ENABLED=1，跳过 tc netem 矩阵',
      platform: process.platform,
      generatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      WEAK_NET_REPORT_PATH,
      `${JSON.stringify(skippedReport, null, 2)}\n`,
      'utf8',
    );
    console.log(`[E2E 03] ${skippedReport.reason}`);
    return { skipped: true, report: skippedReport };
  }

  assert.ok(
    checkTcAvailable(),
    'NETEM_ENABLED=1 要求系统安装 iproute2 (tc) 工具',
  );
  assert.ok(
    isLiveKitEnvConfigured(),
    'NETEM 弱网音频矩阵要求配置真实 LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET',
  );

  // 确保起始状态干净
  clearNetemLo();

  const { server, info } = await startE2eServer({
    timing: {
      nightPhaseDurationMs: 6_000,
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
  const report = {
    status: 'running',
    platform: process.platform,
    startedAt: new Date().toISOString(),
    stages: {},
  };

  try {
    const p0 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Netem-P0',
    });
    const p1 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Netem-P1',
    });
    const p2 = await createPlayerSession(browser, {
      baseUrl: info.baseUrl,
      name: 'Netem-P2',
    });
    players.push(p0, p1, p2);

    const roomCode = await createRoomViaUi(p0, {
      nickname: '弱网甲',
      gameId: 'one-night-werewolf',
    });
    await joinRoomViaUi(p1, { nickname: '弱网乙', roomCode });
    await joinRoomViaUi(p2, { nickname: '弱网丙', roomCode });

    // 等待全部 3 端与真实 LiveKit 建立双向音频流
    await Promise.all(
      players.map((p) =>
        p.waitForVoiceDebug(
          (d) =>
            d.enabled === true &&
            d.connected === true &&
            d.isLocalAudioPublished === true &&
            d.remoteAudioTrackCount >= 2 &&
            d.statsSampleCount >= 1 &&
            d.latestStats !== null &&
            typeof d.latestStats.audioBytesReceived === 'number' &&
            d.latestStats.audioBytesReceived > 0,
          { timeoutMs: 25_000, label: `${p.name} baseline LiveKit audio` },
        ),
      ),
    );

    // 阶段 1：0% 丢包基线（4 秒）
    const baselineSamples = await sampleVoiceWindow(players, 4_000, 1_000);
    const baselineEnd = baselineSamples.at(-1).peers;
    report.stages.baseline = {
      netem: 'none (0% loss)',
      samples: baselineSamples,
    };
    for (const peer of baselineEnd) {
      assert.equal(peer.connected, true, `基线期 ${peer.player} 应保持连通`);
      assert.equal(
        peer.remoteAudioTrackCount,
        2,
        `基线期 ${peer.player} 应精确订阅 2 条远端音轨`,
      );
    }

    // 阶段 2：轻度弱网 delay 40ms 10ms loss 3%（约 80ms RTT + 20ms 抖动 + 3% 随机丢包），持续 5 秒
    applyNetemLo(['delay', '40ms', '10ms', 'loss', '3%']);
    const mildStartReconnects = new Map(
      baselineEnd.map((p) => [p.player, p.reconnectCount]),
    );
    const mildSamples = await sampleVoiceWindow(players, 5_000, 1_000);
    const mildEnd = mildSamples.at(-1).peers;
    report.stages.mildWeakNet = {
      netem: 'delay 40ms 10ms loss 3%',
      samples: mildSamples,
    };
    for (const peer of mildEnd) {
      assert.equal(peer.connected, true, `轻度 3% 丢包期 ${peer.player} 应保持音频连通`);
      assert.equal(
        peer.reconnectCount - (mildStartReconnects.get(peer.player) ?? 0),
        0,
        `轻度 3% 丢包不应引发重连风暴（${peer.player} reconnectCount 增长）`,
      );
      assert.ok(
        peer.statsSampleCount > 1 && peer.latestStats !== null,
        `轻度弱网期应持续采集真实音频统计 (${peer.player})`,
      );
    }

    // 阶段 3：重度丢包 delay 60ms 15ms loss 10%，持续 5 秒
    applyNetemLo(['delay', '60ms', '15ms', 'loss', '10%']);
    const heavySamples = await sampleVoiceWindow(players, 5_000, 1_000);
    const heavyEnd = heavySamples.at(-1).peers;
    report.stages.heavyLoss = {
      netem: 'delay 60ms 15ms loss 10%',
      samples: heavySamples,
    };
    for (const peer of heavyEnd) {
      assert.ok(
        peer.remoteAudioTrackCount <= 2,
        `重度丢包期不得产生重复远端音轨 (${peer.player}: ${peer.remoteAudioTrackCount})`,
      );
      assert.ok(
        peer.latestStats !== null &&
          typeof peer.latestStats.packetsReceived === 'number' &&
          peer.latestStats.packetsReceived > 0,
        `重度丢包期应采集到真实收包统计 (${peer.player})`,
      );
    }

    // 阶段 4：突发断流 loss 100% 持续 500ms 后立即恢复
    applyNetemLo(['loss', '100%']);
    await sleep(500);
    clearNetemLo();

    const recoveredStates = await Promise.all(
      players.map((p) =>
        p.waitForVoiceDebug(
          (d) =>
            d.connected === true &&
            d.isLocalAudioPublished === true &&
            d.remoteAudioTrackCount === 2,
          { timeoutMs: 15_000, label: `${p.name} recover after 500ms 100% loss` },
        ),
      ),
    );
    const recoverySamples = await sampleVoiceWindow(players, 2_000, 1_000);
    report.stages.burstOutageRecovery = {
      netem: 'loss 100% for 500ms -> cleared',
      recoveredStates,
      samples: recoverySamples,
    };
    for (const peer of recoverySamples.at(-1).peers) {
      assert.equal(
        peer.remoteAudioTrackCount,
        2,
        `突发断流恢复后 ${peer.player} 远端音轨数应精确为 2（禁止重复音轨）`,
      );
    }

    // 恢复后立即开局入夜，校验服务端夜晚强制禁言在弱网恢复后依然 100% 生效
    await p0.page.getByTestId('start-game-btn').click();
    await Promise.all(
      players.map((p) =>
        p.waitForVoiceDebug(
          (d) =>
            d.serverCanPublish === false &&
            d.effectiveMicEnabled === false &&
            d.isLocalAudioPublished === false,
          { timeoutMs: 15_000, label: `${p.name} post-recovery night server mute` },
        ),
      ),
    );
    report.stages.postRecoveryNightMute = { verified: true };

    for (const p of players) {
      assert.deepEqual(
        p.pageErrors,
        [],
        `${p.name} 在弱网矩阵中出现未捕获 pageerror: ${p.pageErrors.join(' | ')}`,
      );
    }

    report.status = 'passed';
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(
      WEAK_NET_REPORT_PATH,
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8',
    );
    console.log(
      `[E2E 03] Linux tc netem 4 档弱网音频矩阵全部通过，报告已写入 ${WEAK_NET_REPORT_PATH}`,
    );
    return { skipped: false, report };
  } catch (err) {
    report.status = 'failed';
    report.error = err instanceof Error ? err.message : String(err);
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(
      WEAK_NET_REPORT_PATH,
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8',
    );
    throw err;
  } finally {
    // 铁律：无论成功或异常，务必清理 lo 的 tc netem 规则
    clearNetemLo();
    await Promise.all(players.map((p) => p.close()));
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  }
}
