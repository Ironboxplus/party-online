/**
 * 你画我猜：服务端权威 DrawGuessSnapshot → 界面视图（纯函数，单测覆盖）。
 */
import {
  DRAW_GUESS_GAME_ID,
  DRAW_GUESS_PHASE_LABELS,
  type DrawGuessPhase,
  type DrawGuessSnapshot,
  type PublicRoomMeta,
} from '@online/shared';

/** 平台壳层据此选择舞台；放在视图模型里，壳层无需静态导入（懒加载的）舞台组件。 */
export function isDrawGuessSnapshot(game: { phase: string }, room: PublicRoomMeta): game is DrawGuessSnapshot {
  return room.gameId === DRAW_GUESS_GAME_ID && Array.isArray((game as { strokes?: unknown }).strokes);
}

export interface DrawGuessView {
  readonly phase: DrawGuessPhase;
  readonly phaseLabel: string;
  readonly isHost: boolean;
  readonly isDrawer: boolean;
  readonly drawerName: string;
  readonly turnLabel: string;
  readonly iGuessed: boolean;
  readonly canGuess: boolean;
  readonly canDraw: boolean;
  /** 观画者看到的题目线索；画手看到秘密词。 */
  readonly clueZh: string;
  readonly turn: { readonly roundId: string; readonly turnIndex: number } | null;
}

export function buildDrawGuessView(s: DrawGuessSnapshot, room: PublicRoomMeta): DrawGuessView {
  const isDrawer = s.isMyTurnToDraw;
  const iGuessed = s.guessedPlayerIds.includes(s.myPlayerId);
  const active = s.phase === 'DRAWING';
  let clueZh: string;
  if (isDrawer && s.mySecretWord) clueZh = s.mySecretWord.text;
  else if (s.hintRevealed && s.wordLengthHint !== null) {
    clueZh = `${s.wordLengthHint} 个字${s.wordCategoryHint ? ` · ${s.wordCategoryHint}` : ''}`;
  } else clueZh = '过半时间后公布字数与类别';
  return {
    phase: s.phase,
    phaseLabel: DRAW_GUESS_PHASE_LABELS[s.phase],
    isHost: room.hostPlayerId === s.myPlayerId,
    isDrawer,
    drawerName: s.currentDrawerNickname ?? '',
    turnLabel: s.totalTurns > 0 ? `第 ${Math.min(s.turnIndex + 1, s.totalTurns)}/${s.totalTurns} 笔` : '',
    iGuessed,
    canGuess: active && !isDrawer && !iGuessed,
    canDraw: active && isDrawer,
    clueZh,
    turn: s.roundId !== null ? { roundId: s.roundId, turnIndex: s.turnIndex } : null,
  };
}

/** 调色点：8 色（首色为深墨，保证在浅色画纸上清晰）。 */
export const DRAW_PALETTE = ['#262a33', '#e8604c', '#f0a35e', '#e6c24a', '#5fb86a', '#3f9fcf', '#6a55b8', '#cf7fb4'] as const;

/** 三档笔宽（以 800 像素宽画布为基准）。 */
export const DRAW_WIDTHS = [
  { id: 'thin', label: '细', width: 4 },
  { id: 'mid', label: '中', width: 9 },
  { id: 'bold', label: '粗', width: 18 },
] as const;
