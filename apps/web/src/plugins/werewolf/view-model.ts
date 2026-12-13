/**
 * 一夜终极狼人杀（3–10 人、11 角色）：服务端权威 WerewolfSnapshot → 议事台视图模型（纯函数，单测覆盖）。
 *
 * 由定稿原型 engine/interaction.ts、engine/memory.ts 改写：原型读本地引擎状态，这里只读服务端为本人投影的快照；
 * 角色、阵营、阶段名一律取自 @online/shared，不另抄字典。服务端 summaryZh / promptZh 沿用桌游原词，
 * 界面文案因此从结构化字段（observedCards / swappedSeats / finalBoard / hunterKillChain …）生成。
 * 唯一例外：爪牙 / 守夜人互认记录没有结构化玩家 ID，只在引号里列出昵称，这里按座位顺序做「整串完全相等」
 * 的精确匹配找出对应席位；对不上就不标席位，只给通用提示，绝不模糊猜测。
 */
import {
  CENTER_SEAT_IDS,
  isCenterSeatId,
  isPlayerSeatId,
  NIGHT_PHASE_TO_ROLE,
  PLAYER_SEAT_IDS,
  ROLE_DICTIONARY,
  TEAM_LABELS,
  type CenterSeatId,
  type KnowledgeRecord,
  type NightActionPayload,
  type NightPhaseId,
  type PlayerSeatId,
  type PublicMemberView,
  type PublicRoomMeta,
  type RoleId,
  type SeatId,
  type WerewolfSnapshot,
  type WinStrategy,
} from '@online/shared';
import { ringSlots, type RingSlot } from '../../lib/geometry';
import { initialOf, tintOf } from '../../lib/player-colors';

// ------------------------------------------------------------------ 快照守卫

/** 平台壳层据此选择舞台；放在视图模型里，壳层无需静态导入（懒加载的）舞台组件。 */
export function isWerewolfSnapshot(game: { phase: string }, room: PublicRoomMeta): game is WerewolfSnapshot {
  return room.gameId === 'one-night-werewolf' && 'publicNightSchedule' in game;
}

// ------------------------------------------------------------------ 名称

/** 中央三席：开局时未发给任何玩家的三个身份。 */
export const CENTER_LABEL: Record<CenterSeatId, string> = {
  CENTER_0: '中央席 1',
  CENTER_1: '中央席 2',
  CENTER_2: '中央席 3',
};

/** 中央席的副标签与悬浮说明。 */
export const CENTER_SUBTITLE = '未发身份';
export const CENTER_HINT = '中央席是开局时没有发给任何玩家的身份，只有孤狼、预言家、酒鬼能与它互动，不能被投票。';

export const roleName = (r: RoleId) => ROLE_DICTIONARY[r].nameZh;

export type StagePhase = 'ready' | NightPhaseId | 'discuss' | 'vote' | 'result';

export function stagePhaseOf(s: Pick<WerewolfSnapshot, 'phase' | 'currentNightPhaseId'>): StagePhase {
  switch (s.phase) {
    case 'LOBBY':
      return 'ready';
    case 'NIGHT':
      return s.currentNightPhaseId ?? 'PHASE_WEREWOLVES';
    case 'DAY':
      return 'discuss';
    case 'VOTING':
      return 'vote';
    case 'RESOLUTION':
      return 'result';
  }
}

export const isNightStage = (p: StagePhase): p is NightPhaseId => p.startsWith('PHASE_');

export function railPhases(schedule: readonly NightPhaseId[]): StagePhase[] {
  return ['ready', ...schedule, 'discuss', 'vote', 'result'];
}

export function stagePhaseName(p: StagePhase): string {
  if (isNightStage(p)) return roleName(NIGHT_PHASE_TO_ROLE[p]);
  return { ready: '准备', discuss: '讨论', vote: '投票', result: '结算' }[p];
}

// ------------------------------------------------------------------ 席位

export interface SeatInfo {
  readonly seatId: PlayerSeatId;
  /** 1 起的座位号。 */
  readonly seatNo: number;
  /** 圆台环上的方位：本人恒在正下方，其余按座位顺序顺时针排开。 */
  readonly slot: RingSlot;
  readonly playerId: string | null;
  readonly name: string;
  readonly initial: string;
  readonly color: string;
  readonly soft: string;
  readonly isMe: boolean;
  readonly member: PublicMemberView | null;
}

/** 快照里本局（或大厅预览）的玩家席位，按座位顺序。 */
export function activePlayerSeatIds(snapshot: Pick<WerewolfSnapshot, 'seats'>): PlayerSeatId[] {
  const ids = snapshot.seats.map((s) => s.seatId).filter(isPlayerSeatId);
  const ordered = PLAYER_SEAT_IDS.filter((id) => ids.includes(id));
  return ordered.length > 0 ? ordered : PLAYER_SEAT_IDS.slice(0, 3);
}

export function layoutSeats(snapshot: WerewolfSnapshot, room: PublicRoomMeta): SeatInfo[] {
  const ids = activePlayerSeatIds(snapshot);
  const mySeat = snapshot.mySeatId && isPlayerSeatId(snapshot.mySeatId) && ids.includes(snapshot.mySeatId) ? snapshot.mySeatId : null;
  const slots = ringSlots(ids.length, mySeat ? ids.indexOf(mySeat) : 0);
  return ids.map((seatId, i) => {
    const seat = snapshot.seats.find((x) => x.seatId === seatId);
    const playerId = seat?.occupantPlayerId ?? null;
    const member = playerId ? (room.members.find((m) => m.playerId === playerId) ?? null) : null;
    const name = seat?.occupantNickname ?? member?.nickname ?? '空席';
    const tint = tintOf(seat?.colorIndex ?? member?.colorIndex ?? i);
    return {
      seatId,
      seatNo: i + 1,
      slot: slots[i]!,
      playerId,
      name,
      initial: playerId ? initialOf(name) : '',
      color: tint.color,
      soft: tint.soft,
      isMe: playerId !== null && playerId === snapshot.myPlayerId,
      member,
    };
  });
}

export function seatLabel(seatId: SeatId, seats: readonly SeatInfo[]): string {
  if (isCenterSeatId(seatId)) return CENTER_LABEL[seatId];
  return seats.find((s) => s.seatId === seatId)?.name ?? '';
}

// ------------------------------------------------------------------ 身份池配置

/** 配置面板按房间人数计算目标身份数（3–10 人，少于 3 人按 3 人预览，与服务端大厅席位数一致）。 */
export function configPlayerCount(room: Pick<PublicRoomMeta, 'members'>): number {
  return Math.max(3, Math.min(10, room.members.length));
}

// ------------------------------------------------------------------ 可点目标与意图

export type Intent =
  | { readonly kind: 'none' }
  | { readonly kind: 'draft'; readonly seat: SeatId }
  | { readonly kind: 'undraft'; readonly seat: SeatId }
  | { readonly kind: 'night'; readonly action: NightActionPayload }
  | { readonly kind: 'aim'; readonly seat: PlayerSeatId };

export interface Interaction {
  readonly legal: ReadonlySet<SeatId>;
  readonly intent: (seat: SeatId) => Intent;
  /** 本次操作需要的总选择数（显示 1/2 进度）。 */
  readonly need: number;
  /** 当前操作提示（界面文案）。 */
  readonly promptZh: string | null;
  /** 无需选目标、点一下即可提交的确认动作（狼人 / 爪牙 / 守夜人互认，失眠者自查）。 */
  readonly confirm: { readonly action: NightActionPayload; readonly label: string } | null;
}

const NONE: Interaction = { legal: new Set(), intent: () => ({ kind: 'none' }), need: 0, promptZh: null, confirm: null };

export function interactionFor(snapshot: WerewolfSnapshot, seats: readonly SeatInfo[], draft: readonly SeatId[]): Interaction {
  const mySeat = snapshot.mySeatId;
  const others = seats.filter((s) => s.playerId !== null && s.seatId !== mySeat).map((s) => s.seatId);

  if (snapshot.phase === 'VOTING' && snapshot.myVoteTargetSeatId === null && mySeat !== null) {
    return {
      ...NONE,
      legal: new Set(others),
      intent: (s) => (isPlayerSeatId(s) && s !== mySeat ? { kind: 'aim', seat: s } : { kind: 'none' }),
      need: 1,
      promptZh: '选一位对手投票',
    };
  }

  const w = snapshot.myActionWindow;
  if (snapshot.phase !== 'NIGHT' || !w) return NONE;
  const allowed = new Set(w.allowedActionTypes);

  if (allowed.has('LONE_WOLF_PEEK')) {
    return {
      ...NONE,
      legal: new Set(CENTER_SEAT_IDS),
      intent: (s) => (isCenterSeatId(s) ? { kind: 'night', action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: s } } : { kind: 'none' }),
      need: 1,
      promptZh: '你是孤狼：查看一个中央席',
    };
  }
  if (allowed.has('VIEW_FELLOW_WOLVES')) {
    return { ...NONE, promptZh: '已标出狼同伴，确认后闭眼', confirm: { action: { actionType: 'VIEW_FELLOW_WOLVES' }, label: '确认' } };
  }
  if (allowed.has('VIEW_WOLVES_AS_MINION')) {
    return { ...NONE, promptZh: '已标出在场狼人，记住后闭眼', confirm: { action: { actionType: 'VIEW_WOLVES_AS_MINION' }, label: '记住了' } };
  }
  if (allowed.has('VIEW_FELLOW_MASONS')) {
    return { ...NONE, promptZh: '已标出守夜人同伴，确认后闭眼', confirm: { action: { actionType: 'VIEW_FELLOW_MASONS' }, label: '确认' } };
  }
  if (allowed.has('VIEW_PLAYER_CARD') || allowed.has('VIEW_TWO_CENTER_CARDS')) {
    const firstCenter = draft.find(isCenterSeatId);
    if (firstCenter && allowed.has('VIEW_TWO_CENTER_CARDS')) {
      return {
        ...NONE,
        legal: new Set<SeatId>(CENTER_SEAT_IDS),
        intent: (s) => {
          if (s === firstCenter) return { kind: 'undraft', seat: s };
          return isCenterSeatId(s)
            ? { kind: 'night', action: { actionType: 'VIEW_TWO_CENTER_CARDS', targetSeatId1: firstCenter, targetSeatId2: s } }
            : { kind: 'none' };
        },
        need: 2,
        promptZh: '再选一个中央席',
      };
    }
    const legal = new Set<SeatId>([
      ...(allowed.has('VIEW_PLAYER_CARD') ? others : []),
      ...(allowed.has('VIEW_TWO_CENTER_CARDS') ? CENTER_SEAT_IDS : []),
    ]);
    return {
      ...NONE,
      legal,
      intent: (s) => {
        if (isCenterSeatId(s)) return { kind: 'draft', seat: s };
        return isPlayerSeatId(s) && s !== mySeat
          ? { kind: 'night', action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: s } }
          : { kind: 'none' };
      },
      need: 1,
      promptZh: '查验 1 位玩家或 2 个中央席',
    };
  }
  if (allowed.has('SWAP_WITH_PLAYER_THEN_PEEK')) {
    return {
      ...NONE,
      legal: new Set(others),
      intent: (s) =>
        isPlayerSeatId(s) && s !== mySeat
          ? { kind: 'night', action: { actionType: 'SWAP_WITH_PLAYER_THEN_PEEK', targetSeatId: s } }
          : { kind: 'none' },
      need: 1,
      promptZh: '选一位对手窃取身份',
    };
  }
  if (allowed.has('SWAP_TWO_OTHER_PLAYERS')) {
    const first = draft.find(isPlayerSeatId);
    if (first) {
      return {
        ...NONE,
        legal: new Set(others),
        intent: (s) => {
          if (s === first) return { kind: 'undraft', seat: s };
          return isPlayerSeatId(s) && s !== mySeat
            ? { kind: 'night', action: { actionType: 'SWAP_TWO_OTHER_PLAYERS', targetSeatId1: first, targetSeatId2: s } }
            : { kind: 'none' };
        },
        need: 2,
        promptZh: '再选另一位对手',
      };
    }
    return {
      ...NONE,
      legal: new Set(others),
      intent: (s) => (isPlayerSeatId(s) && s !== mySeat ? { kind: 'draft', seat: s } : { kind: 'none' }),
      need: 2,
      promptZh: '依次选两位对手调换身份',
    };
  }
  if (allowed.has('SWAP_WITH_CENTER_BLIND')) {
    return {
      ...NONE,
      legal: new Set<SeatId>(CENTER_SEAT_IDS),
      intent: (s) => (isCenterSeatId(s) ? { kind: 'night', action: { actionType: 'SWAP_WITH_CENTER_BLIND', targetSeatId: s } } : { kind: 'none' }),
      need: 1,
      promptZh: '选一个中央席与自己盲换',
    };
  }
  if (allowed.has('PEEK_OWN_CARD') && mySeat !== null) {
    const action: NightActionPayload = { actionType: 'PEEK_OWN_CARD' };
    return {
      ...NONE,
      legal: new Set<SeatId>([mySeat]),
      intent: (s) => (s === mySeat ? { kind: 'night', action } : { kind: 'none' }),
      need: 1,
      promptZh: '点自己的席位，看看现在的身份',
      confirm: { action, label: '查看' },
    };
  }
  return { ...NONE, promptZh: '本回合可以跳过' };
}

// ------------------------------------------------------------------ 夜晚记忆

const LATER = '，之后可能又被调换';
const SWAP_PHASES: readonly NightPhaseId[] = ['PHASE_ROBBER', 'PHASE_TROUBLEMAKER', 'PHASE_DRUNK'];

/** 该记录涉及的玩家席位在之后的公开日程里是否还可能被调换。 */
export function mayHaveChanged(record: KnowledgeRecord, schedule: readonly NightPhaseId[]): boolean {
  const idx = schedule.indexOf(record.phaseId);
  return schedule.slice(idx + 1).some((p) => SWAP_PHASES.includes(p));
}

/**
 * 从「…「甲、乙」…」形式的记录里找出对应玩家：在 candidates 中找一组（至多 3 人、任意顺序）以「、」连接后
 * 与引号内文本完全相等的玩家。没有引号（例如场上无同伴）或对不上时返回空数组。
 */
export function namedPlayersIn(summary: string, candidates: readonly SeatInfo[]): string[] {
  const start = summary.indexOf('「');
  const end = summary.lastIndexOf('」');
  if (start < 0 || end <= start) return [];
  const inner = summary.slice(start + 1, end);
  const pool = candidates.filter((s) => s.playerId !== null);
  const pick = (chosen: readonly SeatInfo[]): readonly SeatInfo[] | null => {
    const joined = chosen.map((s) => s.name).join('、');
    if (chosen.length > 0 && joined === inner) return chosen;
    if (chosen.length >= 3 || !inner.startsWith(joined)) return null;
    for (const s of pool) {
      if (chosen.includes(s)) continue;
      const hit = pick([...chosen, s]);
      if (hit) return hit;
    }
    return null;
  };
  return (pick([]) ?? []).map((s) => s.playerId!);
}

/** 狼同伴：优先用狼人回合窗口给出的结构化 ID；窗口关闭后（例如断线重连）按记录里的昵称精确匹配。 */
function wolfAlliesOf(k: KnowledgeRecord, ctx: MemoryContext, others: readonly SeatInfo[]): readonly string[] {
  return ctx.wolfAllyPlayerIds.length > 0 ? ctx.wolfAllyPlayerIds : namedPlayersIn(k.summaryZh, others);
}

/** 附着在席位 / 中央席旁、只有本人可见的观测印记。 */
export interface Sticker {
  readonly role?: RoleId;
  readonly icon: 'eye' | 'swap';
  readonly mayChange: boolean;
  readonly tip: string;
}

export interface MemoryContext {
  readonly seats: readonly SeatInfo[];
  readonly schedule: readonly NightPhaseId[];
  readonly mySeat: SeatId | null;
  readonly myInitialRole: RoleId | null;
  /** 狼人回合窗口中服务端给出的狼同伴（快照里该信息只在窗口存续期间出现，由舞台按轮次记住）。 */
  readonly wolfAllyPlayerIds: readonly string[];
}

export type AllyKind = 'wolf' | 'mason';

/** 本人夜里确认过的同伴席位：狼同伴 / 爪牙看到的狼人（都按狼标），守夜人同伴（按守夜人标）。 */
export function alliesFrom(knowledge: readonly KnowledgeRecord[], ctx: MemoryContext): { seat: PlayerSeatId; kind: AllyKind }[] {
  const others = ctx.seats.filter((s) => s.seatId !== ctx.mySeat);
  const out: { seat: PlayerSeatId; kind: AllyKind }[] = [];
  const add = (pids: readonly string[], kind: AllyKind) => {
    for (const pid of pids) {
      const seat = others.find((s) => s.playerId === pid);
      if (seat && !out.some((o) => o.seat === seat.seatId)) out.push({ seat: seat.seatId, kind });
    }
  };
  for (const k of knowledge) {
    if (k.kind === 'WOLF_ALLIES') add(wolfAlliesOf(k, ctx, others), 'wolf');
    if (k.kind === 'MINION_WOLVES') add(namedPlayersIn(k.summaryZh, others), 'wolf');
    if (k.kind === 'MASON_ALLIES') add(namedPlayersIn(k.summaryZh, others), 'mason');
  }
  return out;
}

export function stickersFrom(knowledge: readonly KnowledgeRecord[], ctx: MemoryContext): Partial<Record<SeatId, Sticker>> {
  const out: Partial<Record<SeatId, Sticker>> = {};
  const name = (s: SeatId) => seatLabel(s, ctx.seats);
  const others = ctx.seats.filter((s) => s.seatId !== ctx.mySeat);
  const mark = (pids: readonly string[], role: RoleId, tip: string, flag: boolean) => {
    for (const pid of pids) {
      const seat = ctx.seats.find((s) => s.playerId === pid);
      if (seat) out[seat.seatId] = { role, icon: 'eye', mayChange: flag, tip: `${tip}${flag ? LATER : ''}` };
    }
  };
  for (const k of knowledge) {
    const flag = mayHaveChanged(k, ctx.schedule);
    switch (k.kind) {
      case 'WOLF_ALLIES':
        mark(wolfAlliesOf(k, ctx, others), 'WEREWOLF', '开局时是狼同伴', flag);
        break;
      case 'MINION_WOLVES':
        mark(namedPlayersIn(k.summaryZh, others), 'WEREWOLF', '开局时是狼人', flag);
        break;
      case 'MASON_ALLIES':
        mark(namedPlayersIn(k.summaryZh, others), 'MASON', '开局时是守夜人同伴', flag);
        break;
      case 'LONE_WOLF_PEEK':
      case 'SEER_CENTER_PEEK':
      case 'SEER_PLAYER_PEEK':
        for (const c of k.observedCards) {
          const change = isPlayerSeatId(c.seatId) && flag;
          out[c.seatId] = {
            role: c.roleId,
            icon: 'eye',
            mayChange: change,
            tip: `查验时${name(c.seatId)}是${roleName(c.roleId)}${change ? LATER : ''}`,
          };
        }
        break;
      case 'ROBBER_SWAP': {
        const got = k.observedCards[0];
        const target = k.swappedSeats?.[1];
        if (got && ctx.mySeat) {
          out[ctx.mySeat] = {
            role: got.roleId,
            icon: 'swap',
            mayChange: flag,
            tip: `${target ? `从${name(target)}` : ''}窃得${roleName(got.roleId)}${flag ? LATER : ''}`,
          };
        }
        if (target && ctx.myInitialRole) {
          out[target] = { role: ctx.myInitialRole, icon: 'swap', mayChange: flag, tip: `交给${name(target)}的是${roleName(ctx.myInitialRole)}` };
        }
        break;
      }
      case 'TROUBLEMAKER_SWAP': {
        const pair = k.swappedSeats;
        if (pair) {
          const tip = `你调换了${name(pair[0])}和${name(pair[1])}的身份`;
          out[pair[0]] = { icon: 'swap', mayChange: false, tip };
          out[pair[1]] = { icon: 'swap', mayChange: false, tip };
        }
        break;
      }
      case 'DRUNK_SWAP': {
        const center = k.swappedSeats?.find(isCenterSeatId);
        if (center && ctx.mySeat) {
          out[ctx.mySeat] = { icon: 'swap', mayChange: flag, tip: `你与${name(center)}盲换了身份，新身份未知${flag ? LATER : ''}` };
          if (ctx.myInitialRole) {
            out[center] = { role: ctx.myInitialRole, icon: 'swap', mayChange: false, tip: `${name(center)}现在是你换出的${roleName(ctx.myInitialRole)}` };
          }
        }
        break;
      }
      case 'INSOMNIAC_PEEK': {
        const seen = k.observedCards[0];
        if (seen) {
          out[seen.seatId] = {
            role: seen.roleId,
            icon: 'eye',
            mayChange: false,
            tip: seen.roleId === 'INSOMNIAC' ? '天亮前查看：你仍是失眠者' : `天亮前查看：你已变成${roleName(seen.roleId)}`,
          };
        }
        break;
      }
      case 'SKIPPED':
        break;
    }
  }
  return out;
}

/** 底部记忆胶囊。 */
export type MemoryChip =
  | { readonly key: string; readonly kind: 'seen'; readonly seats: SeatId[]; readonly roles: RoleId[]; readonly mayChange: boolean; readonly tip: string }
  | { readonly key: string; readonly kind: 'allies'; readonly role: RoleId; readonly allies: string[]; readonly tip: string }
  | { readonly key: string; readonly kind: 'robbed'; readonly from: SeatId | null; readonly got: RoleId; readonly mayChange: boolean; readonly tip: string }
  | { readonly key: string; readonly kind: 'troubled'; readonly a: SeatId; readonly b: SeatId; readonly tip: string }
  | { readonly key: string; readonly kind: 'drunk'; readonly center: CenterSeatId; readonly tip: string }
  | { readonly key: string; readonly kind: 'skipped'; readonly tip: string };

export function chipsFrom(knowledge: readonly KnowledgeRecord[], ctx: MemoryContext): MemoryChip[] {
  const name = (s: SeatId) => seatLabel(s, ctx.seats);
  const nameOf = (pid: string) => ctx.seats.find((s) => s.playerId === pid)?.name ?? '';
  const others = ctx.seats.filter((s) => s.seatId !== ctx.mySeat);
  const out: MemoryChip[] = [];
  for (const k of knowledge) {
    const flag = mayHaveChanged(k, ctx.schedule);
    switch (k.kind) {
      case 'WOLF_ALLIES': {
        const allies = wolfAlliesOf(k, ctx, others);
        const tip = allies.length > 0 ? `狼同伴：${allies.map(nameOf).join('、')}` : '已与狼同伴互认';
        out.push({ key: k.id, kind: 'allies', role: 'WEREWOLF', allies: [...allies], tip });
        break;
      }
      case 'MINION_WOLVES': {
        const wolves = namedPlayersIn(k.summaryZh, others);
        const none = k.summaryZh.indexOf('「') < 0;
        const tip = wolves.length > 0 ? `在场狼人：${wolves.map(nameOf).join('、')}` : none ? '场上没有狼人：狼人都在中央席' : '已看过在场狼人';
        out.push({ key: k.id, kind: 'allies', role: 'WEREWOLF', allies: wolves, tip });
        break;
      }
      case 'MASON_ALLIES': {
        const masons = namedPlayersIn(k.summaryZh, others);
        const none = k.summaryZh.indexOf('「') < 0;
        const tip = masons.length > 0 ? `守夜人同伴：${masons.map(nameOf).join('、')}` : none ? '另一名守夜人在中央席，你是唯一守夜人' : '已与守夜人同伴互认';
        out.push({ key: k.id, kind: 'allies', role: 'MASON', allies: masons, tip });
        break;
      }
      case 'LONE_WOLF_PEEK':
      case 'SEER_PLAYER_PEEK':
      case 'SEER_CENTER_PEEK':
      case 'INSOMNIAC_PEEK': {
        const change = flag && k.kind !== 'INSOMNIAC_PEEK' && k.observedCards.some((c) => isPlayerSeatId(c.seatId));
        out.push({
          key: k.id,
          kind: 'seen',
          seats: k.observedCards.map((c) => c.seatId),
          roles: k.observedCards.map((c) => c.roleId),
          mayChange: change,
          tip:
            k.kind === 'INSOMNIAC_PEEK'
              ? `天亮前查看：你现在是${k.observedCards.map((c) => roleName(c.roleId)).join('')}`
              : k.observedCards.map((c) => `${name(c.seatId)}是${roleName(c.roleId)}`).join('，') + (change ? LATER : ''),
        });
        break;
      }
      case 'ROBBER_SWAP': {
        const got = k.observedCards[0];
        const from = k.swappedSeats?.[1] ?? null;
        if (got) {
          out.push({
            key: k.id,
            kind: 'robbed',
            from,
            got: got.roleId,
            mayChange: flag,
            tip: `${from ? `从${name(from)}` : ''}窃得${roleName(got.roleId)}${flag ? LATER : ''}`,
          });
        }
        break;
      }
      case 'TROUBLEMAKER_SWAP':
        if (k.swappedSeats) {
          const [a, b] = k.swappedSeats;
          out.push({ key: k.id, kind: 'troubled', a, b, tip: `调换了${name(a)}和${name(b)}的身份，未见内容` });
        }
        break;
      case 'DRUNK_SWAP': {
        const center = k.swappedSeats?.find(isCenterSeatId);
        if (center) out.push({ key: k.id, kind: 'drunk', center, tip: `与${name(center)}盲换了身份，新身份未知` });
        break;
      }
      case 'SKIPPED':
        out.push({ key: k.id, kind: 'skipped', tip: '本回合你选择了跳过' });
        break;
    }
  }
  return out;
}

// ------------------------------------------------------------------ 结算真相

export interface RevealSwap {
  readonly a: SeatId;
  readonly b: SeatId;
  readonly byPlayerId: string;
  readonly byRole: 'ROBBER' | 'TROUBLEMAKER' | 'DRUNK';
  readonly order: number;
}

/** 猎人连带出局：hunter 出局时，他投票指向的 target 随之出局（可链式）。 */
export interface RevealHunterShot {
  readonly hunter: SeatId;
  readonly target: SeatId;
  readonly order: number;
}

export interface RevealView {
  readonly initialRole: Record<SeatId, RoleId>;
  readonly currentRole: Record<SeatId, RoleId>;
  readonly swaps: readonly RevealSwap[];
  readonly hunterShots: readonly RevealHunterShot[];
  /** 投票人席位 → 被投席位（弃票为 null）。 */
  readonly votes: Partial<Record<PlayerSeatId, SeatId | null>>;
  readonly deadSeats: readonly SeatId[];
  readonly winningTeams: readonly WinStrategy[];
  readonly winnerPlayerIds: ReadonlySet<string>;
  readonly tannerWon: boolean;
  readonly titleZh: string;
  readonly reasonZh: string;
  readonly emblem: RoleId | null;
}

export function revealFrom(snapshot: WerewolfSnapshot, seats: readonly SeatInfo[]): RevealView | null {
  const res = snapshot.resolutionResult;
  if (snapshot.phase !== 'RESOLUTION' || !res) return null;
  const initialRole = {} as Record<SeatId, RoleId>;
  const currentRole = {} as Record<SeatId, RoleId>;
  for (const s of res.finalBoard) {
    initialRole[s.seatId] = s.initialRoleId;
    currentRole[s.seatId] = s.finalRoleId;
  }
  const seatOfPlayer = (pid: string) => seats.find((s) => s.playerId === pid)?.seatId;
  const votes: Partial<Record<PlayerSeatId, SeatId | null>> = {};
  for (const v of res.voteBreakdown) {
    const seat = seatOfPlayer(v.voterPlayerId);
    if (seat) votes[seat] = v.abstained ? null : v.targetSeatId;
  }
  const swaps = [...res.swapHistory]
    .sort((x, y) => x.order - y.order)
    .map((s) => ({ a: s.fromSeatId, b: s.toSeatId, byPlayerId: s.actorPlayerId, byRole: s.actorInitialRole, order: s.order }));
  const hunterShots: RevealHunterShot[] = [];
  (res.hunterKillChain ?? []).forEach((h, i) => {
    const hunter = seatOfPlayer(h.hunterPlayerId);
    if (hunter) hunterShots.push({ hunter, target: h.targetSeatId, order: i + 1 });
  });

  const teams = res.winningTeams;
  const villageWins = teams.includes('STRAT_VILLAGE');
  const wolfWins = teams.includes('STRAT_WEREWOLF');
  const tannerWon = teams.includes('STRAT_TANNER');
  const titleZh = teams.length === 0 ? '无人获胜' : `${teams.map((t) => TEAM_LABELS[t]).join('、')}获胜`;
  const emblem: RoleId | null = tannerWon ? 'TANNER' : villageWins && !wolfWins ? 'VILLAGER' : wolfWins && !villageWins ? 'WEREWOLF' : null;

  const playerSeatIds = seats.map((s) => s.seatId);
  const wolvesInPlay = playerSeatIds.some((s) => currentRole[s] === 'WEREWOLF');
  const wolfDied = res.deadSeatIds.some((s) => currentRole[s] === 'WEREWOLF');
  const tannerDied = res.deadSeatIds.some((s) => currentRole[s] === 'TANNER');
  const deadNames = res.deadSeatIds.map((s) => seatLabel(s, seats)).join('、');
  const hunterNote = hunterShots.length
    ? `；猎人${hunterShots.map((h) => `${seatLabel(h.hunter, seats)}带走了${seatLabel(h.target, seats)}`).join('，')}`
    : '';
  let reasonZh: string;
  if (res.deadSeatIds.length === 0) reasonZh = wolvesInPlay ? '无人出局，狼人藏住了' : '狼人都在中央席，无人出局，全员平安';
  else if (tannerDied) reasonZh = `${deadNames}出局，皮匠如愿${wolfDied ? '，狼人也被投出' : '求死成功'}${hunterNote}`;
  else if (!wolvesInPlay) reasonZh = `狼人都在中央席，却投出了${deadNames}${hunterNote}`;
  else reasonZh = `${deadNames}出局，最终身份是${res.deadSeatIds.map((s) => roleName(currentRole[s])).join('、')}${hunterNote}`;

  return {
    initialRole,
    currentRole,
    swaps,
    hunterShots,
    votes,
    deadSeats: res.deadSeatIds,
    winningTeams: teams,
    winnerPlayerIds: new Set(res.winnerPlayerIds),
    tannerWon,
    titleZh,
    reasonZh,
    emblem,
  };
}

/** 结算票数：每个席位收到的票（投票人身份色）。 */
export function votersOf(reveal: RevealView, seats: readonly SeatInfo[], target: SeatId): string[] {
  return seats.filter((s) => reveal.votes[s.seatId] === target).map((s) => s.color);
}

// ------------------------------------------------------------------ 新增夜晚记录 → 揭示动画

export interface Flash {
  readonly key: number;
  readonly seats: readonly SeatId[];
  readonly roles: readonly RoleId[];
}
export interface Flight {
  readonly key: number;
  readonly a: SeatId;
  readonly b: SeatId;
}

export interface RevealCue {
  readonly flash: Omit<Flash, 'key'> | null;
  readonly flight: Omit<Flight, 'key'> | null;
  /** 光球对飞结束后再揭示的内容（强盗此时才看到窃得的身份）。 */
  readonly afterFlight: Omit<Flash, 'key'> | null;
}

export function cueForRecord(k: KnowledgeRecord, mySeat: SeatId | null): RevealCue {
  switch (k.kind) {
    case 'LONE_WOLF_PEEK':
    case 'SEER_PLAYER_PEEK':
    case 'SEER_CENTER_PEEK':
    case 'INSOMNIAC_PEEK':
      return {
        flash: { seats: k.observedCards.map((c) => c.seatId), roles: k.observedCards.map((c) => c.roleId) },
        flight: null,
        afterFlight: null,
      };
    case 'ROBBER_SWAP': {
      const pair = k.swappedSeats;
      const got = k.observedCards[0];
      return {
        flash: null,
        flight: pair ? { a: pair[0], b: pair[1] } : null,
        afterFlight: got && mySeat ? { seats: [mySeat], roles: [got.roleId] } : null,
      };
    }
    case 'TROUBLEMAKER_SWAP':
    case 'DRUNK_SWAP':
      return { flash: null, flight: k.swappedSeats ? { a: k.swappedSeats[0], b: k.swappedSeats[1] } : null, afterFlight: null };
    default:
      return { flash: null, flight: null, afterFlight: null };
  }
}

export function countMembersReady(room: PublicRoomMeta): number {
  return room.members.filter((m) => m.isReady).length;
}
