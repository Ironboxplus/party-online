/**
 * 经典多夜狼人杀（6–12 人）：服务端权威 ClassicWerewolfSnapshot → 舞台视图模型（纯函数，单测覆盖）。
 *
 * 角色、阶段名、预设与校验一律取自 @online/shared；这里只补界面需要的派生：
 * 圆台席位、阶段标题、本人当前可做的动作与可选目标、狼队意向、查验印记、结算复盘。
 * 服务端文案（天亮公布、投票小结、时间线）统一经 presentServerText 换成界面用词后再显示。
 */
import {
  CLASSIC_PHASE_LABELS,
  CLASSIC_ROLE_DICTIONARY,
  type ClassicDeathCause,
  type ClassicPhase,
  type ClassicRoleId,
  type ClassicTimelineEvent,
  type ClassicWerewolfSnapshot,
  type ClassicWolfChatMessage,
  type ClassicWinner,
  type PublicMemberView,
  type PublicRoomMeta,
} from '@online/shared';
import { ringSlots, type RingSlot } from '../../lib/geometry';
import { initialOf, tintOf } from '../../lib/player-colors';
import { presentServerText } from '../../net/server-text';

// ------------------------------------------------------------------ 快照守卫

/** 平台壳层据此选择舞台；放在视图模型里，壳层无需静态导入（懒加载的）舞台组件。 */
export function isClassicWerewolfSnapshot(game: { phase: string }, room: PublicRoomMeta): game is ClassicWerewolfSnapshot {
  return room.gameId === 'classic-werewolf' && 'wolfKillVotes' in game && 'players' in game;
}

// ------------------------------------------------------------------ 名称

/** 阶段名：沿用共享表，平票加赛改为全中文「平票对决」。 */
export const CLASSIC_PHASE_NAME: Record<ClassicPhase, string> = { ...CLASSIC_PHASE_LABELS, PK_VOTE: '平票对决' };

export const DEATH_CAUSE_ZH: Record<ClassicDeathCause, string> = {
  WOLF_KILL: '夜里遇袭',
  MILK_PIERCE: '同守同救失效',
  WITCH_POISON: '被女巫毒杀',
  DAY_VOTE: '被放逐',
  HUNTER_SHOT: '被猎人带走',
};

export const WINNER_ZH: Record<ClassicWinner, string> = { GOOD: '好人阵营获胜', WEREWOLF: '狼人阵营获胜' };

export const classicRoleName = (r: ClassicRoleId) => CLASSIC_ROLE_DICTIONARY[r].nameZh;

export type ClassicCamp = 'GOOD' | 'WEREWOLF';

export const campOfRole = (r: ClassicRoleId): ClassicCamp => (CLASSIC_ROLE_DICTIONARY[r].category === 'WEREWOLF' ? 'WEREWOLF' : 'GOOD');

/** 身份类别的界面叫法：神职 / 平民 / 狼人。 */
export const categoryZh = (r: ClassicRoleId) =>
  ({ GOD: '神职', VILLAGER: '平民', WEREWOLF: '狼人' })[CLASSIC_ROLE_DICTIONARY[r].category];

export interface PhaseHeadline {
  readonly title: string;
  readonly subtitle: string | null;
  readonly night: boolean;
}

export function phaseHeadline(s: ClassicWerewolfSnapshot): PhaseHeadline {
  const d = s.dayNumber;
  const nameOf = (pid: string | null) => s.players.find((p) => p.playerId === pid)?.nickname ?? '';
  switch (s.phase) {
    case 'LOBBY':
      return { title: CLASSIC_PHASE_NAME.LOBBY, subtitle: `${s.players.length} 人 · 需 6–12 人`, night: false };
    case 'NIGHT':
      return {
        title: `第 ${d} 夜`,
        subtitle: s.nightStep === 'WITCH' ? '女巫行动中' : '狼人、守卫、预言家行动中',
        night: true,
      };
    case 'SHERIFF_ELECTION':
      return { title: CLASSIC_PHASE_NAME.SHERIFF_ELECTION, subtitle: s.sheriffStep === 'VOTE' ? '投票选出警长' : '报名上警', night: false };
    case 'DAWN_ANNOUNCE':
      return { title: `第 ${d} 天`, subtitle: CLASSIC_PHASE_NAME.DAWN_ANNOUNCE, night: false };
    case 'HUNTER_SHOOT':
      return { title: CLASSIC_PHASE_NAME.HUNTER_SHOOT, subtitle: `猎人「${nameOf(s.activeHunterPlayerId)}」正在决定`, night: false };
    case 'SHERIFF_TRANSFER':
      return { title: CLASSIC_PHASE_NAME.SHERIFF_TRANSFER, subtitle: `警长「${nameOf(s.activeSheriffTransferPlayerId)}」正在决定`, night: false };
    case 'DAY_DISCUSS':
    case 'DAY_VOTE':
    case 'PK_VOTE':
    case 'VOTE_RESULT':
      return { title: `第 ${d} 天`, subtitle: CLASSIC_PHASE_NAME[s.phase], night: false };
    case 'LAST_WORDS':
      return { title: CLASSIC_PHASE_NAME.LAST_WORDS, subtitle: `「${nameOf(s.lastWordsPlayerId)}」正在发表遗言`, night: false };
    case 'GAME_OVER':
      return { title: CLASSIC_PHASE_NAME.GAME_OVER, subtitle: s.gameOver ? WINNER_ZH[s.gameOver.winner] : null, night: false };
  }
}

// ------------------------------------------------------------------ 席位

export interface ClassicSeat {
  readonly playerId: string;
  readonly nickname: string;
  /** 1 起的座位号。 */
  readonly seatNo: number;
  readonly initial: string;
  readonly color: string;
  readonly soft: string;
  readonly alive: boolean;
  readonly isSheriff: boolean;
  readonly isMe: boolean;
  readonly deathDay: number | null;
  /** 圆台方位：本人恒在正下方，其余按座位顺序顺时针排开。 */
  readonly slot: RingSlot;
  readonly member: PublicMemberView | null;
}

export function layoutClassicSeats(s: ClassicWerewolfSnapshot, room: PublicRoomMeta): ClassicSeat[] {
  const players = [...s.players].sort((a, b) => a.seatIndex - b.seatIndex);
  const meIndex = players.findIndex((p) => p.playerId === s.myPlayerId);
  const slots = ringSlots(players.length, Math.max(0, meIndex));
  return players.map((p, i) => {
    const tint = tintOf(p.colorIndex);
    return {
      playerId: p.playerId,
      nickname: p.nickname,
      seatNo: p.seatIndex + 1,
      initial: initialOf(p.nickname),
      color: tint.color,
      soft: tint.soft,
      alive: p.alive,
      isSheriff: p.isSheriff,
      isMe: p.playerId === s.myPlayerId,
      deathDay: p.deathDay,
      slot: slots[i]!,
      member: room.members.find((m) => m.playerId === p.playerId) ?? null,
    };
  });
}

export const seatName = (seats: readonly ClassicSeat[], pid: string | null | undefined) =>
  (pid ? seats.find((x) => x.playerId === pid) : undefined)?.nickname ?? '';

/** 出局亡灵（对局进行中且本人不在存活名单里）：禁用一切存活玩家交互。 */
export function isGhost(s: Pick<ClassicWerewolfSnapshot, 'myAlive' | 'phase'>): boolean {
  return !s.myAlive && s.phase !== 'GAME_OVER';
}

/** 白天「准备投票」进入公投所需人数（与服务端一致：存活人数过半，至少 2 人）。 */
export function readyThreshold(aliveCount: number): number {
  return Math.max(2, Math.floor(aliveCount / 2) + 1);
}

// ------------------------------------------------------------------ 本人当前动作

export type ClassicActionKind =
  | 'none'
  | 'wolf_kill'
  | 'guard_protect'
  | 'seer_check'
  | 'witch'
  | 'sheriff_signup'
  | 'sheriff_vote'
  | 'hunter_shoot'
  | 'transfer_sheriff'
  | 'ready_to_vote'
  | 'day_vote'
  | 'finish_last_words';

export interface ClassicAction {
  readonly kind: ClassicActionKind;
  /** 可点选的玩家 ID。 */
  readonly targets: ReadonlySet<string>;
  readonly promptZh: string;
  /** 选好目标后的确认按钮文案。 */
  readonly confirmZh: string | null;
  /** 不选目标直接提交（空刀 / 空守 / 弃票 / 压枪 / 撕毁警徽）的按钮文案。 */
  readonly skipZh: string | null;
  /** 本阶段已完成（等待其他人）。 */
  readonly done: boolean;
}

const EMPTY: ReadonlySet<string> = new Set();
const wait = (promptZh: string, done = false): ClassicAction => ({ kind: 'none', targets: EMPTY, promptZh, confirmZh: null, skipZh: null, done });

export function classicActionFor(s: ClassicWerewolfSnapshot): ClassicAction {
  const me = s.myPlayerId;
  const alive = s.players.filter((p) => p.alive).map((p) => p.playerId);
  const aliveOthers = alive.filter((pid) => pid !== me);
  const nameOf = (pid: string | null) => s.players.find((p) => p.playerId === pid)?.nickname ?? '';

  // 出局后仍需行动的两种情形：刚出局的猎人开枪、刚出局的警长移交警徽
  if (s.phase === 'HUNTER_SHOOT') {
    if (s.activeHunterPlayerId === me) {
      return { kind: 'hunter_shoot', targets: new Set(aliveOthers), promptZh: '你出局了：选择开枪带走一名存活玩家，或压枪不开', confirmZh: '开枪', skipZh: '压枪不开', done: false };
    }
    return wait(`等待猎人「${nameOf(s.activeHunterPlayerId)}」决定是否开枪`);
  }
  if (s.phase === 'SHERIFF_TRANSFER') {
    if (s.activeSheriffTransferPlayerId === me) {
      return { kind: 'transfer_sheriff', targets: new Set(aliveOthers), promptZh: '你出局了：把警徽移交给一名存活玩家，或撕毁警徽', confirmZh: '移交警徽', skipZh: '撕毁警徽', done: false };
    }
    return wait(`等待警长「${nameOf(s.activeSheriffTransferPlayerId)}」移交警徽`);
  }
  if (s.phase === 'LAST_WORDS') {
    if (s.lastWordsPlayerId === me) {
      return {
        kind: 'finish_last_words',
        targets: EMPTY,
        promptZh: '你被公投放逐：现在可开麦或在公屏发表遗言，讲完点「结束遗言」',
        confirmZh: '结束遗言',
        skipZh: null,
        done: false,
      };
    }
    return wait(`正在倾听「${nameOf(s.lastWordsPlayerId)}」发表遗言`);
  }

  if (s.phase === 'LOBBY') return wait('等待开局');
  if (s.phase === 'GAME_OVER') return wait('对局结束');
  if (isGhost(s)) return wait(s.myRole ? '你已出局，正在以亡灵身份观战' : '你未参与本局，正在观战');

  switch (s.phase) {
    case 'NIGHT': {
      if (s.nightStep === 'WOLF_GUARD_SEER') {
        if (s.myRole === 'WEREWOLF') {
          const mine = s.wolfKillVotes[me];
          const chose = mine !== undefined;
          return {
            kind: 'wolf_kill',
            targets: new Set(alive),
            promptZh: chose ? (mine ? `你选择袭击「${nameOf(mine)}」，可以改选` : '你选择了空刀，可以改选') : '与狼同伴商量，选择今晚袭击的目标',
            confirmZh: '确认袭击',
            skipZh: '空刀',
            done: false,
          };
        }
        if (s.myRole === 'GUARD') {
          if (s.guardActedTonight) return wait('今晚已守护，闭眼等待', true);
          const targets = alive.filter((pid) => pid !== s.guardLastProtectedId);
          const last = s.guardLastProtectedId ? `（昨晚守了「${nameOf(s.guardLastProtectedId)}」，今晚不能再守）` : '';
          return { kind: 'guard_protect', targets: new Set(targets), promptZh: `选择今晚守护的玩家${last}`, confirmZh: '守护', skipZh: '空守', done: false };
        }
        if (s.myRole === 'SEER') {
          if (s.seerActedTonight) return wait('今晚已查验，闭眼等待', true);
          return { kind: 'seer_check', targets: new Set(aliveOthers), promptZh: '选择一名玩家查验阵营', confirmZh: '查验', skipZh: null, done: false };
        }
        return wait('闭眼等待：狼人、守卫、预言家行动中');
      }
      if (s.nightStep === 'WITCH') {
        if (s.myRole === 'WITCH' && s.witchInfo) {
          if (s.witchInfo.actedTonight) return wait('今晚已行动，闭眼等待', true);
          return {
            kind: 'witch',
            targets: s.witchInfo.hasPoison ? new Set(alive) : EMPTY,
            promptZh: s.witchInfo.hasPoison ? '可以救人，或点一名玩家准备毒杀；同一晚只能用一瓶' : '可以选择是否使用解药',
            confirmZh: '毒杀',
            skipZh: '不用药',
            done: false,
          };
        }
        return wait('闭眼等待：女巫行动中');
      }
      return wait('天黑请闭眼');
    }
    case 'SHERIFF_ELECTION': {
      if (s.sheriffStep === 'SIGNUP') {
        const running = s.sheriffCandidateIds.includes(me);
        return { kind: 'sheriff_signup', targets: EMPTY, promptZh: running ? '你已报名上警，可以退水' : '是否上警竞选警长？', confirmZh: null, skipZh: null, done: false };
      }
      if (s.sheriffCandidateIds.includes(me)) return wait('你是警长候选人，等待其他玩家投票');
      if (s.sheriffVotedPlayerIds.includes(me)) return wait('已投票，等待结果', true);
      return { kind: 'sheriff_vote', targets: new Set(s.sheriffCandidateIds), promptZh: '点一名候选人投票选警长', confirmZh: '投给 TA', skipZh: '弃票', done: false };
    }
    case 'DAWN_ANNOUNCE':
      return wait('天亮了，请查看昨夜结果');
    case 'VOTE_RESULT':
      return wait(s.lastVoteSummaryZh ? presentServerText(s.lastVoteSummaryZh) : '公投结果已揭晓，即将进入下一阶段');
    case 'DAY_DISCUSS':
      return { kind: 'ready_to_vote', targets: EMPTY, promptZh: '轮流发言；觉得聊够了就点「准备投票」', confirmZh: null, skipZh: null, done: false };
    case 'DAY_VOTE':
    case 'PK_VOTE': {
      const pk = s.phase === 'PK_VOTE';
      if (pk && s.pkCandidateIds.includes(me)) return wait('你在平票对决中，本轮不能投票');
      if (s.votedPlayerIds.includes(me)) return wait('已投票，等待其他玩家', true);
      const targets = pk ? s.pkCandidateIds.filter((pid) => alive.includes(pid)) : aliveOthers;
      const weight = s.sheriffPlayerId === me ? '（你是警长，计 1.5 票）' : '';
      return {
        kind: 'day_vote',
        targets: new Set(targets),
        promptZh: `${pk ? '在平票的玩家中' : ''}选择要放逐的玩家${weight}`,
        confirmZh: '投票放逐',
        skipZh: '弃票',
        done: false,
      };
    }
  }
  return wait('');
}

// ------------------------------------------------------------------ 狼队私聊

/**
 * 狼队私聊增量（plugin_event kind = wolf_chat，payload = { roundId, message }）的结构校验。
 * 服务端只把增量推给狼人，不为每条消息重发快照；客户端与快照里的历史按 id 合并（lib/merge-by-id）。
 */
export function parseWolfChatEvent(e: {
  readonly gameId: string;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
}): { roundId: string; message: ClassicWolfChatMessage } | null {
  if (e.gameId !== 'classic-werewolf' || e.kind !== 'wolf_chat') return null;
  const { roundId, message } = e.payload;
  if (typeof roundId !== 'string' || !message || typeof message !== 'object') return null;
  const m = message as Record<string, unknown>;
  if (
    typeof m.id !== 'string' ||
    typeof m.playerId !== 'string' ||
    typeof m.nickname !== 'string' ||
    typeof m.content !== 'string' ||
    typeof m.sentAt !== 'number'
  ) {
    return null;
  }
  return { roundId, message: { id: m.id, playerId: m.playerId, nickname: m.nickname, content: m.content, sentAt: m.sentAt } };
}

// ------------------------------------------------------------------ 私密信息

/** 狼队意向：被袭击目标 → 选择它的狼人；空刀的狼人放在 null 下。只有狼人能看到。 */
export function wolfIntents(s: Pick<ClassicWerewolfSnapshot, 'wolfKillVotes'>): Map<string | null, string[]> {
  const out = new Map<string | null, string[]>();
  for (const [wolf, target] of Object.entries(s.wolfKillVotes)) {
    const list = out.get(target) ?? [];
    list.push(wolf);
    out.set(target, list);
  }
  return out;
}

/** 预言家查验印记：玩家 → 最近一次查验到的阵营。 */
export function seerMarks(s: Pick<ClassicWerewolfSnapshot, 'seerChecks'>): Map<string, ClassicCamp> {
  const out = new Map<string, ClassicCamp>();
  for (const c of s.seerChecks) out.set(c.targetPlayerId, c.camp);
  return out;
}

export interface WitchPanel {
  readonly attackedId: string | null;
  readonly attackedName: string | null;
  readonly canSave: boolean;
  readonly canPoison: boolean;
  readonly hasAntidote: boolean;
  readonly hasPoison: boolean;
}

export function witchPanel(s: Pick<ClassicWerewolfSnapshot, 'witchInfo'>): WitchPanel | null {
  const w = s.witchInfo;
  if (!w) return null;
  return {
    attackedId: w.tonightWolfTargetId,
    attackedName: w.tonightWolfTargetNickname,
    canSave: w.hasAntidote && w.tonightWolfTargetId !== null && !w.actedTonight,
    canPoison: w.hasPoison && !w.actedTonight,
    hasAntidote: w.hasAntidote,
    hasPoison: w.hasPoison,
  };
}

// ------------------------------------------------------------------ 我的身份焦点条

/** 阵营全称：狼人阵营 / 好人阵营 · 神职 / 好人阵营 · 平民。 */
export const campLabelZh = (r: ClassicRoleId) =>
  ({ GOD: '好人阵营 · 神职', VILLAGER: '好人阵营 · 平民', WEREWOLF: '狼人阵营' })[CLASSIC_ROLE_DICTIONARY[r].category];

/** 焦点条徽标与席位角标共用的配色（与 InfoPopover 的配色名一致）。 */
export type ClassicFactTone = 'wolf' | 'good' | 'gold' | 'violet' | 'speak' | 'off';

/** 焦点条上的一条私密信息：常驻短词 + 点开的完整说明。 */
export interface ClassicFocusFact {
  readonly key: string;
  readonly kind: 'sheriff' | 'ally' | 'check' | 'antidote' | 'poison' | 'guard';
  readonly label: string;
  readonly title: string;
  readonly detail: string;
  readonly tone: ClassicFactTone;
}

export interface ClassicFocusView {
  readonly role: ClassicRoleId;
  readonly roleName: string;
  readonly camp: ClassicCamp;
  readonly campZh: string;
  readonly alive: boolean;
  /** 存活 / 已出局 · 亡灵观战。 */
  readonly statusZh: string;
  /** 本人关键私密状态的一句话（狼同伴、药瓶、昨夜守护、查验数等）。 */
  readonly summary: string;
  readonly facts: readonly ClassicFocusFact[];
}

const seatTagOf = (s: Pick<ClassicWerewolfSnapshot, 'players'>, pid: string) => {
  const p = s.players.find((x) => x.playerId === pid);
  return p ? { no: `${p.seatIndex + 1}号`, full: `${p.seatIndex + 1}号「${p.nickname}」`, alive: p.alive } : { no: '', full: '', alive: false };
};

/** 本人身份、阵营、存活状态与私密信息（狼同伴 / 查验 / 药瓶 / 昨夜守护 / 警长）；未参与本局为 null。 */
export function classicFocusView(s: ClassicWerewolfSnapshot): ClassicFocusView | null {
  const role = s.myRole;
  if (!role) return null;
  const facts: ClassicFocusFact[] = [];
  let summary: string;

  if (s.sheriffPlayerId === s.myPlayerId) {
    facts.push({
      key: 'sheriff',
      kind: 'sheriff',
      label: '警长·1.5票',
      title: '你是警长',
      detail: '放逐投票时你的一票计 1.5 票；出局时可以把警徽移交给一名存活玩家，或撕毁警徽。',
      tone: 'gold',
    });
  }

  switch (role) {
    case 'WEREWOLF': {
      const allies = s.wolfAllyIds.map((id) => ({ id, ...seatTagOf(s, id) }));
      summary = allies.length > 0 ? `狼同伴：${allies.map((a) => `${a.full}${a.alive ? '' : '（已出局）'}`).join('、')}` : '你是唯一的狼人';
      for (const a of allies) {
        facts.push({
          key: `ally-${a.id}`,
          kind: 'ally',
          label: `狼友·${a.no}`,
          title: '狼同伴',
          detail: `${a.full}是你的狼同伴${a.alive ? '' : '（已出局）'}：夜里在狼队私聊里一起商量袭击目标，白天注意互相掩护。只有狼人能看到。`,
          tone: 'wolf',
        });
      }
      break;
    }
    case 'SEER': {
      summary =
        s.seerChecks.length > 0
          ? `查验结果：${s.seerChecks.map((c) => `${seatTagOf(s, c.targetPlayerId).no || c.targetNickname}${c.camp === 'WEREWOLF' ? '狼人' : '好人'}`).join('、')}`
          : '每晚查验一名玩家的阵营';
      for (const c of s.seerChecks) {
        const t = seatTagOf(s, c.targetPlayerId);
        const campZh = c.camp === 'WEREWOLF' ? '狼人' : '好人';
        facts.push({
          key: `check-${c.nightNumber}-${c.targetPlayerId}`,
          kind: 'check',
          label: `${t.no}·${campZh}`,
          title: `第 ${c.nightNumber} 夜查验`,
          detail: `${t.full || c.targetNickname}的查验结果是「${campZh}」${c.camp === 'WEREWOLF' ? '：对方属于狼人阵营。' : '：对方不是狼人（神职或平民）。'}只有你能看到。`,
          tone: c.camp === 'WEREWOLF' ? 'wolf' : 'good',
        });
      }
      break;
    }
    case 'WITCH': {
      const w = s.witchInfo;
      const antidote = w?.hasAntidote ?? false;
      const poison = w?.hasPoison ?? false;
      summary = `解药${antidote ? '可用' : '已用'} · 毒药${poison ? '可用' : '已用'}`;
      facts.push(
        {
          key: 'antidote',
          kind: 'antidote',
          label: antidote ? '解药可用' : '解药已用',
          title: '解药',
          detail: antidote
            ? '整局只有一瓶。女巫行动时能看到当晚遇袭的玩家，可以用解药救下这名玩家；同一晚只能用一瓶药。'
            : '解药已经用掉：之后夜里看不到遇袭的玩家，也不能再救人。',
          tone: antidote ? 'speak' : 'off',
        },
        {
          key: 'poison',
          kind: 'poison',
          label: poison ? '毒药可用' : '毒药已用',
          title: '毒药',
          detail: poison
            ? '整局只有一瓶。女巫行动时可以点一名存活玩家毒杀；被毒杀的猎人不能开枪。'
            : '毒药已经用掉，之后不能再毒杀玩家。',
          tone: poison ? 'violet' : 'off',
        },
      );
      break;
    }
    case 'GUARD': {
      const last = s.guardLastProtectedId ? seatTagOf(s, s.guardLastProtectedId) : null;
      summary = last ? `昨夜守护：${last.full}（今晚不可连守）` : '每晚守护一名玩家，不能连续两晚守同一人';
      if (last) {
        facts.push({
          key: 'guard',
          kind: 'guard',
          label: `昨夜守护·${last.no}`,
          title: '昨夜守护',
          detail: `你昨夜守护了${last.full}。守卫不能连续两晚守同一名玩家，今晚请换一个人，或选择空守。`,
          tone: 'good',
        });
      }
      break;
    }
    case 'HUNTER':
      summary = '被袭击或被放逐出局时可以开枪带走一人；被毒杀则不能开枪';
      break;
    case 'VILLAGER':
      summary = '没有技能，白天靠发言与投票找出狼人';
      break;
  }

  return {
    role,
    roleName: classicRoleName(role),
    camp: campOfRole(role),
    campZh: campLabelZh(role),
    alive: s.myAlive,
    statusZh: s.myAlive ? '存活' : '已出局 · 亡灵观战',
    summary,
    facts,
  };
}

// ------------------------------------------------------------------ 公开记录与复盘

export interface TimelineRow {
  readonly id: string;
  readonly label: string;
  readonly text: string;
}

export function timelineRows(events: readonly ClassicTimelineEvent[]): TimelineRow[] {
  return events.map((e) => ({
    id: e.id,
    label: e.phase === 'NIGHT' ? `第 ${e.dayNumber} 夜` : `第 ${e.dayNumber} 天 · ${CLASSIC_PHASE_NAME[e.phase]}`,
    text: presentServerText(e.summaryZh),
  }));
}

export interface ReviewRow {
  readonly playerId: string;
  readonly seatNo: number;
  readonly nickname: string;
  readonly roleId: ClassicRoleId;
  readonly roleName: string;
  readonly camp: ClassicCamp;
  readonly alive: boolean;
  readonly fateZh: string;
  readonly won: boolean;
}

export function reviewRows(s: ClassicWerewolfSnapshot): ReviewRow[] {
  const over = s.gameOver;
  if (!over) return [];
  return [...over.finalRoles]
    .sort((a, b) => a.seatIndex - b.seatIndex)
    .map((r) => {
      const camp = campOfRole(r.roleId);
      const fateZh = r.alive
        ? '存活到最后'
        : `第 ${r.deathDay ?? '?'} 天 · ${r.deathCause ? DEATH_CAUSE_ZH[r.deathCause] : '出局'}`;
      return {
        playerId: r.playerId,
        seatNo: r.seatIndex + 1,
        nickname: r.nickname,
        roleId: r.roleId,
        roleName: classicRoleName(r.roleId),
        camp,
        alive: r.alive,
        fateZh,
        won: camp === over.winner,
      };
    });
}

/** 本人在结算里的输赢（未参与本局为 null）。 */
export function myOutcome(s: ClassicWerewolfSnapshot): boolean | null {
  if (!s.gameOver) return null;
  const mine = s.gameOver.finalRoles.find((r) => r.playerId === s.myPlayerId);
  return mine ? campOfRole(mine.roleId) === s.gameOver.winner : null;
}
