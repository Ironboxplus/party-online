/**
 * 谁是间谍：服务端权威 SpyfallSnapshot → 界面视图（纯函数，单测覆盖）。
 * 阶段名、场景列表来自 @online/shared；本文件只做展示所需的派生，不重写任何判定规则。
 */
import {
  SPYFALL_GAME_ID,
  SPYFALL_LOCATION_SUMMARIES,
  SPYFALL_PHASE_LABELS,
  type PublicMemberView,
  type PublicRoomMeta,
  type SpyfallLocationSummary,
  type SpyfallPhase,
  type SpyfallSnapshot,
} from '@online/shared';

/** 间谍可以发动猜地反杀的阶段（与服务端 spyGuessLocation 受理阶段一致，用于决定是否展示入口）。 */
const SPY_GUESS_PHASES: readonly SpyfallPhase[] = ['DISCUSSING', 'ACCUSING', 'FINAL_VOTE', 'SPY_LAST_GUESS'];

export type AccusationStance = 'agree' | 'disagree' | 'pending' | 'ineligible';

export interface AccusationView {
  readonly accuserId: string;
  readonly accuserName: string;
  readonly targetId: string;
  readonly targetName: string;
  readonly voters: readonly { readonly playerId: string; readonly stance: Exclude<AccusationStance, 'ineligible'> }[];
  readonly myStance: AccusationStance;
  readonly endsAt: number;
}

export interface SpyfallView {
  readonly phase: SpyfallPhase;
  readonly phaseLabel: string;
  readonly roundId: string | null;
  readonly myPlayerId: string;
  readonly isHost: boolean;
  readonly isSpy: boolean;
  readonly roleKnown: boolean;
  readonly locations: readonly SpyfallLocationSummary[];
  readonly others: readonly PublicMemberView[];
  readonly canAccuse: boolean;
  readonly canSpyGuess: boolean;
  readonly accusation: AccusationView | null;
  readonly finalVoteLocked: ReadonlySet<string>;
  readonly myFinalVoteTargetId: string | null;
  readonly canFinalVote: boolean;
}

export function buildSpyfallView(s: SpyfallSnapshot, room: PublicRoomMeta): SpyfallView {
  const nameOf = (id: string) => room.members.find((m) => m.playerId === id)?.nickname ?? '';
  const acc = s.activeAccusation;
  let accusation: AccusationView | null = null;
  if (acc) {
    const stanceOf = (id: string): Exclude<AccusationStance, 'ineligible'> =>
      acc.agreedPlayerIds.includes(id) ? 'agree' : acc.disagreedPlayerIds.includes(id) ? 'disagree' : 'pending';
    accusation = {
      accuserId: acc.accuserPlayerId,
      accuserName: acc.accuserNickname || nameOf(acc.accuserPlayerId),
      targetId: acc.targetPlayerId,
      targetName: acc.targetNickname || nameOf(acc.targetPlayerId),
      voters: acc.eligibleVoterIds.map((id) => ({ playerId: id, stance: stanceOf(id) })),
      myStance: acc.eligibleVoterIds.includes(s.myPlayerId) ? stanceOf(s.myPlayerId) : 'ineligible',
      endsAt: acc.endsAt,
    };
  }
  const isSpy = s.myRole === 'SPY';
  return {
    phase: s.phase,
    phaseLabel: SPYFALL_PHASE_LABELS[s.phase],
    roundId: s.roundId,
    myPlayerId: s.myPlayerId,
    isHost: room.hostPlayerId === s.myPlayerId,
    isSpy,
    roleKnown: s.myRole !== null,
    locations: s.candidateLocations.length > 0 ? s.candidateLocations : SPYFALL_LOCATION_SUMMARIES,
    others: room.members.filter((m) => m.playerId !== s.myPlayerId),
    canAccuse: s.phase === 'DISCUSSING' && !s.myAccusationUsed && s.myRole !== null,
    canSpyGuess: isSpy && s.roundId !== null && SPY_GUESS_PHASES.includes(s.phase),
    accusation,
    finalVoteLocked: new Set(s.finalVoteLockedPlayerIds),
    myFinalVoteTargetId: s.myFinalVoteTargetId,
    canFinalVote: s.phase === 'FINAL_VOTE' && s.myFinalVoteTargetId === null,
  };
}

export function isSpyfallSnapshot(game: { phase: string }, room: PublicRoomMeta): game is SpyfallSnapshot {
  return room.gameId === SPYFALL_GAME_ID && Array.isArray((game as { candidateLocations?: unknown }).candidateLocations);
}

/** 结算横幅标题：明确写出获胜方。 */
export function resolutionTitle(winner: 'SPY' | 'CIVILIANS'): string {
  return winner === 'SPY' ? '间谍获胜' : '好人获胜';
}
