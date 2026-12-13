/**
 * 「你画我猜（Draw & Guess）」标准 GamePlugin 适配器。
 */

import {
  DRAW_GUESS_META,
  ERROR_MESSAGES,
  drawGuessChooseWordPayloadSchema,
  drawGuessReturnToLobbyPayloadSchema,
  drawGuessStartRoundPayloadSchema,
  drawGuessStrokePayloadSchema,
  drawGuessSubmitGuessPayloadSchema,
  drawGuessTurnRefPayloadSchema,
} from '@online/shared';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../../platform/GamePlugin.js';
import {
  DrawGuessSession,
  type DrawGuessSessionOptions,
} from './DrawGuessSession.js';

class DrawGuessPluginSessionAdapter implements GamePluginSession {
  private readonly session: DrawGuessSession;

  constructor(host: GamePluginHost, options: DrawGuessSessionOptions) {
    this.session = new DrawGuessSession(host, options);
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

  sanitizeRoomChat(playerId: string, content: string) {
    return this.session.sanitizeRoomChat(playerId, content);
  }

  handleGameCommand(
    playerId: string,
    command: GamePluginCommand,
  ): GamePluginCommandOutcome {
    switch (command.action) {
      case 'start_round':
      case 'start_game': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = drawGuessStartRoundPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.startRound(parsed.data.roundsPerPlayer ?? 1);
      }

      case 'choose_word': {
        const parsed = drawGuessChooseWordPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.chooseWord(
          playerId,
          parsed.data.roundId,
          parsed.data.turnIndex,
          parsed.data.wordId,
        );
      }

      case 'draw_stroke': {
        const parsed = drawGuessStrokePayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.drawStroke(
          playerId,
          parsed.data.roundId,
          parsed.data.turnIndex,
          parsed.data.stroke,
        );
      }

      case 'undo_stroke': {
        const parsed = drawGuessTurnRefPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.undoStroke(
          playerId,
          parsed.data.roundId,
          parsed.data.turnIndex,
        );
      }

      case 'clear_canvas': {
        const parsed = drawGuessTurnRefPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.clearCanvas(
          playerId,
          parsed.data.roundId,
          parsed.data.turnIndex,
        );
      }

      case 'submit_guess': {
        const parsed = drawGuessSubmitGuessPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.submitGuess(
          playerId,
          parsed.data.roundId,
          parsed.data.turnIndex,
          parsed.data.text,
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
        const parsed = drawGuessReturnToLobbyPayloadSchema.safeParse(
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

export function createDrawGuessPlugin(
  options: DrawGuessSessionOptions = {},
): GamePlugin {
  return {
    meta: DRAW_GUESS_META,
    createSession(host) {
      return new DrawGuessPluginSessionAdapter(host, options);
    },
  };
}
