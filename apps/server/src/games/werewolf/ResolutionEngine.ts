/**
 * 一夜终极狼人杀真相结算引擎（支持 3–10 人全 11 角色：含爪牙、守夜人、酒鬼、失眠者、皮匠、猎人连带）。
 *
 * 官方规则保障：
 * 1. 超时未投记弃权（abstained: true），绝不自投；
 * 2. 最高票 >= 2 出局；若出局者最终底牌为 HUNTER（猎人），其投票目标连带出局（支持链式、防死循环）并重算胜负；
 * 3. TANNER（皮匠）出局即赢 STRAT_TANNER：
 *    - 皮匠单独出局（未死狼）：仅皮匠胜，好人与狼人均败；
 *    - 皮匠与狼人同时出局：皮匠与好人阵营同胜，狼人败；
 * 4. 有狼人在场：出局含狼人 -> 好人胜；未死狼且未死皮匠 -> 狼人阵营（含爪牙）胜；
 * 5. 双狼全在中央（场上无狼）：
 *    - 若无人出局 -> 好人阵营胜（爪牙败，彻底根治上游缺陷）；
 *    - 若有爪牙在场且有非爪牙玩家出局（且未死皮匠） -> 爪牙独代表狼人阵营胜；
 *    - 否则（无爪牙有人出局，或仅爪牙出局且无皮匠出局） -> 全员失败（winningTeams: []）；
 * 6. finalBoard 完整返回全部 N + 3 个席位（N 玩家 + 3 中央）各自 initialRoleId 与 finalRoleId。
 */

import {
  CENTER_SEAT_IDS,
  ROLE_DICTIONARY,
  type FinalBoardSeat,
  type HunterKillChainEntry,
  type PlayerSeatId,
  type ResolutionResult,
  type SeatId,
  type VoteBreakdownEntry,
  type WinStrategy,
} from '@online/shared';
import type { GameSessionMemberInfo, WerewolfRoundState } from './types.js';

export function resolveWerewolfRound(
  state: WerewolfRoundState,
  membersById: ReadonlyMap<string, GameSessionMemberInfo>,
): ResolutionResult {
  const nick = (playerId: string | null): string | null => {
    if (!playerId) return null;
    return membersById.get(playerId)?.nickname ?? '未知玩家';
  };

  const activePlayerSeatIds = state.activePlayerSeatIds;

  // 1. 统计票数（未投记弃权，绝不自投）
  const voteTallies: Record<string, number> = {};
  for (const seatId of activePlayerSeatIds) {
    voteTallies[seatId] = 0;
  }

  const voteBreakdown: VoteBreakdownEntry[] = [];
  for (const seatId of activePlayerSeatIds) {
    const voterSeat = state.seats.get(seatId)!;
    const voterPlayerId = voterSeat.occupantPlayerId!;
    const voterNickname = nick(voterPlayerId)!;
    const targetSeatId = state.votes.get(voterPlayerId) ?? null;

    if (targetSeatId) {
      voteTallies[targetSeatId] = (voteTallies[targetSeatId] ?? 0) + 1;
      const targetSeat = state.seats.get(targetSeatId);
      const targetPlayerId = targetSeat?.occupantPlayerId ?? null;
      voteBreakdown.push({
        voterPlayerId,
        voterNickname,
        targetSeatId,
        targetPlayerId,
        targetNickname: nick(targetPlayerId),
        abstained: false,
      });
    } else {
      voteBreakdown.push({
        voterPlayerId,
        voterNickname,
        targetSeatId: null,
        targetPlayerId: null,
        targetNickname: null,
        abstained: true,
      });
    }
  }

  // 2. 计算初始公投出局者（达到 >= 2 票且并列最高票）
  let maxVotes = 0;
  for (const count of Object.values(voteTallies)) {
    if (count > maxVotes) maxVotes = count;
  }

  const deadSeatSet = new Set<PlayerSeatId>();
  const deathQueue: PlayerSeatId[] = [];
  if (maxVotes >= 2) {
    for (const seatId of activePlayerSeatIds) {
      if ((voteTallies[seatId] ?? 0) === maxVotes) {
        deadSeatSet.add(seatId);
        deathQueue.push(seatId);
      }
    }
  }

  // 3. 猎人连带出局（BFS 队列 + deadSeatSet 去重，支持链式但不死循环）
  const hunterKillChain: HunterKillChainEntry[] = [];
  while (deathQueue.length > 0) {
    const dyingSeatId = deathQueue.shift()!;
    const dyingSeat = state.seats.get(dyingSeatId);
    if (
      !dyingSeat ||
      dyingSeat.currentRoleId !== 'HUNTER' ||
      !dyingSeat.occupantPlayerId
    ) {
      continue;
    }

    const hunterTargetSeatId = state.votes.get(dyingSeat.occupantPlayerId);
    if (!hunterTargetSeatId || deadSeatSet.has(hunterTargetSeatId)) {
      continue;
    }

    const targetSeat = state.seats.get(hunterTargetSeatId);
    if (!targetSeat || !targetSeat.occupantPlayerId) continue;

    deadSeatSet.add(hunterTargetSeatId);
    deathQueue.push(hunterTargetSeatId);
    hunterKillChain.push({
      hunterPlayerId: dyingSeat.occupantPlayerId,
      hunterNickname: nick(dyingSeat.occupantPlayerId) ?? '未知玩家',
      targetPlayerId: targetSeat.occupantPlayerId,
      targetNickname: nick(targetSeat.occupantPlayerId) ?? '未知玩家',
      targetSeatId: hunterTargetSeatId,
    });
  }

  // 按座位顺序输出出局者列表
  const deadSeatIds: SeatId[] = [];
  const deadPlayerIds: string[] = [];
  for (const seatId of activePlayerSeatIds) {
    if (deadSeatSet.has(seatId)) {
      deadSeatIds.push(seatId);
      const occupantId = state.seats.get(seatId)?.occupantPlayerId;
      if (occupantId) deadPlayerIds.push(occupantId);
    }
  }

  // 4. 依据全部玩家最终底牌判定官方胜负阵营
  const playerSeats = activePlayerSeatIds.map((sid) => state.seats.get(sid)!);
  const werewolvesInPlay = playerSeats.some(
    (seat) => seat.currentRoleId === 'WEREWOLF',
  );
  const minionInPlay = playerSeats.some(
    (seat) => seat.currentRoleId === 'MINION',
  );
  const tannerInPlay = playerSeats.some(
    (seat) => seat.currentRoleId === 'TANNER',
  );
  const villageInPlay = playerSeats.some(
    (seat) => ROLE_DICTIONARY[seat.currentRoleId].winStrategy === 'STRAT_VILLAGE',
  );

  const wolfDied = deadSeatIds.some(
    (sid) => state.seats.get(sid)?.currentRoleId === 'WEREWOLF',
  );
  const tannerDied = deadSeatIds.some(
    (sid) => state.seats.get(sid)?.currentRoleId === 'TANNER',
  );
  const minionDied = deadSeatIds.some(
    (sid) => state.seats.get(sid)?.currentRoleId === 'MINION',
  );
  const nonMinionDied = deadSeatIds.some(
    (sid) => state.seats.get(sid)?.currentRoleId !== 'MINION',
  );
  const nobodyDied = deadSeatIds.length === 0;

  const winningTeams: WinStrategy[] = [];

  if (tannerInPlay && tannerDied) {
    winningTeams.push('STRAT_TANNER');
  }

  if (villageInPlay) {
    const villageWins = werewolvesInPlay ? wolfDied : nobodyDied;
    if (villageWins) {
      winningTeams.push('STRAT_VILLAGE');
    }
  }

  if (werewolvesInPlay) {
    // 有狼在场：未死狼且未死皮匠时狼人阵营（含爪牙）胜；若皮匠独自出局则皮匠单赢
    if (!wolfDied && !tannerDied) {
      winningTeams.push('STRAT_WEREWOLF');
    }
  } else if (minionInPlay) {
    // 场上无狼但有爪牙：爪牙本人必须存活，且无皮匠出局、且有非爪牙玩家出局时，爪牙代表狼人阵营胜
    if (!nobodyDied && !minionDied && nonMinionDied && !tannerDied) {
      winningTeams.push('STRAT_WEREWOLF');
    }
  }

  const winnerPlayerIds: string[] = [];
  for (const seat of playerSeats) {
    if (!seat.occupantPlayerId) continue;
    const strategy = ROLE_DICTIONARY[seat.currentRoleId].winStrategy;
    if (winningTeams.includes(strategy)) {
      winnerPlayerIds.push(seat.occupantPlayerId);
    }
  }

  // 5. 构建完整 N + 3 张底牌真相（N 玩家 + 3 中央，同时携带初始身份与最终身份）
  const orderedSeatIds: SeatId[] = [...activePlayerSeatIds, ...CENTER_SEAT_IDS];
  const finalBoard: FinalBoardSeat[] = orderedSeatIds.map((seatId) => {
    const seat = state.seats.get(seatId)!;
    return {
      seatId,
      isCenter: seat.isCenter,
      occupantPlayerId: seat.occupantPlayerId,
      occupantNickname: nick(seat.occupantPlayerId),
      initialRoleId: state.initialRoles.get(seatId)!,
      finalRoleId: seat.currentRoleId,
    };
  });

  // 6. 生成一句话中文因果摘要
  const deadNames = deadPlayerIds
    .map((pid) => `「${nick(pid) ?? '未知玩家'}」`)
    .join('、');
  const hunterNote =
    hunterKillChain.length > 0
      ? `（猎人带走了${hunterKillChain.map((h) => `「${h.targetNickname}」`).join('、')}）`
      : '';

  let summaryZh: string;
  if (tannerDied && winningTeams.includes('STRAT_VILLAGE')) {
    summaryZh = `皮匠与好人阵营同胜！${deadNames}同时出局${hunterNote}，狼人阵营落败。`;
  } else if (tannerDied) {
    summaryZh = `皮匠阵营独赢！${deadNames}成功求死出局${hunterNote}，好人与狼人双双落败。`;
  } else if (werewolvesInPlay) {
    if (wolfDied) {
      summaryZh = `好人阵营获胜！${deadNames}被投票出局${hunterNote}，成功揪出狼人。`;
    } else if (nobodyDied) {
      summaryZh = '狼人阵营获胜！本局无人达到 2 票出局，狼人成功潜伏。';
    } else {
      summaryZh = `狼人阵营获胜！${deadNames}被误投出局${hunterNote}，狼人全员存活。`;
    }
  } else if (nobodyDied) {
    summaryZh =
      '好人阵营获胜！狼人全在中央底牌，本局无人出局，好人全员平安胜利。';
  } else if (winningTeams.includes('STRAT_WEREWOLF')) {
    summaryZh = `狼人阵营（爪牙）获胜！双狼均在中央底牌，但${deadNames}被误投出局${hunterNote}，爪牙成功掩护！`;
  } else {
    summaryZh = `本局全员失败！狼人全在中央底牌，但${deadNames}被误投出局${hunterNote}。`;
  }

  return {
    roundId: state.roundId,
    finalBoard,
    swapHistory: [...state.swapHistory],
    hunterKillChain,
    voteBreakdown,
    voteTallies,
    deadPlayerIds,
    deadSeatIds,
    winningTeams,
    winnerPlayerIds,
    summaryZh,
  };
}
