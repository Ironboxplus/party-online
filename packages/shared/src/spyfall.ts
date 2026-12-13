/**
 * 「谁是间谍（Spyfall）」共享领域定义：
 * - 24 个精心设计的中文趣味场景与 6–8 个专属中文职业；
 * - 阶段、命令载荷与零泄露玩家快照类型。
 */

import { z } from 'zod';
import type { GamePluginMetadata } from './plugin.js';

export const SPYFALL_GAME_ID = 'spyfall' as const;

export const SPYFALL_META: GamePluginMetadata = {
  id: SPYFALL_GAME_ID,
  name: '谁是间谍',
  subtitle: '3–8 人 · 语音审讯 · 间谍猜地反杀',
  description:
    '除 1 名间谍外全员共享秘密场景与专属职业，在自由语音互相试探中揪出间谍，或由间谍识破真实地点完成逆转反杀。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 3,
  maxPlayers: 8,
  recommendedPlayers: 5,
  estimatedMinutes: 8,
  supportsVoice: true,
  mediaCapabilities: {
    audio: true,
    video: false,
    screenShare: false,
    dataChannel: false,
  },
};

export interface SpyfallLocation {
  readonly id: string;
  readonly nameZh: string;
  readonly rolesZh: readonly string[];
}

export interface SpyfallLocationSummary {
  readonly id: string;
  readonly nameZh: string;
}

export const SPYFALL_LOCATIONS: readonly SpyfallLocation[] = [
  {
    id: 'hotpot-restaurant',
    nameZh: '火锅店',
    rolesZh: [
      '掌勺大厨',
      '甩面师傅',
      '端锅服务员',
      '收银员',
      '只吃清汤的食客',
      '自带麻酱的老饕',
      '催单外卖骑手',
      '底料研发师',
    ],
  },
  {
    id: 'space-station',
    nameZh: '空间站',
    rolesZh: [
      '任务指令长',
      '出舱宇航员',
      '机械臂工程师',
      '太空植物学家',
      '地面通信官',
      '睡眠舱维护员',
      '太空游客',
      '补给舱管理员',
    ],
  },
  {
    id: 'escape-room',
    nameZh: '密室逃脱',
    rolesZh: [
      'NPC 扮鬼演员',
      '机关维修师',
      '对讲机场控',
      '胆小尖叫玩家',
      '解谜推理大神',
      '前台寄存员',
      '密室剧本设计师',
      '跟拍剪辑师',
    ],
  },
  {
    id: 'submarine',
    nameZh: '海底潜艇',
    rolesZh: [
      '潜艇艇长',
      '声呐监听员',
      '动力舱工程师',
      '深潜导航员',
      '潜艇炊事员',
      '鱼雷舱技师',
      '海洋生物学家',
      '随艇军医',
    ],
  },
  {
    id: 'emergency-room',
    nameZh: '医院急诊',
    rolesZh: [
      '主治急诊医生',
      '分诊台护士',
      '救护车司机',
      '心电图技师',
      '焦急的家属',
      '挂号收费员',
      '夜班保安',
      '实习规培生',
    ],
  },
  {
    id: 'magic-academy',
    nameZh: '魔法学院',
    rolesZh: [
      '白胡子校长',
      '魔药课教授',
      '飞行扫帚教练',
      '禁书区管理员',
      '炼金术助教',
      '爱闯祸的新生',
      '猫头鹰邮差',
      '决斗社裁判',
    ],
  },
  {
    id: 'cruise-deck',
    nameZh: '游轮甲板',
    rolesZh: [
      '远洋船长',
      '甲板救生员',
      '自助餐厅主厨',
      '驻唱乐手',
      '豪华套房管家',
      '晕船的乘客',
      '随船摄影师',
      '甲板娱乐主持',
    ],
  },
  {
    id: 'film-set',
    nameZh: '剧组片场',
    rolesZh: [
      '总导演',
      '掌机摄影师',
      '武术替身',
      '场记打板员',
      '化妆造型师',
      '灯光师',
      '群众演员',
      '盒饭后勤组长',
    ],
  },
  {
    id: 'ancient-tomb',
    nameZh: '古墓考古',
    rolesZh: [
      '考古领队',
      '文物修复师',
      '洛阳铲技工',
      '三维测绘员',
      '古文字教授',
      '墓道安保',
      '纪录片导演',
      '营地炊事员',
    ],
  },
  {
    id: 'late-night-bbq',
    nameZh: '深夜烧烤摊',
    rolesZh: [
      '烤串老板',
      '炭火学徒',
      '冰啤推销员',
      '加班程序员',
      '失恋食客',
      '街头吉他歌手',
      '代驾司机',
      '夜班巡逻员',
    ],
  },
  {
    id: 'polar-station',
    nameZh: '极地科考站',
    rolesZh: [
      '科考站站长',
      '冰芯钻探员',
      '气象观测员',
      '企鹅研究员',
      '破冰船联络官',
      '极地厨师',
      '雪地车机械师',
      '随队队医',
    ],
  },
  {
    id: 'airliner-cabin',
    nameZh: '客机机舱',
    rolesZh: [
      '执飞机长',
      '头等舱乘务长',
      '空中安全员',
      '恐高乘客',
      '商务出差客',
      '哄娃家长',
      '乘务实习生',
      '免税品推销员',
    ],
  },
  {
    id: 'bank-vault',
    nameZh: '银行金库',
    rolesZh: [
      '金库主管',
      '武装押运保安',
      '柜台大堂经理',
      '监控室值班员',
      '保险箱租客',
      '点钞机维修工',
      '外部审计员',
      '押运车司机',
    ],
  },
  {
    id: 'hotspring-inn',
    nameZh: '温泉旅馆',
    rolesZh: [
      '温泉老板娘',
      '搓澡师傅',
      '前台接待员',
      '温泉料理主厨',
      '度假汤客',
      '锅炉房技工',
      '茶室茶艺师',
      '布草管理员',
    ],
  },
  {
    id: 'last-subway',
    nameZh: '地铁末班车',
    rolesZh: [
      '列车司机',
      '车厢巡检保安',
      '睡过站上班族',
      '夜归大学生',
      '背大提琴乐手',
      '末班保洁员',
      '站台调度员',
      '夜游打卡博主',
    ],
  },
  {
    id: 'haunted-house',
    nameZh: '游乐园鬼屋',
    rolesZh: [
      '丧尸群演',
      '恐怖音效师',
      '入口检票员',
      '特效化妆师',
      '蒙眼缩团游客',
      '淡定探店博主',
      '安全出口保安',
      '道具机关技师',
    ],
  },
  {
    id: 'university-study-room',
    nameZh: '大学自习室',
    rolesZh: [
      '早起占座考研党',
      '打瞌睡本科生',
      '自习室管理员',
      '偷吃零食的同学',
      '戴降噪耳机学霸',
      '空调维修师傅',
      '查勤辅导员',
      '代课签到同学',
    ],
  },
  {
    id: 'music-festival-backstage',
    nameZh: '音乐节后台',
    rolesZh: [
      '乐队主唱',
      '现场调音师',
      '吉他设备技师',
      '舞台总监督',
      '贴身安保',
      '乐队经纪人',
      '后台茶歇助理',
      '视觉跟拍导演',
    ],
  },
  {
    id: 'pet-hospital',
    nameZh: '宠物医院',
    rolesZh: [
      '主治兽医',
      '宠物美容师',
      '前台登记员',
      '抱橘猫的主人',
      '带二哈体检的主人',
      'B 超影像技师',
      '住院部护理员',
      '宠物营养师',
    ],
  },
  {
    id: 'snow-gondola',
    nameZh: '雪山缆车',
    rolesZh: [
      '缆车操作员',
      '单板滑雪教练',
      '雪场救援队员',
      '拍照打卡游客',
      '恐高尖叫乘客',
      '索道检修工',
      '山顶热饮摊主',
      '雪具租赁员',
    ],
  },
  {
    id: 'fire-station',
    nameZh: '消防站',
    rolesZh: [
      '消防中队长',
      '云梯车驾驶员',
      '搜救犬训导员',
      '接警调度员',
      '器材装备技师',
      '消防宣传员',
      '参观的小学生',
      '后勤炊事班长',
    ],
  },
  {
    id: 'space-launch-site',
    nameZh: '航天发射场',
    rolesZh: [
      '发射总指挥',
      '推进剂加注师',
      '倒计时播报员',
      '雷达测控工程师',
      '气象保障专家',
      '发射塔巡检员',
      '观礼台记者',
      '外围警戒哨兵',
    ],
  },
  {
    id: 'museum-night-watch',
    nameZh: '博物馆夜巡',
    rolesZh: [
      '夜班保安队长',
      '古画策展人',
      '温湿度监控员',
      '安防系统技师',
      '闭馆清场讲解员',
      '夜班保洁',
      '迷路滞留游客',
      '保险理赔评估员',
    ],
  },
  {
    id: 'cyber-cafe',
    nameZh: '赛博网吧',
    rolesZh: [
      '通宵网管',
      '五排开黑队长',
      '冲分代练大神',
      '吧台调饮师',
      '显卡硬件维修师',
      '泡面追剧顾客',
      '电竞青训生',
      '收银前台',
    ],
  },
] as const;

export const SPYFALL_LOCATION_SUMMARIES: readonly SpyfallLocationSummary[] =
  SPYFALL_LOCATIONS.map(({ id, nameZh }) => ({ id, nameZh }));

export function findSpyfallLocation(id: string): SpyfallLocation | undefined {
  return SPYFALL_LOCATIONS.find((loc) => loc.id === id);
}

export const SPYFALL_PHASES = [
  'LOBBY',
  'DISCUSSING',
  'ACCUSING',
  'FINAL_VOTE',
  'SPY_LAST_GUESS',
  'RESOLUTION',
] as const;

export type SpyfallPhase = (typeof SPYFALL_PHASES)[number];

export const SPYFALL_PHASE_LABELS: Record<SpyfallPhase, string> = {
  LOBBY: '准备大厅',
  DISCUSSING: '自由审讯',
  ACCUSING: '指认表决',
  FINAL_VOTE: '终局指认',
  SPY_LAST_GUESS: '间谍反杀时刻',
  RESOLUTION: '真相揭晓',
};

export type SpyfallWinner = 'SPY' | 'CIVILIANS';

export interface SpyfallAccusationView {
  readonly accuserPlayerId: string;
  readonly accuserNickname: string;
  readonly targetPlayerId: string;
  readonly targetNickname: string;
  readonly eligibleVoterIds: readonly string[];
  readonly agreedPlayerIds: readonly string[];
  readonly disagreedPlayerIds: readonly string[];
  readonly endsAt: number;
}

export interface SpyfallResolutionRole {
  readonly playerId: string;
  readonly nickname: string;
  readonly isSpy: boolean;
  readonly occupationZh: string;
}

export interface SpyfallResolution {
  readonly roundId: string;
  readonly winner: SpyfallWinner;
  readonly winReasonZh: string;
  readonly realLocation: SpyfallLocationSummary;
  readonly spyPlayerId: string;
  readonly spyNickname: string;
  readonly guessedLocation: SpyfallLocationSummary | null;
  readonly accusedPlayerId: string | null;
  readonly allRoles: readonly SpyfallResolutionRole[];
}

export interface SpyfallSnapshot {
  readonly phase: SpyfallPhase;
  readonly roundId: string | null;
  readonly phaseStartedAt: number | null;
  readonly phaseEndsAt: number | null;
  readonly discussionRemainingMs: number | null;
  readonly candidateLocations: readonly SpyfallLocationSummary[];
  readonly myPlayerId: string;
  readonly myRole: 'SPY' | 'CIVILIAN' | null;
  /** 仅好人可见真实场景；间谍恒为 null（直至 RESOLUTION 才在 resolution.realLocation 公开） */
  readonly myLocation: SpyfallLocationSummary | null;
  readonly myOccupationZh: string | null;
  readonly myAccusationUsed: boolean;
  readonly activeAccusation: SpyfallAccusationView | null;
  readonly finalVoteLockedPlayerIds: readonly string[];
  readonly myFinalVoteTargetId: string | null;
  readonly resolution: SpyfallResolution | null;
  readonly [key: string]: unknown;
}

// ============================================================
// Spyfall 命令载荷 Zod Schema
// ============================================================

export const spyfallStartRoundPayloadSchema = z.object({
  discussionDurationMs: z.number().int().min(5_000).max(900_000).optional(),
});

export const spyfallStartAccusationPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128),
});

export const spyfallCastAccusationVotePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  agree: z.boolean(),
});

export const spyfallSubmitFinalVotePayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  targetPlayerId: z.string().trim().min(1).max(128),
});

export const spyfallSpyGuessPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
  locationId: z.string().trim().min(1).max(64),
});

export const spyfallReturnToLobbyPayloadSchema = z.object({
  roundId: z.string().trim().min(1).max(128),
});
