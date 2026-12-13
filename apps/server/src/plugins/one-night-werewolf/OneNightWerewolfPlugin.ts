/**
 * 「三人一夜狼人杀」官方内置插件适配层。
 *
 * 将独立领域引擎 WerewolfSession 封装为标准 GamePlugin，
 * 实现平台房间层与狼人杀核心规则的零直接耦合。
 */

import {
  ERROR_MESSAGES,
  ONE_NIGHT_WEREWOLF_META,
  createMediaPolicy,
  nightActionPayloadSchema,
  nightPhaseIdSchema,
  roleIdSchema,
  roundIdSchema,
  seatIdSchema,
  type MediaPolicy,
  type RoleId,
} from '@online/shared';
import { z } from 'zod';
import { WerewolfSession } from '../../games/werewolf/WerewolfSession.js';
import type {
  GamePlugin,
  GamePluginCommand,
  GamePluginCommandOutcome,
  GamePluginHost,
  GamePluginSession,
  GamePluginSessionOptions,
} from '../../platform/GamePlugin.js';

export interface OneNightWerewolfPluginOptions {
  readonly rng?: () => number;
  readonly fixedDealProvider?: () => readonly RoleId[] | undefined;
}

const updateRoleConfigPayloadSchema = z.object({
  roleIds: z.array(roleIdSchema).min(6).max(13),
});

const submitNightActionPayloadSchema = z.object({
  roundId: roundIdSchema,
  phaseId: nightPhaseIdSchema,
  action: nightActionPayloadSchema,
});

const readyToVotePayloadSchema = z.object({
  roundId: roundIdSchema,
  ready: z.boolean().optional(),
});

const submitVotePayloadSchema = z.object({
  roundId: roundIdSchema,
  targetSeatId: seatIdSchema,
});

const returnToLobbyPayloadSchema = z.object({
  roundId: roundIdSchema,
});

class WerewolfPluginSessionAdapter implements GamePluginSession {
  private readonly session: WerewolfSession;
  private currentPolicy: MediaPolicy;

  constructor(
    host: GamePluginHost,
    options: GamePluginSessionOptions,
    pluginOptions: OneNightWerewolfPluginOptions,
  ) {
    this.currentPolicy = createMediaPolicy({
      canPublishAudio: true,
      canPublishVideo: false,
      canPublishScreen: false,
      canSubscribe: true,
      reason: 'OPEN_MIC',
    });

    this.session = new WerewolfSession(
      {
        getMembers: () => host.getMembers(),
        onPublicPhaseChanged: (info) => {
          host.broadcastPublicPhaseChanged({
            roundId: info.roundId,
            phase: info.phase,
            nightPhaseId: info.nightPhaseId,
            nightPhaseIndex: info.nightPhaseIndex,
            phaseStartedAt: info.phaseStartedAt,
            phaseEndsAt: info.phaseEndsAt,
          });
        },
        onVoicePolicyRequired: (canPublish, reason) => {
          this.currentPolicy = createMediaPolicy({
            canPublishAudio: canPublish,
            canPublishVideo: false,
            canPublishScreen: false,
            canSubscribe: true,
            reason,
          });
          host.applyMediaPolicy(this.currentPolicy);
        },
        onKnowledgeRecorded: (playerId, roundId, record) => {
          host.sendToPlayer(playerId, {
            event: 'knowledge_update',
            roundId,
            record,
          });
        },
        onSendSnapshotToPlayer: (playerId) => {
          host.sendSnapshotToPlayer(playerId);
        },
        onBroadcastSnapshots: () => {
          host.broadcastSnapshots();
        },
      },
      {
        timing: options.timing,
        rng: pluginOptions.rng,
        fixedDealProvider: pluginOptions.fixedDealProvider,
      },
    );
  }

  getPhase(): string {
    return this.session.getPhase();
  }

  isRoundActive(): boolean {
    return this.session.isRoundActive();
  }

  getMediaPolicy(): MediaPolicy {
    return this.currentPolicy;
  }

  handleGameCommand(
    playerId: string,
    command: GamePluginCommand,
  ): GamePluginCommandOutcome {
    switch (command.action) {
      case 'update_role_config': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        const parsed = updateRoleConfigPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.updateDeck(parsed.data.roleIds);
      }

      case 'start_game': {
        if (!command.isHost) {
          return {
            ok: false,
            code: 'HOST_ONLY',
            messageZh: ERROR_MESSAGES.HOST_ONLY,
          };
        }
        return this.session.startRound();
      }

      case 'submit_night_action': {
        const parsed = submitNightActionPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.submitNightAction(
          playerId,
          parsed.data.roundId,
          parsed.data.phaseId,
          parsed.data.action,
        );
      }

      case 'ready_to_vote': {
        const parsed = readyToVotePayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        return this.session.setReadyToVote(
          playerId,
          parsed.data.roundId,
          parsed.data.ready,
        );
      }

      case 'submit_vote': {
        const parsed = submitVotePayloadSchema.safeParse(command.payload);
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
          parsed.data.targetSeatId,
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
        const parsed = returnToLobbyPayloadSchema.safeParse(command.payload);
        if (!parsed.success) {
          return {
            ok: false,
            code: 'INVALID_MESSAGE',
            messageZh: ERROR_MESSAGES.INVALID_MESSAGE,
          };
        }
        const res = this.session.returnToLobby(parsed.data.roundId);
        if (res.ok) {
          return { ...res, resetLobbyReadiness: true };
        }
        return res;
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

  onMemberJoined(): void {
    this.session.syncDefaultDeckForMemberCount();
  }

  onMemberLeft(): void {
    this.session.syncDefaultDeckForMemberCount();
  }

  destroy(): void {
    this.session.destroy();
  }
}

export function createOneNightWerewolfPlugin(
  pluginOptions: OneNightWerewolfPluginOptions = {},
): GamePlugin {
  return {
    meta: ONE_NIGHT_WEREWOLF_META,
    createSession(host, sessionOptions) {
      return new WerewolfPluginSessionAdapter(
        host,
        sessionOptions,
        pluginOptions,
      );
    },
  };
}
