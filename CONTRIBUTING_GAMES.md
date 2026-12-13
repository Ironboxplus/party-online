# 综合联机平台游戏插件接入指南（`CONTRIBUTING_GAMES.md`）

本平台采用**高内聚、低耦合的插件化架构**：公共房间管理、身份恢复凭证、单连接防顶号竞态、WS 协议心跳保活、命令幂等去重、以及基于 LiveKit 的低延迟实时音视频控制面全部由平台核心统一承载；任何新游戏（无论形态）只需实现标准 `GamePlugin` SPI 并注册到 `GamePluginRegistry`，**零修改平台与现有游戏代码**即可上线运行。

---

## 1. 三种开放的游戏接入形态

共享元数据契约定义在 `packages/shared/src/plugin.ts`（`GameIntegrationMode`）：

| 接入形态（`integrationMode`） | 典型游戏示例 | 平台提供的通用能力 | 插件自身负责的职责 |
|---|---|---|---|
| `web-native`（网页原生游戏） | 三人一夜狼人杀、你画我猜、桌游卡牌 | 房间生命周期、恢复凭证、幂等去重、语音与禁言控制 | 游戏状态机、回合规则、按玩家过滤的私有快照投影 |
| `external-mod`（外部联机 Mod） | Noita 联机 Mod、单机游戏联机插件 | 房间大厅、成员匹配、低延迟语音房、指令同步与重连 | 房间种子/配置协商、Mod 事件桥接、同步状态校验 |
| `stream-input`（远程串流同屏） | 远程双人同屏、接力控制主机单机游戏 | 音视频+屏幕共享令牌、弱网音频优先降级、成员权限 | 串流阶段切换、控制权租约/交接与断线释放输入 |

---

## 2. 核心接口与目录位置

| 层级 | 文件路径 | 核心导出 |
|---|---|---|
| 跨端共享 SPI 元数据与音视频策略 | `packages/shared/src/plugin.ts` | `GamePluginMetadata`、`MediaCapabilities`、`MediaPolicy`、`createMediaPolicy` |
| 跨端通用 WS 协议 | `packages/shared/src/protocol.ts` | `clientEventSchema`（通用 `game_command` 通道）、`platformServerEventSchema` |
| 弱网音频优先与低延迟预设 | `packages/webrtc/src/media-profiles.ts` | `LOW_LATENCY_VOICE_PROFILE`、`AV_HIGH_PROFILE`、`computeMediaDegradationDecision` |
| 服务端插件接口 | `apps/server/src/platform/GamePlugin.ts` | `GamePlugin`、`GamePluginSession`、`GamePluginHost`、`GamePluginCommand` |
| 服务端插件注册表 | `apps/server/src/platform/GamePluginRegistry.ts` | `GamePluginRegistry` |
| 公共房间管理器（零游戏耦合） | `apps/server/src/platform/PlatformRoomManager.ts` | `PlatformRoomManager` |
| LiveKit 实时音视频服务 | `apps/server/src/voice/LiveKitVoiceService.ts` | `LiveKitVoiceService`（`room-${roomCode}`、`canPublishSources`、服务端强制静轨） |
| 官方内置插件参考实现 | `apps/server/src/plugins/one-night-werewolf/OneNightWerewolfPlugin.ts`、`apps/server/src/plugins/spyfall/SpyfallPlugin.ts`、`apps/server/src/plugins/draw-guess/DrawGuessPlugin.ts` | `createOneNightWerewolfPlugin`（3 人保密回合 + 服务端夜晚禁言）、`createSpyfallPlugin`（3–8 人语音审讯 + 猜地反杀）、`createDrawGuessPlugin`（2–8 人实时增量画板 + 防剧透竞速猜词） |

---

## 3. 接入一款新游戏插件的 4 个步骤

### 第一步：声明插件元信息（`GamePluginMetadata`）

定义唯一 `id`（小写字母数字与连字符）、中文名称、`integrationMode`、人数上下限（`minPlayers` / `maxPlayers`）以及 `mediaCapabilities`：

```ts
import { createMediaPolicy, type GamePluginMetadata } from '@online/shared';

export const MY_GAME_META: GamePluginMetadata = {
  id: 'my-coop-game',
  name: '我的协作游戏',
  subtitle: '实时语音 · 2-4 人联机',
  description: '一句话中文介绍。',
  status: 'available',
  integrationMode: 'web-native', // 或 'external-mod' | 'stream-input'
  minPlayers: 2,
  maxPlayers: 4,
  recommendedPlayers: 4,
  estimatedMinutes: 10,
  supportsVoice: true,
  mediaCapabilities: {
    audio: true,
    video: false,
    screenShare: false,
    dataChannel: false,
  },
};
```

> 平台自动读取 `meta.maxPlayers` 控制房间容量与玩家身份色分配，禁止在平台层写死人数上限。

### 第二步：实现 `GamePlugin` 与 `GamePluginSession`

在 `apps/server/src/plugins/<game-id>/` 下创建插件模块，实现以下契约：

```ts
import { ERROR_MESSAGES, createMediaPolicy } from '@online/shared';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../../platform/GamePlugin.js';

export function createMyGamePlugin(): GamePlugin {
  return {
    meta: MY_GAME_META,
    createSession(host: GamePluginHost): GamePluginSession {
      let phase: 'LOBBY' | 'PLAYING' = 'LOBBY';
      let mediaPolicy = createMediaPolicy({
        canPublishAudio: true,
        reason: 'OPEN_MIC',
      });

      return {
        getPhase: () => phase,
        isRoundActive: () => phase !== 'LOBBY',
        getMediaPolicy: () => mediaPolicy,

        handleGameCommand(
          playerId: string,
          command: GamePluginCommand,
        ): GamePluginCommandOutcome {
          // 经过平台鉴权与 commandId 幂等去重后到达此处
          if (command.action === 'start_round') {
            if (!command.isHost) {
              return {
                ok: false,
                code: 'HOST_ONLY',
                messageZh: ERROR_MESSAGES.HOST_ONLY,
              };
            }
            phase = 'PLAYING';
            host.broadcastSnapshots();
            return { ok: true, messageZh: '对局已开始' };
          }
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        },

        projectSnapshot(forPlayerId: string) {
          // 重要：所有私密信息必须在此按 forPlayerId 过滤！
          return { phase, viewerId: forPlayerId };
        },

        destroy() {
          // 清理本会话内部所有定时器，防止句柄泄漏
        },
      };
    },
  };
}
```

### 第三步：通过通用通道发送命令与动态控制实时音视频

1. **客户端命令通道**：无需改动平台协议，直接通过 `game_command` 发送：
   ```json
   {
     "event": "game_command",
     "commandId": "唯一幂等 UUID",
     "action": "start_round",
     "payload": {}
   }
   ```
2. **动态实时音视频权限**：在插件内调用 `host.applyMediaPolicy(createMediaPolicy({ canPublishAudio, canPublishVideo, canPublishScreen, reason }))`：
   - 平台会自动广播 `voice_policy_updated`；
   - `LiveKitVoiceService` 会自动向 LiveKit 房间 `room-${roomCode}` 同步 `canPublishSources`，并在收回权限时服务端强制静音已发布违规轨道；
   - 后续新加入或重连玩家通过 `POST /api/rooms/:roomCode/voice-token` 领取的 JWT 自动携带最新权限。
3. **弱网音频优先降级**：若游戏启用视频或屏幕共享，前端接入 `@online/webrtc` 的 `computeMediaDegradationDecision`，在弱网时自动按「降清晰度/帧率 → 暂停非必要视频 → 保持 Opus RED + DTX 语音畅通」分级降级。

### 第四步：注册插件并编写零耦合契约测试

在应用启动或 `createAppServer({ extraPlugins: [createMyGamePlugin()] })` 中向 `GamePluginRegistry` 注册插件，`GET /api/games` 与 WebSocket 建房自动生效。

提交前请参考 `apps/server/tests/plugin-architecture.test.ts` 补充测试，确保：
- 面向用户的文案与错误提示全部为中文；
- `projectSnapshot(forPlayerId)` 严格零泄密；
- `destroy()` 清理全部定时器；
- 经 `pnpm typecheck`、`pnpm build` 与连续两次 `pnpm test` 双绿通过。
