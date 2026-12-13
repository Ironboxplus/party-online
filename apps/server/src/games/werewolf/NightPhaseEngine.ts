/**
 * 一夜狼人杀固定公开日程夜晚引擎。
 *
 * 根因修复保障（杜绝一切频道泄露与时序泄露）：
 * 1. 严格按 publicNightSchedule 依次走完所有阶段，即使该角色全在中央牌也绝不跳过；
 * 2. 每个阶段严格走满固定公开时长 durationMs，孤狼不加时、全员提前提交也不提前切阶段；
 * 3. 绝不向全房广播 player_acted 或 actingPlayerId，提交后仅向操作者本人单播回执与线索；
 * 4. 完整支持孤狼 LONE_WOLF_PEEK、预言家查 1 玩家/2 中央、强盗换牌快照、捣蛋鬼盲换、SKIP_ACTION；
 * 5. 强盗记录的是换牌瞬间的新身份快照，后续捣蛋鬼交换仅修改 seats，绝不回溯改写强盗记忆；
 * 6. 房主断线不暂停夜晚。
 */

import crypto from 'node:crypto';
import {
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
  private phaseTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(state: WerewolfRoundState, callbacks: NightPhaseEngineCallbacks) {
    this.state = state;
    this.callbacks = callbacks;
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

    // 若为狼人回合且场上恰好有 2 名狼人，自动为双方记入同伴线索（仅本人可见）
    if (
      entry.phaseId === 'PHASE_WEREWOLVES' &&
      entry.eligiblePlayerIds.length >= 2
    ) {
      for (const wolfId of entry.eligiblePlayerIds) {
        const allies = entry.eligiblePlayerIds
          .filter((id) => id !== wolfId)
          .map((id) => this.memberNickname(id));
        const record: KnowledgeRecord = {
          id: crypto.randomUUID(),
          roundId: this.state.roundId,
          phaseId: entry.phaseId,
          kind: 'WOLF_ALLIES',
          summaryZh: `狼人互认：你的狼队友是「${allies.join('、')}」。`,
          observedCards: [],
          timestamp: now,
        };
        this.appendKnowledge(wolfId, record);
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

    // 所有合法行动者均可选择 SKIP_ACTION
    if (action.actionType === 'SKIP_ACTION') {
      entry.submittedPlayerIds.add(playerId);
      const record: KnowledgeRecord = {
        id: crypto.randomUUID(),
        roundId: this.state.roundId,
        phaseId: entry.phaseId,
        kind: 'SKIPPED',
        summaryZh: '本回合你选择了跳过行动。',
        observedCards: [],
        timestamp: now,
      };
      this.appendKnowledge(playerId, record);
      this.callbacks.onActorStateUpdated(playerId);
      return { ok: true, messageZh: '已确认跳过本回合行动' };
    }

    let outcome: GameCommandOutcome;
    switch (entry.phaseId) {
      case 'PHASE_WEREWOLVES':
        outcome = this.handleWerewolfAction(entry, playerId, action, now);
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
      const record: KnowledgeRecord = {
        id: crypto.randomUUID(),
        roundId: this.state.roundId,
        phaseId: entry.phaseId,
        kind: 'LONE_WOLF_PEEK',
        summaryZh: `孤狼查验：${seatLabel}是「${roleName}」。`,
        observedCards: [{ seatId: action.targetSeatId, roleId }],
        timestamp: now,
      };
      this.appendKnowledge(playerId, record);
      return { ok: true, messageZh: `已查验${seatLabel}：${roleName}` };
    }

    // 双狼在场：仅允许确认同伴信息，不允许孤狼看中央牌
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
      const record: KnowledgeRecord = {
        id: crypto.randomUUID(),
        roundId: this.state.roundId,
        phaseId: entry.phaseId,
        kind: 'SEER_PLAYER_PEEK',
        summaryZh: `预言家查验：「${targetNick}」的底牌是「${roleName}」。`,
        observedCards: [{ seatId: action.targetSeatId, roleId }],
        timestamp: now,
      };
      this.appendKnowledge(playerId, record);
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
      const record: KnowledgeRecord = {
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
      };
      this.appendKnowledge(playerId, record);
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

    // 交换第二层 seats 底牌（绝不修改第一层 initialRoles）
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

    // 记录不可变快照：后续若被捣蛋鬼再换，此记忆不受回溯覆写
    const record: KnowledgeRecord = {
      id: crypto.randomUUID(),
      roundId: this.state.roundId,
      phaseId: entry.phaseId,
      kind: 'ROBBER_SWAP',
      summaryZh: `强盗换牌：你与「${targetNick}」互换了底牌，换得的新身份是「${newRoleName}」（后续仍可能被他人调换）。`,
      observedCards: [{ seatId: mySeatId, roleId: swappedNewRole }],
      swappedSeats: [mySeatId, action.targetSeatId],
      timestamp: now,
    };
    this.appendKnowledge(playerId, record);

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

    // 盲换两位其他玩家的第二层底牌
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

    const record: KnowledgeRecord = {
      id: crypto.randomUUID(),
      roundId: this.state.roundId,
      phaseId: entry.phaseId,
      kind: 'TROUBLEMAKER_SWAP',
      summaryZh: `捣蛋鬼换牌：你秘密互换了「${nick1}」与「${nick2}」的底牌（未查看牌面）。`,
      observedCards: [],
      swappedSeats: [targetSeatId1, targetSeatId2],
      timestamp: now,
    };
    this.appendKnowledge(playerId, record);

    return {
      ok: true,
      messageZh: `已秘密互换「${nick1}」与「${nick2}」的底牌`,
    };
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
