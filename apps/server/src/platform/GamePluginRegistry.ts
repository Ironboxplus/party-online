/**
 * 服务端游戏插件注册表。
 *
 * 负责集中管理所有已接入平台的游戏插件，并向 HTTP `/api/games` 与 PlatformRoomManager
 * 提供统一的游戏清单与插件工厂查找，彻底消除硬编码游戏分支。
 */

import {
  PLANNED_GAME_CATALOG,
  type GameCatalogEntry,
} from '@online/shared';
import type { GamePlugin } from './GamePlugin.js';

export class GamePluginRegistry {
  private readonly plugins = new Map<string, GamePlugin>();

  register(plugin: GamePlugin, options?: { replace?: boolean }): this {
    const id = plugin.meta.id;
    if (!options?.replace && this.plugins.has(id)) {
      throw new Error(`游戏插件「${id}」已注册，不能重复注册`);
    }
    this.plugins.set(id, plugin);
    return this;
  }

  unregister(gameId: string): boolean {
    return this.plugins.delete(gameId);
  }

  get(gameId: string): GamePlugin | undefined {
    return this.plugins.get(gameId);
  }

  has(gameId: string): boolean {
    return this.plugins.has(gameId);
  }

  listPlugins(): GamePlugin[] {
    return [...this.plugins.values()];
  }

  /**
   * 汇总所有已注册可用插件与平台规划占位清单，自动去重。
   */
  listCatalog(): GameCatalogEntry[] {
    const registeredMetas = [...this.plugins.values()].map((p) => p.meta);
    const registeredIds = new Set(registeredMetas.map((m) => m.id));
    const planned = PLANNED_GAME_CATALOG.filter(
      (entry) => !registeredIds.has(entry.id),
    );
    return [...registeredMetas, ...planned];
  }
}
