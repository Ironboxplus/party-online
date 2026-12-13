/**
 * 「你画我猜（draw-guess）」插件全链路自动化测试（真实 HTTP + 真实 WebSocket，零 mock）。
 *
 * 覆盖：
 * 1. 零剧透审计（非画手 WS 帧绝不含候选词与当前答案词；含答案子串的未命中猜测自动打码；猜中公告不泄露答案；过半时间揭示字数与类别提示）；
 * 2. 非画手禁画、画手禁猜、已猜中禁重复得分；
 * 3. 实时矢量笔迹增量广播、撤销与清屏，以及观众中途断线重连 100% 恢复完整画布笔迹；
 * 4. 竞速计分梯度（先猜中得分严格高于后猜中）、全员猜中提前进 TURN_REVEAL、完整多轮排行榜（GAME_OVER）与 return_to_lobby 再来一局。
 */

import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  DRAW_GUESS_WORDS,
  platformServerEventSchema,
  type DrawGuessSnapshot,
  type DrawStroke,
  type PlatformServerEvent,
} from '@online/shared';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import type { DrawGuessSessionOptions } from '../src/plugins/draw-guess/DrawGuessSession.js';

function cmdId(): string {
  return crypto.randomUUID();
}

function makeStroke(id: string, color = '#FF5500'): DrawStroke {
  return {
    id,
    tool: 'pen',
    color,
    width: 4,
    points: [
      { x: 0.1, y: 0.15 },
      { x: 0.45, y: 0.6 },
      { x: 0.85, y: 0.25 },
    ],
  };
}

class DrawGuessWsClient {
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

  static async connect(wsUrl: string): Promise<DrawGuessWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return new DrawGuessWsClient(ws);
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
    timeoutMs = 5_000,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = fromIndex; i < this.frames.length; i++) {
        const frame = this.frames[i]!;
        if (predicate(frame)) return frame as T;
      }
      await new Promise((r) => setTimeout(r, 12));
    }
    throw new Error(
      `Timed out waiting for DrawGuess WS event (received ${this.frames.length} frames)`,
    );
  }

  async waitForPhase(
    phase: DrawGuessSnapshot['phase'],
    fromIndex = 0,
    timeoutMs = 5_000,
  ): Promise<DrawGuessSnapshot> {
    const ev = await this.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' | 'room_joined' }>
    >(
      (e) =>
        (e.event === 'room_snapshot' || e.event === 'room_joined') &&
        e.snapshot.game.phase === phase,
      fromIndex,
      timeoutMs,
    );
    return ev.snapshot.game as unknown as DrawGuessSnapshot;
  }

  async close(): Promise<void> {
    if (
      this.ws.readyState === WebSocket.OPEN ||
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      this.ws.close();
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

interface JoinedDrawPlayer {
  readonly nickname: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  client: DrawGuessWsClient;
}

const servers: AppServerInstance[] = [];
const clients: DrawGuessWsClient[] = [];

async function bootDrawGuessServer(
  drawGuessOptions: DrawGuessSessionOptions = {},
) {
  const srv = createAppServer({
    port: 0,
    heartbeatIntervalMs: 0,
    timing: { gcIntervalMs: 0 },
    drawGuessOptions: {
      timing: {
        chooseWordDurationMs: 5_000,
        drawDurationMs: 5_000,
        turnRevealDurationMs: 250,
        ...drawGuessOptions.timing,
      },
      ...drawGuessOptions,
    },
  });
  servers.push(srv);
  const info = await srv.start();
  return { srv, info };
}

async function setupDrawGuessRoom(
  wsUrl: string,
  nicknames: readonly string[],
): Promise<{ roomCode: string; players: JoinedDrawPlayer[] }> {
  const players: JoinedDrawPlayer[] = [];
  let roomCode = '';

  for (let i = 0; i < nicknames.length; i++) {
    const c = await DrawGuessWsClient.connect(wsUrl);
    clients.push(c);
    const id = cmdId();
    if (i === 0) {
      c.send({
        event: 'create_room',
        commandId: id,
        gameId: 'draw-guess',
        nickname: nicknames[i],
      });
    } else {
      c.send({
        event: 'join_room',
        commandId: id,
        roomCode,
        nickname: nicknames[i],
      });
    }
    const joined = await c.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined' && e.commandId === id);
    if (i === 0) roomCode = joined.roomCode;
    players.push({
      nickname: nicknames[i]!,
      playerId: joined.playerId,
      recoveryToken: joined.recoveryToken,
      client: c,
    });
  }

  await players[0]!.client.waitFor(
    (e) =>
      (e.event === 'room_snapshot' || e.event === 'room_joined') &&
      e.snapshot.room.members.length === nicknames.length,
  );
  return { roomCode, players };
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  for (const s of servers.splice(0)) await s.close().catch(() => {});
});

describe('你画我猜（draw-guess）插件端到端测试', () => {
  it('零剧透审计、防剧透自动打码、过半时间提示、非画手禁画与画手禁猜', async () => {
    // 前 3 词确定为 word-1(大熊猫), word-2(企鹅), word-3(长颈鹿)
    const w1 = DRAW_GUESS_WORDS[0]!;
    const w2 = DRAW_GUESS_WORDS[1]!;
    const w3 = DRAW_GUESS_WORDS[2]!;

    const { info } = await bootDrawGuessServer({
      timing: {
        chooseWordDurationMs: 5_000,
        drawDurationMs: 600, // 300ms 触发过半提示
        turnRevealDurationMs: 2_000,
      },
      fixedWordSequenceProvider: () => [w1.id, w2.id, w3.id],
    });

    const { players } = await setupDrawGuessRoom(info.wsUrl, [
      '画手甲',
      '猜词乙',
      '猜词丙',
    ]);

    players[0]!.client.sendGameCommand('start_round', { roundsPerPlayer: 1 });

    // CHOOSING_WORD：仅画手甲看到 3 个候选词，乙和丙的全部 WS 帧绝不含候选词文本！
    const [dChoose, g1Choose, g2Choose] = await Promise.all(
      players.map((p) => p.client.waitForPhase('CHOOSING_WORD')),
    );
    const roundId = dChoose!.roundId!;
    expect(dChoose!.isMyTurnToDraw).toBe(true);
    expect(dChoose!.candidateWords.map((w) => w.id)).toEqual([
      w1.id,
      w2.id,
      w3.id,
    ]);
    expect(g1Choose!.candidateWords).toEqual([]);
    expect(g2Choose!.candidateWords).toEqual([]);

    for (const guesser of [players[1]!, players[2]!]) {
      for (const raw of guesser.client.rawFrames) {
        expect(raw).not.toContain(w1.text);
        expect(raw).not.toContain(w2.text);
        expect(raw).not.toContain(w3.text);
      }
    }

    // 画手甲选 word-1（大熊猫）进入 DRAWING
    players[0]!.client.sendGameCommand('choose_word', {
      roundId,
      turnIndex: 0,
      wordId: w1.id,
    });
    const [dDraw, g1Draw] = await Promise.all([
      players[0]!.client.waitForPhase('DRAWING'),
      players[1]!.client.waitForPhase('DRAWING'),
    ]);
    expect(dDraw.mySecretWord?.text).toBe(w1.text);
    expect(g1Draw.mySecretWord).toBeNull();
    expect(g1Draw.hintRevealed).toBe(false);

    // 非画手尝试画画 -> NOT_ELIGIBLE_ACTOR
    const illegalDrawCmd = players[1]!.client.sendGameCommand('draw_stroke', {
      roundId,
      turnIndex: 0,
      stroke: makeStroke('illegal-1'),
    });
    const drawErr = await players[1]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === illegalDrawCmd);
    expect(drawErr.code).toBe('NOT_ELIGIBLE_ACTOR');

    // 画手尝试猜词 -> NOT_ELIGIBLE_ACTOR
    const selfGuessCmd = players[0]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 0,
      text: w1.text,
    });
    const selfGuessErr = await players[0]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === selfGuessCmd);
    expect(selfGuessErr.code).toBe('NOT_ELIGIBLE_ACTOR');

    // 画手或玩家在 DRAWING 阶段通过房间公屏文字聊天发送答案词 -> 自动打码防剧透（P1-2）！
    players[0]!.client.send({
      event: 'send_room_chat',
      commandId: cmdId(),
      content: `悄悄提示：答案是${w1.text}！`,
    });
    const chatEv = await players[2]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'room_chat_message' }>
    >((e) => e.event === 'room_chat_message');
    expect(chatEv.message.content).not.toContain(w1.text);
    expect(chatEv.message.content).toContain('＊');

    // 猜词乙发送含答案子串的未命中文本 -> 自动打码防剧透！
    players[1]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 0,
      text: `我猜这是${w1.text}吧`,
    });
    const maskedEv = await players[2]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >((e) => e.event === 'plugin_event' && e.kind === 'guess_message');
    const maskedEntry = maskedEv.payload.entry as {
      text: string;
      masked: boolean;
    };
    expect(maskedEntry.masked).toBe(true);
    expect(maskedEntry.text).not.toContain(w1.text);
    expect(maskedEntry.text).toContain('＊');

    // 等待过半时间自动揭示字数与类别提示
    const hintEv = await players[2]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >((e) => e.event === 'plugin_event' && e.kind === 'hint_revealed');
    expect(hintEv.payload.wordLength).toBe(w1.text.length);
    expect(hintEv.payload.wordCategory).toBe(w1.category);

    // 猜词乙精准猜中答案 -> 仅广播「猜中了」，绝不向丙泄露明文答案！
    players[1]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 0,
      text: w1.text,
    });
    await players[2]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >((e) => e.event === 'plugin_event' && e.kind === 'guess_correct');

    // 审计截至 TURN_REVEAL 之前丙收到的全部原始帧：绝不含明文答案大熊猫！
    for (const raw of players[2]!.client.rawFrames) {
      expect(raw).not.toContain(w1.text);
    }

    // 已猜中的猜词乙重复提交猜词 -> ACTION_ALREADY_SUBMITTED
    const dupGuessCmd = players[1]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 0,
      text: w1.text,
    });
    const dupErr = await players[1]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'command_error' }>
    >((e) => e.event === 'command_error' && e.commandId === dupGuessCmd);
    expect(dupErr.code).toBe('ACTION_ALREADY_SUBMITTED');
  });

  it('实时矢量笔迹增量广播、撤销/清屏，以及中途断线重连 100% 恢复完整画布', async () => {
    const { info } = await bootDrawGuessServer({
      timing: {
        chooseWordDurationMs: 5_000,
        drawDurationMs: 10_000,
        turnRevealDurationMs: 250,
      },
      fixedWordSequenceProvider: () => ['word-1', 'word-2', 'word-3'],
    });
    const { roomCode, players } = await setupDrawGuessRoom(info.wsUrl, [
      '画手甲',
      '观众乙',
    ]);

    players[0]!.client.sendGameCommand('start_round', { roundsPerPlayer: 1 });
    const chooseSnap = await players[0]!.client.waitForPhase('CHOOSING_WORD');
    const roundId = chooseSnap.roundId!;

    players[0]!.client.sendGameCommand('choose_word', {
      roundId,
      turnIndex: 0,
      wordId: 'word-1',
    });
    await Promise.all(players.map((p) => p.client.waitForPhase('DRAWING')));

    // 画手连续画 2 笔 -> 观众实时收到 2 条 canvas_stroke 增量事件
    const s1 = makeStroke('stroke-1', '#112233');
    const s2 = makeStroke('stroke-2', '#445566');
    const s3 = makeStroke('stroke-3', '#778899');

    players[0]!.client.sendGameCommand('draw_stroke', {
      roundId,
      turnIndex: 0,
      stroke: s1,
    });
    players[0]!.client.sendGameCommand('draw_stroke', {
      roundId,
      turnIndex: 0,
      stroke: s2,
    });
    await players[1]!.client.waitFor(
      (e) =>
        e.event === 'plugin_event' &&
        e.kind === 'canvas_stroke' &&
        (e.payload.stroke as DrawStroke).id === 'stroke-2',
    );

    // 撤销第 2 笔，再补画第 3 笔 -> 当前画布应包含 [stroke-1, stroke-3]
    players[0]!.client.sendGameCommand('undo_stroke', {
      roundId,
      turnIndex: 0,
    });
    await players[1]!.client.waitFor(
      (e) =>
        e.event === 'plugin_event' &&
        e.kind === 'canvas_undo' &&
        e.payload.removedStrokeId === 'stroke-2',
    );
    players[0]!.client.sendGameCommand('draw_stroke', {
      roundId,
      turnIndex: 0,
      stroke: s3,
    });
    await players[1]!.client.waitFor(
      (e) =>
        e.event === 'plugin_event' &&
        e.kind === 'canvas_stroke' &&
        (e.payload.stroke as DrawStroke).id === 'stroke-3',
    );

    // 观众乙断线并凭 recoveryToken 重连 -> 快照必须 100% 恢复完整画布 [stroke-1, stroke-3]
    await players[1]!.client.close();
    const reconClient = await DrawGuessWsClient.connect(info.wsUrl);
    clients.push(reconClient);
    reconClient.send({
      event: 'reconnect_room',
      commandId: cmdId(),
      roomCode,
      playerId: players[1]!.playerId,
      recoveryToken: players[1]!.recoveryToken,
    });
    const reconJoined = await reconClient.waitFor<
      Extract<PlatformServerEvent, { event: 'room_joined' }>
    >((e) => e.event === 'room_joined');
    const reconGame = reconJoined.snapshot.game as unknown as DrawGuessSnapshot;
    expect(reconGame.phase).toBe('DRAWING');
    expect(reconGame.strokes.map((s) => s.id)).toEqual(['stroke-1', 'stroke-3']);
    expect(reconGame.mySecretWord).toBeNull();

    // 画手清屏 -> 广播 canvas_clear
    players[0]!.client.sendGameCommand('clear_canvas', {
      roundId,
      turnIndex: 0,
    });
    await reconClient.waitFor(
      (e) => e.event === 'plugin_event' && e.kind === 'canvas_clear',
    );
  });

  it('竞速计分梯度（先猜中得分更高）、全员猜中提前揭晓、多轮排行榜与再来一局', async () => {
    const w1 = DRAW_GUESS_WORDS[0]!;
    const w2 = DRAW_GUESS_WORDS[1]!;
    const w3 = DRAW_GUESS_WORDS[2]!;
    const w4 = DRAW_GUESS_WORDS[3]!;
    const w5 = DRAW_GUESS_WORDS[4]!;
    const w6 = DRAW_GUESS_WORDS[5]!;
    const w7 = DRAW_GUESS_WORDS[6]!;
    const w8 = DRAW_GUESS_WORDS[7]!;
    const w9 = DRAW_GUESS_WORDS[8]!;

    const { info } = await bootDrawGuessServer({
      timing: {
        chooseWordDurationMs: 120, // 第 2、3 轮走自动选词超时兜底
        drawDurationMs: 1_500,
        turnRevealDurationMs: 120,
      },
      fixedWordSequenceProvider: () => [
        w1.id,
        w2.id,
        w3.id,
        w4.id,
        w5.id,
        w6.id,
        w7.id,
        w8.id,
        w9.id,
      ],
    });
    const { players } = await setupDrawGuessRoom(info.wsUrl, [
      '甲',
      '乙',
      '丙',
    ]);

    players[0]!.client.sendGameCommand('start_round', { roundsPerPlayer: 1 });
    const t0Choose = await players[0]!.client.waitForPhase('CHOOSING_WORD');
    const roundId = t0Choose.roundId!;

    // Turn 0（画手：甲，词：w1）：乙先立刻猜中，250ms 后丙再猜中 -> 提前进 TURN_REVEAL 且乙得分严格高于丙
    players[0]!.client.sendGameCommand('choose_word', {
      roundId,
      turnIndex: 0,
      wordId: w1.id,
    });
    await players[1]!.client.waitForPhase('DRAWING');

    players[1]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 0,
      text: w1.text,
    });
    const fastEv = await players[1]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) =>
        e.event === 'plugin_event' &&
        e.kind === 'guess_correct' &&
        e.payload.playerId === players[1]!.playerId,
    );
    const fastPoints = Number(fastEv.payload.pointsAwarded);

    await new Promise((r) => setTimeout(r, 260));
    players[2]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 0,
      text: w1.text,
    });
    const slowEv = await players[2]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'plugin_event' }>
    >(
      (e) =>
        e.event === 'plugin_event' &&
        e.kind === 'guess_correct' &&
        e.payload.playerId === players[2]!.playerId,
    );
    const slowPoints = Number(slowEv.payload.pointsAwarded);

    // 竞速得分梯度断言
    expect(fastPoints).toBeGreaterThan(slowPoints);
    expect(fastPoints).toBeLessThanOrEqual(100);
    expect(slowPoints).toBeGreaterThanOrEqual(30);

    // 除画手外全员猜中立刻进入 TURN_REVEAL 并揭晓答案
    const reveal0 = await players[0]!.client.waitForPhase('TURN_REVEAL');
    expect(reveal0.revealedWord?.text).toBe(w1.text);

    // Turn 1（画手：乙，超时自动选 w4）-> 甲和丙猜中提前进揭晓
    const t1Draw = await players[0]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' }>
    >(
      (e) =>
        e.event === 'room_snapshot' &&
        e.snapshot.game.phase === 'DRAWING' &&
        (e.snapshot.game as unknown as DrawGuessSnapshot).turnIndex === 1,
    );
    expect((t1Draw.snapshot.game as unknown as DrawGuessSnapshot).currentDrawerId).toBe(
      players[1]!.playerId,
    );
    players[0]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 1,
      text: w4.text,
    });
    players[2]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 1,
      text: w4.text,
    });

    // Turn 2（画手：丙，超时自动选 w7）-> 甲和乙猜中 -> 全 3 轮完成进 GAME_OVER 排行榜！
    await players[0]!.client.waitFor<
      Extract<PlatformServerEvent, { event: 'room_snapshot' }>
    >(
      (e) =>
        e.event === 'room_snapshot' &&
        e.snapshot.game.phase === 'DRAWING' &&
        (e.snapshot.game as unknown as DrawGuessSnapshot).turnIndex === 2,
    );
    players[0]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 2,
      text: w7.text,
    });
    players[1]!.client.sendGameCommand('submit_guess', {
      roundId,
      turnIndex: 2,
      text: w7.text,
    });

    const gameOver = await players[0]!.client.waitForPhase('GAME_OVER');
    expect(gameOver.scores).toHaveLength(3);
    expect(gameOver.scores.map((s) => s.rank)).toEqual([1, 2, 3]);
    expect(gameOver.scores[0]!.score).toBeGreaterThanOrEqual(
      gameOver.scores[1]!.score,
    );
    expect(gameOver.scores[1]!.score).toBeGreaterThanOrEqual(
      gameOver.scores[2]!.score,
    );
    // 每个人至少得过分
    for (const row of gameOver.scores) {
      expect(row.score).toBeGreaterThan(0);
    }

    // 房主 return_to_lobby 返回大厅准备再来一局
    const backIdx = players[0]!.client.frames.length;
    players[0]!.client.sendGameCommand('return_to_lobby', { roundId });
    await players[0]!.client.waitForPhase('LOBBY', backIdx);
  }, 15_000);
});
