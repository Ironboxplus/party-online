/**
 * 七款原生游戏的玩法教程数据（快速流程 / 身份图鉴 / 胜负与答疑 / 语音与聊天）。
 *
 * 规则文字按服务端实际实现核对后编写（apps/server 的 ResolutionEngine、ClassicWerewolfSession、
 * SpyfallSession、DrawGuessSession、AvalonSession、BubbleBattleSession、MegaMinesweeperSession
 * 与 PlatformRoomManager 的禁言联动），不照抄桌游说明书；角色名、难度名与计分数值取自
 * @online/shared 的常量表，界面不另起名字，数值调整后教程自动同步。
 */
import {
  AVALON_MAX_CONSECUTIVE_REJECTIONS,
  AVALON_META,
  AVALON_QUEST_WIN_THRESHOLD,
  AVALON_ROLE_DICTIONARY,
  AVALON_ROLE_IDS,
  BUBBLE_BATTLE_DIFFICULTIES,
  BUBBLE_BATTLE_META,
  BUBBLE_DIFFICULTY_CONFIGS,
  BUBBLE_FREEZE_DURATION_MS,
  BUBBLE_FROZEN_FIRE_COOLDOWN_MS,
  BUBBLE_MAX_GARBAGE_PER_SHOT,
  BUBBLE_MAX_PENDING_GARBAGE,
  BUBBLE_MIN_MATCH_COUNT,
  BUBBLE_NORMAL_COLORS,
  BUBBLE_NORMAL_FIRE_COOLDOWN_MS,
  BUBBLE_VISUAL_META,
  CLASSIC_ROLE_DICTIONARY,
  MEGA_MINESWEEPER_COMBO_INCREMENT,
  MEGA_MINESWEEPER_COMBO_MAX_MULTIPLIER,
  MEGA_MINESWEEPER_COMBO_STEP,
  MEGA_MINESWEEPER_META,
  MEGA_MINESWEEPER_PRESET_CONFIGS,
  MEGA_MINESWEEPER_RACE_MINE_PENALTY,
  MEGA_MINESWEEPER_RACE_STUN_MS,
  MEGA_MINESWEEPER_SCORE_CORRECT_FLAG,
  MEGA_MINESWEEPER_SCORE_WRONG_FLAG,
  MEGA_MINESWEEPER_TERRITORY_MINE_PENALTY,
  MEGA_MINESWEEPER_TERRITORY_STUN_MS,
  ROLE_DICTIONARY,
  TERRITORY_BOARD_PRESETS,
  type ClassicRoleId,
  type PlayableGameId,
  type RoleId,
} from '@online/shared';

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
export type GuideTipKind = 'night' | 'dead' | 'mic' | 'chat' | 'route' | 'sound';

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
  /** 故事背景与世界观设定（教程抽屉首屏展示）。 */
  readonly background: string;
  /** 整体游戏定位简介：这是什么游戏、核心乐趣与胜负节奏。 */
  readonly overview: string;
  readonly quickSteps: readonly GuideStep[];
  readonly roles: readonly GuideRole[];
  readonly keyRules: readonly GuideRule[];
  readonly voiceAndChatTips: readonly GuideTip[];
}

/** 七款游戏共用的声音设置提示（顶栏喇叭按钮，见 components/AudioSettings）。 */
export const SOUND_TIP: GuideTip = {
  kind: 'sound',
  text: '顶栏喇叭按钮是声音设置：可分别开关法官语音播报与游戏音效、调节主音量；关闭语音后剧场字幕照常显示，也不影响语音通话。',
};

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
  background:
    '暮色笼罩宁静的小村庄，狼人悄悄潜伏在人群中，而狡猾的强盗、爱捣乱的捣蛋鬼与贪杯的酒鬼也在暗夜里伺机而动。短短一夜之间，众人的身份可能在不知不觉中被悄悄调换；黎明降临时，村庄只有一次公审的机会。',
  overview:
    '一款节奏明快的短局社交推理派对游戏，一局只需五到十分钟、全程无人提前出局。与经典狼人杀不同，这里没有狼人夜里刀人的环节，整局只有唯一一个夜晚和唯一一次白天公投；精髓在于核对夜晚行动轨迹、还原谁的身份被谁换走了，并通过真假难辨的发言找出此刻真正的狼人。',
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
    SOUND_TIP,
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
  background:
    '月圆之夜降临雾霭小镇，凶狠的狼群每晚都在暗处搜寻猎物，村民们则在白昼的议事厅里惶恐争辩。预言家手握洞察之眼，女巫守着最后两瓶生死魔药，守卫与猎人严阵以待——黑暗与黎明交替，真相在言语交锋中浮出水面。',
  overview:
    '经典多夜制阵营对抗推理游戏，讲究逻辑盘点、发言博弈与团队配合。游戏在黑夜与白天之间循环推进：狼人夜里合谋刀人、神职各自施展技能，天亮后通过警长竞选、自由辩论、公投放逐与留遗言步步逼近真相，直到好人放逐全部狼人，或狼人达成屠边条件。',
  quickSteps: [
    { title: '选板子并准备', detail: '房主选择 6 / 9 / 12 人推荐板子或自定义身份，决定是否竞选警长；人齐且全员准备后开局。' },
    { title: '夜晚行动', detail: '狼人商量袭击，守卫守护、预言家查验同时进行；随后女巫得知遇袭者，决定救人或用毒。' },
    { title: '天亮与讨论', detail: '公布昨夜死讯，首日可竞选警长；存活玩家轮流开麦讨论，过半存活玩家准备后进入投票。' },
    { title: '放逐投票与留遗言', detail: '得票最高者出局后先公示投票结果并进入遗言环节，出局者可开麦或公屏留下遗言；平票的人进入一轮平票对决，再平则当天无人出局。随后入夜，循环直到分出胜负。' },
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
    SOUND_TIP,
  ],
};

// ------------------------------------------------------------------ 谁是间谍

const SPYFALL: GameGuideDef = {
  gameId: 'spyfall',
  title: '谁是间谍',
  players: '3–8 人 · 语音审讯 · 间谍猜地反杀',
  intro: '除一名间谍外，大家都知道同一个秘密地点；互相提问揪出间谍，间谍则要猜出地点。',
  background:
    '一场看似寻常的聚会正在某处秘密地点展开——也许是深海潜艇、古代陵墓，或是繁华游轮。人群中悄然混入了一名毫无头绪的间谍，所有人都在不动声色地互相试探：既要向同伴证明自己身处现场，又不能把地点线索拱手相让。',
  overview:
    '轻量高能的语言问答推理游戏，考验临场反应、委婉表达与察言观色。除了一名间谍外，其余普通成员共享同一个秘密地点和各自职业；大家轮流提出巧妙问题来试探彼此，好人要合力指认出答非所问的间谍，而间谍则要从蛛丝马迹中反推出真实地点一击反杀。',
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
    SOUND_TIP,
  ],
};

// ------------------------------------------------------------------ 你画我猜

const DRAW_GUESS: GameGuideDef = {
  gameId: 'draw-guess',
  title: '你画我猜',
  players: '2–8 人 · 实时画板 · 竞速猜词',
  intro: '轮流当画师从候选词里选一个画出来，其他人在猜词框里抢答，猜得越快得分越高。',
  background:
    '欢迎来到灵魂画师的聚会画室！这里不比谁的美术功底深厚，只比谁能用最抓人眼球的几笔把古怪题目画得传神，以及谁的脑洞够大、能从寥寥数笔里瞬间看穿画师的心思。',
  overview:
    '轻松欢乐的多人实时绘画竞速猜词派对游戏，零门槛随时开玩。每位玩家轮流执笔作画，其余人盯着实时同步的画板抢答猜词；越早猜中得分越高，画师也能因大家猜中而加分，整场轮流画完后按总分决出全场最佳。',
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
    SOUND_TIP,
  ],
};

/** 毫秒转为教程里的「秒」数字（0.28、1.1、6 等，不补多余的零）。 */
const sec = (ms: number): string => `${ms / 1000}`;

const ROUTE_TIP: GuideTip = { kind: 'route', text: '语音卡顿时点麦克风旁的诊断按钮，可切换自动 / 直连 / 中继线路。' };

// ------------------------------------------------------------------ 阿瓦隆

const AVALON: GameGuideDef = {
  gameId: 'avalon',
  title: AVALON_META.name,
  players: `${AVALON_META.minPlayers}–${AVALON_META.maxPlayers} 人 · 圆桌组队 · 推理与刺杀`,
  intro: `蓝方要完成 ${AVALON_QUEST_WIN_THRESHOLD} 轮任务，红方潜伏其中破坏任务；即使蓝方先赢，刺客刺中梅林仍能逆转。`,
  background:
    '亚瑟王的圆桌骑士团正准备启程完成五项关乎王国命运的远征，然而莫德雷德的爪牙早已潜伏在圆桌之中。大魔法师梅林洞悉一切邪恶，却必须隐姓埋名、只能以只言片语暗中指引，因为一旦暴露身份，就会在胜利前夕招来刺客的致命一击。',
  overview:
    '以公开投票与秘密任务为核心的阵营博弈推理游戏，全程无人出局、每个人都能参与到底。每轮由轮值队长提名出征车队，全员公开表决是否放行，通过后由队员暗中决定任务成败；蓝方要抢先完成三轮任务并藏好梅林，红方则要伺机破坏任务或在终局精准刺杀梅林逆转胜局。',
  quickSteps: [
    {
      title: '配置并准备',
      detail: '房主可一键套用推荐配置，或单独开关派西维尔与莫甘娜、莫德雷德、奥伯伦和湖中仙女；配置不合法时会提示原因，全员准备后开局。',
    },
    {
      title: '查看身份与视野',
      detail: '顶部身份焦点条显示你的角色与视野说明；你能看到的红方成员或模糊人影会在对应席位上标出徽记，只有你自己看得到。',
    },
    {
      title: '队长组队与表决',
      detail: '队长（席位上标「队长」）按任务轨上的人数点选出征成员并提交；随后全员公开投赞成或反对，赞成票严格过半才发车，否则队长顺延给下一位。',
    },
    {
      title: '执行任务',
      detail: '出征成员匿名选择任务成功或失败，蓝方只能选成功；只公布成功与失败的票数，不公布是谁投的。',
    },
    {
      title: '终局刺杀',
      detail: `蓝方先完成 ${AVALON_QUEST_WIN_THRESHOLD} 轮任务时进入刺杀：刺客指认一名玩家，刺中梅林则红方反杀获胜，落空则蓝方获胜。`,
    },
  ],
  roles: AVALON_ROLE_IDS.map((r) => {
    const def = AVALON_ROLE_DICTIONARY[r];
    return {
      id: r,
      name: def.nameZh,
      camp: def.campLabelZh,
      tone: def.alignment === 'evil' ? 'wolf' : 'village',
      skill: `${def.summaryZh}${def.visionHintZh}`,
    } satisfies GuideRole;
  }),
  keyRules: [
    {
      question: '怎样算赢？',
      answer: `任一方先拿下 ${AVALON_QUEST_WIN_THRESHOLD} 轮任务即占上风：红方先破坏 ${AVALON_QUEST_WIN_THRESHOLD} 轮直接获胜；蓝方先完成 ${AVALON_QUEST_WIN_THRESHOLD} 轮后还要过刺杀这一关：刺客指认一名玩家，刺中梅林则红方反杀获胜，落空才算蓝方获胜。`,
    },
    {
      question: '任务怎样算失败？',
      answer: '出征成员中只要有 1 张失败票，任务即失败；7 人及以上的第 4 轮需要至少 2 张失败票才算失败，任务轨上会标出「2败」。',
    },
    {
      question: '组队被否决会怎样？',
      answer: `赞成票必须严格过半，平票视为否决。否决后队长顺延给下一位重新组队；连续 ${AVALON_MAX_CONSECUTIVE_REJECTIONS} 次组队被否决，红方直接获胜。顶部的否决计数会逐格亮起提醒，任意一次组队通过后清零。`,
    },
    {
      question: '湖中仙女有什么用？',
      answer: '7 人及以上可以开启。第 2、3、4 轮任务结束后，持有者查验一名玩家的阵营，结果只有自己看得到；随后湖中仙女移交给被查验者。曾经持有过湖中仙女的玩家不能被查验，也不能查验自己。',
    },
    {
      question: '有人一直不操作怎么办？',
      answer: '每个阶段都有倒计时：队长超时由系统按座位顺序从队长起补选在线成员；组队表决超时视为反对；任务超时视为成功。',
    },
    {
      question: '手机怎么操作？',
      answer: '全程点按即可：点席位选人，再点一次取消；点底部按钮提交队伍、投票、执行任务或确认刺杀。任务轨右侧的记录按钮打开历史面板，投票矩阵可以左右滑动查看。',
    },
    {
      question: '电脑怎么操作？',
      answer: '用鼠标点击席位选人、点击底部按钮提交与投票；历史面板里滚轮翻看每轮任务与完整投票矩阵，点右上角关闭按钮或面板外的空白处退出。',
    },
  ],
  voiceAndChatTips: [
    { kind: 'mic', text: '全程自由开麦，组队、表决与刺杀阶段都可以讨论；底部麦克风按钮可随时自行闭麦。' },
    { kind: 'chat', text: '任务票是匿名的，公屏聊天适合整理每轮的出征名单与票型；完整记录也可在历史面板随时复盘。' },
    ROUTE_TIP,
    SOUND_TIP,
  ],
};

// ------------------------------------------------------------------ 火拼泡泡龙

const BUBBLE_DIFFICULTY_NAMES = BUBBLE_BATTLE_DIFFICULTIES.map((d) => `「${BUBBLE_DIFFICULTY_CONFIGS[d].labelZh}」`).join(' / ');
const BUBBLE_WARNING_SHOTS = BUBBLE_BATTLE_DIFFICULTIES.map(
  (d) => `${BUBBLE_DIFFICULTY_CONFIGS[d].labelZh} ${BUBBLE_DIFFICULTY_CONFIGS[d].garbageTriggerShots} 发`,
).join('、');

const BUBBLE_BATTLE: GameGuideDef = {
  gameId: 'bubble-battle',
  title: BUBBLE_BATTLE_META.name,
  players: `${BUBBLE_BATTLE_META.minPlayers}–${BUBBLE_BATTLE_META.maxPlayers} 人 · 实时对战 · 消除反击`,
  intro: `每人一块泡泡盘，同色相连 ${BUBBLE_MIN_MATCH_COUNT} 个以上即消除；消得越狠，压到对手头上的攻击行越多，最后存活者获胜。`,
  background:
    '五彩斑斓的泡泡阵正随着时钟节拍步步下压，相邻竞技台上的对手也虎视眈眈！每一次精准的反弹撞击与连锁塌方，不仅能化险为夷，还会化作沉甸甸的攻击行砸向对手的盘面。',
  overview:
    '快节奏多人实时消除对抗街机游戏，把经典泡泡龙变成了紧张刺激的攻防拉锯战。所有人从完全相同的盘面同步开战，利用墙壁反弹凑齐同色消除并引发大片掉落；打出大消除与连击既能压制对手，也能在受袭预警时及时抵消反击，坚持到最后不被压过危险线即可夺冠。',
  quickSteps: [
    { title: '选难度并准备', detail: `房主在${BUBBLE_DIFFICULTY_NAMES}中选择难度，全员准备后开局；所有人的初始盘面完全相同，公平起跑。` },
    { title: '瞄准与发射', detail: `沿瞄准虚线射出泡泡，可借左右墙壁反弹；同色相连 ${BUBBLE_MIN_MATCH_COUNT} 个以上消除，失去支撑的泡泡随之掉落。` },
    { title: '攻击与抵消', detail: '一次消得多、掉落多或打出连击，就会向对手发送攻击行；被攻击时先出现预警，及时打出消除就能抵消。' },
    { title: '坚持到最后', detail: '压顶会定时把所有人的盘面整体下压一行，泡泡越过底部危险线即被淘汰；最后存活的人获胜。' },
  ],
  roles: [
    {
      id: 'normal',
      name: '普通泡泡',
      camp: '六色基础',
      tone: 'village',
      skill: `共 ${BUBBLE_NORMAL_COLORS.length} 种颜色：${BUBBLE_NORMAL_COLORS.map((c) => BUBBLE_VISUAL_META[c].labelZh).join('、')}。同色相连 ${BUBBLE_MIN_MATCH_COUNT} 个以上即消除，盘面上的彩虹泡泡可以当作任意颜色。`,
    },
    {
      id: 'bomb',
      name: BUBBLE_VISUAL_META.bomb.labelZh,
      camp: '特殊泡泡',
      tone: 'wolf',
      skill: '落点周围 2 圈内的泡泡全部炸开；波及到的其他炸弹会连锁引爆。',
    },
    {
      id: 'rainbow',
      name: BUBBLE_VISUAL_META.rainbow.labelZh,
      camp: '特殊泡泡',
      tone: 'god',
      skill: '万能色：同时消除与它相连的各色团块；只挨着零散泡泡时消除其中最大的一团；贴在顶上没有邻居时留作万能块。',
    },
    {
      id: 'ice',
      name: BUBBLE_VISUAL_META.ice.labelZh,
      camp: '特殊泡泡',
      tone: 'neutral',
      skill: `落点周围 1 圈泡泡碎裂，并让被攻击的对手冰冻 ${sec(BUBBLE_FREEZE_DURATION_MS)} 秒：期间发射间隔从 ${sec(BUBBLE_NORMAL_FIRE_COOLDOWN_MS)} 秒拖慢到 ${sec(BUBBLE_FROZEN_FIRE_COOLDOWN_MS)} 秒。`,
    },
  ],
  keyRules: [
    {
      question: '分数怎么算？',
      answer:
        '每消除 1 个泡泡得 100 分，每掉落 1 个得 220 分，触发特殊泡泡再加 150 分；每发都有消除就累积连击，从第 2 连起每多一连倍率加 0.35，没消除则连击清零；一发清空全盘再奖励 1000 分。',
    },
    {
      question: '攻击行怎么产生？',
      answer: `单发超出 ${BUBBLE_MIN_MATCH_COUNT} 个的消除、每个掉落的泡泡、连击和清屏都会累积攻击力，每 3 点换 1 行攻击，单发最多 ${BUBBLE_MAX_GARBAGE_PER_SHOT} 行。攻击按座位顺序轮流打向存活的对手。`,
    },
    {
      question: '被攻击了怎么办？',
      answer: `攻击行不会立刻落下，而是先进入预警。预警期间你自己再发射几发（${BUBBLE_WARNING_SHOTS}）之内只要打出消除，就能抵消至少 1 行，消得越多抵消越多，多出来的攻击力还会反打回去；倒数结束仍未抵消的行一次性压下来。预警最多累积 ${BUBBLE_MAX_PENDING_GARBAGE} 行。`,
    },
    {
      question: '三种难度有什么区别？',
      answer: BUBBLE_BATTLE_DIFFICULTIES.map((d) => `${BUBBLE_DIFFICULTY_CONFIGS[d].labelZh}：${BUBBLE_DIFFICULTY_CONFIGS[d].descriptionZh}`).join('；') + '。',
    },
    {
      question: '名次怎么排？',
      answer: '只剩一人存活时对局结束：存活者第一，其余按淘汰先后排名，越晚淘汰名次越高；同一波压顶同时淘汰的玩家再比较总分。',
    },
    {
      question: '手机怎么操作？',
      answer: '单指在盘面上按住拖动瞄准，松手即发射；把手指拖回发射口下方再松手可以取消。底部操控栏：按住 ◀ ▶ 微调角度，「交换」对调当前与备用泡泡，「发射」直接射出，喇叭按钮开关本机音效。',
    },
    {
      question: '电脑怎么操作？',
      answer: '移动鼠标瞄准，左键发射，右键交换备用泡泡；键盘 A / D 或左右方向键微调角度，空格交换，回车发射。在聊天框里打字时快捷键不会误触。',
    },
  ],
  voiceAndChatTips: [
    { kind: 'mic', text: '对战全程开麦，适合实时喊话互相施压；底部麦克风按钮可随时自行闭麦；操控栏喇叭按钮与顶栏声音设置里的「游戏音效」是同一个开关，不影响语音通话。' },
    { kind: 'chat', text: '公屏聊天在对局中也可以用，但双手忙着发射时更推荐直接开麦。' },
    ROUTE_TIP,
    SOUND_TIP,
  ],
};

// ------------------------------------------------------------------ 大屏竞技扫雷

const MINESWEEPER_MINUTES = Object.values(MEGA_MINESWEEPER_PRESET_CONFIGS).map((p) => p.defaultDurationSec / 60);

const MEGA_MINESWEEPER: GameGuideDef = {
  gameId: 'mega-minesweeper',
  title: MEGA_MINESWEEPER_META.name,
  players: `${MEGA_MINESWEEPER_META.minPlayers}–${MEGA_MINESWEEPER_META.maxPlayers} 人 · 共享大雷区 · 抢分竞速`,
  intro: '阵地战全员在同一张超大雷区里抢翻安全格、插旗排雷；竞速赛每人一张完全相同的雷盘，比谁先清盘。',
  background:
    '一片广袤无垠的巨型雷区刚刚解封，数以百计的未知方格静待探索。你是选择稳扎稳打、步步推理安全领地，还是眼疾手快、与同场对手争抢高分连击与清盘桂冠？',
  overview:
    '支持多人同屏协作与竞速的现代竞技扫雷游戏，提供两种截然不同的爽快玩法：阵地战里所有人共享一张超大雷区实时圈地抢分、叠高连击倍率；竞速赛里每人独享同一张公平雷盘，比拼谁的推理和手速更快率先清空全部安全格。',
  quickSteps: [
    {
      title: '选模式与地图',
      detail: `房主选择阵地战或竞速赛；阵地战可选${TERRITORY_BOARD_PRESETS.map((id) => MEGA_MINESWEEPER_PRESET_CONFIGS[id].labelZh).join('、')}。全员准备后开局，限时 ${Math.min(...MINESWEEPER_MINUTES)}–${Math.max(...MINESWEEPER_MINUTES)} 分钟。`,
    },
    {
      title: '找到起点',
      detail: '阵地战里第一个被翻开的格子周围 3×3 必定无雷；竞速赛的雷盘开局就已生成，只有盘面中央脉冲圈标出的推荐起点保证周围 3×3 无雷，从那里开局最稳。零格会自动展开一大片。',
    },
    { title: '翻格与插旗', detail: '数字表示周围 8 格里的雷数。确定是雷就插旗；数字周围的旗数已经等于数字时，对数字快开，一次翻开其余邻格。' },
    { title: '结算排名', detail: '时间到或雷区清完即结算：阵地战按总分排名，竞速赛按清盘先后排名；结算时公开全部雷位。' },
  ],
  roles: [
    {
      id: 'reveal',
      name: '翻开',
      camp: '基础操作',
      tone: 'village',
      skill: `翻开一格：安全格按翻开格数得分并累积连击，连续安全翻格每 ${MEGA_MINESWEEPER_COMBO_STEP} 次倍率加 ${MEGA_MINESWEEPER_COMBO_INCREMENT}，最高 ${MEGA_MINESWEEPER_COMBO_MAX_MULTIPLIER} 倍。阵地战里你翻开的格子会染上你的颜色。`,
    },
    {
      id: 'flag',
      name: '插旗',
      camp: '基础操作',
      tone: 'god',
      skill: `标记地雷：插对加 ${MEGA_MINESWEEPER_SCORE_CORRECT_FLAG} 分并锁定这颗雷；插错扣 ${Math.abs(MEGA_MINESWEEPER_SCORE_WRONG_FLAG)} 分、连击清零，旗子会自动撤回。所以盘面上留下的旗子都是真雷。`,
    },
    {
      id: 'chord',
      name: '快开',
      camp: '进阶操作',
      tone: 'spy',
      skill: '对已翻开的数字使用：周围已确认的雷（旗子与已引爆的雷）数量等于数字时，一次翻开其余全部邻格；条件不满足时数字会闪一下提示。',
    },
    {
      id: 'mine',
      name: '地雷',
      camp: '危险',
      tone: 'wolf',
      skill: `阵地战踩雷扣 ${Math.abs(MEGA_MINESWEEPER_TERRITORY_MINE_PENALTY)} 分并眩晕 ${sec(MEGA_MINESWEEPER_TERRITORY_STUN_MS)} 秒，竞速赛扣 ${Math.abs(MEGA_MINESWEEPER_RACE_MINE_PENALTY)} 分并眩晕 ${sec(MEGA_MINESWEEPER_RACE_STUN_MS)} 秒；眩晕期间不能翻格、插旗或快开，连击清零。`,
    },
  ],
  keyRules: [
    {
      question: '分数怎么算？',
      answer: `安全翻格按格数得分（零格连片展开时按格数开方加成，避免一下翻太多失衡），再乘以连击倍率；插对旗加 ${MEGA_MINESWEEPER_SCORE_CORRECT_FLAG} 分，插错扣 ${Math.abs(MEGA_MINESWEEPER_SCORE_WRONG_FLAG)} 分；踩雷扣分并眩晕。插错旗或踩雷都会让连击清零。`,
    },
    {
      question: '阵地战和竞速赛有什么区别？',
      answer: '阵地战全员共享一张大雷区，翻开的格子按玩家颜色染色，还能看到每个人的实时光标与昵称；竞速赛每人一张由同一种子生成、完全相同的雷盘，互相看不到格子，只看得到彼此的清盘进度。',
    },
    {
      question: '什么时候结束？',
      answer: '阵地战在全部安全格被翻开、全部地雷被排除或引爆、或时间到时结束，按总分排名；竞速赛有人率先翻完全部安全格就立即结束，按清盘先后、翻开格数排名。',
    },
    {
      question: '手机怎么操作？',
      answer: '底部工具栏切换「翻开 / 插旗 / 拖动」，轻点格子按当前工具操作；在未翻开的格子上长按约 0.4 秒直接插旗，轻点数字即快开。单指拖动平移地图，双指捏合缩放，缩放按钮可以放大、缩小或复位视角。',
    },
    {
      question: '电脑怎么操作？',
      answer: '左键翻开（选了「插旗」工具时左键插旗），右键插旗，中键或双击数字快开；滚轮以鼠标位置为中心缩放，按住空格或右键拖动平移地图；键盘 + / - 缩放，0 复位视角。',
    },
  ],
  voiceAndChatTips: [
    { kind: 'mic', text: '全程自由开麦：阵地战可以互相提醒危险区域，也可以虚张声势抢地盘；麦克风按钮可随时自行闭麦。' },
    { kind: 'chat', text: '公屏聊天随时可用；阵地战里每个人的光标都带昵称，报位置时可以直接说「看我光标」。' },
    ROUTE_TIP,
    SOUND_TIP,
  ],
};

export const GAME_GUIDES: Record<PlayableGameId, GameGuideDef> = {
  'one-night-werewolf': ONE_NIGHT,
  'classic-werewolf': CLASSIC,
  spyfall: SPYFALL,
  'draw-guess': DRAW_GUESS,
  avalon: AVALON,
  'bubble-battle': BUBBLE_BATTLE,
  'mega-minesweeper': MEGA_MINESWEEPER,
};

export function guideOf(gameId: string | null | undefined): GameGuideDef | null {
  if (!gameId) return null;
  return (GAME_GUIDES as Record<string, GameGuideDef | undefined>)[gameId] ?? null;
}

/** 一夜狼人杀身份池配置面板复用的技能说明。 */
export function oneNightSkillOf(role: RoleId): string {
  return ONE_NIGHT_SKILLS[role];
}

/** 图鉴里某个身份的阵营与技能说明：配置面板、身份焦点条与「点开看说明」共用同一份文字。 */
export function guideRoleOf(gameId: PlayableGameId, roleId: string): GuideRole | null {
  return GAME_GUIDES[gameId].roles.find((r) => r.id === roleId) ?? null;
}

export const GUIDE_TABS = [
  { id: 'steps', label: '快速流程' },
  { id: 'roles', label: '身份图鉴' },
  { id: 'rules', label: '胜负与答疑' },
  { id: 'voice', label: '语音与聊天' },
] as const;

export type GuideTabId = (typeof GUIDE_TABS)[number]['id'];
