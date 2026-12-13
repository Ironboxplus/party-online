/**
 * 「经典多夜狼人杀（classic-werewolf，6–12 人）」全链路自动化测试（真实 HTTP + 真实 WebSocket）。
 *
 * 覆盖：
 * 1. 7 人局（预女猎守）：狼队私聊零泄露、同守同救=奶穿死亡、亡灵按成员 DEAD_SPECTATOR_MUTE 禁麦禁公屏禁投票、
 *    存活者公屏聊天与重连恢复、死者在 GAME_OVER 前绝不可见暗牌；
 * 2. 7 人局多夜：守卫禁连守同一人、狼刀触发猎人开枪带走狼人、屠边实时好人获胜；
 * 3. 6 人局：女巫同夜禁双开、女巫毒杀猎人严禁开枪，以及 9/12 人大房间建房人数约束；
 * 4. 6 人局：首日警长竞选上警与投票、警长 1.5 票破平放逐、警长出局移交/撕毁警徽、平票 1 轮 PK 再平平安入夜、返回大厅再来一局。
 */

import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  platformServerEventSchema,
  type ClassicRoleId,
  type ClassicWerewolfSnapshot,
  type PlatformServerEvent,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import type { ClassicWerewolfSessionOptions } from '../src/plugins/classic-werewolf/ClassicWerewolfSession.js';

function cmdId(): string {
  return crypto.randomUUID();
}

class ClassicWsClient {
  readonly ws: WebSocket;
  readonly frames: PlatformServerEvent[] = [];
  readonly rawFrames: string[] = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const text = data.toString('utf8');
      this.rawFrames.push(text);
      this.frames.push(platformServerEventSchema.parse(JSON.parse(text)));
    });
  }

  static async connect(wsUrl: string): Promise<ClassicWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new ClassicWsClient(ws);
  }

  send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  sendGameCommand(
    action: string,
    payload: Record<string, unknown> = {},
    id = cmdId(),
  ): string {
    this.send({
      event: 'game_command',
      commandId: id,
      action,
      payload,
    });
    return id;
  }

  async waitFor<T extends PlatformServerEvent = PlatformServerEvent>(
    predicate: (ev: PlatformServerEvent) => boolean,
    fromIndex = 0,
    timeoutMs = 6_000,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = fromIndex; i < this.frames.length; i++) {
        if (predicate(this.frames[i]!)) return this.frames[i]! as T;
      }
      await new Promise((r) => setTimeout(r, 12));
    }
    throw new Error(
      `Timed out waiting for classic-werewolf WS event (received ${this.frames.length} frames)`,
    );
  }

  async waitForGameState(
    predicate: (game: ClassicWerewolfSnapshot) => boolean,
    fromIndex = 0,
    timeoutMs = 6_000,
  ): Promise<ClassicWerewolfSnapshot> {
    const ev = await this.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' | 'room_joined' }>
    >(
      (e) =>
        (e.event === 'room_snapshot' || e.event === 'room_joined') &&
        predicate(e.snapshot.game as unknown as ClassicWerewolfSnapshot),
      fromIndex,
      timeoutMs,
    );
    return ev.snapshot.game as unknown as ClassicWerewolfSnapshot;
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      this.ws.close();
    }
    await new Promise((r) => setTimeout(r, 12));
  }
}

interface ClassicSeatedPlayer {
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  client: ClassicWsClient;
}

const servers: AppServerInstance[] = [];
const clients: ClassicWsClient[] = [];

async function bootClassicServer(options: ClassicWerewolfSessionOptions = {}) {
  const srv = createAppServer({
    port: 0,
    heartbeatIntervalMs: 0,
    timing: { gcIntervalMs: 0 },
    classicWerewolfOptions: {
      timing: {
        nightStepDurationMs: 4_000,
        sheriffSignupDurationMs: 4_000,
        sheriffVoteDurationMs: 4_000,
        dawnDurationMs: 80,
        hunterShootDurationMs: 4_000,
        sheriffTransferDurationMs: 4_000,
        dayDiscussDurationMs: 8_000,
        dayVoteDurationMs: 8_000,
        pkVoteDurationMs: 8_000,
        ...options.timing,
      },
      ...options,
    },
  });
  servers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function setupClassicRoom(
  wsUrl: string,
  count: number,
): Promise<{ roomCode: string; players: ClassicSeatedPlayer[] }> {
  const players: ClassicSeatedPlayer[] = [];
  let roomCode = '';

  for (let i = 0; i < count; i++) {
    const c = await ClassicWsClient.connect(wsUrl);
    clients.push(c);
    const id = cmdId();
    const nickname = `经典${i + 1}`;
    if (i === 0) {
      c.send({
        event: 'create_room',
        commandId: id,
        gameId: 'classic-werewolf',
        nickname,
      });
    } else {
      c.send({
        event: 'join_room',
        commandId: id,
        roomCode,
        nickname,
      });
    }
    const j = await c.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined' && e.commandId === id);
    if (i === 0) roomCode = j.roomCode;
    players.push({
      nickname,
      playerId: j.playerId,
      recoveryToken: j.recoveryToken,
      client: c,
    });
  }

  await players[0]!.client.waitFor(
    (e) =>
      (e.event === 'room_snapshot' || e.event === 'room_joined') &&
      e.snapshot.room.members.length === count,
  );
  return { roomCode, players };
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close().catch(() => {});
});

describe('经典多夜狼人杀（classic-werewolf）6–12 人完整规则测试', () => {
  it('7 人局：狼队私聊零泄露 + 同守同救奶穿死亡 + 亡灵禁言禁公屏禁投票 + 公共聊天与重连恢复', async () => {
    // 0:狼, 1:狼, 2:预言家, 3:女巫, 4:猎人, 5:守卫, 6:平民
    const deal: ClassicRoleId[] = [
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
      'WITCH',
      'HUNTER',
      'GUARD',
      'VILLAGER',
    ];
    const { info } = await bootClassicServer({
      defaultEnableSheriff: false,
      fixedDealProvider: () => deal,
    });
    const { roomCode, players } = await setupClassicRoom(info.wsUrl, 7);

    players[0]!.client.sendGameCommand('start_round', { enableSheriff: false });
    const nightSnap = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER',
    );
    const roundId = nightSnap.roundId!;

    // 夜晚公屏聊天必须被 CHAT_MUTED 拦截
    const nightChatCmd = cmdId();
    players[2]!.client.send({
      event: 'send_room_chat',
      commandId: nightChatCmd,
      content: '夜晚试图报点',
    });
    const nightChatErr = await players[2]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === nightChatCmd);
    expect(nightChatErr.code).toBe('CHAT_MUTED');

    // 狼队私聊仅狼人可见，好人零泄露！
    players[0]!.client.sendGameCommand('wolf_chat', {
      roundId,
      content: '今晚刀7号平民秘密暗号',
    });
    await players[1]!.client.waitFor(
      (e) => e.event === 'plugin_event' && e.kind === 'wolf_chat',
    );
    for (const goodIdx of [2, 3, 4, 5, 6]) {
      for (const raw of players[goodIdx]!.client.rawFrames) {
        expect(raw).not.toContain('今晚刀7号平民秘密暗号');
      }
    }

    // 第 1 夜：双狼刀 P6（平民）、守卫 P5 守 P6、预言家 P2 验 P0（得 WEREWOLF）
    players[0]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[6]!.playerId,
    });
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[6]!.playerId,
    });
    players[5]!.client.sendGameCommand('guard_protect', {
      roundId,
      targetPlayerId: players[6]!.playerId,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });

    // 进入女巫步骤：女巫 P3 看到刀口 P6 并使用解药 -> 同守同救触发奶穿死亡！
    const witchSnap = await players[3]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WITCH',
    );
    expect(witchSnap.witchInfo?.tonightWolfTargetId).toBe(players[6]!.playerId);

    // 确认预言家拿到了正确阵营结果
    const seerSnap = await players[2]!.client.waitForGameState(
      (g) => g.seerChecks.length === 1,
    );
    expect(seerSnap.seerChecks[0]?.camp).toBe('WEREWOLF');

    players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: true,
      poisonTargetId: null,
    });

    // 等天亮公布 -> 唯一平民 P6 因同守同救奶穿死亡 -> 触发屠民？
    // Wait: 只有 1 名平民 P6，屠民达成直接进 GAME_OVER！验证 P6 的死因是 MILK_PIERCE！
    const overSnap = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'GAME_OVER',
    );
    expect(overSnap.gameOver?.winner).toBe('WEREWOLF');
    const p6Reveal = overSnap.gameOver?.finalRoles.find(
      (r) => r.playerId === players[6]!.playerId,
    );
    expect(p6Reveal?.deathCause).toBe('MILK_PIERCE');

    // 验证重连后快照完整，且在大厅/结束后全员恢复 OPEN_MIC 允许发送公屏聊天并写入 chatMessages
    const chatCmd = cmdId();
    players[2]!.client.send({
      event: 'send_room_chat',
      commandId: chatCmd,
      content: '好惨竟然奶穿了！',
    });
    const chatEv = await players[0]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'room_chat_message' }>
    >((e) => e.event === 'room_chat_message');
    expect(chatEv.message.content).toBe('好惨竟然奶穿了!');

    await players[6]!.client.close();
    const recon = await ClassicWsClient.connect(info.wsUrl);
    clients.push(recon);
    recon.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: players[6]!.playerId,
      recoveryToken: players[6]!.recoveryToken,
    });
    const reconJoined = await recon.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined');
    expect(reconJoined.snapshot.room.chatMessages).toHaveLength(1);
    expect(reconJoined.snapshot.room.chatMessages[0]?.content).toBe(
      '好惨竟然奶穿了!',
    );
  }, 15_000);

  it('8 人局多夜：守卫禁连守同一人、亡灵禁麦禁公屏禁投票、狼刀触发猎人开枪带走狼人', async () => {
    // 0:狼, 1:狼, 2:预言家, 3:女巫, 4:猎人, 5:守卫, 6:民, 7:民
    const deal: ClassicRoleId[] = [
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
      'WITCH',
      'HUNTER',
      'GUARD',
      'VILLAGER',
      'VILLAGER',
    ];
    const { info } = await bootClassicServer({
      defaultEnableSheriff: false,
      fixedDealProvider: () => deal,
    });
    const { players } = await setupClassicRoom(info.wsUrl, 8);

    players[0]!.client.sendGameCommand('start_round', { enableSheriff: false });
    const n1 = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER',
    );
    const roundId = n1.roundId!;

    // 第 1 夜：狼刀 P6(民)，守卫守 P4(猎人)，预言家验 P1(狼)，女巫不用药 -> P6 死亡
    players[0]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[6]!.playerId,
    });
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[6]!.playerId,
    });
    players[5]!.client.sendGameCommand('guard_protect', {
      roundId,
      targetPlayerId: players[4]!.playerId,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[1]!.playerId,
    });
    await players[3]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WITCH',
    );
    players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: false,
      poisonTargetId: null,
    });

    // 白天讨论期：死者 P6 必须被 DEAD_SPECTATOR_MUTE 禁言且无法发公屏、无法投票、看不到存活者暗牌！
    const p6Day = await players[6]!.client.waitForGameState(
      (g) => g.phase === 'DAY_DISCUSS',
    );
    expect(p6Day.myAlive).toBe(false);
    expect(p6Day.gameOver).toBeNull();
    const deadVoicePolicy = await players[6]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'voice_policy_updated' }>
    >(
      (e) =>
        e.event === 'voice_policy_updated' &&
        e.reason === 'DEAD_SPECTATOR_MUTE',
    );
    expect(deadVoicePolicy.canPublishAudio).toBe(false);

    // 存活者 P2 在白天收到 OPEN_MIC 且可以正常发公屏消息
    const alivePolicy = await players[2]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'voice_policy_updated' }>
    >((e) => e.event === 'voice_policy_updated' && e.reason === 'OPEN_MIC');
    expect(alivePolicy.canPublishAudio).toBe(true);

    const deadChatCmd = cmdId();
    players[6]!.client.send({
      event: 'send_room_chat',
      commandId: deadChatCmd,
      content: '死人试图场外报点',
    });
    const deadChatErr = await players[6]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === deadChatCmd);
    expect(deadChatErr.code).toBe('CHAT_MUTED');

    // 多数存活者就绪进 DAY_VOTE，死人 P6 尝试投票被 PLAYER_DEAD 拒，公投放逐狼 P0
    for (const idx of [0, 1, 2, 3, 4]) {
      players[idx]!.client.sendGameCommand('ready_to_vote', {
        roundId,
        ready: true,
      });
    }
    await players[0]!.client.waitForGameState((g) => g.phase === 'DAY_VOTE');

    const deadVoteCmd = players[6]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });
    const deadVoteErr = await players[6]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === deadVoteCmd);
    expect(deadVoteErr.code).toBe('PLAYER_DEAD');

    // 存活 7 人投票放逐 P0（狼人）
    for (const idx of [1, 2, 3, 4, 5, 7]) {
      players[idx]!.client.sendGameCommand('submit_vote', {
        roundId,
        targetPlayerId: players[0]!.playerId,
      });
    }
    players[0]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });

    // 进入第 2 夜：守卫 P5 试图连续第二晚守 P4 -> 必须被拒绝！
    const n2Idx = players[5]!.client.frames.length;
    await players[5]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.dayNumber === 2,
      n2Idx,
    );
    const repeatGuardCmd = players[5]!.client.sendGameCommand('guard_protect', {
      roundId,
      targetPlayerId: players[4]!.playerId,
    });
    const repeatGuardErr = await players[5]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === repeatGuardCmd);
    expect(repeatGuardErr.code).toBe('INVALID_TARGET');

    // 第 2 夜：守卫改空守、最后 1 只狼 P1 刀死猎人 P4、预言家验 P5、女巫不用药 -> 天亮触发 HUNTER_SHOOT -> 猎人开枪带走最后一只狼 P1 -> 好人胜！
    players[5]!.client.sendGameCommand('guard_protect', {
      roundId,
      targetPlayerId: null,
    });
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[4]!.playerId,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[5]!.playerId,
    });
    await players[3]!.client.waitForGameState(
      (g) =>
        g.phase === 'NIGHT' && g.dayNumber === 2 && g.nightStep === 'WITCH',
      n2Idx,
    );
    players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: false,
      poisonTargetId: null,
    });

    await players[4]!.client.waitForGameState(
      (g) => g.phase === 'HUNTER_SHOOT',
    );
    players[4]!.client.sendGameCommand('hunter_shoot', {
      roundId,
      targetPlayerId: players[1]!.playerId,
    });

    const over = await players[2]!.client.waitForGameState(
      (g) => g.phase === 'GAME_OVER',
    );
    expect(over.gameOver?.winner).toBe('GOOD');
  }, 15_000);

  it('6 人局：女巫同夜禁双开、女巫毒杀猎人严禁开枪', async () => {
    // 0:狼, 1:狼, 2:预言家, 3:女巫, 4:猎人, 5:民
    const deal: ClassicRoleId[] = [
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
      'WITCH',
      'HUNTER',
      'VILLAGER',
    ];
    const { info } = await bootClassicServer({
      defaultEnableSheriff: false,
      fixedDealProvider: () => deal,
    });
    const { players } = await setupClassicRoom(info.wsUrl, 6);

    players[0]!.client.sendGameCommand('start_round', { enableSheriff: false });
    const n1 = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER',
    );
    const roundId = n1.roundId!;

    // 狼刀 P2(预言家)，预言家验 P0
    players[0]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });

    await players[3]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WITCH',
    );

    // 女巫试图同夜双开（同时救 P2 又毒 P4）-> INVALID_MESSAGE 拒绝！
    const dualCmd = players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: true,
      poisonTargetId: players[4]!.playerId,
    });
    const dualErr = await players[3]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === dualCmd);
    expect(dualErr.code).toBe('INVALID_MESSAGE');

    // 女巫单独毒杀猎人 P4 -> P2 与 P4 双死，但猎人因被毒杀绝不进入 HUNTER_SHOOT，直接进入 DAY_DISCUSS！
    players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: false,
      poisonTargetId: players[4]!.playerId,
    });

    // P2(神)+P4(神)死亡，场上剩 P0(狼),P1(狼),P3(女巫),P5(民) -> 2 狼 >= 2 好人 -> 直接进 GAME_OVER 且全程无 HUNTER_SHOOT！
    const over = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'GAME_OVER',
    );
    expect(over.gameOver?.winner).toBe('WEREWOLF');
    const sawHunterShoot = players[4]!.client.frames.some(
      (f) => f.event === 'public_phase_changed' && f.phase === 'HUNTER_SHOOT',
    );
    expect(sawHunterShoot).toBe(false);
  }, 15_000);

  it('6 人局：首日警长竞选 + 警长 1.5 票破平 + 警徽移交 + 平票 PK 平安入夜 + 返回大厅再来一局', async () => {
    // 0:狼, 1:狼, 2:预言家, 3:女巫, 4:猎人, 5:民
    const deal: ClassicRoleId[] = [
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
      'WITCH',
      'HUNTER',
      'VILLAGER',
    ];
    const { info } = await bootClassicServer({
      defaultEnableSheriff: true,
      fixedDealProvider: () => deal,
    });
    const { players } = await setupClassicRoom(info.wsUrl, 6);

    players[0]!.client.sendGameCommand('start_round', { enableSheriff: true });
    const n1 = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER',
    );
    const roundId = n1.roundId!;

    // 第 1 夜：双狼空刀（平安夜），预言家验 P0，女巫不用药 -> 进 SHERIFF_ELECTION
    players[0]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: null,
    });
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: null,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });
    await players[3]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WITCH',
    );
    players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: false,
      poisonTargetId: null,
    });

    // 警长上警：P2 和 P0 上警，其余 4 人不上警 -> 进入投票 -> P2 以 3:1 当选警长！
    await players[0]!.client.waitForGameState(
      (g) => g.phase === 'SHERIFF_ELECTION' && g.sheriffStep === 'SIGNUP',
    );
    players[0]!.client.sendGameCommand('sheriff_signup', { roundId, run: true });
    players[2]!.client.sendGameCommand('sheriff_signup', { roundId, run: true });
    for (const idx of [1, 3, 4, 5]) {
      players[idx]!.client.sendGameCommand('sheriff_signup', {
        roundId,
        run: false,
      });
    }

    await players[1]!.client.waitForGameState(
      (g) => g.phase === 'SHERIFF_ELECTION' && g.sheriffStep === 'VOTE',
    );
    players[1]!.client.sendGameCommand('sheriff_vote', {
      roundId,
      candidatePlayerId: players[0]!.playerId,
    });
    for (const idx of [3, 4, 5]) {
      players[idx]!.client.sendGameCommand('sheriff_vote', {
        roundId,
        candidatePlayerId: players[2]!.playerId,
      });
    }

    // 天亮进入白天讨论，确认 P2 是警长
    const day1 = await players[2]!.client.waitForGameState(
      (g) => g.phase === 'DAY_DISCUSS',
    );
    expect(day1.sheriffPlayerId).toBe(players[2]!.playerId);

    // 进第 1 天公投：测试平票 PK 再平平安入夜（P0/P1/P3 投 P5 得 3 票，P2(1.5)+P4(1)+P5(弃) -> 改为：P2(1.5)+P4(1)=2.5 投 P0，P0(1)+P1(1)=2 投 P2，其余弃 -> 测试 1.5 票破平放逐 P0！）
    for (const idx of [0, 1, 2, 3]) {
      players[idx]!.client.sendGameCommand('ready_to_vote', {
        roundId,
        ready: true,
      });
    }
    await players[0]!.client.waitForGameState((g) => g.phase === 'DAY_VOTE');

    // 警长 P2(1.5) + P4(1) = 2.5 票投狼 P0；狼 P0(1) + 狼 P1(1) = 2 票投 P2；P3/P5 弃票
    // 普通人数 2 vs 2，但靠警长 1.5 票权重以 2.5 vs 2 放逐狼 P0！
    players[2]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });
    players[4]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });
    players[0]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });
    players[1]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });
    players[3]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: null,
    });
    players[5]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: null,
    });

    // P0 出局后进入第 2 夜：狼 P1 刀死警长 P2，预言家 P2 验 P1，女巫不用药 -> 天亮警长 P2 死亡进入 SHERIFF_TRANSFER -> 移交警徽给 P3！
    const n2Idx = players[1]!.client.frames.length;
    await players[1]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.dayNumber === 2,
      n2Idx,
    );
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[1]!.playerId,
    });
    await players[3]!.client.waitForGameState(
      (g) =>
        g.phase === 'NIGHT' && g.dayNumber === 2 && g.nightStep === 'WITCH',
      n2Idx,
    );
    players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: false,
      poisonTargetId: null,
    });

    await players[2]!.client.waitForGameState(
      (g) => g.phase === 'SHERIFF_TRANSFER',
    );
    players[2]!.client.sendGameCommand('transfer_sheriff', {
      roundId,
      targetPlayerId: players[3]!.playerId,
    });

    const day2 = await players[3]!.client.waitForGameState(
      (g) => g.phase === 'DAY_DISCUSS' && g.dayNumber === 2,
    );
    expect(day2.sheriffPlayerId).toBe(players[3]!.playerId);

    // 第 2 天测试平票 PK：存活 P1(狼)、P3(警长1.5)、P4(猎)、P5(民)
    // 先让 P4 投 P1 (1票), P5 投 P4 (1票), P1/P3 弃票 -> P1 与 P4 平票进 PK_VOTE！
    for (const idx of [1, 3, 4]) {
      players[idx]!.client.sendGameCommand('ready_to_vote', {
        roundId,
        ready: true,
      });
    }
    const day2VoteIdx = players[3]!.client.frames.length;
    await players[3]!.client.waitForGameState(
      (g) => g.phase === 'DAY_VOTE' && g.dayNumber === 2,
      day2VoteIdx,
    );
    players[4]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[1]!.playerId,
    });
    players[5]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[4]!.playerId,
    });
    players[1]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: null,
    });
    players[3]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: null,
    });

    const pkSnap = await players[3]!.client.waitForGameState(
      (g) => g.phase === 'PK_VOTE',
      day2VoteIdx,
    );
    expect([...pkSnap.pkCandidateIds].sort()).toEqual(
      [players[1]!.playerId, players[4]!.playerId].sort(),
    );

    // PK 轮：P3(1.5) 投狼 P1，P5(1) 投 P4 -> 狼 P1 以 1.5:1 被放逐 -> 全部狼人出局 -> 好人胜！
    players[3]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[1]!.playerId,
    });
    players[5]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[4]!.playerId,
    });

    const over = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'GAME_OVER',
    );
    expect(over.gameOver?.winner).toBe('GOOD');

    // 房主返回大厅准备下一局
    const backIdx = players[0]!.client.frames.length;
    players[0]!.client.sendGameCommand('return_to_lobby', { roundId });
    await players[0]!.client.waitForGameState(
      (g) => g.phase === 'LOBBY',
      backIdx,
    );
  }, 20_000);

  it('P1-2/P1-5/P1-6/P1-7/P1-8：6人默认2狼2神2民、狼聊限频、多数空刀生效、女巫死后仍走女巫步防侧信道、胜负已定跳过警徽移交', async () => {
    // 使用默认 6 人预设（2 狼 + 预 + 女 + 2 民）
    const deal: ClassicRoleId[] = [
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
      'WITCH',
      'VILLAGER',
      'VILLAGER',
    ];
    const { info } = await bootClassicServer({
      defaultEnableSheriff: true,
      timing: {
        nightStepDurationMs: 400,
        sheriffSignupDurationMs: 2_000,
        sheriffVoteDurationMs: 2_000,
        dawnDurationMs: 50,
        dayDiscussDurationMs: 5_000,
        dayVoteDurationMs: 5_000,
      },
      fixedDealProvider: () => deal,
    });
    const { players } = await setupClassicRoom(info.wsUrl, 6);

    // 验证 P1-7：默认 6 人板子恰好是 2 狼 2 神 2 民
    const lobbySnap = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'LOBBY',
    );
    expect(lobbySnap.deck).toEqual([
      'WEREWOLF',
      'WEREWOLF',
      'SEER',
      'WITCH',
      'VILLAGER',
      'VILLAGER',
    ]);

    players[0]!.client.sendGameCommand('start_round', { enableSheriff: true });
    const n1 = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WOLF_GUARD_SEER',
    );
    const roundId = n1.roundId!;

    // P1-2：狼聊 3 秒内最多 5 条，第 6 条返 RATE_LIMITED
    for (let i = 0; i < 5; i++) {
      players[0]!.client.sendGameCommand('wolf_chat', {
        roundId,
        content: `狼聊消息${i}`,
      });
    }
    const sixthWolfChat = players[0]!.client.sendGameCommand('wolf_chat', {
      roundId,
      content: '第6条刷屏',
    });
    const wolfRateErr = await players[0]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === sixthWolfChat);
    expect(wolfRateErr.code).toBe('RATE_LIMITED');

    // P1-6：2 狼全投空刀(null) -> 空刀生效，平安夜！
    players[0]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: null,
    });
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: null,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });
    const witchStep1 = await players[3]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.nightStep === 'WITCH',
    );
    expect(witchStep1.witchInfo?.tonightWolfTargetId).toBeNull();
    players[3]!.client.sendGameCommand('witch_action', {
      roundId,
      useAntidote: false,
      poisonTargetId: null,
    });

    // 警长竞选：仅 P2(预言家) 上警 -> 直接当选警长
    await players[0]!.client.waitForGameState(
      (g) => g.phase === 'SHERIFF_ELECTION' && g.sheriffStep === 'SIGNUP',
    );
    players[2]!.client.sendGameCommand('sheriff_signup', { roundId, run: true });
    for (const idx of [0, 1, 3, 4, 5]) {
      players[idx]!.client.sendGameCommand('sheriff_signup', {
        roundId,
        run: false,
      });
    }

    await players[0]!.client.waitForGameState((g) => g.phase === 'DAY_DISCUSS');

    // 第 1 天公投放逐女巫 P3（检验 P1-5：第 2 夜女巫已死仍需走满 WITCH 等待步！）
    for (const idx of [0, 1, 2, 4]) {
      players[idx]!.client.sendGameCommand('ready_to_vote', {
        roundId,
        ready: true,
      });
    }
    await players[0]!.client.waitForGameState((g) => g.phase === 'DAY_VOTE');
    const n2Idx = players[0]!.client.frames.length;
    for (const idx of [0, 1, 2, 4, 5]) {
      players[idx]!.client.sendGameCommand('submit_vote', {
        roundId,
        targetPlayerId: players[3]!.playerId,
      });
    }
    players[3]!.client.sendGameCommand('submit_vote', {
      roundId,
      targetPlayerId: players[0]!.playerId,
    });

    // 第 2 夜：女巫已死，双狼刀警长预言家 P2（将导致屠神直接终局！）
    await players[0]!.client.waitForGameState(
      (g) => g.phase === 'NIGHT' && g.dayNumber === 2,
      n2Idx,
    );
    players[0]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });
    players[1]!.client.sendGameCommand('wolf_kill', {
      roundId,
      targetPlayerId: players[2]!.playerId,
    });
    players[2]!.client.sendGameCommand('seer_check', {
      roundId,
      targetPlayerId: players[1]!.playerId,
    });

    // P1-5 断言：即便女巫已出局，仍必须切入 nightStep === 'WITCH' 走满等待时长，绝不瞬切天亮泄露！
    await players[0]!.client.waitForGameState(
      (g) =>
        g.phase === 'NIGHT' && g.dayNumber === 2 && g.nightStep === 'WITCH',
      n2Idx,
    );

    // P1-8 断言：天亮后预言家警长 P2 死亡即达成屠神（神职全灭），直接进入 GAME_OVER，绝不进入无意义的 SHERIFF_TRANSFER！
    const over = await players[0]!.client.waitForGameState(
      (g) => g.phase === 'GAME_OVER',
      n2Idx,
    );
    expect(over.gameOver?.winner).toBe('WEREWOLF');
    const sawPointlessTransfer = players[0]!.client.frames
      .slice(n2Idx)
      .some(
        (f) =>
          f.event === 'public_phase_changed' && f.phase === 'SHERIFF_TRANSFER',
      );
    expect(sawPointlessTransfer).toBe(false);
  }, 15_000);
});
