/**
 * 「经典多夜狼人杀（6–12 人）」标准 GamePlugin 适配器。
 */

import {
  CLASSIC_WEREWOLF_META,
  ERROR_MESSAGES,
  classicFinishLastWordsPayloadSchema,
  classicGuardProtectPayloadSchema,
  classicHunterShootPayloadSchema,
  classicReadyToVotePayloadSchema,
  classicReturnToLobbyPayloadSchema,
  classicSeerCheckPayloadSchema,
  classicSheriffSignupPayloadSchema,
  classicSheriffTransferPayloadSchema,
  classicSheriffVotePayloadSchema,
  classicStartRoundPayloadSchema,
  classicSubmitVotePayloadSchema,
  classicUpdateConfigPayloadSchema,
  classicWitchActionPayloadSchema,
  classicWolfChatPayloadSchema,
  classicWolfKillPayloadSchema,
} from '@online/shared';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../../platform/GamePlugin.js';
import {
  ClassicWerewolfSession,
  type ClassicWerewolfSessionOptions,
} from './ClassicWerewolfSession.js';

class ClassicWerewolfPluginSessionAdapter implements GamePluginSession {
  private readonly session: ClassicWerewolfSession;

  constructor(host: GamePluginHost, options: ClassicWerewolfSessionOptions) {
    this.session = new ClassicWerewolfSession(host, options);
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

  getMemberMediaPolicy(playerId: string) {
    return this.session.getMemberMediaPolicy(playerId);
  }

  onMemberJoined(): void {
    this.session.syncDefaultDeckForMemberCount();
  }

  onMemberLeft(): void {
    this.session.syncDefaultDeckForMemberCount();
  }

  handleGameCommand(
    playerId: string,
    command: GamePluginCommand,
  ): GamePluginCommandOutcome {
    switch (command.action) {
      case 'update_config': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = classicUpdateConfigPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.updateConfig(parsed.data);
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
        const parsed = classicStartRoundPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.startRound(parsed.data.enableSheriff);
      }

      case 'wolf_chat': {
        const parsed = classicWolfChatPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.wolfChat(
          playerId,
          parsed.data.roundId,
          parsed.data.content,
        );
      }

      case 'wolf_kill': {
        const parsed = classicWolfKillPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.wolfKill(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'guard_protect': {
        const parsed = classicGuardProtectPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.guardProtect(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'seer_check': {
        const parsed = classicSeerCheckPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.seerCheck(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'witch_action': {
        const parsed = classicWitchActionPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.witchAction(
          playerId,
          parsed.data.roundId,
          parsed.data.useAntidote,
          parsed.data.poisonTargetId,
        );
      }

      case 'sheriff_signup': {
        const parsed = classicSheriffSignupPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.sheriffSignup(
          playerId,
          parsed.data.roundId,
          parsed.data.run,
        );
      }

      case 'sheriff_vote': {
        const parsed = classicSheriffVotePayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.sheriffVote(
          playerId,
          parsed.data.roundId,
          parsed.data.candidatePlayerId,
        );
      }

      case 'hunter_shoot': {
        const parsed = classicHunterShootPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.hunterShoot(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'transfer_sheriff': {
        const parsed = classicSheriffTransferPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.transferSheriff(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'ready_to_vote': {
        const parsed = classicReadyToVotePayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.readyToVote(
          playerId,
          parsed.data.roundId,
          parsed.data.ready,
        );
      }

      case 'submit_vote': {
        const parsed = classicSubmitVotePayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.submitVote(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'finish_last_words': {
        const parsed = classicFinishLastWordsPayloadSchema.safeParse(
          command.payload,
        );
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.finishLastWords(playerId, parsed.data.roundId);
      }

      case 'return_to_lobby': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = classicReturnToLobbyPayloadSchema.safeParse(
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

export function createClassicWerewolfPlugin(
  options: ClassicWerewolfSessionOptions = {},
): GamePlugin {
  return {
    meta: CLASSIC_WEREWOLF_META,
    createSession(host) {
      return new ClassicWerewolfPluginSessionAdapter(host, options);
    },
  };
}
