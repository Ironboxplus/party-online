/**
 * 「阿瓦隆（Avalon）」标准 GamePlugin 适配器。
 */

import {
  AVALON_META,
  ERROR_MESSAGES,
  avalonAssassinatePayloadSchema,
  avalonConfigureGamePayloadSchema,
  avalonLadyCheckPayloadSchema,
  avalonProposeTeamPayloadSchema,
  avalonReturnToLobbyPayloadSchema,
  avalonStartRoundPayloadSchema,
  avalonVoteQuestPayloadSchema,
  avalonVoteTeamPayloadSchema,
} from '@online/shared';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
} from '../../platform/GamePlugin.js';
import {
  AvalonSession,
  DEFAULT_AVALON_TIMING,
  type AvalonSessionOptions,
  type AvalonTimingConfig,
} from './AvalonSession.js';

export {
  AvalonSession,
  DEFAULT_AVALON_TIMING,
  type AvalonSessionOptions,
  type AvalonTimingConfig,
};

class AvalonPluginSessionAdapter implements GamePluginSession {
  private readonly session: AvalonSession;

  constructor(host: GamePluginHost, options: AvalonSessionOptions) {
    this.session = new AvalonSession(host, options);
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

  onMemberJoined(): void {
    this.session.onMemberJoined();
  }

  onMemberLeft(): void {
    this.session.onMemberLeft();
  }

  handleGameCommand(
    playerId: string,
    command: GamePluginCommand,
  ): GamePluginCommandOutcome {
    switch (command.action) {
      case 'configure_game':
      case 'update_config': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = avalonConfigureGamePayloadSchema.safeParse(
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
        const parsed = avalonStartRoundPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.startRound(parsed.data.config);
      }

      case 'propose_team': {
        const parsed = avalonProposeTeamPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.proposeTeam(
          playerId,
          parsed.data.roundId,
          parsed.data.teamPlayerIds,
        );
      }

      case 'vote_team': {
        const parsed = avalonVoteTeamPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.voteTeam(
          playerId,
          parsed.data.roundId,
          parsed.data.approve,
        );
      }

      case 'vote_quest': {
        const parsed = avalonVoteQuestPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.voteQuest(
          playerId,
          parsed.data.roundId,
          parsed.data.success,
        );
      }

      case 'lady_check': {
        const parsed = avalonLadyCheckPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.ladyCheck(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
        );
      }

      case 'assassinate': {
        const parsed = avalonAssassinatePayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.assassinate(
          playerId,
          parsed.data.roundId,
          parsed.data.targetPlayerId,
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
        const parsed = avalonReturnToLobbyPayloadSchema.safeParse(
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
          messageZh: '当前阿瓦隆房间不支持该操作指令',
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

export function createAvalonPlugin(
  options: AvalonSessionOptions = {},
): GamePlugin {
  return {
    meta: AVALON_META,
    createSession(host) {
      return new AvalonPluginSessionAdapter(host, options);
    },
  };
}
