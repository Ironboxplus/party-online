/**
 * 联机平台多游戏清单与公共房间/成员领域模型。
 *
 * 严格平台边界：本文件不得包含任何具体游戏（如狼人杀）的私有字段或状态。
 */

import type {
  GameCatalogStatus,
  GameIntegrationMode,
  GamePluginMetadata,
  MediaCapabilities,
  MediaPolicy,
  MediaPolicyReason,
} from './plugin.js';

export const PLAYABLE_GAME_IDS = ['one-night-werewolf'] as const;
export type PlayableGameId = (typeof PLAYABLE_GAME_IDS)[number];

export type GameCatalogEntry = GamePluginMetadata;

export type VoicePolicyReason = MediaPolicyReason;
export type VoicePolicyState = MediaPolicy;

export const ONE_NIGHT_WEREWOLF_META: GamePluginMetadata = {
  id: 'one-night-werewolf',
  name: '三人一夜狼人杀',
  subtitle: '5 分钟一局 · 极速推理 · 实时语音',
  description:
    '三名玩家加三张中央底牌，在固定节奏的一夜行动后展开实时语音讨论与匿名投票，一局定胜负。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 3,
  maxPlayers: 3,
  recommendedPlayers: 3,
  estimatedMinutes: 5,
  supportsVoice: true,
  mediaCapabilities: {
    audio: true,
    video: false,
    screenShare: false,
    dataChannel: false,
  },
};

export const PLANNED_GAME_CATALOG: readonly GameCatalogEntry[] = [
  {
    id: 'noita-coop-mod',
    name: 'Noita 联机 Mod（规划中）',
    subtitle: '外部联机 Mod 形态 · 实时语音协同',
    description:
      '通过平台外部 Mod 桥接协议同步房间成员、种子与事件，提供开箱即用的低延迟语音通话。',
    status: 'planned',
    integrationMode: 'external-mod',
    minPlayers: 2,
    maxPlayers: 4,
    recommendedPlayers: 3,
    estimatedMinutes: 30,
    supportsVoice: true,
    mediaCapabilities: {
      audio: true,
      video: false,
      screenShare: false,
      dataChannel: true,
    },
  },
  {
    id: 'remote-couch-stream',
    name: '远程同屏串流（规划中）',
    subtitle: '远程串流与输入共享 · 音视频优先保障',
    description:
      '房主共享单机游戏画面，好友远程接入观看并轮流接管键鼠/手柄输入，弱网时自动保语音降画质。',
    status: 'planned',
    integrationMode: 'stream-input',
    minPlayers: 2,
    maxPlayers: 4,
    recommendedPlayers: 2,
    estimatedMinutes: 20,
    supportsVoice: true,
    mediaCapabilities: {
      audio: true,
      video: true,
      screenShare: true,
      dataChannel: true,
    },
  },
  {
    id: 'draw-and-guess',
    name: '你画我猜（规划中）',
    subtitle: '网页原生派对游戏 · 多人语音互动',
    description:
      '轻松有趣的轮流绘画与语音猜词聚会游戏，共用平台统一房间、重连恢复与低延迟语音层。',
    status: 'planned',
    integrationMode: 'web-native',
    minPlayers: 3,
    maxPlayers: 8,
    recommendedPlayers: 4,
    estimatedMinutes: 10,
    supportsVoice: true,
    mediaCapabilities: {
      audio: true,
      video: false,
      screenShare: false,
      dataChannel: false,
    },
  },
] as const;

export const GAME_CATALOG: readonly GameCatalogEntry[] = [
  ONE_NIGHT_WEREWOLF_META,
  ...PLANNED_GAME_CATALOG,
] as const;

export function isPlayableGameId(value: unknown): value is PlayableGameId {
  return (
    typeof value === 'string' &&
    (PLAYABLE_GAME_IDS as readonly string[]).includes(value)
  );
}

export function findGameCatalogEntry(gameId: string): GameCatalogEntry | undefined {
  return GAME_CATALOG.find((entry) => entry.id === gameId);
}

/**
 * 房间内对外公开的成员视图（与具体游戏无关）。
 * 严禁包含 recoveryToken 或任何游戏秘密身份。
 */
export interface PublicMemberView {
  readonly playerId: string;
  readonly nickname: string;
  readonly isHost: boolean;
  readonly isConnected: boolean;
  readonly isReady: boolean;
  readonly joinedAt: number;
  readonly voiceMutedByUser: boolean;
  readonly colorIndex: number;
}

/**
 * 房间级公共元信息（与具体游戏内部状态完全解耦）。
 */
export interface PublicRoomMeta {
  readonly roomCode: string;
  readonly gameId: string;
  readonly hostPlayerId: string;
  readonly members: PublicMemberView[];
  readonly voicePolicy: MediaPolicy;
}

export type {
  GameCatalogStatus,
  GameIntegrationMode,
  GamePluginMetadata,
  MediaCapabilities,
  MediaPolicy,
  MediaPolicyReason,
};
