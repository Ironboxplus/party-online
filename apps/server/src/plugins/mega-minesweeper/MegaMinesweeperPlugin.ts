/**
 * 「大屏竞技扫雷（Mega Minesweeper）」标准 GamePlugin 适配器。
 */

import {
  ERROR_MESSAGES,
  MEGA_MINESWEEPER_META,
  megaMinesweeperChordRevealPayloadSchema,
  megaMinesweeperConfigureGamePayloadSchema,
  megaMinesweeperMoveCursorPayloadSchema,
  megaMinesweeperReturnToLobbyPayloadSchema,
  megaMinesweeperRevealCellPayloadSchema,
  megaMinesweeperStartRoundPayloadSchema,
  megaMinesweeperToggleFlagPayloadSchema,
} from '@online/shared';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../../platform/GamePlugin.js';
import {
  MegaMinesweeperSession,
  type MegaMinesweeperSessionOptions,
} from './MegaMinesweeperSession.js';

class MegaMinesweeperPluginSessionAdapter implements GamePluginSession {
  private readonly session: MegaMinesweeperSession;

  constructor(host: GamePluginHost, options: MegaMinesweeperSessionOptions) {
    this.session = new MegaMinesweeperSession(host, options);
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
        const parsed = megaMinesweeperConfigureGamePayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.configureGame(parsed.data);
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
        const parsed = megaMinesweeperStartRoundPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.startRound(parsed.data);
      }

      case 'reveal_cell': {
        const parsed = megaMinesweeperRevealCellPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.revealCell(
          playerId,
          parsed.data.roundId,
          parsed.data.row,
          parsed.data.col,
        );
      }

      case 'toggle_flag': {
        const parsed = megaMinesweeperToggleFlagPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.toggleFlag(
          playerId,
          parsed.data.roundId,
          parsed.data.row,
          parsed.data.col,
        );
      }

      case 'chord_reveal': {
        const parsed = megaMinesweeperChordRevealPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.chordReveal(
          playerId,
          parsed.data.roundId,
          parsed.data.row,
          parsed.data.col,
        );
      }

      case 'move_cursor': {
        const parsed = megaMinesweeperMoveCursorPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.moveCursor(
          playerId,
          parsed.data.roundId,
          parsed.data.row,
          parsed.data.col,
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
        const parsed = megaMinesweeperReturnToLobbyPayloadSchema.safeParse(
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

export function createMegaMinesweeperPlugin(
  options: MegaMinesweeperSessionOptions = {},
): GamePlugin {
  return {
    meta: MEGA_MINESWEEPER_META,
    createSession(host) {
      return new MegaMinesweeperPluginSessionAdapter(host, options);
    },
  };
}
