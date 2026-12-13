# 夜话桌 · 插件化多人联机游玩平台（`party-online`）

一个实验性、开放式、高内聚低耦合的多形态联机游玩平台，采用 `pnpm` TypeScript Monorepo 架构：

- **多形态插件化平台 SPI**：公共房间管理、加密恢复凭证、单连接顶替防竞态、WS 协议心跳保活、命令幂等去重与 LiveKit 实时音视频控制面与具体游戏彻底解耦；原生支持 `web-native`（网页原生）、`external-mod`（外部联机 Mod 桥接）与 `stream-input`（远程串流同屏）三种游戏形态。详见 [CONTRIBUTING_GAMES.md](./CONTRIBUTING_GAMES.md)。
- **内置 3 款完整可玩游戏插件**（零修改平台公共层，全部通过 `GamePluginRegistry` 接入）：
  - **三人一夜狼人杀**（`one-night-werewolf`，3 人）：固定公开夜晚日程零时序泄露、三层身份隔离、孤狼/预言家/强盗/捣蛋鬼完整 6 身份规则、服务端夜晚强制禁言。
  - **谁是间谍**（`spyfall`，3–8 人）：24 个中文趣味场景与专属职业分发、零泄露间谍视图、自由语音审讯、随时发起指认表决、终局投票与间谍猜地反杀机制。
  - **你画我猜**（`draw-guess`，2–8 人）：126 个 6 大类别中文趣味词库、实时增量矢量画板与断线全量画布恢复、防剧透自动打码、过半时间字数/类别提示与竞速计分排行榜。
- **低延迟实时音视频与弱网优化**：基于 LiveKit SFU（Opus RED 抗突发丢包 + DTX + 音频优先分级降级 + 服务端精确 `canPublishSources` 与强静轨）；`@online/webrtc` 独立承载 W3C 标准候选对识别、缺失恒为 `null` 的音频统计提取、选路切换（`自动 / 直连 / 中继`）与只读诊断观察器。

## 目录结构

```text
├── packages/
│   ├── shared/     # 跨端共享插件 SPI 元数据、Zod 协议 Schema、中文角色/错误词典
│   └── webrtc/     # 音频 WebRTC 统计、ICE 校验、选路、TURN 凭证、弱网降级与只读观察器
├── apps/
│   ├── server/     # Express + ws 权威服务端（零耦合房间层 + 插件注册表 + LiveKit 控制面）
│   └── web/        # React + Vite + Tailwind v4 前端（原型定稿后接入）
└── .github/workflows/ci.yml  # 按 commit 并发的并行 CI（含真实 livekit-server v1.14.0 集成验证）
```

## 快速开始（`pnpm`）

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

启动服务端（默认端口 `3001`）：

```bash
pnpm dev:server
```

### LiveKit 语音环境变量（可选；未配置时游戏控制面照常独立运行）

- `LIVEKIT_URL`：客户端 WebSocket 地址（例如 `ws://127.0.0.1:7880`）
- `LIVEKIT_API_HOST`：服务端管理地址（默认由 `LIVEKIT_URL` 自动派生）
- `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET`：LiveKit 鉴权密钥
- `STUN_URLS` / `TURN_URLS` / `TURN_SECRET`（或 `TURN_SECRET_FILE`）：可选外接 Coturn 短期 TURN 配置
