import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from './app.js';

export * from './app.js';
export * from './bots/index.js';
export * from './config.js';
export * from './platform/GamePlugin.js';
export * from './platform/GamePluginRegistry.js';
export * from './platform/PlatformRoomManager.js';
export * from './plugins/one-night-werewolf/OneNightWerewolfPlugin.js';
export * from './plugins/classic-werewolf/ClassicWerewolfPlugin.js';
export * from './plugins/classic-werewolf/ClassicWerewolfSession.js';
export * from './plugins/avalon/AvalonPlugin.js';
export * from './plugins/bubble-battle/BubbleBattlePlugin.js';
export * from './plugins/bubble-battle/BubbleBattleSession.js';
export * from './plugins/mega-minesweeper/MegaMinesweeperPlugin.js';
export * from './plugins/mega-minesweeper/MegaMinesweeperSession.js';
export * from './plugins/spyfall/SpyfallPlugin.js';
export * from './plugins/spyfall/SpyfallSession.js';
export * from './plugins/draw-guess/DrawGuessPlugin.js';
export * from './plugins/draw-guess/DrawGuessSession.js';
export * from './voice/LiveKitVoiceService.js';
export * from './games/werewolf/types.js';
export * from './games/werewolf/GameStateFactory.js';
export * from './games/werewolf/NightPhaseEngine.js';
export * from './games/werewolf/ResolutionEngine.js';
export * from './games/werewolf/PlayerViewProjector.js';
export * from './games/werewolf/WerewolfSession.js';

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const port = Number.parseInt(process.env.PORT ?? '3001', 10);
  const host = process.env.HOST ?? '0.0.0.0';
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const staticWebDir =
    process.env.STATIC_WEB_DIR ??
    path.resolve(currentDir, '../../web/dist');

  const server = createAppServer({
    port: Number.isFinite(port) ? port : 3001,
    host,
    staticWebDir,
  });

  server
    .start()
    .then((info) => {
      console.log(`联机平台服务已启动: ${info.baseUrl} (WS: ${info.wsUrl})`);
    })
    .catch((err) => {
      console.error('服务启动失败:', err);
      process.exit(1);
    });

  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
