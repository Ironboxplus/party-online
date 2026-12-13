/**
 * 一夜终极狼人杀（3–10 人全角色版）固定公开日程夜晚引擎。
 *
 * 根因修复与扩展保障：
 * 1. 严格按固定公开日程 PHASE_WEREWOLVES -> PHASE_MINION -> PHASE_MASON -> PHASE_SEER ->
 *    PHASE_ROBBER -> PHASE_TROUBLEMAKER -> PHASE_DRUNK -> PHASE_INSOMNIAC 走完当前 deck 中存在的阶段；
 * 2. 每个阶段严格走满固定公开时长 durationMs，无论 0/1/2 名行动者、无论是否提前提交均不跳阶段、不加时、不缩短；
 * 3. 绝不向全房广播 player_acted 或 actingPlayerId，提交后仅向操作者本人单播回执与线索；
 * 4. 完整支持 11 角色：孤狼/双狼、爪牙（见所有初始狼人）、守夜人（互认）、预言家、强盗（记录快照不被覆写）、
 *    捣蛋鬼（盲换 2 其他玩家）、酒鬼（与中央牌盲换不看牌）、失眠者（最后查看自身当前底牌）与 SKIP_ACTION；
 * 5. 房主断线绝不暂停夜晚。
 */

import crypto from 'node:crypto';
import {
  CENTER_SEAT_IDS,
  ERROR_MESSAGES,
  ROLE_DICTIONARY,
  SEAT_LABELS_ZH,
  isCenterSeatId,
  type KnowledgeRecord,
  type NightActionPayload,
  type NightPhaseId,
  type SeatId,
} from '@online/shared';
import type {
  GameCommandOutcome,
  GameSessionMemberInfo,
  NightPhaseRuntimeEntry,
  WerewolfRoundState,
} from './types.js';

export interface NightPhaseEngineCallbacks {
  readonly getMemberById: (playerId: string) => GameSessionMemberInfo | undefined;
  readonly onPhaseOpened: (info: {
    roundId: string;
    phaseId: NightPhaseId;
    phaseIndex: number;
    startedAt: number;
    endsAt: number;
  }) => void;
  readonly onKnowledgeRecorded: (
    playerId: string,
    roundId: string,
    record: KnowledgeRecord,
  ) => void;
  readonly onActorStateUpdated: (playerId: string) => void;
  readonly onNightCompleted: () => void;
}

export class NightPhaseEngine {
  private readonly state: WerewolfRoundState;
  private readonly callbacks: NightPhaseEngineCallbacks;
  private readonly rng: () => number;
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(
    state: WerewolfRoundState,
    callbacks: NightPhaseEngineCallbacks,
    rng: () => number = Math.random,
  ) {
    this.state = state;
    this.callbacks = callbacks;
    this.rng = rng;
  }

  start(): void {
    if (this.destroyed) return;
    if (this.state.nightEntries.length === 0) {
      this.callbacks.onNightCompleted();
      return;
    }
    this.openPhaseAt(0);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.phaseTimer !== null) {
      clearTimeout(this.phaseTimer);
      this.phaseTimer = null;
    }
  }

  getCurrentEntry(): NightPhaseRuntimeEntry | null {
    const idx = this.state.currentNightPhaseIndex;
    if (idx === null) return null;
    return this.state.nightEntries[idx] ?? null;
  }

  private openPhaseAt(index: number): void {
    if (this.destroyed) return;
    const entry = this.state.nightEntries[index];
    if (!entry) {
      this.state.currentNightPhaseIndex = null;
      this.state.phaseStartedAt = null;
      this.state.phaseEndsAt = null;
      this.callbacks.onNightCompleted();
      return;
    }

    const now = Date.now();
    const endsAt = now + entry.durationMs;
    this.state.currentNightPhaseIndex = index;
    this.state.phaseStartedAt = now;
    this.state.phaseEndsAt = endsAt;

    // 1) 双狼在场：自动向双方私发狼队友线索
    if (
      entry.phaseId === 'PHASE_WEREWOLVES' &&
      entry.eligiblePlayerIds.length >= 2
    ) {
      for (const wolfId of entry.eligiblePlayerIds) {
        const allies = entry.eligiblePlayerIds
          .filter((id) => id !== wolfId)
          .map((id) => this.memberNickname(id));
        this.appendKnowledge(wolfId, {
          id: crypto.randomUUID(),
          roundId: this.state.roundId,
          phaseId: entry.phaseId,
          kind: 'WOLF_ALLIES',
          summaryZh: `狼人互认：你的狼队友是「${allies.join('、')}」。`,
          observedCards: [],
          timestamp: now,
        });
      }
    }

    // 2) 爪牙回合：自动向爪牙私发所有初始在场狼人身份（官方规则：爪牙看的是初始狼人）
    if (entry.phaseId === 'PHASE_MINION' && entry.eligiblePlayerIds.length > 0) {
      const initialWolfPlayerIds: string[] = [];
      for (const seatId of this.state.activePlayerSeatIds) {
        const seat = this.state.seats.get(seatId);
        if (
          seat?.occupantPlayerId &&
          this.state.initialRoles.get(seatId) === 'WEREWOLF'
        ) {
          initialWolfPlayerIds.push(seat.occupantPlayerId);
        }
      }
      const wolfNames = initialWolfPlayerIds.map((id) =>
        this.memberNickname(id),
      );
      for (const minionId of entry.eligiblePlayerIds) {
        this.appendKnowledge(minionId, {
          id: crypto.randomUUID(),
          roundId: this.state.roundId,
          phaseId: entry.phaseId,
          kind: 'MINION_WOLVES',
          summaryZh:
            wolfNames.length > 0
              ? `爪牙情报：本局在场狼人是「${wolfNames.join('、')}」。`
              : '爪牙情报：本局场上没有狼人（狼人全在中央底牌中），若非你出局且有他人出局即可独赢！',
          observedCards: [],
          timestamp: now,
        });
      }
    }

    // 3) 守夜人回合：自动向守夜人私发另一名守夜人同伴
    if (entry.phaseId === 'PHASE_MASON' && entry.eligiblePlayerIds.length > 0) {
      for (const masonId of entry.eligiblePlayerIds) {
        const fellowMasons = entry.eligiblePlayerIds
          .filter((id) => id !== masonId)
          .map((id) => this.memberNickname(id));
        this.appendKnowledge(masonId, {
          id: crypto.randomUUID(),
          roundId: this.state.roundId,
          phaseId: entry.phaseId,
          kind: 'MASON_ALLIES',
          summaryZh:
            fellowMasons.length > 0
              ? `守夜人互认：你的守夜人同伴是「${fellowMasons.join('、')}」。`
              : '守夜人互认：另一名守夜人在中央底牌中，你是场上唯一守夜人。',
          observedCards: [],
          timestamp: now,
        });
      }
    }

    this.callbacks.onPhaseOpened({
      roundId: this.state.roundId,
      phaseId: entry.phaseId,
      phaseIndex: index,
      startedAt: now,
      endsAt,
    });

    // 无论场上 0/1/2 名行动者、无论是否提前提交，均严格走满固定公开时长
    this.phaseTimer = setTimeout(() => {
      this.phaseTimer = null;
      // 酒鬼按官方规则必须盲换 1 张中央牌：超时未操作时由服务端随机选 1 张中央牌执行盲换
      if (entry.phaseId === 'PHASE_DRUNK') {
        for (const drunkId of entry.eligiblePlayerIds) {
          if (!entry.submittedPlayerIds.has(drunkId)) {
            const mySeatId = this.state.playerSeatMap.get(drunkId);
            if (mySeatId) {
              const randomCenter =
                CENTER_SEAT_IDS[
                  Math.floor(this.rng() * CENTER_SEAT_IDS.length)
                ] ?? 'CENTER_0';
              this.handleDrunkAction(
                entry,
                drunkId,
                mySeatId,
                {
                  actionType: 'SWAP_WITH_CENTER_BLIND',
                  targetSeatId: randomCenter,
                },
                Date.now(),
              );
              entry.submittedPlayerIds.add(drunkId);
            }
          }
        }
      }
      // 失眠者是夜晚最后一个唤醒角色：若未主动点击查验，在阶段结束瞬间自动补发其当前席位底牌
      if (entry.phaseId === 'PHASE_INSOMNIAC') {
        for (const insomniacId of entry.eligiblePlayerIds) {
          if (!entry.submittedPlayerIds.has(insomniacId)) {
            this.recordInsomniacPeek(entry, insomniacId, Date.now());
            entry.submittedPlayerIds.add(insomniacId);
          }
        }
      }
      this.openPhaseAt(index + 1);
    }, entry.durationMs);
  }

  submitAction(
    playerId: string,
    roundId: string,
    phaseId: NightPhaseId,
    action: NightActionPayload,
  ): GameCommandOutcome {
    if (this.state.phase !== 'NIGHT') {
      return {
        ok: false,
        code: 'INVALID_PHASE',
        messageZh: ERROR_MESSAGES.INVALID_PHASE,
      };
    }

    if (this.state.roundId !== roundId) {
      return {
        ok: false,
        code: 'STALE_ROUND',
        messageZh: ERROR_MESSAGES.STALE_ROUND,
      };
    }

    const entry = this.getCurrentEntry();
    if (!entry || entry.phaseId !== phaseId) {
      return {
        ok: false,
        code: 'STALE_PHASE',
        messageZh: ERROR_MESSAGES.STALE_PHASE,
      };
    }

    if (!entry.eligiblePlayerIds.includes(playerId)) {
      return {
        ok: false,
        code: 'NOT_ELIGIBLE_ACTOR',
        messageZh: ERROR_MESSAGES.NOT_ELIGIBLE_ACTOR,
      };
    }

    if (entry.submittedPlayerIds.has(playerId)) {
      return {
        ok: false,
        code: 'ACTION_ALREADY_SUBMITTED',
        messageZh: ERROR_MESSAGES.ACTION_ALREADY_SUBMITTED,
      };
    }

    const mySeatId = this.state.playerSeatMap.get(playerId);
    if (!mySeatId) {
      return {
        ok: false,
        code: 'NOT_IN_ROOM',
        messageZh: ERROR_MESSAGES.NOT_IN_ROOM,
      };
    }

    const now = Date.now();

    // 所有合法行动者均可选择 SKIP_ACTION（唯独酒鬼规则强制必须盲换中央牌，不可跳过）
    if (action.actionType === 'SKIP_ACTION') {
      if (entry.phaseId === 'PHASE_DRUNK') {
        return {
          ok: false,
          code: 'WRONG_ACTION_TYPE',
          messageZh: '酒鬼夜晚必须与 1 张中央底牌盲换，不能跳过',
        };
      }
      entry.submittedPlayerIds.add(playerId);
      this.appendKnowledge(playerId, {
        id: crypto.randomUUID(),
        roundId: this.state.roundId,
        phaseId: entry.phaseId,
        kind: 'SKIPPED',
        summaryZh: '本回合你选择了跳过行动。',
        observedCards: [],
        timestamp: now,
      });
      this.callbacks.onActorStateUpdated(playerId);
      return { ok: true, messageZh: '已确认跳过本回合行动' };
    }

    let outcome: GameCommandOutcome;
    switch (entry.phaseId) {
      case 'PHASE_WEREWOLVES':
        outcome = this.handleWerewolfAction(entry, playerId, action, now);
        break;
      case 'PHASE_MINION':
        outcome =
          action.actionType === 'VIEW_WOLVES_AS_MINION'
            ? { ok: true, messageZh: '已确认狼人情报' }
            : {
                ok: false,
                code: 'WRONG_ACTION_TYPE',
                messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
              };
        break;
      case 'PHASE_MASON':
        outcome =
          action.actionType === 'VIEW_FELLOW_MASONS'
            ? { ok: true, messageZh: '已确认守夜人同伴信息' }
            : {
                ok: false,
                code: 'WRONG_ACTION_TYPE',
                messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
              };
        break;
      case 'PHASE_SEER':
        outcome = this.handleSeerAction(entry, playerId, mySeatId, action, now);
        break;
      case 'PHASE_ROBBER':
        outcome = this.handleRobberAction(entry, playerId, mySeatId, action, now);
        break;
      case 'PHASE_TROUBLEMAKER':
        outcome = this.handleTroublemakerAction(
          entry,
          playerId,
          mySeatId,
          action,
          now,
        );
        break;
      case 'PHASE_DRUNK':
        outcome = this.handleDrunkAction(entry, playerId, mySeatId, action, now);
        break;
      case 'PHASE_INSOMNIAC':
        outcome = this.handleInsomniacAction(entry, playerId, action, now);
        break;
    }

    if (outcome.ok) {
      entry.submittedPlayerIds.add(playerId);
      // 仅向操作者本人刷新视图，绝不向全房广播，也绝不缩短定时器
      this.callbacks.onActorStateUpdated(playerId);
    }
    return outcome;
  }

  private handleWerewolfAction(
    entry: NightPhaseRuntimeEntry,
    playerId: string,
    action: NightActionPayload,
    now: number,
  ): GameCommandOutcome {
    const wolvesInPlay = entry.eligiblePlayerIds.length;

    if (wolvesInPlay === 1) {
      if (action.actionType !== 'LONE_WOLF_PEEK') {
        return {
          ok: false,
          code: 'WRONG_ACTION_TYPE',
          messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
        };
      }
      if (!isCenterSeatId(action.targetSeatId)) {
        return {
          ok: false,
          code: 'MUST_TARGET_CENTER',
          messageZh: ERROR_MESSAGES.MUST_TARGET_CENTER,
        };
      }
      const targetSeat = this.state.seats.get(action.targetSeatId);
      if (!targetSeat) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: ERROR_MESSAGES.INVALID_TARGET,
        };
      }

      const roleId = targetSeat.currentRoleId;
      const roleName = ROLE_DICTIONARY[roleId].nameZh;
      const seatLabel = SEAT_LABELS_ZH[action.targetSeatId];
      this.appendKnowledge(playerId, {
        id: crypto.randomUUID(),
        roundId: this.state.roundId,
        phaseId: entry.phaseId,
        kind: 'LONE_WOLF_PEEK',
        summaryZh: `孤狼查验：${seatLabel}是「${roleName}」。`,
        observedCards: [{ seatId: action.targetSeatId, roleId }],
        timestamp: now,
      });
      return { ok: true, messageZh: `已查验${seatLabel}：${roleName}` };
    }

    if (action.actionType !== 'VIEW_FELLOW_WOLVES') {
      return {
        ok: false,
        code: 'WRONG_ACTION_TYPE',
        messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
      };
    }
    return { ok: true, messageZh: '已确认狼队友信息' };
  }

  private handleSeerAction(
    entry: NightPhaseRuntimeEntry,
    playerId: string,
    mySeatId: SeatId,
    action: NightActionPayload,
    now: number,
  ): GameCommandOutcome {
    if (action.actionType === 'VIEW_PLAYER_CARD') {
      if (isCenterSeatId(action.targetSeatId)) {
        return {
          ok: false,
          code: 'CANNOT_TARGET_CENTER',
          messageZh: ERROR_MESSAGES.CANNOT_TARGET_CENTER,
        };
      }
      if (action.targetSeatId === mySeatId) {
        return {
          ok: false,
          code: 'CANNOT_TARGET_SELF',
          messageZh: ERROR_MESSAGES.CANNOT_TARGET_SELF,
        };
      }
      const targetSeat = this.state.seats.get(action.targetSeatId);
      if (!targetSeat || !targetSeat.occupantPlayerId) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: ERROR_MESSAGES.INVALID_TARGET,
        };
      }

      const roleId = targetSeat.currentRoleId;
      const roleName = ROLE_DICTIONARY[roleId].nameZh;
      const targetNick = this.memberNickname(targetSeat.occupantPlayerId);
      this.appendKnowledge(playerId, {
        id: crypto.randomUUID(),
        roundId: this.state.roundId,
        phaseId: entry.phaseId,
        kind: 'SEER_PLAYER_PEEK',
        summaryZh: `预言家查验：「${targetNick}」的底牌是「${roleName}」。`,
        observedCards: [{ seatId: action.targetSeatId, roleId }],
        timestamp: now,
      });
      return { ok: true, messageZh: `已查验「${targetNick}」：${roleName}` };
    }

    if (action.actionType === 'VIEW_TWO_CENTER_CARDS') {
      const { targetSeatId1, targetSeatId2 } = action;
      if (!isCenterSeatId(targetSeatId1) || !isCenterSeatId(targetSeatId2)) {
        return {
          ok: false,
          code: 'MUST_TARGET_CENTER',
          messageZh: ERROR_MESSAGES.MUST_TARGET_CENTER,
        };
      }
      if (targetSeatId1 === targetSeatId2) {
        return {
          ok: false,
          code: 'TARGETS_MUST_BE_DISTINCT',
          messageZh: ERROR_MESSAGES.TARGETS_MUST_BE_DISTINCT,
        };
      }

      const seat1 = this.state.seats.get(targetSeatId1);
      const seat2 = this.state.seats.get(targetSeatId2);
      if (!seat1 || !seat2) {
        return {
          ok: false,
          code: 'INVALID_TARGET',
          messageZh: ERROR_MESSAGES.INVALID_TARGET,
        };
      }

      const role1 = seat1.currentRoleId;
      const role2 = seat2.currentRoleId;
      this.appendKnowledge(playerId, {
        id: crypto.randomUUID(),
        roundId: this.state.roundId,
        phaseId: entry.phaseId,
        kind: 'SEER_CENTER_PEEK',
        summaryZh: `预言家查验：${SEAT_LABELS_ZH[targetSeatId1]}是「${ROLE_DICTIONARY[role1].nameZh}」，${SEAT_LABELS_ZH[targetSeatId2]}是「${ROLE_DICTIONARY[role2].nameZh}」。`,
        observedCards: [
          { seatId: targetSeatId1, roleId: role1 },
          { seatId: targetSeatId2, roleId: role2 },
        ],
        timestamp: now,
      });
      return { ok: true, messageZh: '已查验两张中央底牌' };
    }

    return {
      ok: false,
      code: 'WRONG_ACTION_TYPE',
      messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
    };
  }

  private handleRobberAction(
    entry: NightPhaseRuntimeEntry,
    playerId: string,
    mySeatId: SeatId,
    action: NightActionPayload,
    now: number,
  ): GameCommandOutcome {
    if (action.actionType !== 'SWAP_WITH_PLAYER_THEN_PEEK') {
      return {
        ok: false,
        code: 'WRONG_ACTION_TYPE',
        messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
      };
    }
    if (isCenterSeatId(action.targetSeatId)) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_CENTER',
        messageZh: ERROR_MESSAGES.CANNOT_TARGET_CENTER,
      };
    }
    if (action.targetSeatId === mySeatId) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_SELF',
        messageZh: ERROR_MESSAGES.CANNOT_TARGET_SELF,
      };
    }

    const mySeat = this.state.seats.get(mySeatId);
    const targetSeat = this.state.seats.get(action.targetSeatId);
    if (!mySeat || !targetSeat || !targetSeat.occupantPlayerId) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: ERROR_MESSAGES.INVALID_TARGET,
      };
    }

    const prevMyRole = mySeat.currentRoleId;
    const swappedNewRole = targetSeat.currentRoleId;
    mySeat.currentRoleId = swappedNewRole;
    targetSeat.currentRoleId = prevMyRole;

    const myNick = this.memberNickname(playerId);
    const targetNick = this.memberNickname(targetSeat.occupantPlayerId);
    const newRoleName = ROLE_DICTIONARY[swappedNewRole].nameZh;

    this.state.swapHistory.push({
      order: this.state.swapHistory.length + 1,
      actorPlayerId: playerId,
      actorNickname: myNick,
      actorInitialRole: 'ROBBER',
      fromSeatId: mySeatId,
      toSeatId: action.targetSeatId,
      descriptionZh: `「${myNick}」（强盗）与「${targetNick}」交换了底牌`,
    });

    this.appendKnowledge(playerId, {
      id: crypto.randomUUID(),
      roundId: this.state.roundId,
      phaseId: entry.phaseId,
      kind: 'ROBBER_SWAP',
      summaryZh: `强盗换牌：你与「${targetNick}」互换了底牌，换得的新身份是「${newRoleName}」（后续仍可能被他人调换）。`,
      observedCards: [{ seatId: mySeatId, roleId: swappedNewRole }],
      swappedSeats: [mySeatId, action.targetSeatId],
      timestamp: now,
    });

    return {
      ok: true,
      messageZh: `已与「${targetNick}」换牌，换得新身份：${newRoleName}`,
    };
  }

  private handleTroublemakerAction(
    entry: NightPhaseRuntimeEntry,
    playerId: string,
    mySeatId: SeatId,
    action: NightActionPayload,
    now: number,
  ): GameCommandOutcome {
    if (action.actionType !== 'SWAP_TWO_OTHER_PLAYERS') {
      return {
        ok: false,
        code: 'WRONG_ACTION_TYPE',
        messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
      };
    }

    const { targetSeatId1, targetSeatId2 } = action;
    if (isCenterSeatId(targetSeatId1) || isCenterSeatId(targetSeatId2)) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_CENTER',
        messageZh: ERROR_MESSAGES.CANNOT_TARGET_CENTER,
      };
    }
    if (targetSeatId1 === mySeatId || targetSeatId2 === mySeatId) {
      return {
        ok: false,
        code: 'CANNOT_TARGET_SELF',
        messageZh: ERROR_MESSAGES.CANNOT_TARGET_SELF,
      };
    }
    if (targetSeatId1 === targetSeatId2) {
      return {
        ok: false,
        code: 'TARGETS_MUST_BE_DISTINCT',
        messageZh: ERROR_MESSAGES.TARGETS_MUST_BE_DISTINCT,
      };
    }

    const seat1 = this.state.seats.get(targetSeatId1);
    const seat2 = this.state.seats.get(targetSeatId2);
    if (
      !seat1 ||
      !seat2 ||
      !seat1.occupantPlayerId ||
      !seat2.occupantPlayerId
    ) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: ERROR_MESSAGES.INVALID_TARGET,
      };
    }

    const tempRole = seat1.currentRoleId;
    seat1.currentRoleId = seat2.currentRoleId;
    seat2.currentRoleId = tempRole;

    const myNick = this.memberNickname(playerId);
    const nick1 = this.memberNickname(seat1.occupantPlayerId);
    const nick2 = this.memberNickname(seat2.occupantPlayerId);

    this.state.swapHistory.push({
      order: this.state.swapHistory.length + 1,
      actorPlayerId: playerId,
      actorNickname: myNick,
      actorInitialRole: 'TROUBLEMAKER',
      fromSeatId: targetSeatId1,
      toSeatId: targetSeatId2,
      descriptionZh: `「${myNick}」（捣蛋鬼）秘密互换了「${nick1}」与「${nick2}」的底牌`,
    });

    this.appendKnowledge(playerId, {
      id: crypto.randomUUID(),
      roundId: this.state.roundId,
      phaseId: entry.phaseId,
      kind: 'TROUBLEMAKER_SWAP',
      summaryZh: `捣蛋鬼换牌：你秘密互换了「${nick1}」与「${nick2}」的底牌（未查看牌面）。`,
      observedCards: [],
      swappedSeats: [targetSeatId1, targetSeatId2],
      timestamp: now,
    });

    return {
      ok: true,
      messageZh: `已秘密互换「${nick1}」与「${nick2}」的底牌`,
    };
  }

  private handleDrunkAction(
    entry: NightPhaseRuntimeEntry,
    playerId: string,
    mySeatId: SeatId,
    action: NightActionPayload,
    now: number,
  ): GameCommandOutcome {
    if (action.actionType !== 'SWAP_WITH_CENTER_BLIND') {
      return {
        ok: false,
        code: 'WRONG_ACTION_TYPE',
        messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
      };
    }
    if (!isCenterSeatId(action.targetSeatId)) {
      return {
        ok: false,
        code: 'MUST_TARGET_CENTER',
        messageZh: ERROR_MESSAGES.MUST_TARGET_CENTER,
      };
    }

    const mySeat = this.state.seats.get(mySeatId);
    const centerSeat = this.state.seats.get(action.targetSeatId);
    if (!mySeat || !centerSeat) {
      return {
        ok: false,
        code: 'INVALID_TARGET',
        messageZh: ERROR_MESSAGES.INVALID_TARGET,
      };
    }

    // 盲换自己与中央底牌，绝不向酒鬼展示新牌
    const temp = mySeat.currentRoleId;
    mySeat.currentRoleId = centerSeat.currentRoleId;
    centerSeat.currentRoleId = temp;

    const myNick = this.memberNickname(playerId);
    const seatLabel = SEAT_LABELS_ZH[action.targetSeatId];

    this.state.swapHistory.push({
      order: this.state.swapHistory.length + 1,
      actorPlayerId: playerId,
      actorNickname: myNick,
      actorInitialRole: 'DRUNK',
      fromSeatId: mySeatId,
      toSeatId: action.targetSeatId,
      descriptionZh: `「${myNick}」（酒鬼）与${seatLabel}秘密盲换了底牌`,
    });

    this.appendKnowledge(playerId, {
      id: crypto.randomUUID(),
      roundId: this.state.roundId,
      phaseId: entry.phaseId,
      kind: 'DRUNK_SWAP',
      summaryZh: `酒鬼盲换：你与${seatLabel}互换了底牌，但未查看换得的新身份。`,
      observedCards: [],
      swappedSeats: [mySeatId, action.targetSeatId],
      timestamp: now,
    });

    return { ok: true, messageZh: `已与${seatLabel}盲换底牌` };
  }

  private handleInsomniacAction(
    entry: NightPhaseRuntimeEntry,
    playerId: string,
    action: NightActionPayload,
    now: number,
  ): GameCommandOutcome {
    if (action.actionType !== 'PEEK_OWN_CARD') {
      return {
        ok: false,
        code: 'WRONG_ACTION_TYPE',
        messageZh: ERROR_MESSAGES.WRONG_ACTION_TYPE,
      };
    }
    const roleName = this.recordInsomniacPeek(entry, playerId, now);
    return { ok: true, messageZh: `失眠者查验：你当前身份为「${roleName}」` };
  }

  private recordInsomniacPeek(
    entry: NightPhaseRuntimeEntry,
    playerId: string,
    now: number,
  ): string {
    const mySeatId = this.state.playerSeatMap.get(playerId)!;
    const mySeat = this.state.seats.get(mySeatId)!;
    const currentRoleId = mySeat.currentRoleId;
    const roleName = ROLE_DICTIONARY[currentRoleId].nameZh;

    this.appendKnowledge(playerId, {
      id: crypto.randomUUID(),
      roundId: this.state.roundId,
      phaseId: entry.phaseId,
      kind: 'INSOMNIAC_PEEK',
      summaryZh:
        currentRoleId === 'INSOMNIAC'
          ? '失眠者查验：你的身份未被调换，仍然是「失眠者」。'
          : `失眠者查验：你的身份已被他人调换，目前变成了「${roleName}」！`,
      observedCards: [{ seatId: mySeatId, roleId: currentRoleId }],
      timestamp: now,
    });
    return roleName;
  }

  private appendKnowledge(playerId: string, record: KnowledgeRecord): void {
    const list = this.state.privateKnowledge.get(playerId);
    if (list) {
      list.push(record);
    } else {
      this.state.privateKnowledge.set(playerId, [record]);
    }
    this.callbacks.onKnowledgeRecorded(playerId, this.state.roundId, record);
  }

  private memberNickname(playerId: string): string {
    return this.callbacks.getMemberById(playerId)?.nickname ?? '未知玩家';
  }
}
