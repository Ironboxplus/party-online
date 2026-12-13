/**
 * 一夜狼人杀真相结算引擎（官方首版 6 牌完整胜负规则）。
 *
 * 根因修复保障：
 * 1. 超时未投玩家记为弃权（abstained: true），绝不强塞自投票；
 * 2. finalBoard 完整返回全部 6 张牌（3 玩家 + 3 中央）各自的 initialRoleId 与 finalRoleId；
 * 3. 返回结构化 swapHistory 与 voteBreakdown，供前端一屏呈现因果弧线与投票箭头；
 * 4. 严格按最终底牌阵营结算：
 *    - 有狼人在场：出局者含狼人 -> 好人胜；否则 -> 狼人胜；
 *    - 双狼全在中央（场上无狼）：无人出局（如 1-1-1 平票或全员弃权）-> 好人胜；有人出局 -> 全员失败（winningTeams: []）。
 */

import {
  ALL_SEAT_IDS,
  PLAYER_SEAT_IDS,
  ROLE_DICTIONARY,
  type FinalBoardSeat,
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

  // 1. 统计票数（未投记弃权，绝不自投）
  const voteTallies: Record<string, number> = {
    SEAT_0: 0,
    SEAT_1: 0,
    SEAT_2: 0,
  };
  const voteBreakdown: VoteBreakdownEntry[] = [];

  for (const seatId of PLAYER_SEAT_IDS) {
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

  // 2. 计算出局者（达到 >= 2 票且并列最高票）
  let maxVotes = 0;
  for (const count of Object.values(voteTallies)) {
    if (count > maxVotes) maxVotes = count;
  }

  const deadSeatIds: SeatId[] = [];
  const deadPlayerIds: string[] = [];
  if (maxVotes >= 2) {
    for (const seatId of PLAYER_SEAT_IDS) {
      if ((voteTallies[seatId] ?? 0) === maxVotes) {
        deadSeatIds.push(seatId);
        const occupantId = state.seats.get(seatId)?.occupantPlayerId;
        if (occupantId) deadPlayerIds.push(occupantId);
      }
    }
  }

  // 3. 依据 3 名玩家最终底牌判定胜负阵营
  const playerSeats = PLAYER_SEAT_IDS.map((sid) => state.seats.get(sid)!);
  const werewolvesInPlay = playerSeats.some(
    (seat) => seat.currentRoleId === 'WEREWOLF',
  );
  const wolfDied = deadSeatIds.some(
    (sid) => state.seats.get(sid)?.currentRoleId === 'WEREWOLF',
  );
  const nobodyDied = deadSeatIds.length === 0;

  let winningTeams: WinStrategy[];
  if (werewolvesInPlay) {
    winningTeams = wolfDied ? ['STRAT_VILLAGE'] : ['STRAT_WEREWOLF'];
  } else {
    // 双狼全在中央底牌中：无人出局好人胜；若误投导致有人出局则全员失败
    winningTeams = nobodyDied ? ['STRAT_VILLAGE'] : [];
  }

  const winnerPlayerIds: string[] = [];
  for (const seat of playerSeats) {
    if (!seat.occupantPlayerId) continue;
    const strategy = ROLE_DICTIONARY[seat.currentRoleId].winStrategy;
    if (winningTeams.includes(strategy)) {
      winnerPlayerIds.push(seat.occupantPlayerId);
    }
  }

  // 4. 构建完整 6 张底牌真相（3 玩家 + 3 中央，同时携带初始身份与最终身份）
  const finalBoard: FinalBoardSeat[] = ALL_SEAT_IDS.map((seatId) => {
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

  // 5. 生成一句话中文因果摘要
  const deadNames = deadPlayerIds
    .map((pid) => `「${nick(pid) ?? '未知玩家'}」`)
    .join('、');
  let summaryZh: string;
  if (werewolvesInPlay) {
    if (wolfDied) {
      summaryZh = `好人阵营获胜！${deadNames}被投票出局，成功揪出狼人。`;
    } else if (nobodyDied) {
      summaryZh = '狼人阵营获胜！本局无人达到 2 票出局，狼人成功潜伏。';
    } else {
      summaryZh = `狼人阵营获胜！${deadNames}被误投出局，狼人全员存活。`;
    }
  } else if (nobodyDied) {
    summaryZh =
      '好人阵营获胜！双狼均在中央底牌，本局无人出局，全员平安胜利。';
  } else {
    summaryZh = `本局全员失败！双狼均在中央底牌，但${deadNames}被误投出局。`;
  }

  return {
    roundId: state.roundId,
    finalBoard,
    swapHistory: [...state.swapHistory],
    voteBreakdown,
    voteTallies,
    deadPlayerIds,
    deadSeatIds,
    winningTeams,
    winnerPlayerIds,
    summaryZh,
  };
}
