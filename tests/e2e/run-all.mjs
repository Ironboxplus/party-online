#!/usr/bin/env node
/**
 * 三浏览器 E2E 统一入口（串联运行 01 狼人杀+LiveKit语音 与 02 谁是间谍+你画我猜）。
 */

import { runWerewolfLiveKitE2e } from './specs/01-werewolf-livekit.mjs';
import { runSpyfallAndDrawGuessE2e } from './specs/02-spyfall-and-draw-guess.mjs';
import { runWebrtcDashboardE2e } from './specs/04-webrtc-dashboard.mjs';
import { runWerewolfSuiteAndGuidesE2e } from './specs/05-werewolf-suite-and-guides.mjs';
import { runBatch2GamesE2e } from './specs/06-batch2-games.mjs';

const suites = [
  {
    name: '01-werewolf-livekit (三人一夜狼人杀 + LiveKit 语音禁言 + 重连 + 390px)',
    fn: runWerewolfLiveKitE2e,
  },
  {
    name: '02-spyfall-and-draw-guess (谁是间谍 + 你画我猜 三浏览器全链路)',
    fn: runSpyfallAndDrawGuessE2e,
  },
  {
    name: '04-webrtc-dashboard (双视角实时 WebRTC 房内监控台 + /webrtc SFU SSE 大盘)',
    fn: runWebrtcDashboardE2e,
  },
  {
    name: '05-werewolf-suite-and-guides (玩法教程 + 公屏禁言 + 5人一夜新角色 + 6人经典狼人杀亡灵禁言)',
    fn: runWerewolfSuiteAndGuidesE2e,
  },
  {
    name: '06-batch2-games (火拼泡泡龙 + 大屏竞技扫雷 + 阿瓦隆 5人刺杀 + 点击说明浮层 + 390px)',
    fn: runBatch2GamesE2e,
  },
];

async function main() {
  let passed = 0;
  let failed = 0;
  const startedAll = Date.now();

  for (const suite of suites) {
    const t0 = Date.now();
    console.log(`\n▶ 运行 E2E 套件：${suite.name}`);
    try {
      await suite.fn();
      const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
      console.log(`✓ 通过 (${elapsed}s): ${suite.name}`);
      passed += 1;
    } catch (err) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
      console.error(`✗ 失败 (${elapsed}s): ${suite.name}`);
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      failed += 1;
    }
  }

  const totalSec = ((Date.now() - startedAll) / 1000).toFixed(2);
  console.log(
    `\n=== E2E 汇总 === passed=${passed} failed=${failed} total=${suites.length} (${totalSec}s)`,
  );
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
