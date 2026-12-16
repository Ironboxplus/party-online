import { BotManager } from './BotManager.js';
import type { FreeGlmClient, FreeGlmClientOptions } from './FreeGlmClient.js';
import { AvalonBotDriver } from './drivers/AvalonBotDriver.js';
import { BubbleBattleBotDriver } from './drivers/BubbleBattleBotDriver.js';
import { ClassicWerewolfBotDriver } from './drivers/ClassicWerewolfBotDriver.js';
import { DrawGuessBotDriver } from './drivers/DrawGuessBotDriver.js';
import { MegaMinesweeperBotDriver } from './drivers/MegaMinesweeperBotDriver.js';
import { OneNightWerewolfBotDriver } from './drivers/OneNightWerewolfBotDriver.js';
import { SpyfallBotDriver } from './drivers/SpyfallBotDriver.js';

export * from './BotManager.js';
export * from './FreeGlmClient.js';
export * from './personas.js';
export * from './types.js';

export function createDefaultBotManager(options?: {
  readonly llm?: FreeGlmClient;
  readonly llmOptions?: FreeGlmClientOptions;
}): BotManager {
  return new BotManager({
    llm: options?.llm,
    llmOptions: options?.llmOptions,
    drivers: [
      new ClassicWerewolfBotDriver(),
      new OneNightWerewolfBotDriver(),
      new AvalonBotDriver(),
      new SpyfallBotDriver(),
      new DrawGuessBotDriver(),
      new BubbleBattleBotDriver(),
      new MegaMinesweeperBotDriver(),
    ],
  });
}
