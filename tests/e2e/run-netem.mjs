#!/usr/bin/env node
/**
 * Linux tc netem 弱网音频模拟矩阵入口。
 */

import {
  WEAK_NET_REPORT_PATH,
  runWebrtcNetemMatrix,
} from './specs/03-webrtc-netem-weak-net.mjs';

async function main() {
  const t0 = Date.now();
  console.log('▶ 运行 E2E 套件：03-webrtc-netem-weak-net (Linux tc netem 4 档弱网矩阵)');
  try {
    const result = await runWebrtcNetemMatrix();
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    if (result.skipped) {
      console.log(`↷ 已跳过 (${elapsed}s): 报告已写入 ${WEAK_NET_REPORT_PATH}`);
    } else {
      console.log(`✓ 通过 (${elapsed}s): 报告已写入 ${WEAK_NET_REPORT_PATH}`);
    }
    process.exit(0);
  } catch (err) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.error(`✗ 失败 (${elapsed}s): 03-webrtc-netem-weak-net`);
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
