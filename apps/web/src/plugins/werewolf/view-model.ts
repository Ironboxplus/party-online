/**
 * 一夜狼人杀：服务端权威 WerewolfSnapshot → 议事台视图模型（纯函数，单测覆盖）。
 *
 * 由定稿原型 engine/interaction.ts、engine/memory.ts 改写：原型读本地引擎状态，这里只读服务端为本人投影的快照；
 * 角色、阵营、阶段名一律取自 @online/shared，不另抄字典。服务端 summaryZh 沿用桌游原词，
 * 界面文案因此从结构化字段（observedCards / swappedSeats / finalBoard …）生成。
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
} from '@online/shared';
import { initialOf, tintOf } from '../../lib/player-colors';

// ------------------------------------------------------------------ 快照守卫

/** 平台壳层据此选择舞台；放在视图模型里，壳层无需静态导入（懒加载的）舞台组件。 */
export function isWerewolfSnapshot(game: { phase: string }, room: PublicRoomMeta): game is WerewolfSnapshot {
  return room.gameId === 'one-night-werewolf' && 'publicNightSchedule' in game;
}

// ------------------------------------------------------------------ 名称

export const CENTER_LABEL: Record<CenterSeatId, string> = {
  CENTER_0: '中一',
  CENTER_1: '中二',
  CENTER_2: '中三',
};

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

export type SeatPosition = 'bottom' | 'left' | 'right';

export interface SeatInfo {
  readonly seatId: PlayerSeatId;
  readonly position: SeatPosition;
  readonly playerId: string | null;
  readonly name: string;
  readonly initial: string;
  readonly color: string;
  readonly soft: string;
  readonly isMe: boolean;
  readonly member: PublicMemberView | null;
}

/** 本人恒在下方；其余两席按座位顺序放左上、右上。 */
export function layoutSeats(snapshot: WerewolfSnapshot, room: PublicRoomMeta): SeatInfo[] {
  const mySeat = snapshot.mySeatId && isPlayerSeatId(snapshot.mySeatId) ? snapshot.mySeatId : null;
  const bottom: PlayerSeatId = mySeat ?? 'SEAT_0';
  const others = PLAYER_SEAT_IDS.filter((s) => s !== bottom);
  const positionOf = (s: PlayerSeatId): SeatPosition => (s === bottom ? 'bottom' : s === others[0] ? 'left' : 'right');
  return PLAYER_SEAT_IDS.map((seatId) => {
    const seat = snapshot.seats.find((x) => x.seatId === seatId);
    const playerId = seat?.occupantPlayerId ?? null;
    const member = playerId ? (room.members.find((m) => m.playerId === playerId) ?? null) : null;
    const name = seat?.occupantNickname ?? member?.nickname ?? '空席';
    const tint = tintOf(seat?.colorIndex ?? member?.colorIndex ?? PLAYER_SEAT_IDS.indexOf(seatId));
    return {
      seatId,
      position: positionOf(seatId),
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
}

const NONE: Interaction = { legal: new Set(), intent: () => ({ kind: 'none' }), need: 0, promptZh: null };

export function interactionFor(snapshot: WerewolfSnapshot, seats: readonly SeatInfo[], draft: readonly SeatId[]): Interaction {
  const mySeat = snapshot.mySeatId;
  const others = seats.filter((s) => s.playerId !== null && s.seatId !== mySeat).map((s) => s.seatId);

  if (snapshot.phase === 'VOTING' && snapshot.myVoteTargetSeatId === null && mySeat !== null) {
    return {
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
      legal: new Set(CENTER_SEAT_IDS),
      intent: (s) => (isCenterSeatId(s) ? { kind: 'night', action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: s } } : { kind: 'none' }),
      need: 1,
      promptZh: '你是孤狼：查验一个中央封印',
    };
  }
  if (allowed.has('VIEW_FELLOW_WOLVES')) {
    return { ...NONE, promptZh: '已标出狼同伴，确认后闭眼' };
  }
  if (allowed.has('VIEW_PLAYER_CARD') || allowed.has('VIEW_TWO_CENTER_CARDS')) {
    const firstCenter = draft.find(isCenterSeatId);
    if (firstCenter && allowed.has('VIEW_TWO_CENTER_CARDS')) {
      return {
        legal: new Set<SeatId>(CENTER_SEAT_IDS),
        intent: (s) => {
          if (s === firstCenter) return { kind: 'undraft', seat: s };
          return isCenterSeatId(s)
            ? { kind: 'night', action: { actionType: 'VIEW_TWO_CENTER_CARDS', targetSeatId1: firstCenter, targetSeatId2: s } }
            : { kind: 'none' };
        },
        need: 2,
        promptZh: '再选一个封印',
      };
    }
    const legal = new Set<SeatId>([
      ...(allowed.has('VIEW_PLAYER_CARD') ? others : []),
      ...(allowed.has('VIEW_TWO_CENTER_CARDS') ? CENTER_SEAT_IDS : []),
    ]);
    return {
      legal,
      intent: (s) => {
        if (isCenterSeatId(s)) return { kind: 'draft', seat: s };
        return isPlayerSeatId(s) && s !== mySeat
          ? { kind: 'night', action: { actionType: 'VIEW_PLAYER_CARD', targetSeatId: s } }
          : { kind: 'none' };
      },
      need: 1,
      promptZh: '查验 1 位玩家或 2 个封印',
    };
  }
  if (allowed.has('SWAP_WITH_PLAYER_THEN_PEEK')) {
    return {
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
      legal: new Set(others),
      intent: (s) => (isPlayerSeatId(s) && s !== mySeat ? { kind: 'draft', seat: s } : { kind: 'none' }),
      need: 2,
      promptZh: '依次选两位对手调换身份',
    };
  }
  return { ...NONE, promptZh: '本回合可以跳过' };
}

// ------------------------------------------------------------------ 夜晚记忆

const LATER = '，之后可能又被调换';
const SWAP_PHASES: readonly NightPhaseId[] = ['PHASE_ROBBER', 'PHASE_TROUBLEMAKER'];

/** 该记录涉及的玩家席位在之后的公开日程里是否还可能被调换。 */
export function mayHaveChanged(record: KnowledgeRecord, schedule: readonly NightPhaseId[]): boolean {
  const idx = schedule.indexOf(record.phaseId);
  return schedule.slice(idx + 1).some((p) => SWAP_PHASES.includes(p));
}

/** 附着在席位 / 封印旁、只有本人可见的观测印记。 */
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

export function stickersFrom(knowledge: readonly KnowledgeRecord[], ctx: MemoryContext): Partial<Record<SeatId, Sticker>> {
  const out: Partial<Record<SeatId, Sticker>> = {};
  const name = (s: SeatId) => seatLabel(s, ctx.seats);
  for (const k of knowledge) {
    const flag = mayHaveChanged(k, ctx.schedule);
    switch (k.kind) {
      case 'WOLF_ALLIES':
        for (const pid of ctx.wolfAllyPlayerIds) {
          const seat = ctx.seats.find((s) => s.playerId === pid);
          if (seat) out[seat.seatId] = { role: 'WEREWOLF', icon: 'eye', mayChange: flag, tip: `开局时是狼同伴${flag ? LATER : ''}` };
        }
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
      case 'SKIPPED':
        break;
    }
  }
  return out;
}

/** 底部记忆胶囊。 */
export type MemoryChip =
  | { readonly key: string; readonly kind: 'seen'; readonly seats: SeatId[]; readonly roles: RoleId[]; readonly mayChange: boolean; readonly tip: string }
  | { readonly key: string; readonly kind: 'allies'; readonly allies: string[]; readonly tip: string }
  | { readonly key: string; readonly kind: 'robbed'; readonly from: SeatId | null; readonly got: RoleId; readonly mayChange: boolean; readonly tip: string }
  | { readonly key: string; readonly kind: 'troubled'; readonly a: SeatId; readonly b: SeatId; readonly tip: string }
  | { readonly key: string; readonly kind: 'skipped'; readonly tip: string };

export function chipsFrom(knowledge: readonly KnowledgeRecord[], ctx: MemoryContext): MemoryChip[] {
  const name = (s: SeatId) => seatLabel(s, ctx.seats);
  const out: MemoryChip[] = [];
  for (const k of knowledge) {
    const flag = mayHaveChanged(k, ctx.schedule);
    switch (k.kind) {
      case 'WOLF_ALLIES': {
        // 服务端狼同伴记录只附带昵称文案（不含桌游原词），无结构化同伴 ID 时直接用它作提示
        const allies = ctx.wolfAllyPlayerIds;
        const tip =
          allies.length > 0
            ? `狼同伴：${allies.map((pid) => ctx.seats.find((s) => s.playerId === pid)?.name ?? '').join('、')}`
            : k.summaryZh;
        out.push({ key: k.id, kind: 'allies', allies: [...allies], tip });
        break;
      }
      case 'LONE_WOLF_PEEK':
      case 'SEER_PLAYER_PEEK':
      case 'SEER_CENTER_PEEK': {
        const change = flag && k.observedCards.some((c) => isPlayerSeatId(c.seatId));
        out.push({
          key: k.id,
          kind: 'seen',
          seats: k.observedCards.map((c) => c.seatId),
          roles: k.observedCards.map((c) => c.roleId),
          mayChange: change,
          tip: k.observedCards.map((c) => `${name(c.seatId)}是${roleName(c.roleId)}`).join('，') + (change ? LATER : ''),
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
  readonly byRole: 'ROBBER' | 'TROUBLEMAKER';
  readonly order: number;
}

export interface RevealView {
  readonly initialRole: Record<SeatId, RoleId>;
  readonly currentRole: Record<SeatId, RoleId>;
  readonly swaps: readonly RevealSwap[];
  /** 投票人席位 → 被投席位（弃票为 null）。 */
  readonly votes: Partial<Record<PlayerSeatId, SeatId | null>>;
  readonly deadSeats: readonly SeatId[];
  readonly winnerPlayerIds: ReadonlySet<string>;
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

  const villageWins = res.winningTeams.includes('STRAT_VILLAGE');
  const wolfWins = res.winningTeams.includes('STRAT_WEREWOLF');
  const titleZh = res.winningTeams.length === 0 ? '无人获胜' : `${res.winningTeams.map((t) => TEAM_LABELS[t]).join('、')}获胜`;
  const emblem: RoleId | null = villageWins && !wolfWins ? 'VILLAGER' : wolfWins && !villageWins ? 'WEREWOLF' : null;

  const wolvesInPlay = PLAYER_SEAT_IDS.some((s) => currentRole[s] === 'WEREWOLF');
  const deadNames = res.deadSeatIds.map((s) => seatLabel(s, seats)).join('、');
  let reasonZh: string;
  if (res.deadSeatIds.length === 0) reasonZh = wolvesInPlay ? '无人出局，狼人藏住了' : '狼人都在中央封印，无人出局';
  else if (!wolvesInPlay) reasonZh = `狼人都在中央封印，却投出了${deadNames}`;
  else reasonZh = `${deadNames}出局，最终身份是${res.deadSeatIds.map((s) => roleName(currentRole[s])).join('、')}`;

  return {
    initialRole,
    currentRole,
    swaps,
    votes,
    deadSeats: res.deadSeatIds,
    winnerPlayerIds: new Set(res.winnerPlayerIds),
    titleZh,
    reasonZh,
    emblem,
  };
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
      return { flash: null, flight: k.swappedSeats ? { a: k.swappedSeats[0], b: k.swappedSeats[1] } : null, afterFlight: null };
    default:
      return { flash: null, flight: null, afterFlight: null };
  }
}

export function countMembersReady(room: PublicRoomMeta): number {
  return room.members.filter((m) => m.isReady).length;
}
