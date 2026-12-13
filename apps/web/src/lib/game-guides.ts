/**
 * 四款原生游戏的玩法教程数据（快速流程 / 身份图鉴 / 胜负与答疑 / 语音与聊天）。
 *
 * 规则文字按服务端实际实现核对后编写（apps/server 的 ResolutionEngine、ClassicWerewolfSession、
 * SpyfallSession、DrawGuessSession 与 PlatformRoomManager 的禁言联动），不照抄桌游说明书；
 * 角色名取自 @online/shared 的角色表，界面不另起名字。
 */
import { CLASSIC_ROLE_DICTIONARY, ROLE_DICTIONARY, type ClassicRoleId, type PlayableGameId, type RoleId } from '@online/shared';

/** 阵营色调：决定图鉴里身份徽记的外环颜色。 */
export type GuideCampTone = 'wolf' | 'village' | 'tanner' | 'god' | 'neutral' | 'spy';

export interface GuideStep {
  readonly title: string;
  readonly detail: string;
}

export interface GuideRole {
  /** 一夜 / 经典狼人杀为共享角色 ID，其余游戏为本地标识。 */
  readonly id: string;
  readonly name: string;
  readonly camp: string;
  readonly tone: GuideCampTone;
  readonly skill: string;
}

export interface GuideRule {
  readonly question: string;
  readonly answer: string;
}

/** 语音与聊天提示的类别：决定提示前的图标。 */
export type GuideTipKind = 'night' | 'dead' | 'mic' | 'chat' | 'route';

export interface GuideTip {
  readonly kind: GuideTipKind;
  readonly text: string;
}

export interface GameGuideDef {
  readonly gameId: PlayableGameId;
  readonly title: string;
  /** 人数与一句话定位。 */
  readonly players: string;
  /** 新手速览提示条上的一句话。 */
  readonly intro: string;
  readonly quickSteps: readonly GuideStep[];
  readonly roles: readonly GuideRole[];
  readonly keyRules: readonly GuideRule[];
  readonly voiceAndChatTips: readonly GuideTip[];
}

// ------------------------------------------------------------------ 一夜终极狼人杀

const ONE_NIGHT_SKILLS: Record<RoleId, string> = {
  WEREWOLF: '夜里睁眼与狼同伴互认；若场上只有你一名狼人（孤狼），可以查看一个中央席。',
  MINION: '夜里看到所有狼人是谁，狼人却不知道你。你出局不影响狼人获胜；场上无狼时，只要有其他人出局而你存活，你就独自获胜。',
  MASON: '两名守夜人夜里互认；如果只看到自己，说明另一名守夜人在中央席。',
  SEER: '查看一名其他玩家的身份，或者查看两个中央席。',
  ROBBER: '与一名其他玩家交换身份，并查看换来的新身份；之后按新身份所属阵营结算。',
  TROUBLEMAKER: '交换另外两名玩家的身份，自己不查看。',
  DRUNK: '必须与一个中央席盲换身份，看不到换来的是什么。',
  INSOMNIAC: '夜晚最后醒来，查看自己现在的身份，知道自己有没有被换过。',
  TANNER: '厌世的独行者：只要自己被投票出局就获胜。',
  HUNTER: '没有夜晚行动；若你最终出局，你投票的对象也随之出局，可以连锁。',
  VILLAGER: '没有夜晚行动，白天靠发言与推理找出狼人。',
};

const ONE_NIGHT_TONE: Record<RoleId, GuideCampTone> = {
  WEREWOLF: 'wolf',
  MINION: 'wolf',
  MASON: 'village',
  SEER: 'village',
  ROBBER: 'village',
  TROUBLEMAKER: 'village',
  DRUNK: 'village',
  INSOMNIAC: 'village',
  TANNER: 'tanner',
  HUNTER: 'village',
  VILLAGER: 'village',
};

const ONE_NIGHT_ORDER: readonly RoleId[] = [
  'WEREWOLF',
  'MINION',
  'MASON',
  'SEER',
  'ROBBER',
  'TROUBLEMAKER',
  'DRUNK',
  'INSOMNIAC',
  'TANNER',
  'HUNTER',
  'VILLAGER',
];

const ONE_NIGHT: GameGuideDef = {
  gameId: 'one-night-werewolf',
  title: '一夜终极狼人杀',
  players: '3–10 人 · 一夜行动 · 一轮投票定胜负',
  intro: '每人一个秘密身份，夜里按顺序行动、身份可能被调换；天亮后讨论并投票，按最终身份判胜负。',
  quickSteps: [
    { title: '配置并准备', detail: '房主在台心「身份池」选好身份（人数 + 3 个），其余玩家点「准备」，人齐后房主开局。' },
    { title: '夜晚行动', detail: '按顶部阶段轨的固定顺序，轮到你的身份时点席位或中央席行动；没轮到时闭眼等待，全员夜里静音。' },
    { title: '白天讨论', detail: '天亮后开麦讨论各自的夜晚经历，觉得聊够了就点「准备投票」。' },
    { title: '投票与结算', detail: '每人投一位其他玩家，得票最高且至少 2 票者出局；随后公开所有身份、调换过程与票型。' },
  ],
  roles: ONE_NIGHT_ORDER.map((r) => ({
    id: r,
    name: ROLE_DICTIONARY[r].nameZh,
    camp: ROLE_DICTIONARY[r].teamNameZh,
    tone: ONE_NIGHT_TONE[r],
    skill: ONE_NIGHT_SKILLS[r],
  })),
  keyRules: [
    {
      question: '中央席 1 / 2 / 3 是什么？',
      answer:
        '中央席 1 / 2 / 3 是开局时未发给任何玩家的三个身份。只有孤狼（查看 1 个）、预言家（查看 2 个）、酒鬼（盲换 1 个）能与中央席互动；中央席不属于任何玩家，不可投票。',
    },
    {
      question: '按哪个身份算输赢？',
      answer: '按天亮时的最终身份结算。夜里被强盗、捣蛋鬼或酒鬼换走身份的人，阵营也随之改变；你开局看到的只是初始身份。',
    },
    {
      question: '谁会出局？',
      answer: '得票最高且至少 2 票的玩家出局，并列最高的同时出局；如果每人都只得 1 票，则无人出局。猎人最终出局时，他投票的对象也随之出局。',
    },
    {
      question: '狼人都在中央席（无狼局）怎么赢？',
      answer:
        '狼人可能全部落在中央席。此时只要无人出局，村民阵营全员获胜：大家围成一圈、各投一位不同的玩家，人人只得 1 票平票，全员存活即获胜。若有人出局则村民失败；爪牙在场且存活、出局的是别人时，爪牙独自获胜。',
    },
    {
      question: '各阵营怎样获胜？',
      answer:
        '出局者中有狼人：村民阵营获胜。场上有狼却没有投出狼人、也没有投出皮匠：狼人阵营（含爪牙）获胜。皮匠出局：皮匠获胜；若同时投出了狼人，村民阵营也一同获胜。',
    },
    {
      question: '夜里的信息还可信吗？',
      answer: '你看到的是「当时」的身份。之后还有强盗、捣蛋鬼、酒鬼行动时，席位旁的观测印记会带警示角标，提醒那个身份可能已被换走。',
    },
  ],
  voiceAndChatTips: [
    { kind: 'night', text: '夜晚全员由服务端统一静音，公屏聊天同样禁言，天亮后自动恢复，无需手动开麦。' },
    { kind: 'mic', text: '白天直接开麦讨论；底部麦克风按钮可随时自行闭麦，席位外环的声波表示谁在说话。' },
    { kind: 'chat', text: '右下角聊天按钮可发公屏文字，适合补充座位号、整理时间线；有新消息时按钮上会出现红点。' },
    { kind: 'route', text: '语音卡顿时点麦克风旁的诊断按钮，可切换自动 / 直连 / 中继线路。' },
  ],
};

// ------------------------------------------------------------------ 经典多夜狼人杀

const CLASSIC_SKILLS: Record<ClassicRoleId, string> = {
  WEREWOLF: '每晚与狼同伴睁眼，在狼队私聊里商量并投票选择袭击目标，可以空刀；平时伪装成好人。',
  SEER: '每晚查验一名其他玩家，得知其是好人还是狼人；查验记录会保留在你的面板上。',
  WITCH: '有一瓶解药和一瓶毒药，各限用一次。夜里得知遇袭者后可以救人，或毒杀一名玩家；同一晚不能两瓶都用。',
  HUNTER: '出局时可以开枪带走一名存活玩家，也可以压枪不开；被女巫毒杀时不能开枪。',
  GUARD: '每晚守护一名玩家（可以守自己或空守）使其免于狼人袭击；不能连续两晚守同一人。',
  VILLAGER: '没有技能，白天靠发言与投票帮助好人找出狼人。',
};

const CLASSIC_ORDER: readonly ClassicRoleId[] = ['SEER', 'WITCH', 'HUNTER', 'GUARD', 'VILLAGER', 'WEREWOLF'];

const CLASSIC_TONE = (r: ClassicRoleId): GuideCampTone => {
  const cat = CLASSIC_ROLE_DICTIONARY[r].category;
  return cat === 'WEREWOLF' ? 'wolf' : cat === 'GOD' ? 'god' : 'village';
};

const CLASSIC_CAMP = (r: ClassicRoleId): string => {
  const cat = CLASSIC_ROLE_DICTIONARY[r].category;
  return cat === 'WEREWOLF' ? '狼人' : cat === 'GOD' ? '神职 · 好人阵营' : '平民 · 好人阵营';
};

const CLASSIC: GameGuideDef = {
  gameId: 'classic-werewolf',
  title: '经典多夜狼人杀',
  players: '6–12 人 · 多夜轮转 · 屠边胜负',
  intro: '天黑狼人袭击、神职各显神通；天亮公布死讯、讨论并公投放逐，直到一方达成胜利条件。',
  quickSteps: [
    { title: '选板子并准备', detail: '房主选择 6 / 9 / 12 人推荐板子或自定义身份，决定是否竞选警长；人齐且全员准备后开局。' },
    { title: '夜晚行动', detail: '狼人商量袭击，守卫守护、预言家查验同时进行；随后女巫得知遇袭者，决定救人或用毒。' },
    { title: '天亮与讨论', detail: '公布昨夜死讯，首日可竞选警长；存活玩家轮流开麦讨论，过半存活玩家准备后进入投票。' },
    { title: '放逐投票', detail: '得票最高者出局；平票的人进入一轮平票对决，再平则当天无人出局。随后入夜，循环直到分出胜负。' },
  ],
  roles: CLASSIC_ORDER.map((r) => ({
    id: r,
    name: CLASSIC_ROLE_DICTIONARY[r].nameZh,
    camp: CLASSIC_CAMP(r),
    tone: CLASSIC_TONE(r),
    skill: CLASSIC_SKILLS[r],
  })),
  keyRules: [
    {
      question: '怎样算赢？（屠边规则）',
      answer:
        '狼人全部出局，好人阵营获胜。狼人只要杀光所有神职（屠神），或杀光所有平民（屠民），或存活狼人数不少于存活好人数，狼人阵营就获胜。',
    },
    {
      question: '守卫有什么限制？',
      answer: '守卫不能连续两晚守护同一名玩家，可以守自己，也可以选择空守。',
    },
    {
      question: '同守同救会怎样？',
      answer: '同一晚守卫守护、女巫又用解药救了同一个被袭击的人，两者效果抵消，这名玩家仍然出局。',
    },
    {
      question: '猎人什么时候不能开枪？',
      answer: '猎人被女巫毒杀时不能开枪；被狼人袭击或被放逐出局时，可以开枪带走一名存活玩家，也可以压枪。',
    },
    {
      question: '警长有什么用？',
      answer:
        '首日可开启警长竞选：报名上警，其余玩家投票，得票最高者当选；唯一上警者直接当选，平票则警徽流失。警长放逐投票计 1.5 票；警长出局时可把警徽移交给一名存活玩家，或撕毁警徽。',
    },
    {
      question: '出局之后还能说话吗？',
      answer: '不能。出局的亡灵由服务端自动静音，并禁止发公屏消息，只能收听和观战；出局的猎人和警长仍可完成开枪与移交警徽。',
    },
  ],
  voiceAndChatTips: [
    { kind: 'night', text: '夜晚全员由服务端统一静音；狼人可在狼队私聊里打字商量，好人看不到。' },
    { kind: 'dead', text: '白天存活玩家自动恢复开麦，可随时自行闭麦；出局玩家显示「亡灵观战静音 · 仅可收听」。' },
    { kind: 'chat', text: '公屏聊天与语音同步禁言：夜晚和出局后都不能发言，避免场外报信息。' },
    { kind: 'chat', text: '公屏适合记录站边、复盘警徽流；有新消息时聊天按钮上会出现红点。' },
  ],
};

// ------------------------------------------------------------------ 谁是间谍

const SPYFALL: GameGuideDef = {
  gameId: 'spyfall',
  title: '谁是间谍',
  players: '3–8 人 · 语音审讯 · 间谍猜地反杀',
  intro: '除一名间谍外，大家都知道同一个秘密地点；互相提问揪出间谍，间谍则要猜出地点。',
  quickSteps: [
    { title: '查看身份', detail: '开局后普通成员看到秘密地点和自己的职业，间谍只知道自己是间谍。' },
    { title: '自由审讯', detail: '轮流开麦互相提问，回答要能证明自己知道地点，又不能说得太直白让间谍猜到。' },
    { title: '发起指认', detail: '每人每局可发起一次指认，其余玩家表决；时间耗尽则进入终局指认，人人投票。' },
    { title: '间谍反杀', detail: '间谍随时可以猜地点；被抓出后还有最后一次猜地机会，猜中即逆转获胜。' },
  ],
  roles: [
    {
      id: 'civilian',
      name: '普通成员',
      camp: '好人阵营',
      tone: 'village',
      skill: '知道秘密地点和自己的职业。用问答证明自己是知情者，同时留意谁的回答含糊其辞。',
    },
    {
      id: 'spy',
      name: '间谍',
      camp: '间谍',
      tone: 'spy',
      skill: '不知道地点。从别人的问答里推测地点，伪装成知情者；随时可以发动猜地，猜中即获胜。',
    },
  ],
  keyRules: [
    {
      question: '指认怎样才算通过？',
      answer: '被指认者不参与表决。3 人局需另外两人都同意；4 人以上需同意人数严格过半，且同意多于反对。未通过则继续审讯。',
    },
    {
      question: '抓错人会怎样？',
      answer: '指认通过但抓到的是好人，间谍直接获胜；终局指认出现平票、没能锁定一人，间谍也获胜。',
    },
    {
      question: '间谍怎样获胜？',
      answer: '随时猜中地点，或在被抓出后的最后机会里猜中地点，或好人指认错人、终局平票，间谍都获胜；猜错地点则好人获胜。',
    },
  ],
  voiceAndChatTips: [
    { kind: 'mic', text: '全程开麦审讯，问题尽量具体又别直接说出地点。' },
    { kind: 'chat', text: '公屏聊天可以记录可疑的回答，方便终局指认前复盘。' },
    { kind: 'route', text: '语音不稳时点麦克风旁的诊断按钮切换线路。' },
  ],
};

// ------------------------------------------------------------------ 你画我猜

const DRAW_GUESS: GameGuideDef = {
  gameId: 'draw-guess',
  title: '你画我猜',
  players: '2–8 人 · 实时画板 · 竞速猜词',
  intro: '轮流当画师从候选词里选一个画出来，其他人在猜词框里抢答，猜得越快得分越高。',
  quickSteps: [
    { title: '轮到你选词', detail: '画师从 3 个候选词里选一个，其他人只看到画板。' },
    { title: '作画', detail: '画师用画笔、颜色与撤销作画，画面实时同步给所有人；请勿直接写出答案。' },
    { title: '猜词', detail: '其他人在猜词框里输入答案，猜中后答案会被打码，不会剧透给还没猜中的人；过半时间后公开字数与类别提示。' },
    { title: '揭晓与排名', detail: '每轮结束公布答案，所有人轮流当完画师后按总分排名。' },
  ],
  roles: [
    { id: 'drawer', name: '画师', camp: '本轮执笔', tone: 'god', skill: '选词并作画；每有一人猜中，画师额外得分。' },
    { id: 'guesser', name: '猜词人', camp: '抢答', tone: 'village', skill: '看画抢答，越早猜中得分越高；猜中后可以继续看别人猜。' },
  ],
  keyRules: [
    { question: '分数怎么算？', answer: '猜中者按剩余时间得分，越快越高；画师每被一人猜中加分。全员猜中会提前结束本轮。' },
    { question: '猜中后别人会看到答案吗？', answer: '不会。猜中的答案在猜词记录里自动打码，只显示谁猜中了。' },
    { question: '中途掉线怎么办？', answer: '重新进入房间后，画板笔迹会完整恢复，可以继续猜。' },
  ],
  voiceAndChatTips: [
    { kind: 'mic', text: '开麦边画边吐槽更有趣，但画师不要直接说出答案。' },
    { kind: 'chat', text: '猜词请用猜词框，公屏聊天适合闲聊和起哄，不计分。' },
  ],
};

export const GAME_GUIDES: Record<PlayableGameId, GameGuideDef> = {
  'one-night-werewolf': ONE_NIGHT,
  'classic-werewolf': CLASSIC,
  spyfall: SPYFALL,
  'draw-guess': DRAW_GUESS,
};

export function guideOf(gameId: string | null | undefined): GameGuideDef | null {
  if (!gameId) return null;
  return (GAME_GUIDES as Record<string, GameGuideDef | undefined>)[gameId] ?? null;
}

/** 一夜狼人杀身份池配置面板复用的技能说明。 */
export function oneNightSkillOf(role: RoleId): string {
  return ONE_NIGHT_SKILLS[role];
}

export const GUIDE_TABS = [
  { id: 'steps', label: '快速流程' },
  { id: 'roles', label: '身份图鉴' },
  { id: 'rules', label: '胜负与答疑' },
  { id: 'voice', label: '语音与聊天' },
] as const;

export type GuideTabId = (typeof GUIDE_TABS)[number]['id'];
