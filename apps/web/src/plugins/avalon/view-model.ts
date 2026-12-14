/**
 * 阿瓦隆：服务端权威 AvalonSnapshot → 舞台视图模型（纯函数，单测覆盖）。
 *
 * 角色、阵营、阶段与胜因文案一律取自 @online/shared 的字典；这里只做展示派生：
 * 圆桌席位排布、任务轨、当前该我做什么（组队 / 表决 / 执行 / 查验 / 刺杀）、私密视野标记、投票矩阵与终局揭晓。
 *
 * 注意：阿瓦隆快照不携带 myPlayerId（其余插件快照都带），本人身份一律由调用方传入会话里的 playerId（参数 me）。
 */
import {
  AVALON_GAME_ID,
  AVALON_MAX_CONSECUTIVE_REJECTIONS,
  AVALON_MAX_PLAYERS,
  AVALON_MIN_PLAYERS,
  AVALON_PHASE_LABELS_ZH,
  AVALON_ROLE_DICTIONARY,
  AVALON_ROLE_IDS,
  AVALON_TOTAL_QUESTS,
  AVALON_WIN_REASON_LABELS_ZH,
  avalonTwoFailsRequired,
  validateAvalonConfig,
  type AvalonAlignment,
  type AvalonPhase,
  type AvalonPlayerPublicView,
  type AvalonQuestRecord,
  type AvalonRoleDefinition,
  type AvalonRoleId,
  type AvalonRoomConfig,
  type AvalonSnapshot,
  type AvalonVoteRecord,
  type AvalonWinReason,
  type PublicMemberView,
  type PublicRoomMeta,
} from '@online/shared';
import { ringSlots, type RingSlot } from '../../lib/geometry';

// ------------------------------------------------------------------ 快照守卫

/** 平台壳层据此选择舞台；放在视图模型里，壳层无需静态导入（懒加载的）舞台组件。 */
export function isAvalonSnapshot(game: { phase: string }, room: PublicRoomMeta): game is AvalonSnapshot {
  const g = game as Partial<AvalonSnapshot>;
  return (
    room.gameId === AVALON_GAME_ID &&
    Array.isArray(g.players) &&
    Array.isArray(g.questTeamSizes) &&
    typeof g.currentQuestNumber === 'number' &&
    typeof g.config === 'object' &&
    g.config !== null
  );
}

// ------------------------------------------------------------------ 字典

export const AVALON_PHASE_ZH: Record<AvalonPhase, string> = AVALON_PHASE_LABELS_ZH;
export const AVALON_WIN_REASON_ZH: Record<AvalonWinReason, string> = AVALON_WIN_REASON_LABELS_ZH;

export const CAMP_ZH: Record<AvalonAlignment, string> = { good: '蓝方', evil: '红方' };
/** 阵营色：蓝方月蓝、红方朱红（与狼人杀纹章同一套色值）。 */
export const CAMP_COLOR: Record<AvalonAlignment, string> = { good: '#5b7fc0', evil: '#c4553a' };

/** 8 个角色的展示顺序：先蓝方后红方。 */
export const AVALON_ROLE_ORDER: readonly AvalonRoleId[] = AVALON_ROLE_IDS;

export function roleDef(role: AvalonRoleId): AvalonRoleDefinition {
  return AVALON_ROLE_DICTIONARY[role];
}

export function roleName(role: AvalonRoleId): string {
  return AVALON_ROLE_DICTIONARY[role].nameZh;
}

export function roleCamp(role: AvalonRoleId): AvalonAlignment {
  return AVALON_ROLE_DICTIONARY[role].alignment;
}

/** 纹章名签上的简称：四字以内照用全名，「亚瑟忠臣」「莫德雷德爪牙」收成两个字。 */
const ROLE_SHORT_ZH: Partial<Record<AvalonRoleId, string>> = { LOYAL_SERVANT: '忠臣', MINION: '爪牙' };

export function roleShortName(role: AvalonRoleId): string {
  return ROLE_SHORT_ZH[role] ?? AVALON_ROLE_DICTIONARY[role].nameZh;
}

/** 本局身份池按角色计数（大厅「本局身份」与教程共用）。 */
export function roleCounts(roles: readonly AvalonRoleId[]): { role: AvalonRoleId; count: number }[] {
  return AVALON_ROLE_ORDER.map((role) => ({ role, count: roles.filter((r) => r === role).length })).filter((x) => x.count > 0);
}

// ------------------------------------------------------------------ 大厅配置开关

export type AvalonToggleKey = keyof AvalonRoomConfig;

export interface AvalonToggleView {
  readonly key: AvalonToggleKey;
  readonly label: string;
  readonly detail: string;
  readonly on: boolean;
  /** 切换后配置不合法时给出原因（例如 5 人局不能同时启用莫德雷德与奥伯伦）。 */
  readonly blockedReason: string | null;
}

const TOGGLE_TEXT: Record<AvalonToggleKey, { label: string; detail: string }> = {
  usePercivalMorgana: { label: '派西维尔与莫甘娜', detail: '派西维尔看到两位人影，莫甘娜冒充梅林' },
  useMordred: { label: '莫德雷德', detail: '红方首领，梅林看不到他' },
  useOberon: { label: '奥伯伦', detail: '孤身红方，与同伴互不相识' },
  enableLadyOfLake: { label: '湖中仙女', detail: '第 2–4 轮任务后查验一人阵营（7 人及以上）' },
};

export function configToggles(config: AvalonRoomConfig, playerCount: number): AvalonToggleView[] {
  const keys: AvalonToggleKey[] = ['usePercivalMorgana', 'useMordred', 'useOberon', 'enableLadyOfLake'];
  const inRange = playerCount >= AVALON_MIN_PLAYERS && playerCount <= AVALON_MAX_PLAYERS;
  return keys.map((key) => {
    const next = { ...config, [key]: !config[key] };
    const check = inRange ? validateAvalonConfig(playerCount, next) : { valid: true, messageZh: null };
    return { key, ...TOGGLE_TEXT[key], on: config[key], blockedReason: check.valid ? null : (check.messageZh ?? '当前人数无法这样配置') };
  });
}

// ------------------------------------------------------------------ 圆桌席位

export interface AvalonSeat {
  readonly playerId: string;
  readonly nickname: string;
  /** 1 起的座位号。 */
  readonly seatNo: number;
  readonly colorIndex: number;
  readonly isMe: boolean;
  readonly isLeader: boolean;
  readonly onTeam: boolean;
  readonly isLadyHolder: boolean;
  readonly slot: RingSlot;
  readonly member: PublicMemberView | null;
}

/** 按座位顺序排圆桌：本人固定在正下方，其余顺时针排开。大厅阶段座位即房间成员顺序。 */
export function layoutAvalonSeats(s: AvalonSnapshot, room: PublicRoomMeta, me: string): AvalonSeat[] {
  const players = [...s.players].sort((a, b) => a.seatIndex - b.seatIndex);
  const meIndex = players.findIndex((p) => p.playerId === me);
  const slots = ringSlots(players.length, Math.max(0, meIndex));
  const members = new Map(room.members.map((m) => [m.playerId, m]));
  return players.map((p, i) => ({
    playerId: p.playerId,
    nickname: p.nickname,
    seatNo: p.seatIndex + 1,
    colorIndex: p.colorIndex,
    isMe: p.playerId === me,
    isLeader: p.isLeader,
    onTeam: p.isOnProposedTeam,
    isLadyHolder: p.isLadyHolder,
    slot: slots[i]!,
    member: members.get(p.playerId) ?? null,
  }));
}

export function playerOf(s: Pick<AvalonSnapshot, 'players'>, playerId: string | null | undefined): AvalonPlayerPublicView | null {
  if (!playerId) return null;
  return s.players.find((p) => p.playerId === playerId) ?? null;
}

export function nicknameOf(s: Pick<AvalonSnapshot, 'players'>, playerId: string | null | undefined): string {
  return playerOf(s, playerId)?.nickname ?? '未知骑士';
}

// ------------------------------------------------------------------ 任务轨

export interface QuestSlotView {
  readonly questNumber: number;
  readonly teamSize: number;
  /** 本轮需要 2 张失败票才算失败（7 人及以上第 4 轮）。 */
  readonly twoFails: boolean;
  readonly result: 'success' | 'fail' | null;
  readonly current: boolean;
  readonly record: AvalonQuestRecord | null;
}

export function questTrack(s: AvalonSnapshot): QuestSlotView[] {
  const count = s.players.length;
  const inGame = s.phase !== 'LOBBY';
  return Array.from({ length: AVALON_TOTAL_QUESTS }, (_, i) => {
    const q = i + 1;
    const record = s.questHistory.find((r) => r.questNumber === q) ?? null;
    return {
      questNumber: q,
      teamSize: s.questTeamSizes[i] ?? 0,
      twoFails: avalonTwoFailsRequired(count, q),
      result: record?.outcome ?? null,
      current: inGame && s.phase !== 'GAME_OVER' && s.currentQuestNumber === q,
      record,
    };
  });
}

/** 当前任务的第几次组队（1 起）。 */
export function attemptNumber(s: Pick<AvalonSnapshot, 'rejectedCount'>): number {
  return s.rejectedCount + 1;
}

export const REJECTION_LIMIT = AVALON_MAX_CONSECUTIVE_REJECTIONS;

// ------------------------------------------------------------------ 当前动作

export type AvalonActionKind = 'none' | 'propose' | 'team_vote' | 'quest_vote' | 'lady' | 'assassinate';

export interface AvalonAction {
  readonly kind: AvalonActionKind;
  /** 底栏提示（等待他人时也给出进度）。 */
  readonly prompt: string;
  /** 可点选的席位（组队 / 查验 / 刺杀）。 */
  readonly targets: ReadonlySet<string>;
  /** 组队需要的人数。 */
  readonly need: number;
  /** 我已经投出的票（表决 / 任务），未投为 null。 */
  readonly myVote: boolean | null;
  /** 执行任务时能否投失败（只有红方能）。 */
  readonly canFail: boolean;
}

const EMPTY = new Set<string>();

function act(kind: AvalonActionKind, prompt: string, extra: Partial<Omit<AvalonAction, 'kind' | 'prompt'>> = {}): AvalonAction {
  return { kind, prompt, targets: extra.targets ?? EMPTY, need: extra.need ?? 0, myVote: extra.myVote ?? null, canFail: extra.canFail ?? false };
}

/** 刺客可刺杀的目标：除自己与已互认的红方同伴外的所有人。 */
export function assassinTargets(s: AvalonSnapshot, me: string): Set<string> {
  const evilMates = new Set(s.knownPlayers.filter((k) => k.relation === 'evil').map((k) => k.playerId));
  return new Set(s.players.map((p) => p.playerId).filter((id) => id !== me && !evilMates.has(id)));
}

/** 湖中仙女可查验的目标：除自己与曾经持有过湖中仙女的玩家外的所有人。 */
export function ladyTargets(s: AvalonSnapshot, me: string): Set<string> {
  const blocked = new Set(s.ladyIneligiblePlayerIds);
  return new Set(s.players.map((p) => p.playerId).filter((id) => id !== me && !blocked.has(id)));
}

/** 本人是否在本局圆桌上（中途加入的观战者不在）。 */
export function isInRound(s: AvalonSnapshot, me: string): boolean {
  return s.myRole !== null && s.players.some((p) => p.playerId === me);
}

export function avalonActionFor(s: AvalonSnapshot, me: string): AvalonAction {
  const inRound = isInRound(s, me);
  const leader = nicknameOf(s, s.leaderPlayerId);
  const total = s.players.length;
  switch (s.phase) {
    case 'LOBBY':
      return act('none', '');
    case 'TEAM_PROPOSE':
      if (inRound && s.leaderPlayerId === me) {
        return act('propose', `你是队长：点选 ${s.teamSizeRequired} 名圆桌成员出车（可以包括自己）`, {
          targets: new Set(s.players.map((p) => p.playerId)),
          need: s.teamSizeRequired,
        });
      }
      return act('none', `等待队长「${leader}」提名 ${s.teamSizeRequired} 人出车`);
    case 'TEAM_VOTE': {
      const done = s.teamVoteSubmittedIds.length;
      if (inRound && s.canIMakeDecision) return act('team_vote', `表决队长「${leader}」提名的车队：赞成还是反对？`);
      if (inRound && s.myTeamVote !== null) {
        return act('team_vote', `你已投${s.myTeamVote ? '赞成' : '反对'}，等待其他人表决（${done}/${total}）`, { myVote: s.myTeamVote });
      }
      return act('none', `圆桌正在表决（${done}/${total}）`);
    }
    case 'QUEST_VOTE': {
      const done = s.questVoteSubmittedIds.length;
      const size = s.proposedTeam.length;
      const onTeam = s.proposedTeam.includes(me);
      if (inRound && onTeam && s.canIMakeDecision) {
        const canFail = s.myAlignment === 'evil';
        return act('quest_vote', canFail ? '你在车上：秘密选择让任务成功或失败' : '你在车上：蓝方骑士只能让任务成功', { canFail });
      }
      if (inRound && onTeam && s.myQuestVote !== null) {
        return act('quest_vote', `任务结果已密封提交，等待其他出车成员（${done}/${size}）`, { myVote: s.myQuestVote, canFail: s.myAlignment === 'evil' });
      }
      return act('none', `出车成员正在秘密执行任务（${done}/${size}）`);
    }
    case 'LADY_CHECK':
      if (inRound && s.ladyHolderPlayerId === me) {
        return act('lady', '你持有湖中仙女：点选一名玩家秘密查验其阵营', { targets: ladyTargets(s, me) });
      }
      return act('none', `湖中仙女持有者「${nicknameOf(s, s.ladyHolderPlayerId)}」正在查验`);
    case 'ASSASSINATE':
      if (inRound && s.myRole === 'ASSASSIN') {
        return act('assassinate', '蓝方已完成三轮任务：找出梅林并刺杀，命中即红方反败为胜', { targets: assassinTargets(s, me) });
      }
      return act('none', s.myAlignment === 'evil' ? '刺客正在寻找梅林，红方可以一起商量' : '刺客正在寻找梅林，蓝方请保持镇定');
    case 'GAME_OVER':
      return act('none', s.gameOver?.summaryZh ?? '对局结束');
  }
}

/** 组队是否可以提交：人数恰好、无重复、都在圆桌上。 */
export function canSubmitTeam(s: AvalonSnapshot, picks: readonly string[]): boolean {
  if (picks.length !== s.teamSizeRequired) return false;
  const ids = new Set(s.players.map((p) => p.playerId));
  return new Set(picks).size === picks.length && picks.every((id) => ids.has(id));
}

// ------------------------------------------------------------------ 私密视野

export type VisionMarkKind = 'evil' | 'shadow' | 'lady_good' | 'lady_evil';

export interface VisionMark {
  readonly kind: VisionMarkKind;
  /** 说明卡片标题（服务端标注优先）。 */
  readonly label: string;
  /** 席位角标上常驻的两字短词。 */
  readonly short: string;
  /** 点开后的完整解释：这个标记怎么来的、意味着什么。 */
  readonly detail: string;
}

/** 「3号丙」：座位号取自服务端 seatIndex。 */
const seatTag = (seatIndex: number, nickname: string) => `${seatIndex + 1}号${nickname}`;

/**
 * 本人可见的私密标记：梅林 / 红方互认看到红方（evil），派西维尔看到两位模糊人影（shadow），
 * 湖中仙女查验结果（lady_*，后查验的覆盖先前视野，因为它更确定）。
 */
export function visionMarks(s: AvalonSnapshot): Map<string, VisionMark> {
  const marks = new Map<string, VisionMark>();
  for (const k of s.knownPlayers) marks.set(k.playerId, knownMark(k, s.myRole === 'MERLIN'));
  for (const f of ladyFindingViews(s)) {
    marks.set(f.targetPlayerId, {
      kind: f.alignment === 'evil' ? 'lady_evil' : 'lady_good',
      label: f.title,
      short: f.alignment === 'evil' ? '验红' : '验蓝',
      detail: f.detail,
    });
  }
  return marks;
}

function knownMark(k: AvalonSnapshot['knownPlayers'][number], merlin: boolean): VisionMark {
  return k.relation === 'evil'
    ? {
        kind: 'evil',
        label: k.labelZh || '红方',
        short: '红方',
        detail: merlin
          ? '梅林视野：他是红方（莫德雷德不会出现在你的视野里）。引导蓝方避开他，但别暴露自己——刺客最后会找梅林。'
          : '红方同伴：开局互相认识（奥伯伦除外）。执行任务时可以投失败，注意别同时暴露。',
      }
    : {
        kind: 'shadow',
        label: k.labelZh || '梅林或莫甘娜',
        short: '人影',
        detail: '派西维尔视野：他是梅林或莫甘娜之一，你分不清是哪位。观察谁在暗中引导蓝方，保护真梅林不被刺杀。',
      };
}

/** 焦点条上的视野徽标：开局看到的每一位（「红方·2号」「人影·1号」），按座位顺序。 */
export interface VisionBadgeView extends VisionMark {
  readonly key: string;
  readonly badge: string;
}

export function visionBadgeViews(s: AvalonSnapshot): VisionBadgeView[] {
  const merlin = s.myRole === 'MERLIN';
  return [...s.knownPlayers]
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((k) => {
      const mark = knownMark(k, merlin);
      return { ...mark, key: k.playerId, badge: `${mark.short}·${k.seatIndex + 1}号`, detail: `${seatTag(k.seatIndex, k.nickname)}——${mark.detail}` };
    });
}

/** 本人的湖中仙女查验结果（焦点条徽标与席位角标共用同一份文字）。 */
export interface LadyFindingView {
  readonly key: string;
  readonly targetPlayerId: string;
  readonly alignment: AvalonAlignment;
  /** 徽标短词：「查验·3号蓝方」。 */
  readonly label: string;
  readonly title: string;
  readonly detail: string;
}

export function ladyFindingViews(s: AvalonSnapshot): LadyFindingView[] {
  return s.myLadyFindings.map((f) => {
    const camp = f.alignmentLabelZh || CAMP_ZH[f.alignment];
    const seat = playerOf(s, f.targetPlayerId);
    const who = seat ? seatTag(seat.seatIndex, f.targetNickname) : f.targetNickname;
    return {
      key: `${f.questNumber}-${f.targetPlayerId}`,
      targetPlayerId: f.targetPlayerId,
      alignment: f.alignment,
      label: `查验·${seat ? `${seat.seatIndex + 1}号` : ''}${camp}`,
      title: `湖中查验：${camp}`,
      detail: `第 ${f.questNumber} 轮任务后，你用湖中仙女查验了${who}：${camp}。结果只有你知道，可以选择公开或隐瞒。`,
    };
  });
}

/** 焦点条一句话总结我的私密视野（带座位号，方便在圆桌上对照）。 */
export function visionSummary(s: AvalonSnapshot): string {
  if (!s.myRole) return '';
  const evil = s.knownPlayers.filter((k) => k.relation === 'evil').map((k) => seatTag(k.seatIndex, k.nickname));
  const shadow = s.knownPlayers.filter((k) => k.relation === 'merlin_or_morgana').map((k) => seatTag(k.seatIndex, k.nickname));
  if (s.myRole === 'MERLIN') return evil.length ? `你看到的红方：${evil.join('、')}（莫德雷德不在其中）` : '你没有看到任何红方';
  if (s.myRole === 'PERCIVAL') {
    if (shadow.length >= 2) return `疑似梅林双影：${shadow.join('、')}——一位是梅林，一位是莫甘娜`;
    return shadow.length === 1 ? `本局没有莫甘娜：${shadow[0]}就是梅林` : '本局没有莫甘娜，你看到的人影就是梅林';
  }
  if (s.myRole === 'OBERON') return '你孤身一人：看不到红方同伴，他们也不认识你';
  if (s.myAlignment === 'evil') return evil.length ? `红方同伴：${evil.join('、')}` : '本局没有可互认的红方同伴';
  return roleDef(s.myRole).visionHintZh;
}

// ------------------------------------------------------------------ 投票记录（矩阵）

export interface VoteColumn {
  readonly key: string;
  readonly questNumber: number;
  readonly attemptNumber: number;
  readonly label: string;
  readonly leaderPlayerId: string;
  readonly approved: boolean;
  readonly approveCount: number;
  readonly rejectCount: number;
  readonly team: ReadonlySet<string>;
  readonly votes: Readonly<Record<string, boolean>>;
}

export interface VoteMatrix {
  readonly rows: readonly { readonly playerId: string; readonly nickname: string; readonly seatNo: number; readonly colorIndex: number }[];
  readonly columns: readonly VoteColumn[];
}

export function voteMatrix(s: AvalonSnapshot): VoteMatrix {
  const rows = [...s.players].sort((a, b) => a.seatIndex - b.seatIndex).map((p) => ({ playerId: p.playerId, nickname: p.nickname, seatNo: p.seatIndex + 1, colorIndex: p.colorIndex }));
  const columns = s.voteHistory.map((v: AvalonVoteRecord) => ({
    key: `${v.questNumber}-${v.attemptNumber}`,
    questNumber: v.questNumber,
    attemptNumber: v.attemptNumber,
    label: `${v.questNumber}·${v.attemptNumber}`,
    leaderPlayerId: v.leaderPlayerId,
    approved: v.approved,
    approveCount: v.approveCount,
    rejectCount: v.rejectCount,
    team: new Set(v.teamPlayerIds),
    votes: v.votes,
  }));
  return { rows, columns };
}

/**
 * 席位上显示的「上一次表决」：刚被否决回到组队时、或刚通过进入执行任务时，
 * 展示本轮最近一次表决的赞成 / 反对，便于语音复盘。
 */
export function recentVote(s: AvalonSnapshot): AvalonVoteRecord | null {
  if (s.phase !== 'TEAM_PROPOSE' && s.phase !== 'QUEST_VOTE') return null;
  const last = s.voteHistory[s.voteHistory.length - 1];
  return last && last.questNumber === s.currentQuestNumber ? last : null;
}

// ------------------------------------------------------------------ 终局

export interface RevealRow {
  readonly playerId: string;
  readonly nickname: string;
  readonly seatNo: number;
  readonly colorIndex: number;
  readonly role: AvalonRoleId | null;
  readonly camp: AvalonAlignment | null;
  readonly isMe: boolean;
  readonly isAssassin: boolean;
  readonly wasAssassinTarget: boolean;
  readonly won: boolean;
}

export function revealRows(s: AvalonSnapshot, me: string): RevealRow[] {
  const over = s.gameOver;
  return [...s.players]
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((p) => {
      const role = over?.revealedRoles[p.playerId] ?? null;
      const camp = role ? roleCamp(role) : null;
      return {
        playerId: p.playerId,
        nickname: p.nickname,
        seatNo: p.seatIndex + 1,
        colorIndex: p.colorIndex,
        role,
        camp,
        isMe: p.playerId === me,
        isAssassin: over?.assassinPlayerId === p.playerId,
        wasAssassinTarget: over?.assassinTargetPlayerId === p.playerId,
        won: over !== null && camp === over.winner,
      };
    });
}

/** 本人是否赢了本局（观战者为 null）。 */
export function didIWin(s: AvalonSnapshot): boolean | null {
  if (!s.gameOver || !s.myAlignment) return null;
  return s.gameOver.winner === s.myAlignment;
}
