/**
 * 「谁是间谍（Spyfall）」标准 GamePlugin 适配器。
 */

import {
  ERROR_MESSAGES,
  SPYFALL_META,
  spyfallCastAccusationVotePayloadSchema,
  spyfallReturnToLobbyPayloadSchema,
  spyfallSpyGuessPayloadSchema,
  spyfallStartAccusationPayloadSchema,
  spyfallStartRoundPayloadSchema,
  spyfallSubmitFinalVotePayloadSchema,
} from '@online/shared';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../../platform/GamePlugin.js';
import {
  SpyfallSession,
  type SpyfallSessionOptions,
} from './SpyfallSession.js';

class SpyfallPluginSessionAdapter implements GamePluginSession {
  private readonly session: SpyfallSession;

  constructor(host: GamePluginHost, options: SpyfallSessionOptions) {
    this.session = new SpyfallSession(host, options);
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
      case 'start_round':
      case 'start_game': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = spyfallStartRoundPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.startRound(parsed.data.discussionDurationMs);
      }

      case 'start_accusation': {
        const parsed = spyfallStartAccusationPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.startAccusation(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'cast_accusation_vote': {
        const parsed = spyfallCastAccusationVotePayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.castAccusationVote(
          playerId,
          parsed.data.roundId,
          parsed.data.agree,
        );
      }

      case 'submit_final_vote': {
        const parsed = spyfallSubmitFinalVotePayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.submitFinalVote(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'spy_guess_location': {
        const parsed = spyfallSpyGuessPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.spyGuessLocation(
          playerId,
          parsed.data.roundId,
          parsed.data.locationId,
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
        const parsed = spyfallReturnToLobbyPayloadSchema.safeParse(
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

export function createSpyfallPlugin(
  options: SpyfallSessionOptions = {},
): GamePlugin {
  return {
    meta: SPYFALL_META,
    createSession(host) {
      return new SpyfallPluginSessionAdapter(host, options);
    },
  };
}
