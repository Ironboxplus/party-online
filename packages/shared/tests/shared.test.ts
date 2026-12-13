import { describe, expect, it } from 'vitest';
import {
  DRAW_GUESS_CATEGORIES,
  DRAW_GUESS_WORDS,
  ERROR_CODES,
  ERROR_MESSAGES,
  GAME_CATALOG,
  GAME_INTEGRATION_MODES,
  GAME_PHASE_LABELS,
  NIGHT_PHASE_LABELS,
  PUBLIC_NIGHT_PHASE_ORDER,
  ROLE_DICTIONARY,
  SPYFALL_LOCATIONS,
  STANDARD_THREE_PLAYER_DECK,
  V1_ROLE_IDS,
  clientEventSchema,
  createMediaPolicy,
  derivePublicNightSchedule,
  drawStrokeSchema,
  findGameCatalogEntry,
  getErrorMessage,
  isPlayableGameId,
  normalizeCompactAnswer,
  normalizeComparableKey,
  normalizeUserText,
  platformServerEventSchema,
  serverEventSchema,
  validateDeckConfig,
  voiceTokenRequestSchema,
  voiceTokenResponseSchema,
  webrtcDashboardOverviewSchema,
} from '../src/index.js';

describe('GAME_CATALOG 多形态插件清单与 MediaPolicy', () => {
  it('内置开放 3 款可玩插件（狼人杀、谁是间谍、你画我猜），且清单覆盖全部 3 种游戏接入形态', () => {
    const playable = GAME_CATALOG.filter((item) => item.status === 'available');
    expect(playable.map((item) => item.id)).toEqual([
      'one-night-werewolf',
      'spyfall',
      'draw-guess',
    ]);
    const planned = GAME_CATALOG.filter((item) => item.status === 'planned');
    expect(planned.length).toBeGreaterThanOrEqual(2);

    const modesPresent = new Set(GAME_CATALOG.map((item) => item.integrationMode));
    for (const mode of GAME_INTEGRATION_MODES) {
      expect(modesPresent.has(mode)).toBe(true);
    }

    expect(isPlayableGameId('one-night-werewolf')).toBe(true);
    expect(isPlayableGameId('spyfall')).toBe(true);
    expect(isPlayableGameId('draw-guess')).toBe(true);
    expect(isPlayableGameId('noita-coop-mod')).toBe(false);
    expect(isPlayableGameId('remote-couch-stream')).toBe(false);
    expect(findGameCatalogEntry('one-night-werewolf')?.mediaCapabilities).toEqual({
      audio: true,
      video: false,
      screenShare: false,
      dataChannel: false,
    });
  });

  it('谁是间谍 24 个中文场景与你画我猜 120+ 词库及笔迹 Schema 完整合法', () => {
    expect(SPYFALL_LOCATIONS).toHaveLength(24);
    const locIds = new Set(SPYFALL_LOCATIONS.map((l) => l.id));
    expect(locIds.size).toBe(24);
    for (const loc of SPYFALL_LOCATIONS) {
      expect(loc.nameZh).toMatch(/[\u4e00-\u9fa5]/);
      expect(loc.rolesZh.length).toBeGreaterThanOrEqual(6);
      expect(new Set(loc.rolesZh).size).toBe(loc.rolesZh.length);
    }

    expect(DRAW_GUESS_WORDS.length).toBeGreaterThanOrEqual(120);
    expect(new Set(DRAW_GUESS_WORDS.map((w) => w.text)).size).toBe(
      DRAW_GUESS_WORDS.length,
    );
    for (const cat of DRAW_GUESS_CATEGORIES) {
      expect(DRAW_GUESS_WORDS.some((w) => w.category === cat)).toBe(true);
    }

    expect(
      drawStrokeSchema.safeParse({
        id: 's-1',
        tool: 'pen',
        color: '#FF5500',
        width: 4,
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.5, y: 0.8 },
        ],
      }).success,
    ).toBe(true);
    expect(
      drawStrokeSchema.safeParse({
        id: 's-bad',
        tool: 'pen',
        color: 'red',
        width: 4,
        points: [{ x: 1.5, y: 0 }],
      }).success,
    ).toBe(false);
  });

  it('createMediaPolicy 精确汇总 canPublish 兼容字段与细粒度音视频权限', () => {
    const muted = createMediaPolicy({
      canPublishAudio: false,
      canPublishVideo: false,
      canPublishScreen: false,
      reason: 'NIGHT_MUTE',
      updatedAt: 1000,
    });
    expect(muted.canPublish).toBe(false);
    expect(muted.canSubscribe).toBe(true);

    const streamHost = createMediaPolicy({
      canPublishAudio: true,
      canPublishVideo: false,
      canPublishScreen: true,
      reason: 'STREAM_HOST_ONLY',
      updatedAt: 2000,
    });
    expect(streamHost.canPublish).toBe(true);
    expect(streamHost.canPublishScreen).toBe(true);
    expect(streamHost.canPublishVideo).toBe(false);
  });

  it('协议支持通用 game_command 与平台级多插件快照校验', () => {
    expect(
      clientEventSchema.safeParse({
        event: 'game_command',
        commandId: 'cmd-plugin-1',
        action: 'sync_mod_seed',
        payload: { seed: 42 },
      }).success,
    ).toBe(true);

    expect(
      platformServerEventSchema.safeParse({
        event: 'room_snapshot',
        snapshot: {
          stateVersion: 2,
          serverTime: 1000,
          room: {
            roomCode: 'AB23',
            gameId: 'custom-mod-game',
            hostPlayerId: 'p-1',
            members: [],
            voicePolicy: createMediaPolicy({
              canPublishAudio: true,
              reason: 'OPEN_MIC',
              updatedAt: 1000,
            }),
          },
          game: { phase: 'ACTIVE', seed: 42 },
        },
      }).success,
    ).toBe(true);
  });
});

describe('中文角色词典、阶段名称与错误文案', () => {
  it('覆盖全部 5 种首版基础角色且全为中文名称与说明', () => {
    expect(V1_ROLE_IDS).toEqual([
      'WEREWOLF',
      'SEER',
      'ROBBER',
      'TROUBLEMAKER',
      'VILLAGER',
    ]);
    for (const roleId of V1_ROLE_IDS) {
      const def = ROLE_DICTIONARY[roleId];
      expect(def.nameZh).toMatch(/[\u4e00-\u9fa5]/);
      expect(def.summaryZh).toMatch(/[\u4e00-\u9fa5]/);
      expect(def.nightInstructionZh).toMatch(/[\u4e00-\u9fa5]/);
    }
    expect(GAME_PHASE_LABELS.LOBBY).toBe('准备大厅');
    expect(NIGHT_PHASE_LABELS.PHASE_WEREWOLVES).toBe('狼人回合');
  });

  it('100% 错误码均映射为中文，无英文兜底漏出', () => {
    for (const code of ERROR_CODES) {
      const message = getErrorMessage(code);
      expect(message).toBe(ERROR_MESSAGES[code]);
      expect(message.length).toBeGreaterThan(2);
      expect(message).toMatch(/[\u4e00-\u9fa5]/);
      // 不含常见英文错误句式
      expect(message).not.toMatch(/^(Error|Invalid|Room not found|Unauthorized)/i);
    }
  });
});

describe('6 牌规则配置与固定公开夜晚日程', () => {
  it('标准 6 牌通过校验并产出固定 4 阶段公开日程', () => {
    expect(STANDARD_THREE_PLAYER_DECK).toHaveLength(6);
    expect(validateDeckConfig(STANDARD_THREE_PLAYER_DECK, 3)).toEqual({
      valid: true,
      errorCode: null,
      errorMessage: null,
    });
    expect(derivePublicNightSchedule(STANDARD_THREE_PLAYER_DECK)).toEqual([
      ...PUBLIC_NIGHT_PHASE_ORDER,
    ]);
  });

  it('拒绝人数不符、牌数不对、无狼人或超过单角色上限的配置', () => {
    expect(validateDeckConfig(STANDARD_THREE_PLAYER_DECK, 2).errorCode).toBe(
      'INVALID_PLAYER_COUNT',
    );
    expect(validateDeckConfig(['WEREWOLF', 'SEER', 'ROBBER'], 3).errorCode).toBe(
      'INVALID_ROLE_CONFIG',
    );
    expect(
      validateDeckConfig(
        ['SEER', 'ROBBER', 'TROUBLEMAKER', 'VILLAGER', 'VILLAGER', 'VILLAGER'],
        3,
      ).errorCode,
    ).toBe('INVALID_ROLE_CONFIG');
    expect(
      validateDeckConfig(
        ['WEREWOLF', 'SEER', 'SEER', 'ROBBER', 'TROUBLEMAKER', 'VILLAGER'],
        3,
      ).errorCode,
    ).toBe('INVALID_ROLE_CONFIG');
  });
});

describe('Zod v4 协议 Schema 边界校验', () => {
  it('规范化 roomCode 与 nickname，并强制要求 commandId / roundId / phaseId', () => {
    const createParsed = clientEventSchema.safeParse({
      event: 'create_room',
      commandId: 'cmd-1',
      nickname: '  阿明  ',
    });
    expect(createParsed.success).toBe(true);
    if (createParsed.success && createParsed.data.event === 'create_room') {
      expect(createParsed.data.nickname).toBe('阿明');
      expect(createParsed.data.gameId).toBe('one-night-werewolf');
    }

    const joinParsed = clientEventSchema.safeParse({
      event: 'join_room',
      commandId: 'cmd-2',
      roomCode: ' ab23 ',
      nickname: '小红',
    });
    expect(joinParsed.success).toBe(true);
    if (joinParsed.success && joinParsed.data.event === 'join_room') {
      expect(joinParsed.data.roomCode).toBe('AB23');
    }

    // 缺少 commandId 被拒
    expect(
      clientEventSchema.safeParse({
        event: 'start_game',
      }).success,
    ).toBe(false);

    // 夜晚行动缺少 roundId 或 phaseId 被拒
    expect(
      clientEventSchema.safeParse({
        event: 'submit_night_action',
        commandId: 'cmd-3',
        action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_0' },
      }).success,
    ).toBe(false);

    // 合法孤狼查验通过
    expect(
      clientEventSchema.safeParse({
        event: 'submit_night_action',
        commandId: 'cmd-4',
        roundId: 'round-1',
        phaseId: 'PHASE_WEREWOLVES',
        action: { actionType: 'LONE_WOLF_PEEK', targetSeatId: 'CENTER_1' },
      }).success,
    ).toBe(true);
  });

  it('拒绝空白昵称、纯隐形字符昵称、含混淆字符房间码与未知角色', () => {
    expect(
      clientEventSchema.safeParse({
        event: 'create_room',
        commandId: 'cmd-1',
        nickname: '   ',
      }).success,
    ).toBe(false);

    // 仅含零宽空格与 BiDi 覆盖符的伪装昵称必须被拒
    expect(
      clientEventSchema.safeParse({
        event: 'create_room',
        commandId: 'cmd-1b',
        nickname: '\u200B\u202E\uFEFF',
      }).success,
    ).toBe(false);

    // normalizeUserText 剥离零宽字符与 BiDi 控制符，防同名伪装与防剧透绕过
    expect(normalizeUserText('  阿\u200B\u202E明  ')).toBe('阿明');
    expect(normalizeComparableKey('阿\u200B明')).toBe(
      normalizeComparableKey('阿明'),
    );
    expect(normalizeCompactAnswer('大\u200B 熊\u202E猫')).toBe('大熊猫');

    // 0/O/I/1 不在合法房间码字符集
    expect(
      clientEventSchema.safeParse({
        event: 'join_room',
        commandId: 'cmd-2',
        roomCode: '0O1I',
        nickname: '测试',
      }).success,
    ).toBe(false);

    // 扩展角色 MINION 不允许进入首版协议
    expect(
      clientEventSchema.safeParse({
        event: 'update_role_config',
        commandId: 'cmd-3',
        roleIds: ['WEREWOLF', 'MINION', 'SEER', 'ROBBER', 'TROUBLEMAKER', 'VILLAGER'],
      }).success,
    ).toBe(false);
  });

  it('校验语音令牌请求与响应 Schema 及公开阶段广播结构', () => {
    expect(
      voiceTokenRequestSchema.safeParse({
        playerId: 'p-1',
        recoveryToken: 'token-1234567890abcdef',
      }).success,
    ).toBe(true);

    expect(
      voiceTokenRequestSchema.safeParse({
        playerId: 'p-1',
        recoveryToken: 'short',
      }).success,
    ).toBe(false);

    expect(
      voiceTokenResponseSchema.safeParse({
        url: 'ws://127.0.0.1:7880',
        token: 'jwt-token-sample',
        roomName: 'room-ab23',
        identity: 'p-1',
        expiresAt: 1_700_000_600_000,
        canPublish: true,
        iceServers: [
          {
            urls: ['stun:stun.example.com:3478'],
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      serverEventSchema.safeParse({
        event: 'public_phase_changed',
        roundId: 'round-1',
        phase: 'NIGHT',
        nightPhaseId: 'PHASE_WEREWOLVES',
        nightPhaseIndex: 0,
        phaseStartedAt: 1000,
        phaseEndsAt: 13000,
      }).success,
    ).toBe(true);

    expect(
      webrtcDashboardOverviewSchema.safeParse({
        timestamp: 1_700_000_000_000,
        serverUptimeSec: 42,
        voiceEnabled: true,
        authRequired: false,
        activeGameRooms: 1,
        totalConnectedPlayers: 3,
        sfuReachable: true,
        sfuRoomsCount: 1,
        sfuTotalParticipants: 3,
        sfuTotalPublishedTracks: 3,
        webhookBackstopCount: 0,
        policyEnforcementCount: 2,
        rooms: [
          {
            roomCode: 'AB23',
            gameId: 'one-night-werewolf',
            gameNameZh: '三人一夜狼人杀',
            phase: 'DAY',
            memberCount: 3,
            connectedMemberCount: 3,
            mediaPolicy: createMediaPolicy({
              canPublishAudio: true,
              reason: 'OPEN_MIC',
              updatedAt: 1_700_000_000_000,
            }),
            livekitRoomName: 'room-ab23',
            sfuActive: true,
            members: [
              {
                playerId: 'p-1',
                nickname: '阿明',
                isConnected: true,
                isHost: true,
                voiceMutedByUser: false,
                colorIndex: 0,
              },
            ],
            sfuParticipants: [
              {
                identity: 'p-1',
                nickname: '阿明',
                isConnected: true,
                state: 'ACTIVE',
                canPublish: true,
                canPublishSources: ['microphone'],
                trackCount: 1,
                activeAudioTracks: 1,
                mutedAudioTracks: 0,
                joinedAt: 1_700_000_000_000,
              },
            ],
          },
        ],
        recentEvents: [
          {
            id: 'ev-1',
            at: 1_700_000_000_000,
            roomCode: 'AB23',
            kind: 'policy_enforced',
            summaryZh: '已同步房间语音权限（允许发言）',
            canPublish: true,
            affectedCount: 3,
          },
        ],
      }).success,
    ).toBe(true);
  });
});
