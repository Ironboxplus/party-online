/**
 * 大屏多人竞技扫雷：服务端权威快照 / plugin_event → 舞台视图模型（纯逻辑，单测覆盖）。
 *
 * 对局中服务端不再广播快照，只发增量：
 * - minesweeper_delta：格子变化 + 爆炸 / 误标特效 + 排行榜（阵地战广播全员；竞速赛只发给操作者本人）；
 * - minesweeper_race_progress：竞速赛对手只收到进度榜（不含任何格子坐标）；
 * - minesweeper_cursor：阵地战光标。
 * MinesweeperBoardStore 持有本地可变雷盘：收到快照整盘重同步，收到增量逐格套用、递增版本号并排入特效队列；
 * Canvas 按版本号判断是否需要重绘；排行榜等低频数据以稳定引用的 HUD 对象供 React 订阅。
 */
import {
  MEGA_MINESWEEPER_GAME_ID,
  MEGA_MINESWEEPER_MODE_LABELS,
  MEGA_MINESWEEPER_PHASE_LABELS,
  MEGA_MINESWEEPER_PRESET_CONFIGS,
  MEGA_MINESWEEPER_BOARD_PRESETS,
  type MegaMinesweeperBoardPreset,
  type MegaMinesweeperBoardProgress,
  type MegaMinesweeperCellView,
  type MegaMinesweeperCursorEventPayload,
  type MegaMinesweeperDeltaAction,
  type MegaMinesweeperDeltaEventPayload,
  type MegaMinesweeperEndReason,
  type MegaMinesweeperMode,
  type MegaMinesweeperPhase,
  type MegaMinesweeperPlayerView,
  type MegaMinesweeperPresetConfig,
  type MegaMinesweeperRaceProgressEventPayload,
  type MegaMinesweeperSnapshot,
  type PublicRoomMeta,
} from '@online/shared';

// ------------------------------------------------------------------ 快照守卫

/** 平台壳层据此选择舞台；放在视图模型里，壳层无需静态导入（懒加载的）舞台组件。 */
export function isMegaMinesweeperSnapshot(game: { phase: string }, room: PublicRoomMeta): game is MegaMinesweeperSnapshot {
  const g = game as Partial<MegaMinesweeperSnapshot>;
  return (
    room.gameId === MEGA_MINESWEEPER_GAME_ID &&
    Array.isArray(g.players) &&
    Array.isArray(g.cursors) &&
    Array.isArray(g.revealedMineIndices) &&
    typeof g.config === 'object' &&
    g.config !== null
  );
}

// ------------------------------------------------------------------ 名称与预设

export const MINESWEEPER_PHASE_ZH: Record<MegaMinesweeperPhase, string> = MEGA_MINESWEEPER_PHASE_LABELS;
export const MINESWEEPER_MODE_ZH: Record<MegaMinesweeperMode, string> = MEGA_MINESWEEPER_MODE_LABELS;

/** 顶栏、排行等狭窄位置用的模式短名。 */
export const MINESWEEPER_MODE_SHORT_ZH: Record<MegaMinesweeperMode, string> = {
  territory: '阵地战',
  race: '竞速赛',
};

export const MINESWEEPER_MODE_DETAIL_ZH: Record<MegaMinesweeperMode, string> = {
  territory: '全员共享一张超大雷区，抢占安全格、精准插旗排雷；首次翻格保证周围 3×3 无雷。',
  race: '同一种子、各自一张独立雷盘，互相看不到格子，只看得到进度；率先清盘者夺冠。',
};

export const MINESWEEPER_END_REASON_ZH: Record<MegaMinesweeperEndReason, string> = {
  all_safe_cleared: '全部安全格已被翻开',
  all_mines_resolved: '全部地雷已被排除或引爆',
  race_finished: '有玩家率先清盘',
  timeout: '时间到',
};

export function presetsForMode(mode: MegaMinesweeperMode): MegaMinesweeperPresetConfig[] {
  return MEGA_MINESWEEPER_BOARD_PRESETS.map((id) => MEGA_MINESWEEPER_PRESET_CONFIGS[id]).filter((p) => p.mode === mode);
}

export function presetLabel(id: MegaMinesweeperBoardPreset): string {
  return MEGA_MINESWEEPER_PRESET_CONFIGS[id].labelZh;
}

/** 预设的「名称」部分（去掉括号里的尺寸说明），用于按钮主标题。 */
export function presetTitle(id: MegaMinesweeperBoardPreset): string {
  const label = presetLabel(id);
  const cut = label.indexOf('（');
  return cut > 0 ? label.slice(0, cut) : label;
}

/** 预设的尺寸说明，例如「28×16 · 75 雷」。 */
export function presetSpec(p: Pick<MegaMinesweeperPresetConfig, 'cols' | 'rows' | 'mineCount'>): string {
  return `${p.cols}×${p.rows} · ${p.mineCount} 雷`;
}

export function durationLabel(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s === 0 ? `${m} 分钟` : `${m} 分 ${s} 秒`;
}

// ------------------------------------------------------------------ 玩家与排行

export function rankedPlayers(players: readonly MegaMinesweeperPlayerView[]): MegaMinesweeperPlayerView[] {
  return [...players].sort((a, b) => a.rank - b.rank || b.score - a.score || a.nickname.localeCompare(b.nickname, 'zh-CN'));
}

export function playerById(players: readonly MegaMinesweeperPlayerView[], playerId: string | null | undefined): MegaMinesweeperPlayerView | null {
  if (!playerId) return null;
  return players.find((p) => p.playerId === playerId) ?? null;
}

export function stunRemainingMs(p: Pick<MegaMinesweeperPlayerView, 'stunnedUntil'> | null, serverNow: number): number {
  if (!p || p.stunnedUntil === null) return 0;
  return Math.max(0, p.stunnedUntil - serverNow);
}

export function phaseRemainingMs(phaseEndsAt: number | null, serverNow: number): number | null {
  return phaseEndsAt === null ? null : Math.max(0, phaseEndsAt - serverNow);
}

/** 连击倍率展示：「×1.25」。 */
export function multiplierLabel(m: number): string {
  return `×${Number.isInteger(m) ? m.toFixed(1) : String(Math.round(m * 100) / 100)}`;
}

/** 本局冠军（并列时多人）。 */
export function winnersOf(s: Pick<MegaMinesweeperSnapshot, 'winnerPlayerIds' | 'players'>): MegaMinesweeperPlayerView[] {
  return s.winnerPlayerIds.map((id) => playerById(s.players, id)).filter((p): p is MegaMinesweeperPlayerView => p !== null);
}

// ------------------------------------------------------------------ 雷盘几何

export function neighborIndices(idx: number, cols: number, rows: number): number[] {
  const row = Math.floor(idx / cols);
  const col = idx % cols;
  const out: number[] = [];
  for (let dr = -1; dr <= 1; dr++) {
    const r = row + dr;
    if (r < 0 || r >= rows) continue;
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const c = col + dc;
      if (c < 0 || c >= cols) continue;
      out.push(r * cols + c);
    }
  }
  return out;
}

/**
 * 和弦快开（双击 / 中键 / 轻点数字）的本地前置判断，与服务端规则一致：
 * 中心是已翻开的数字格、周围已确认的雷（旗 + 已引爆）恰好等于数字、且仍有未翻开的邻格。
 */
export function canChord(cells: readonly MegaMinesweeperCellView[], idx: number, cols: number, rows: number): boolean {
  const center = cells[idx];
  if (!center || center.s !== 'R' || center.n <= 0) return false;
  let confirmed = 0;
  let hidden = 0;
  for (const n of neighborIndices(idx, cols, rows)) {
    const c = cells[n];
    if (!c) continue;
    if (c.s === 'F' || c.s === 'X') confirmed += 1;
    else if (c.s === 'H') hidden += 1;
  }
  return confirmed === center.n && hidden > 0;
}

// ------------------------------------------------------------------ plugin_event 解析

export type MinesweeperEvent =
  | { readonly type: 'delta'; readonly payload: MegaMinesweeperDeltaEventPayload }
  | { readonly type: 'race'; readonly payload: MegaMinesweeperRaceProgressEventPayload }
  | { readonly type: 'cursor'; readonly payload: MegaMinesweeperCursorEventPayload };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const DELTA_ACTIONS: readonly MegaMinesweeperDeltaAction[] = ['reveal', 'chord', 'flag_correct', 'flag_wrong', 'mine_exploded'];
const isAction = (v: unknown): v is MegaMinesweeperDeltaAction => DELTA_ACTIONS.includes(v as MegaMinesweeperDeltaAction);

export function isCellView(v: unknown): v is MegaMinesweeperCellView {
  if (!isObj(v)) return false;
  switch (v.s) {
    case 'H':
      return true;
    case 'R':
      return isNum(v.n) && v.n >= 0 && v.n <= 8 && isStr(v.o);
    case 'F':
    case 'X':
      return isStr(v.o);
    default:
      return false;
  }
}

const isPlayerView = (v: unknown): v is MegaMinesweeperPlayerView =>
  isObj(v) && isStr(v.playerId) && typeof v.nickname === 'string' && isNum(v.rank) && isNum(v.score) && isNum(v.colorIndex);

const isProgress = (v: unknown): v is MegaMinesweeperBoardProgress =>
  isObj(v) && isNum(v.totalSafeCells) && isNum(v.revealedSafeCount) && isNum(v.remainingMines) && isNum(v.progressPercent);

const isCellCoord = (v: unknown) => isObj(v) && isNum(v.idx) && isNum(v.row) && isNum(v.col) && isStr(v.playerId);

/** 校验并识别大屏扫雷的 plugin_event；其它游戏或结构不符的事件返回 null。 */
export function parseMinesweeperEvent(e: { readonly gameId?: string; readonly kind: string; readonly payload: unknown }): MinesweeperEvent | null {
  if (e.gameId !== undefined && e.gameId !== MEGA_MINESWEEPER_GAME_ID) return null;
  const p = e.payload;
  if (!isObj(p) || !isStr(p.roundId)) return null;
  switch (e.kind) {
    case 'minesweeper_delta': {
      if (
        !isAction(p.action) ||
        !isStr(p.actorPlayerId) ||
        !isNum(p.pointsDelta) ||
        !Array.isArray(p.changedCells) ||
        !p.changedCells.every((c) => isObj(c) && isNum(c.idx) && isCellView(c.cell)) ||
        !Array.isArray(p.players) ||
        !p.players.every(isPlayerView) ||
        !isProgress(p.boardProgress)
      ) {
        return null;
      }
      return {
        type: 'delta',
        payload: {
          ...(p as unknown as MegaMinesweeperDeltaEventPayload),
          actorNickname: typeof p.actorNickname === 'string' ? p.actorNickname : '',
          actorColorIndex: isNum(p.actorColorIndex) ? p.actorColorIndex : 0,
          explosion: isCellCoord(p.explosion) && isNum((p.explosion as Record<string, unknown>).stunnedUntil) ? (p.explosion as unknown as MegaMinesweeperDeltaEventPayload['explosion']) : null,
          wrongFlag: isCellCoord(p.wrongFlag) ? (p.wrongFlag as unknown as MegaMinesweeperDeltaEventPayload['wrongFlag']) : null,
          timestamp: isNum(p.timestamp) ? p.timestamp : 0,
        },
      };
    }
    case 'minesweeper_race_progress':
      if (!isAction(p.action) || !isStr(p.actorPlayerId) || !isNum(p.pointsDelta) || !Array.isArray(p.players) || !p.players.every(isPlayerView)) return null;
      return { type: 'race', payload: { ...(p as unknown as MegaMinesweeperRaceProgressEventPayload), timestamp: isNum(p.timestamp) ? p.timestamp : 0 } };
    case 'minesweeper_cursor':
      if (!isStr(p.playerId) || !isNum(p.row) || !isNum(p.col)) return null;
      return {
        type: 'cursor',
        payload: {
          roundId: p.roundId,
          playerId: p.playerId,
          nickname: typeof p.nickname === 'string' ? p.nickname : '',
          colorIndex: isNum(p.colorIndex) ? p.colorIndex : 0,
          row: p.row,
          col: p.col,
          timestamp: isNum(p.timestamp) ? p.timestamp : 0,
        },
      };
    default:
      return null;
  }
}

// ------------------------------------------------------------------ 本地可变雷盘

/** 渲染层消费的一次性特效。 */
export type MinesweeperFx =
  | { readonly type: 'reveal'; readonly cells: readonly number[]; readonly playerId: string; readonly colorIndex: number; readonly points: number; readonly chord: boolean }
  | { readonly type: 'flag'; readonly idx: number; readonly playerId: string; readonly colorIndex: number; readonly points: number }
  | { readonly type: 'explosion'; readonly idx: number; readonly playerId: string; readonly colorIndex: number; readonly points: number; readonly stunnedUntil: number }
  | { readonly type: 'wrong_flag'; readonly idx: number; readonly playerId: string; readonly colorIndex: number; readonly points: number };

export interface CursorMark {
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly row: number;
  readonly col: number;
  /** 本地收到的时间（毫秒，store 时钟），用于久未移动的光标淡出。 */
  readonly receivedAt: number;
}

/** React 订阅的低频数据；任何字段变化都会换一个新对象。 */
export interface MinesweeperHud {
  readonly roundId: string | null;
  readonly mode: MegaMinesweeperMode;
  readonly players: readonly MegaMinesweeperPlayerView[];
  readonly progress: MegaMinesweeperBoardProgress | null;
  readonly minesGenerated: boolean;
}

const EMPTY_HUD: MinesweeperHud = { roundId: null, mode: 'territory', players: [], progress: null, minesGenerated: false };

export class MinesweeperBoardStore {
  private roundIdValue: string | null = null;
  private modeValue: MegaMinesweeperMode = 'territory';
  private myPlayerId = '';
  private colsValue = 0;
  private rowsValue = 0;
  private cellsValue: MegaMinesweeperCellView[] = [];
  private minesGeneratedValue = false;
  private revealedMinesValue: ReadonlySet<number> = new Set();
  private recommendedStartValue: { readonly row: number; readonly col: number } | null = null;
  private readonly cursorMap = new Map<string, CursorMark>();
  private versionValue = 0;
  private fxQueue: MinesweeperFx[] = [];
  private hud: MinesweeperHud = EMPTY_HUD;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly clock: () => number = () => performance.now()) {}

  get roundId(): string | null {
    return this.roundIdValue;
  }
  get mode(): MegaMinesweeperMode {
    return this.modeValue;
  }
  get cols(): number {
    return this.colsValue;
  }
  get rows(): number {
    return this.rowsValue;
  }
  get cells(): readonly MegaMinesweeperCellView[] {
    return this.cellsValue;
  }
  get minesGenerated(): boolean {
    return this.minesGeneratedValue;
  }
  /** 仅结算阶段非空：全部雷位。 */
  get revealedMines(): ReadonlySet<number> {
    return this.revealedMinesValue;
  }
  /** 竞速赛保证 3×3 安全的推荐开局点（阵地战为 null）。 */
  get recommendedStart(): { readonly row: number; readonly col: number } | null {
    return this.recommendedStartValue;
  }
  get cursors(): ReadonlyMap<string, CursorMark> {
    return this.cursorMap;
  }
  /** 雷盘或光标每变化一次加一；渲染层据此跳过空闲帧。 */
  get version(): number {
    return this.versionValue;
  }

  /** 快照是权威全量：整盘覆盖本地雷盘（断线重连、开局、结算都走这里）。 */
  syncSnapshot(s: MegaMinesweeperSnapshot): void {
    const sameRound = s.roundId !== null && s.roundId === this.roundIdValue;
    this.roundIdValue = s.roundId;
    this.modeValue = s.config.mode;
    this.myPlayerId = s.myPlayerId;
    const b = s.board;
    this.colsValue = b?.cols ?? s.config.cols;
    this.rowsValue = b?.rows ?? s.config.rows;
    this.cellsValue = b ? [...b.cells] : [];
    this.minesGeneratedValue = b?.minesGenerated ?? false;
    this.revealedMinesValue = new Set(s.revealedMineIndices);
    this.recommendedStartValue = b?.recommendedStartCell ?? null;
    if (!sameRound) {
      this.cursorMap.clear();
      this.fxQueue = [];
    }
    const now = this.clock();
    for (const c of s.cursors) {
      if (c.playerId === s.myPlayerId) continue;
      const prev = this.cursorMap.get(c.playerId);
      if (prev && prev.row === c.row && prev.col === c.col) continue;
      this.cursorMap.set(c.playerId, { playerId: c.playerId, nickname: c.nickname, colorIndex: c.colorIndex, row: c.row, col: c.col, receivedAt: now });
    }
    this.versionValue += 1;
    this.setHud({ roundId: s.roundId, mode: s.config.mode, players: s.players, progress: b?.progress ?? null, minesGenerated: this.minesGeneratedValue });
  }

  /** 套用一条增量；不属于当前对局（或本地尚无对局）的事件丢弃，返回是否生效。 */
  applyEvent(ev: MinesweeperEvent): boolean {
    if (this.roundIdValue === null || ev.payload.roundId !== this.roundIdValue) return false;
    switch (ev.type) {
      case 'delta': {
        const p = ev.payload;
        const revealed: number[] = [];
        for (const c of p.changedCells) {
          if (c.idx < 0 || c.idx >= this.cellsValue.length) continue;
          this.cellsValue[c.idx] = c.cell;
          if (c.cell.s === 'R') revealed.push(c.idx);
        }
        if (revealed.length > 0) this.minesGeneratedValue = true;
        const who = { playerId: p.actorPlayerId, colorIndex: p.actorColorIndex, points: p.pointsDelta };
        switch (p.action) {
          case 'reveal':
          case 'chord':
            if (revealed.length > 0) this.fxQueue.push({ type: 'reveal', cells: revealed, chord: p.action === 'chord', ...who });
            break;
          case 'flag_correct': {
            const first = p.changedCells[0];
            if (first) this.fxQueue.push({ type: 'flag', idx: first.idx, ...who });
            break;
          }
          case 'mine_exploded':
            if (p.explosion) this.fxQueue.push({ type: 'explosion', idx: p.explosion.idx, stunnedUntil: p.explosion.stunnedUntil, ...who });
            break;
          case 'flag_wrong':
            if (p.wrongFlag) this.fxQueue.push({ type: 'wrong_flag', idx: p.wrongFlag.idx, ...who });
            break;
        }
        this.versionValue += 1;
        this.setHud({ ...this.hud, players: p.players, progress: p.boardProgress, minesGenerated: this.minesGeneratedValue });
        return true;
      }
      case 'race':
        this.setHud({ ...this.hud, players: ev.payload.players });
        return true;
      case 'cursor': {
        const p = ev.payload;
        if (p.playerId === this.myPlayerId) return false;
        this.cursorMap.set(p.playerId, { playerId: p.playerId, nickname: p.nickname, colorIndex: p.colorIndex, row: p.row, col: p.col, receivedAt: this.clock() });
        this.versionValue += 1;
        return true;
      }
    }
  }

  /** 取走待播放的特效。 */
  takeFx(): MinesweeperFx[] {
    if (this.fxQueue.length === 0) return [];
    const q = this.fxQueue;
    this.fxQueue = [];
    return q;
  }

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  readonly getHud = (): MinesweeperHud => this.hud;

  private setHud(next: MinesweeperHud): void {
    this.hud = next;
    for (const fn of [...this.listeners]) fn();
  }
}

// ------------------------------------------------------------------ 视口相机（纯函数，单测覆盖）

/** 缩放 1× 时每格的 CSS 像素。 */
export const BASE_CELL_PX = 26;
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 2.4;
/** 雷盘可被拖出视口的最大余量（格）。 */
const PAN_MARGIN_CELLS = 1.5;
/** 手机首屏希望每格至少这么大（CSS 像素），保证手指点得准。 */
const TOUCH_FRIENDLY_CELL_PX = 28;
/** 整盘能以不小于这个格宽完整放下时，首屏直接全览。 */
const FIT_MIN_CELL_PX = 20;

/** x / y：视口左上角对应的雷盘坐标（以格为单位，可为负或小数）。 */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface ViewBox {
  readonly w: number;
  readonly h: number;
  readonly cols: number;
  readonly rows: number;
}

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export const cellPx = (cam: Pick<Camera, 'zoom'>) => BASE_CELL_PX * cam.zoom;

/** 雷盘比视口小时居中，比视口大时只允许拖出少量余量。 */
export function clampCamera(cam: Camera, v: ViewBox): Camera {
  const zoom = clampZoom(cam.zoom);
  const cell = BASE_CELL_PX * zoom;
  const vw = v.w / cell;
  const vh = v.h / cell;
  const axis = (pos: number, span: number, size: number) =>
    size <= span ? (size - span) / 2 : Math.min(size - span + PAN_MARGIN_CELLS, Math.max(-PAN_MARGIN_CELLS, pos));
  return { zoom, x: axis(cam.x, vw, v.cols), y: axis(cam.y, vh, v.rows) };
}

/** 以屏幕点 (px, py) 为中心缩放到 nextZoom：该点下的格子保持不动。 */
export function zoomAt(cam: Camera, nextZoom: number, px: number, py: number, v: ViewBox): Camera {
  const z = clampZoom(nextZoom);
  const c0 = cellPx(cam);
  const c1 = BASE_CELL_PX * z;
  const bx = cam.x + px / c0;
  const by = cam.y + py / c0;
  return clampCamera({ zoom: z, x: bx - px / c1, y: by - py / c1 }, v);
}

/** 按屏幕像素位移平移（手指 / 鼠标往右拖，雷盘往右走）。 */
export function panBy(cam: Camera, dx: number, dy: number, v: ViewBox): Camera {
  const cell = cellPx(cam);
  return clampCamera({ zoom: cam.zoom, x: cam.x - dx / cell, y: cam.y - dy / cell }, v);
}

/** 双指手势：起始相机 + 起始双指中点 / 距离 → 当前中点 / 距离下的相机（捏合缩放与平移同时生效）。 */
export function pinchCamera(
  start: Camera,
  startMid: { readonly x: number; readonly y: number },
  startDist: number,
  mid: { readonly x: number; readonly y: number },
  dist: number,
  v: ViewBox,
): Camera {
  const z = clampZoom(start.zoom * (startDist > 0 ? dist / startDist : 1));
  const c0 = cellPx(start);
  const c1 = BASE_CELL_PX * z;
  const bx = start.x + startMid.x / c0;
  const by = start.y + startMid.y / c0;
  return clampCamera({ zoom: z, x: bx - mid.x / c1, y: by - mid.y / c1 }, v);
}

/** 屏幕点落在哪一格；雷盘外返回 null。 */
export function cellAtPoint(cam: Camera, px: number, py: number, cols: number, rows: number): { readonly row: number; readonly col: number; readonly idx: number } | null {
  const cell = cellPx(cam);
  const col = Math.floor(cam.x + px / cell);
  const row = Math.floor(cam.y + py / cell);
  if (col < 0 || row < 0 || col >= cols || row >= rows) return null;
  return { row, col, idx: row * cols + col };
}

/**
 * 首屏 / 复位视角：整盘能以足够大的格子放下就全览；否则（手机看大雷区）放大到手指友好的格宽，
 * 以 focus（竞速赛推荐开局点）或雷盘中心为中心。
 */
export function homeCamera(v: ViewBox, focus: { readonly row: number; readonly col: number } | null = null, pad = 8): Camera {
  if (v.w <= 0 || v.h <= 0 || v.cols <= 0 || v.rows <= 0) return { x: 0, y: 0, zoom: 1 };
  const fitCell = Math.min((v.w - pad * 2) / v.cols, (v.h - pad * 2) / v.rows);
  const zoom = clampZoom((fitCell >= FIT_MIN_CELL_PX ? fitCell : TOUCH_FRIENDLY_CELL_PX) / BASE_CELL_PX);
  const cell = BASE_CELL_PX * zoom;
  const fx = focus ? focus.col + 0.5 : v.cols / 2;
  const fy = focus ? focus.row + 0.5 : v.rows / 2;
  return clampCamera({ zoom, x: fx - v.w / cell / 2, y: fy - v.h / cell / 2 }, v);
}
