/**
 * 联机平台多游戏清单与公共房间/成员领域模型。
 *
 * 严格平台边界：本文件不得包含任何具体游戏（如狼人杀/间谍/画猜）的私有运行时状态。
 */

import { AVALON_META } from './avalon.js';
import { BUBBLE_BATTLE_META } from './bubble-battle.js';
import { CLASSIC_WEREWOLF_META } from './classic-werewolf.js';
import { DRAW_GUESS_META } from './draw-guess.js';
import { MEGA_MINESWEEPER_META } from './mega-minesweeper.js';
import type {
  GameCatalogStatus,
  GameIntegrationMode,
  GamePluginMetadata,
  MediaCapabilities,
  MediaPolicy,
  MediaPolicyReason,
} from './plugin.js';
import { SPYFALL_META } from './spyfall.js';

export const PLAYABLE_GAME_IDS = [
  'one-night-werewolf',
  'classic-werewolf',
  'avalon',
  'bubble-battle',
  'mega-minesweeper',
  'spyfall',
  'draw-guess',
] as const;
export type PlayableGameId = (typeof PLAYABLE_GAME_IDS)[number];

export type GameCatalogEntry = GamePluginMetadata;

export type VoicePolicyReason = MediaPolicyReason;
export type VoicePolicyState = MediaPolicy;

export interface RoomChatMessageView {
  readonly id: string;
  readonly playerId: string;
  readonly nickname: string;
  readonly colorIndex: number;
  readonly content: string;
  readonly sentAt: number;
}

export const ONE_NIGHT_WEREWOLF_META: GamePluginMetadata = {
  id: 'one-night-werewolf',
  name: '一夜终极狼人杀',
  subtitle: '3–10 人 · 固定夜序 · 极速推理',
  description:
    '3 至 10 名玩家加 3 张中央底牌，支持狼人/爪牙/守夜人/预言家/强盗/捣蛋鬼/酒鬼/失眠者/皮匠/猎人，一夜行动后实时语音推理一局定胜负。',
  status: 'available',
  integrationMode: 'web-native',
  minPlayers: 3,
  maxPlayers: 10,
  recommendedPlayers: 5,
  estimatedMinutes: 6,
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
] as const;

export const GAME_CATALOG: readonly GameCatalogEntry[] = [
  ONE_NIGHT_WEREWOLF_META,
  CLASSIC_WEREWOLF_META,
  AVALON_META,
  BUBBLE_BATTLE_META,
  MEGA_MINESWEEPER_META,
  SPYFALL_META,
  DRAW_GUESS_META,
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
export interface BotThoughtEntryView {
  readonly id: string;
  readonly playerId: string;
  readonly nickname: string;
  readonly phase: string;
  readonly thought: string;
  readonly at: number;
}

export interface PublicMemberView {
  readonly playerId: string;
  readonly nickname: string;
  readonly isHost: boolean;
  readonly isConnected: boolean;
  readonly isReady: boolean;
  readonly joinedAt: number;
  readonly voiceMutedByUser: boolean;
  readonly colorIndex: number;
  readonly isBot?: boolean;
  readonly botDifficulty?: 'rookie' | 'normal' | 'master';
  readonly botPersonaLabel?: string;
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
  readonly chatMessages?: RoomChatMessageView[];
  readonly botThoughts?: BotThoughtEntryView[];
}

export type {
  GameCatalogStatus,
  GameIntegrationMode,
  GamePluginMetadata,
  MediaCapabilities,
  MediaPolicy,
  MediaPolicyReason,
};
