/**
 * 「火拼泡泡龙（Bubble Battle）」标准 GamePlugin 适配器。
 */

import {
  BUBBLE_BATTLE_META,
  ERROR_MESSAGES,
  bubbleConfigureGamePayloadSchema,
  bubbleFirePayloadSchema,
  bubbleReturnToLobbyPayloadSchema,
  bubbleStartRoundPayloadSchema,
  bubbleSwapPayloadSchema,
  bubbleUpdateAimPayloadSchema,
} from '@online/shared';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../../platform/GamePlugin.js';
import {
  BubbleBattleSession,
  type BubbleBattleSessionOptions,
} from './BubbleBattleSession.js';

class BubbleBattlePluginSessionAdapter implements GamePluginSession {
  private readonly session: BubbleBattleSession;

  constructor(host: GamePluginHost, options: BubbleBattleSessionOptions) {
    this.session = new BubbleBattleSession(host, options);
  }

  getPhase(): string {
    return this.session.getPhase();
  }

  isRoundActive(): boolean {
    return this.session.isRoundActive();
  }

  getMediaPolicy() {
    return this.session.getMediaPolicy();
  }

  handleGameCommand(
    playerId: string,
    command: GamePluginCommand,
  ): GamePluginCommandOutcome {
    switch (command.action) {
      case 'configure_game': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = bubbleConfigureGamePayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.configureGame(parsed.data.difficulty);
      }

      case 'start_round':
      case 'start_game': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = bubbleStartRoundPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.startRound(parsed.data.difficulty);
      }

      case 'fire_bubble': {
        const parsed = bubbleFirePayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.fireBubble(
          playerId,
          parsed.data.roundId,
          parsed.data.angleRad,
          parsed.data.swapHeld ?? false,
        );
      }

      case 'swap_bubble': {
        const parsed = bubbleSwapPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.swapBubble(playerId, parsed.data.roundId);
      }

      case 'update_aim': {
        const parsed = bubbleUpdateAimPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.updateAim(
          playerId,
          parsed.data.roundId,
          parsed.data.angleRad,
        );
      }

      case 'return_to_lobby': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = bubbleReturnToLobbyPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.returnToLobby(parsed.data.roundId);
      }

      default:
        return {
          ok: false,
          code: 'INVALID_MESSAGE',
          messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
        };
    }
  }

  projectSnapshot(forPlayerId: string) {
    return this.session.projectSnapshot(forPlayerId);
  }

  destroy(): void {
    this.session.destroy();
  }
}

export function createBubbleBattlePlugin(
  options: BubbleBattleSessionOptions = {},
): GamePlugin {
  return {
    meta: BUBBLE_BATTLE_META,
    createSession(host) {
      return new BubbleBattlePluginSessionAdapter(host, options);
    },
  };
}
