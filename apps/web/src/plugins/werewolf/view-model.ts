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

/** 短称：玩家席「2号」，中央席「中央席 1」（徽标、步骤条里用）。 */
export function seatNoLabel(seatId: SeatId, seats: readonly SeatInfo[]): string {
  if (isCenterSeatId(seatId)) return CENTER_LABEL[seatId];
  const s = seats.find((x) => x.seatId === seatId);
  return s ? `${s.seatNo}号` : '';
}

/** 全称：玩家席「2号乙」，中央席「中央席 1」（说明卡片里用）。 */
export function seatFullLabel(seatId: SeatId, seats: readonly SeatInfo[]): string {
  if (isCenterSeatId(seatId)) return CENTER_LABEL[seatId];
  const s = seats.find((x) => x.seatId === seatId);
  return s ? `${s.seatNo}号${s.name}` : '';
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

/** 该记录之后的公开日程里还会发生的换位回合（强盗 / 捣蛋鬼 / 酒鬼）。 */
export function laterSwapPhases(record: KnowledgeRecord, schedule: readonly NightPhaseId[]): NightPhaseId[] {
  const idx = schedule.indexOf(record.phaseId);
  return schedule.slice(idx + 1).filter((p) => SWAP_PHASES.includes(p));
}

/** 该记录涉及的玩家席位在之后的公开日程里是否还可能被调换。 */
export function mayHaveChanged(record: KnowledgeRecord, schedule: readonly NightPhaseId[]): boolean {
  return laterSwapPhases(record, schedule).length > 0;
}

/** 记录里的某个席位之后还可能被换走吗：玩家席之后有任一换位回合即可能；中央席只会被之后的酒鬼换走。 */
export function seatMayChange(seatId: SeatId, record: KnowledgeRecord, schedule: readonly NightPhaseId[]): boolean {
  const later = laterSwapPhases(record, schedule);
  return isCenterSeatId(seatId) ? later.includes('PHASE_DRUNK') : later.length > 0;
}

/** 本人席位之后还会经历的换位回合：酒鬼只换他自己的席位，所以只有本人就是酒鬼时才算。 */
function mySeatLaterSwaps(record: KnowledgeRecord, ctx: Pick<MemoryContext, 'schedule' | 'myInitialRole'>): NightPhaseId[] {
  return laterSwapPhases(record, ctx.schedule).filter((p) => p !== 'PHASE_DRUNK' || ctx.myInitialRole === 'DRUNK');
}

/** 「之后还有强盗、捣蛋鬼行动，X可能已被换走」：按公开日程写明还有谁会换位；没有则为空串。 */
function laterNote(phases: readonly NightPhaseId[], what: string): string {
  return phases.length > 0 ? `之后还有${phases.map((p) => roleName(NIGHT_PHASE_TO_ROLE[p])).join('、')}行动，${what}可能已被换走` : '';
}

/** 非空时补句号。 */
const sentence = (s: string) => (s ? `${s}。` : '');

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
  /** 常驻在席位角标上的中文短词（如「狼同伴」「查·狼人」「换·强盗」），避免纯图标让人摸不着头脑。 */
  readonly tag: string;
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
  const mark = (pids: readonly string[], role: RoleId, tag: string, tip: string, flag: boolean) => {
    for (const pid of pids) {
      const seat = ctx.seats.find((s) => s.playerId === pid);
      if (seat) out[seat.seatId] = { role, icon: 'eye', mayChange: flag, tag, tip: `${tip}${flag ? LATER : ''}` };
    }
  };
  for (const k of knowledge) {
    const flag = mayHaveChanged(k, ctx.schedule);
    switch (k.kind) {
      case 'WOLF_ALLIES':
        mark(wolfAlliesOf(k, ctx, others), 'WEREWOLF', '狼同伴', '开局时是狼同伴', flag);
        break;
      case 'MINION_WOLVES':
        mark(namedPlayersIn(k.summaryZh, others), 'WEREWOLF', '见·狼人', '开局时是狼人', flag);
        break;
      case 'MASON_ALLIES':
        mark(namedPlayersIn(k.summaryZh, others), 'MASON', '守同伴', '开局时是守夜人同伴', flag);
        break;
      case 'LONE_WOLF_PEEK':
      case 'SEER_CENTER_PEEK':
      case 'SEER_PLAYER_PEEK':
        for (const c of k.observedCards) {
          const change = seatMayChange(c.seatId, k, ctx.schedule);
          out[c.seatId] = {
            role: c.roleId,
            icon: 'eye',
            mayChange: change,
            tag: `查·${roleName(c.roleId)}`,
            tip: `查验时${name(c.seatId)}是${roleName(c.roleId)}${change ? LATER : ''}`,
          };
        }
        break;
      case 'ROBBER_SWAP': {
        const got = k.observedCards[0];
        const target = k.swappedSeats?.[1];
        const mine = mySeatLaterSwaps(k, ctx).length > 0;
        if (got && ctx.mySeat) {
          out[ctx.mySeat] = {
            role: got.roleId,
            icon: 'swap',
            mayChange: mine,
            tag: `窃·${roleName(got.roleId)}`,
            tip: `${target ? `从${name(target)}` : ''}窃得${roleName(got.roleId)}${mine ? LATER : ''}`,
          };
        }
        if (target && ctx.myInitialRole) {
          out[target] = {
            role: ctx.myInitialRole,
            icon: 'swap',
            mayChange: flag,
            tag: `换·${roleName(ctx.myInitialRole)}`,
            tip: `交给${name(target)}的是${roleName(ctx.myInitialRole)}`,
          };
        }
        break;
      }
      case 'TROUBLEMAKER_SWAP': {
        const pair = k.swappedSeats;
        if (pair) {
          const tip = `你调换了${name(pair[0])}和${name(pair[1])}的身份`;
          out[pair[0]] = { icon: 'swap', mayChange: false, tag: '已调换', tip };
          out[pair[1]] = { icon: 'swap', mayChange: false, tag: '已调换', tip };
        }
        break;
      }
      case 'DRUNK_SWAP': {
        const center = k.swappedSeats?.find(isCenterSeatId);
        if (center && ctx.mySeat) {
          const mine = mySeatLaterSwaps(k, ctx).length > 0;
          out[ctx.mySeat] = {
            icon: 'swap',
            mayChange: mine,
            tag: '已盲换',
            tip: `你与${name(center)}盲换了身份，新身份未知${mine ? LATER : ''}`,
          };
          if (ctx.myInitialRole) {
            out[center] = {
              role: ctx.myInitialRole,
              icon: 'swap',
              mayChange: false,
              tag: `换·${roleName(ctx.myInitialRole)}`,
              tip: `${name(center)}现在是你换出的${roleName(ctx.myInitialRole)}`,
            };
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
            tag: `现·${roleName(seen.roleId)}`,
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

/** 夜晚见闻徽标的文字：徽标短词、说明卡片标题、看到 / 做了什么、对局势的影响。 */
interface ChipCopy {
  readonly key: string;
  /** 徽标上常驻的短词（如「查验·2号狼人」）。 */
  readonly label: string;
  /** 说明卡片标题。 */
  readonly title: string;
  /** 看到 / 做了什么（一句话）。 */
  readonly tip: string;
  /** 这条信息意味着什么、还要提防什么。 */
  readonly hint: string;
}

/** 本人的夜晚见闻（焦点条上的可点说明徽标）。 */
export type MemoryChip = ChipCopy &
  (
    | { readonly kind: 'seen'; readonly seats: SeatId[]; readonly roles: RoleId[]; readonly mayChange: boolean }
    | { readonly kind: 'allies'; readonly role: RoleId; readonly allies: string[] }
    | { readonly kind: 'robbed'; readonly from: SeatId | null; readonly got: RoleId; readonly mayChange: boolean }
    | { readonly kind: 'troubled'; readonly a: SeatId; readonly b: SeatId }
    | { readonly kind: 'drunk'; readonly center: CenterSeatId }
    | { readonly kind: 'skipped' }
  );

const PEEK_TITLE: Record<'LONE_WOLF_PEEK' | 'SEER_PLAYER_PEEK' | 'SEER_CENTER_PEEK' | 'INSOMNIAC_PEEK', string> = {
  LONE_WOLF_PEEK: '孤狼查看中央席',
  SEER_PLAYER_PEEK: '预言家查验',
  SEER_CENTER_PEEK: '预言家查看中央席',
  INSOMNIAC_PEEK: '失眠者醒来查看',
};

export function chipsFrom(knowledge: readonly KnowledgeRecord[], ctx: MemoryContext): MemoryChip[] {
  const name = (s: SeatId) => seatLabel(s, ctx.seats);
  const no = (s: SeatId) => seatNoLabel(s, ctx.seats);
  const seatOfPid = (pid: string) => ctx.seats.find((s) => s.playerId === pid);
  const nameOf = (pid: string) => seatOfPid(pid)?.name ?? '';
  const noOf = (pid: string) => {
    const s = seatOfPid(pid);
    return s ? `${s.seatNo}号` : '';
  };
  const others = ctx.seats.filter((s) => s.seatId !== ctx.mySeat);
  const out: MemoryChip[] = [];
  for (const k of knowledge) {
    const later = laterSwapPhases(k, ctx.schedule);
    /** 中央席只会被之后的酒鬼换走。 */
    const centerNote = later.includes('PHASE_DRUNK') ? '之后还有酒鬼行动，酒鬼可能与中央席盲换。' : '';
    switch (k.kind) {
      case 'WOLF_ALLIES': {
        const allies = wolfAlliesOf(k, ctx, others);
        out.push({
          key: k.id,
          kind: 'allies',
          role: 'WEREWOLF',
          allies: [...allies],
          label: allies.length > 0 ? `狼同伴·${allies.map(noOf).join('、')}` : '狼同伴·已互认',
          title: '狼同伴互认',
          tip: allies.length > 0 ? `狼同伴：${allies.map(nameOf).join('、')}` : '已与狼同伴互认',
          hint: `你们开局同为狼人阵营：白天互相掩护，别把同伴投出局。${sentence(laterNote(later, '他们手里的身份'))}`,
        });
        break;
      }
      case 'MINION_WOLVES': {
        const wolves = namedPlayersIn(k.summaryZh, others);
        const none = k.summaryZh.indexOf('「') < 0;
        out.push({
          key: k.id,
          kind: 'allies',
          role: 'WEREWOLF',
          allies: wolves,
          label: wolves.length > 0 ? `看到狼·${wolves.map(noOf).join('、')}` : none ? '无狼在场' : '已看过狼人',
          title: '爪牙看到的狼人',
          tip: wolves.length > 0 ? `在场狼人：${wolves.map(nameOf).join('、')}` : none ? '场上没有狼人：狼人都在中央席' : '已看过在场狼人',
          hint: none
            ? '狼人都在中央席：只要有其他人出局而你存活，你就独自获胜。'
            : `狼人不知道你是爪牙；你出局不影响狼人获胜，可以替狼人吸引票数。${sentence(laterNote(later, '他们手里的身份'))}`,
        });
        break;
      }
      case 'MASON_ALLIES': {
        const masons = namedPlayersIn(k.summaryZh, others);
        const none = k.summaryZh.indexOf('「') < 0;
        out.push({
          key: k.id,
          kind: 'allies',
          role: 'MASON',
          allies: masons,
          label: masons.length > 0 ? `守夜人同伴·${masons.map(noOf).join('、')}` : none ? '同伴在中央' : '已互认同伴',
          title: '守夜人互认',
          tip: masons.length > 0 ? `守夜人同伴：${masons.map(nameOf).join('、')}` : none ? '另一名守夜人在中央席，你是唯一守夜人' : '已与守夜人同伴互认',
          hint: none ? '另一名守夜人在中央席，场上只有你一名守夜人。' : `你们开局都是守夜人（好人阵营），可以互相作证。${sentence(laterNote(later, '他手里的身份'))}`,
        });
        break;
      }
      case 'LONE_WOLF_PEEK':
      case 'SEER_PLAYER_PEEK':
      case 'SEER_CENTER_PEEK':
      case 'INSOMNIAC_PEEK': {
        const change = k.kind !== 'INSOMNIAC_PEEK' && k.observedCards.some((c) => seatMayChange(c.seatId, k, ctx.schedule));
        const roleList = k.observedCards.map((c) => roleName(c.roleId)).join('、');
        const now = k.observedCards[0]?.roleId;
        const label =
          k.kind === 'LONE_WOLF_PEEK'
            ? `孤狼偷看·${roleList}`
            : k.kind === 'SEER_PLAYER_PEEK'
              ? `查验·${k.observedCards.map((c) => `${no(c.seatId)}${roleName(c.roleId)}`).join('、')}`
              : k.kind === 'SEER_CENTER_PEEK'
                ? `中央·${roleList}`
                : now === 'INSOMNIAC'
                  ? '醒来·仍是失眠者'
                  : `醒来·变成${roleList}`;
        const hint =
          k.kind === 'LONE_WOLF_PEEK'
            ? `场上只有你一名狼人；这个身份当时在中央席，不在任何玩家手里。${centerNote}`
            : k.kind === 'SEER_PLAYER_PEEK'
              ? change
                ? sentence(laterNote(later, '这名玩家手里的身份'))
                : '之后没有换位回合，这就是他天亮时的身份。'
              : k.kind === 'SEER_CENTER_PEEK'
                ? `中央席的身份不在任何玩家手里，不能被投票。${centerNote}`
                : '失眠者最后醒来，看到的就是你天亮时的最终身份，按它所属的阵营结算。';
        out.push({
          key: k.id,
          kind: 'seen',
          seats: k.observedCards.map((c) => c.seatId),
          roles: k.observedCards.map((c) => c.roleId),
          mayChange: change,
          label,
          title: PEEK_TITLE[k.kind],
          tip:
            k.kind === 'INSOMNIAC_PEEK'
              ? `天亮前查看：你现在是${k.observedCards.map((c) => roleName(c.roleId)).join('')}`
              : k.observedCards.map((c) => `${name(c.seatId)}是${roleName(c.roleId)}`).join('，') + (change ? LATER : ''),
          hint,
        });
        break;
      }
      case 'ROBBER_SWAP': {
        const got = k.observedCards[0];
        const from = k.swappedSeats?.[1] ?? null;
        const mine = mySeatLaterSwaps(k, ctx);
        if (got) {
          out.push({
            key: k.id,
            kind: 'robbed',
            from,
            got: got.roleId,
            mayChange: mine.length > 0,
            label: `强盗换位·得${roleName(got.roleId)}`,
            title: '强盗换位',
            tip: `${from ? `从${name(from)}` : ''}窃得${roleName(got.roleId)}${mine.length > 0 ? LATER : ''}`,
            hint: `你现在按「${roleName(got.roleId)}」所属的${ROLE_DICTIONARY[got.roleId].teamNameZh}结算${from ? `，${seatFullLabel(from, ctx.seats)}拿着你换出的强盗` : ''}。${sentence(laterNote(mine, '你手里的身份'))}`,
          });
        }
        break;
      }
      case 'TROUBLEMAKER_SWAP':
        if (k.swappedSeats) {
          const [a, b] = k.swappedSeats;
          out.push({
            key: k.id,
            kind: 'troubled',
            a,
            b,
            label: `已互换·${no(a)}↔${no(b)}`,
            title: '捣蛋鬼互换',
            tip: `调换了${name(a)}和${name(b)}的身份，未见内容`,
            hint: '你自己的身份不变；被互换的两人不知道自己被换了，现在各自拿着对方的身份。',
          });
        }
        break;
      case 'DRUNK_SWAP': {
        const center = k.swappedSeats?.find(isCenterSeatId);
        if (center) {
          out.push({
            key: k.id,
            kind: 'drunk',
            center,
            label: `盲换·${CENTER_LABEL[center]}`,
            title: '酒鬼盲换',
            tip: `与${name(center)}盲换了身份，新身份未知`,
            hint: `你按换来的新身份结算，但看不到它是什么；${CENTER_LABEL[center]}现在放着你换出的酒鬼。`,
          });
        }
        break;
      }
      case 'SKIPPED':
        out.push({ key: k.id, kind: 'skipped', label: '已跳过', title: '本回合跳过', tip: '本回合你选择了跳过', hint: '你没有使用本回合的技能。' });
        break;
    }
  }
  return out;
}

// ------------------------------------------------------------------ 我的身份焦点

export type FocusKind = 'steady' | 'robbed' | 'troubled' | 'drunk' | 'insomniac';

/** 焦点条：初始身份与本人目前掌握的变动线索。 */
export interface IdentityFocus {
  readonly kind: FocusKind;
  readonly initial: RoleId;
  /** 本人目前已知手里的身份：没有变动线索时等于初始身份；酒鬼盲换后未知为 null。 */
  readonly current: RoleId | null;
  /** 有确切线索表明本人手里的身份已经变了。 */
  readonly changed: boolean;
  /** 整句状态（无障碍标签与单测用）。 */
  readonly statusZh: string;
  /** 换位对象：强盗换来的席位、捣蛋鬼互换的「2号 ↔ 3号」、酒鬼换走的中央席。 */
  readonly swapZh: string | null;
  /** 补充提醒（之后可能又被换走 / 自己没变 / 新身份未知 / 这就是终态）：焦点条上显示为可点的提醒徽标。 */
  readonly note: FocusNote | null;
}

export interface FocusNote {
  /** 徽标短词。 */
  readonly label: string;
  /** 点开后的完整提醒。 */
  readonly text: string;
  /** 需要警惕（身份可能又被换走 / 新身份未知）。 */
  readonly warn: boolean;
}

/**
 * 只依据本人自己的夜晚记录推出「我现在是谁」：强盗换来的身份、酒鬼盲换（未知）、失眠者醒来看到的终态；
 * 捣蛋鬼只改别人。没有线索时明确写「暂无本人变动线索」，不猜测别人是否换过你。
 */
export function identityFocusOf(myInitialRole: RoleId, knowledge: readonly KnowledgeRecord[], ctx: MemoryContext): IdentityFocus {
  const init = roleName(myInitialRole);
  let focus: IdentityFocus = {
    kind: 'steady',
    initial: myInitialRole,
    current: myInitialRole,
    changed: false,
    statusZh: `暂无本人变动线索，按「${init}」身份推理`,
    swapZh: null,
    note: null,
  };
  for (const k of knowledge) {
    switch (k.kind) {
      case 'ROBBER_SWAP': {
        const got = k.observedCards[0]?.roleId;
        if (!got) break;
        const from = k.swappedSeats?.[1];
        focus = {
          kind: 'robbed',
          initial: myInitialRole,
          current: got,
          changed: true,
          statusZh: `初始：${init} → 现持：${roleName(got)}`,
          swapZh: from ? seatFullLabel(from, ctx.seats) : null,
          note: robbedNote(laterNote(mySeatLaterSwaps(k, ctx), '手里的身份')),
        };
        break;
      }
      case 'TROUBLEMAKER_SWAP': {
        const pair = k.swappedSeats;
        if (!pair) break;
        const swap = `${seatNoLabel(pair[0], ctx.seats)} ↔ ${seatNoLabel(pair[1], ctx.seats)}`;
        focus = { ...focus, kind: 'troubled', statusZh: `初始：${init} · 已互换 ${swap}`, swapZh: swap, note: { label: '自己未变', text: '捣蛋鬼只交换别人的身份，你自己的身份没有因此改变。', warn: false } };
        break;
      }
      case 'DRUNK_SWAP': {
        const center = k.swappedSeats?.find(isCenterSeatId);
        if (!center) break;
        focus = {
          kind: 'drunk',
          initial: myInitialRole,
          current: null,
          changed: true,
          statusZh: `初始：${init} → 已与${CENTER_LABEL[center]}换位（新身份未知）`,
          swapZh: CENTER_LABEL[center],
          note: { label: '新身份未知', text: '你按换来的新身份结算，但看不到它是什么；可以从别人的发言里推断。', warn: true },
        };
        break;
      }
      case 'INSOMNIAC_PEEK': {
        const now = k.observedCards[0]?.roleId;
        if (!now) break;
        const same = now === myInitialRole;
        focus = {
          kind: 'insomniac',
          initial: myInitialRole,
          current: now,
          changed: !same,
          statusZh: `初始：${init} → 终态：${same ? `仍是${init}` : roleName(now)}`,
          swapZh: null,
          note: { label: '这是终态', text: '失眠者在所有换位之后最后醒来，看到的就是你天亮时的最终身份。', warn: false },
        };
        break;
      }
      default:
        break;
    }
  }
  return focus;
}

function robbedNote(later: string): FocusNote | null {
  return later ? { label: '可能又被换', text: later, warn: true } : null;
}

// ------------------------------------------------------------------ 席位名签

/** 席位 / 中央席下方的中文名签：只写名字、结算时「未变」、或「初始 → 现在」（现在未知为 null）。 */
export type RoleCaption =
  | { readonly kind: 'role'; readonly role: RoleId }
  | { readonly kind: 'kept'; readonly role: RoleId }
  | { readonly kind: 'changed'; readonly from: RoleId; readonly to: RoleId | null };

export function captionText(c: RoleCaption): string {
  switch (c.kind) {
    case 'role':
      return roleName(c.role);
    case 'kept':
      return `${roleName(c.role)}（未变）`;
    case 'changed':
      return `${roleName(c.from)} → ${c.to ? roleName(c.to) : '？'}`;
  }
}

/** 本人席位名签：有确切变动线索时写「初始 → 现在」，否则只写初始身份。 */
export function focusCaption(f: IdentityFocus): RoleCaption {
  return f.changed ? { kind: 'changed', from: f.initial, to: f.current } : { kind: 'role', role: f.initial };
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

/** 结算名签：初始与最终相同写「X（未变）」，不同写「初始 → 最终」。 */
export function revealCaption(reveal: RevealView, seat: SeatId): RoleCaption | null {
  const from: RoleId | undefined = reveal.initialRole[seat];
  const to: RoleId | undefined = reveal.currentRole[seat];
  if (!from || !to) return null;
  return from === to ? { kind: 'kept', role: to } : { kind: 'changed', from, to };
}

/** 带圈序号 ①–⑳（步骤条用），更大的数退回「(21)」。 */
export function circled(n: number): string {
  return n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : `(${n})`;
}

/** 结算因果链的一步：夜里的换位按发生顺序在前，猎人连带出局在后。 */
export interface ResolutionStep {
  readonly key: string;
  /** 1 起的步骤号。 */
  readonly order: number;
  /** 执行这一步的身份（强盗 / 捣蛋鬼 / 酒鬼 / 猎人）。 */
  readonly role: RoleId;
  /** 徽标短词：「强盗·1号⇄2号」「猎人·1号带走2号」。 */
  readonly label: string;
  readonly title: string;
  /** 谁把谁换成了谁。 */
  readonly detail: string;
}

const SWAP_VERB: Record<RevealSwap['byRole'], string> = { ROBBER: '换位', TROUBLEMAKER: '互换', DRUNK: '盲换' };

/**
 * 按服务端换位记录从初始身份逐步重放，写出每一步之后两席各拿到了什么身份；
 * 猎人连带出局接在换位之后继续编号。
 */
export function resolutionSteps(reveal: RevealView, seats: readonly SeatInfo[]): ResolutionStep[] {
  const board: Partial<Record<SeatId, RoleId>> = { ...reveal.initialRole };
  const no = (s: SeatId) => seatNoLabel(s, seats);
  const full = (s: SeatId) => seatFullLabel(s, seats);
  const actor = (pid: string) => {
    const s = seats.find((x) => x.playerId === pid);
    return s ? `${s.seatNo}号${s.name}` : '一名玩家';
  };
  const steps: ResolutionStep[] = [];
  for (const sw of reveal.swaps) {
    const ra = board[sw.a];
    const rb = board[sw.b];
    let result = '';
    if (ra && rb) {
      board[sw.a] = rb;
      board[sw.b] = ra;
      result = `${full(sw.a)}拿到「${roleName(rb)}」，${full(sw.b)}拿到「${roleName(ra)}」。`;
    }
    const order = steps.length + 1;
    steps.push({
      key: `swap-${sw.order}`,
      order,
      role: sw.byRole,
      label: `${roleName(sw.byRole)}·${no(sw.a)}⇄${no(sw.b)}`,
      title: `第 ${order} 步 · ${roleName(sw.byRole)}${SWAP_VERB[sw.byRole]}`,
      detail: `${actor(sw.byPlayerId)}以${roleName(sw.byRole)}身份把${full(sw.a)}与${full(sw.b)}的身份互换：${result}`,
    });
  }
  for (const h of reveal.hunterShots) {
    const order = steps.length + 1;
    steps.push({
      key: `hunter-${h.order}`,
      order,
      role: 'HUNTER',
      label: `猎人·${no(h.hunter)}带走${no(h.target)}`,
      title: `第 ${order} 步 · 猎人连带出局`,
      detail: `${full(h.hunter)}最终身份是猎人并出局，他投票的${full(h.target)}随之出局。`,
    });
  }
  return steps;
}

/** 结算总览：每个玩家席「初始 → 最终 · 存活 / 出局 · 胜 / 负」，再列三个中央席。 */
export function revealOverview(reveal: RevealView, seats: readonly SeatInfo[]): string[] {
  const rows: string[] = [];
  for (const s of seats) {
    const c = revealCaption(reveal, s.seatId);
    if (!c) continue;
    const dead = reveal.deadSeats.includes(s.seatId);
    const won = s.playerId !== null && reveal.winnerPlayerIds.has(s.playerId);
    rows.push(`${s.seatNo}号${s.name}：${captionText(c)} · ${dead ? '出局' : '存活'} · ${won ? '胜' : '负'}`);
  }
  for (const c of CENTER_SEAT_IDS) {
    const cap = revealCaption(reveal, c);
    if (cap) rows.push(`${CENTER_LABEL[c]}：${captionText(cap)}`);
  }
  return rows;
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
