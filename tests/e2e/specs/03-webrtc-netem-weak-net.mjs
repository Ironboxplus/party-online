/**
 * E2E 套件 03：Linux CI 真实 `tc netem` 弱网模拟矩阵 + LiveKit SFU 权威状态实测。
 *
 * 严格约束与窗口增量断言（P1-13）：
 * - 仅在 Linux 且 NETEM_ENABLED=1 时操控 lo 网卡 qdisc，try/finally 必清理 `tc qdisc del dev lo root`；
 * - 实测 4 个真实网络档位并校验每个阶段的窗口增量（绝不仅检查累计值 > 0）：
 *   1. baseline（0% 丢包）：记录基线 RTT 与收包基线；
 *   2. mild_loss（delay 40ms 10ms loss 3%，5s）：断言窗口 packetsReceived 正增长、无重连风暴（reconnectCount 增量===0）、且至少 1 路实测 RTT >= baselineRtt + 50ms（证明 netem 真实作用于媒体链路）；
 *   3. heavy_loss（delay 60ms 15ms loss 10%，5s）：断言窗口 packetsReceived 正增长、至少 1 路观测到 packetLossRate > 0 或 concealmentRatio > 0、无重复音轨；
 *   4. burst_outage（loss 100% 持续 500ms 后恢复）：自动恢复且无重复音轨；恢复后开局入夜，同时从浏览器端与真实 LiveKit SFU 服务端（RoomServiceClient.listParticipants）双重断言全部 3 位参与者 permission.canPublish === false！
 * - 将完整非敏感实测结果输出至 tests/e2e/weak-net-report.json 供 CI 上传 artifact。
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_ROOT,
  createPlayerSession,
  createRoomViaUi,
  isLiveKitEnvConfigured,
  joinRoomViaUi,
  launchAudioChromium,
  sleep,
  startE2eServer,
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

function loadLiveKitRoomServiceClient() {
  const serverPkgAnchor = path.join(REPO_ROOT, 'apps', 'server', 'package.json');
  const req = createRequire(serverPkgAnchor);
  const { RoomServiceClient } = req('livekit-server-sdk');
  const apiHost =
    process.env.LIVEKIT_API_HOST ||
    (process.env.LIVEKIT_URL || '')
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://');
  return new RoomServiceClient(
    apiHost,
    process.env.LIVEKIT_API_KEY,
    process.env.LIVEKIT_API_SECRET,
  );
}

function readPacketCountMap(peers) {
  const map = new Map();
  for (const peer of peers) {
    const count = peer.latestStats?.packetsReceived;
    map.set(peer.player, typeof count === 'number' ? count : 0);
  }
  return map;
}

function computeWindowSummary(samples, startPacketsByPeer) {
  let maxRttMs = null;
  let maxPacketLossRate = 0;
  let maxConcealmentRatio = 0;
  const rttSamples = [];

  for (const tick of samples) {
    for (const peer of tick.peers) {
      const stats = peer.latestStats;
      if (!stats) continue;
      if (typeof stats.roundTripTimeMs === 'number') {
        rttSamples.push(stats.roundTripTimeMs);
        maxRttMs =
          maxRttMs === null
            ? stats.roundTripTimeMs
            : Math.max(maxRttMs, stats.roundTripTimeMs);
      }
      if (
        typeof stats.packetLossRate === 'number' &&
        stats.packetLossRate > maxPacketLossRate
      ) {
        maxPacketLossRate = stats.packetLossRate;
      }
      if (
        typeof stats.concealmentRatio === 'number' &&
        stats.concealmentRatio > maxConcealmentRatio
      ) {
        maxConcealmentRatio = stats.concealmentRatio;
      }
    }
  }

  rttSamples.sort((a, b) => a - b);
  const medianRttMs =
    rttSamples.length > 0
      ? rttSamples[Math.floor(rttSamples.length / 2)]
      : null;

  const lastPeers = samples.at(-1)?.peers ?? [];
  const packetDeltaByPeer = {};
  for (const peer of lastPeers) {
    const endPackets =
      typeof peer.latestStats?.packetsReceived === 'number'
        ? peer.latestStats.packetsReceived
        : 0;
    const startPackets = startPacketsByPeer.get(peer.player) ?? 0;
    packetDeltaByPeer[peer.player] = endPackets - startPackets;
  }

  return {
    medianRttMs,
    maxRttMs,
    maxPacketLossRate,
    maxConcealmentRatio,
    packetDeltaByPeer,
  };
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

  clearNetemLo();

  const { server, info } = await startE2eServer({
    timing: {
      nightPhaseDurationMs: 8_000,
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

    // 等待全部 3 端与真实 LiveKit 建立双向音频流并产出首批统计
    const initialDebugs = await Promise.all(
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
    const initialPacketsMap = new Map(
      players.map((p, idx) => [
        p.name,
        initialDebugs[idx]?.latestStats?.packetsReceived ?? 0,
      ]),
    );

    // 阶段 1：0% 丢包基线（4 秒）
    const baselineSamples = await sampleVoiceWindow(players, 4_000, 1_000);
    const baselineEnd = baselineSamples.at(-1).peers;
    const baselineSummary = computeWindowSummary(
      baselineSamples,
      initialPacketsMap,
    );
    const baselineRttMs = baselineSummary.medianRttMs ?? 0;
    report.stages.baseline = {
      netem: 'none (0% loss)',
      summary: baselineSummary,
      samples: baselineSamples,
    };
    for (const peer of baselineEnd) {
      assert.equal(peer.connected, true, `基线期 ${peer.player} 应保持连通`);
      assert.equal(
        peer.remoteAudioTrackCount,
        2,
        `基线期 ${peer.player} 应精确订阅 2 条远端音轨`,
      );
      assert.ok(
        (baselineSummary.packetDeltaByPeer[peer.player] ?? 0) > 0,
        `基线期 ${peer.player} 窗口收包增量应 > 0`,
      );
    }

    // 阶段 2：轻度弱网 delay 40ms 10ms loss 3%（约 +80ms RTT + 抖动 + 3% 丢包），持续 5 秒
    const mildStartPackets = readPacketCountMap(baselineEnd);
    const mildStartReconnects = new Map(
      baselineEnd.map((p) => [p.player, p.reconnectCount]),
    );
    applyNetemLo(['delay', '40ms', '10ms', 'loss', '3%']);
    const mildSamples = await sampleVoiceWindow(players, 5_000, 1_000);
    const mildEnd = mildSamples.at(-1).peers;
    const mildSummary = computeWindowSummary(mildSamples, mildStartPackets);
    report.stages.mildWeakNet = {
      netem: 'delay 40ms 10ms loss 3%',
      summary: mildSummary,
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
        (mildSummary.packetDeltaByPeer[peer.player] ?? 0) > 0,
        `轻度弱网期 ${peer.player} 窗口收包增量应 > 0`,
      );
    }
    assert.ok(
      mildSummary.maxRttMs !== null &&
        mildSummary.maxRttMs >= baselineRttMs + 50,
      `轻度弱网（双程 +80ms）应使至少 1 路实测 RTT >= 基线(${baselineRttMs}ms) + 50ms，实际 maxRttMs=${mildSummary.maxRttMs}`,
    );

    // 阶段 3：重度丢包 delay 60ms 15ms loss 10%，持续 5 秒
    const heavyStartPackets = readPacketCountMap(mildEnd);
    applyNetemLo(['delay', '60ms', '15ms', 'loss', '10%']);
    const heavySamples = await sampleVoiceWindow(players, 5_000, 1_000);
    const heavyEnd = heavySamples.at(-1).peers;
    const heavySummary = computeWindowSummary(heavySamples, heavyStartPackets);
    report.stages.heavyLoss = {
      netem: 'delay 60ms 15ms loss 10%',
      summary: heavySummary,
      samples: heavySamples,
    };
    for (const peer of heavyEnd) {
      assert.ok(
        peer.remoteAudioTrackCount <= 2,
        `重度丢包期不得产生重复远端音轨 (${peer.player}: ${peer.remoteAudioTrackCount})`,
      );
      assert.ok(
        (heavySummary.packetDeltaByPeer[peer.player] ?? 0) > 0,
        `重度丢包期 ${peer.player} 窗口收包增量应 > 0`,
      );
    }
    assert.ok(
      heavySummary.maxPacketLossRate > 0 || heavySummary.maxConcealmentRatio > 0,
      `10% 丢包重度弱网窗口内至少 1 路应观测到真实丢包率或音频补偿比例 > 0 (loss=${heavySummary.maxPacketLossRate}, concealment=${heavySummary.maxConcealmentRatio})`,
    );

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

    // 恢复后立即开局入夜：同时从浏览器客户端 + 真实 LiveKit SFU 服务端双重验证强制禁言！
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

    // 直接向真实 LiveKit SFU 查询参与者权威权限，确认 SFU 侧 canPublish === false
    const roomService = loadLiveKitRoomServiceClient();
    const lkRoomName = `room-${roomCode.toLowerCase()}`;
    const sfuParticipants = await roomService.listParticipants(lkRoomName);
    assert.equal(
      sfuParticipants.length,
      3,
      `LiveKit SFU 房间 ${lkRoomName} 应包含 3 位参与者，实际 ${sfuParticipants.length}`,
    );
    for (const participant of sfuParticipants) {
      assert.equal(
        participant.permission?.canPublish ?? false,
        false,
        `SFU 权威校验失败：参与者 ${participant.identity} 在夜晚仍拥有 canPublish=true`,
      );
    }
    report.stages.postRecoveryNightMute = {
      verifiedClientSide: true,
      verifiedSfuAuthoritative: true,
      sfuParticipantCount: sfuParticipants.length,
      sfuCanPublishFlags: sfuParticipants.map((pt) => ({
        identity: pt.identity,
        canPublish: Boolean(pt.permission?.canPublish),
      })),
    };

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
      `[E2E 03] Linux tc netem 4 档弱网音频矩阵 + SFU 权威禁言校验全部通过，报告已写入 ${WEAK_NET_REPORT_PATH}`,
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
