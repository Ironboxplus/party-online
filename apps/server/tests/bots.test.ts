import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import {
  FreeGlmClient,
  createDefaultBotManager,
  extractJsonObject,
  isAllowedFreeGlmModel,
} from '../src/bots/index.js';
import { renderDrawStrokesToPngDataUrl } from '../src/bots/drivers/shared.js';

const servers: AppServerInstance[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
});

async function connectWs(url: string): Promise<{
  ws: WebSocket;
  send: (msg: Record<string, unknown>) => void;
  waitFor: <T = Record<string, unknown>>(pred: (m: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<T>;
}> {
  const ws = new WebSocket(url);
  const inbox: Record<string, unknown>[] = [];
  const waiters: Array<{ pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }> = [];

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
    const idx = waiters.findIndex((w) => w.pred(msg));
    if (idx !== -1) {
      const [w] = waiters.splice(idx, 1);
      w!.resolve(msg);
    } else {
      inbox.push(msg);
    }
  });

  return {
    ws,
    send: (msg) => ws.send(JSON.stringify(msg)),
    waitFor: <T = Record<string, unknown>>(pred: (m: Record<string, unknown>) => boolean, timeoutMs = 6000) => {
      const existing = inbox.findIndex(pred);
      if (existing !== -1) {
        const [m] = inbox.splice(existing, 1);
        return Promise.resolve(m as T);
      }
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('waitFor timeout')), timeoutMs);
        waiters.push({
          pred,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m as T);
          },
        });
      });
    },
  };
}

describe('免费 GLM 客户端与视觉光栅化', () => {
  it('严格执行免费模型白名单，拒绝一切收费模型名', () => {
    expect(isAllowedFreeGlmModel('glm-4-flash-250414')).toBe(true);
    expect(isAllowedFreeGlmModel('glm-4.5-flash')).toBe(true);
    expect(isAllowedFreeGlmModel('glm-4v-flash')).toBe(true);
    expect(isAllowedFreeGlmModel('glm-4-plus')).toBe(false);
    expect(isAllowedFreeGlmModel('glm-4-air')).toBe(false);
    expect(isAllowedFreeGlmModel('gpt-4o')).toBe(false);
  });

  it('宽容提取 JSON 对象，且在无 Key 时静默返回 null 不抛错', async () => {
    expect(extractJsonObject('```json\n{"decision":"silent","thought":"先观察"}\n```')).toEqual({
      decision: 'silent',
      thought: '先观察',
    });
    const client = new FreeGlmClient({ apiKey: '' });
    expect(client.isConfigured()).toBe(false);
    expect(await client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'u' })).toBeNull();
  });

  it('能把画板矢量笔迹编码为合法 PNG DataURL', () => {
    const url = renderDrawStrokesToPngDataUrl([
      { id: 's1', tool: 'pen', color: '#e63946', width: 6, points: [{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.8 }] },
    ]);
    expect(url.startsWith('data:image/png;base64,')).toBe(true);
    const bytes = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
    expect(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
  });
});

describe('房间邀请智能陪玩与发言强触发自主决策', () => {
  it('房主建房后可邀请/一键补齐/请出陪玩，最后一位真人退房时自动销毁房间', async () => {
    const server = createAppServer({
      port: 0,
      voiceConfig: {},
      botManager: createDefaultBotManager({ llm: new FreeGlmClient({ apiKey: '' }) }),
    });
    servers.push(server);
    const info = await server.start();
    const host = await connectWs(info.wsUrl);

    host.send({ event: 'create_room', commandId: 'c1', gameId: 'classic-werewolf', nickname: '房主测试' });
    const joined = await host.waitFor<{ roomCode: string; snapshot: { room: { members: Array<{ isBot?: boolean }> } } }>(
      (m) => m.event === 'room_joined',
    );
    expect(joined.snapshot.room.members).toHaveLength(1);

    // 邀请 1 位迷糊萌新
    host.send({ event: 'invite_bot', commandId: 'c2', difficulty: 'rookie' });
    const afterOne = await host.waitFor<{ snapshot: { room: { members: Array<{ playerId: string; isBot?: boolean; botDifficulty?: string; isReady: boolean }> } } }>(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { room: { members: unknown[] } }).room.members.length === 2,
    );
    const bot1 = afterOne.snapshot.room.members.find((m) => m.isBot)!;
    expect(bot1.botDifficulty).toBe('rookie');
    expect(bot1.isReady).toBe(true);

    // 一键补齐至 6 人经典狼人杀
    host.send({ event: 'fill_bots', commandId: 'c3', difficulty: 'normal' });
    const afterFill = await host.waitFor<{ snapshot: { room: { members: Array<{ playerId: string; isBot?: boolean }> } } }>(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { room: { members: unknown[] } }).room.members.length === 6,
    );
    expect(afterFill.snapshot.room.members.filter((m) => m.isBot)).toHaveLength(5);

    // 请出 1 位陪玩
    host.send({ event: 'remove_bot', commandId: 'c4', playerId: bot1.playerId });
    const afterRemove = await host.waitFor<{ snapshot: { room: { members: Array<{ isBot?: boolean }> } } }>(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { room: { members: unknown[] } }).room.members.length === 5,
    );
    expect(afterRemove.snapshot.room.members.filter((m) => m.isBot)).toHaveLength(4);

    // 最后一位真人退房 -> 房间被销毁
    host.send({ event: 'leave_room', commandId: 'c5' });
    await host.waitFor((m) => m.event === 'left_room');
    expect(server.roomManager.getRoomCount()).toBe(0);
    host.ws.close();
  });

  it('真人公屏发言强触发模型进入决策：模型可自主选择发言或故意沉默并记录私有内心独白（局内严格隐藏）', async () => {
    let callCount = 0;
    const mockFetch: typeof fetch = (async () => {
      callCount += 1;
      // 第 1 位陪玩选择故意沉默不理，第 2 位选择发言回复
      const payload =
        callCount % 2 === 1
          ? { thought: '他在套我话，我故意装傻不回', decision: 'silent', chat: '' }
          : { thought: '先反咬一口带带节奏', decision: 'speak', chat: '我觉得你发言有点急，先听听大家怎么说。' };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const server = createAppServer({
      port: 0,
      voiceConfig: {},
      botManager: createDefaultBotManager({ llm: new FreeGlmClient({ apiKey: 'test-key', fetchImpl: mockFetch }) }),
    });
    servers.push(server);
    const info = await server.start();
    const host = await connectWs(info.wsUrl);

    host.send({ event: 'create_room', commandId: 's1', gameId: 'spyfall', nickname: '大笔' });
    await host.waitFor((m) => m.event === 'room_joined');

    host.send({ event: 'fill_bots', commandId: 's2', difficulty: 'normal' });
    await host.waitFor(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { room: { members: unknown[] } }).room.members.length === 3,
    );

    host.send({ event: 'game_command', commandId: 's3', action: 'start_round', payload: {} });
    const started = await host.waitFor<{ snapshot: { room: { botThoughts: unknown[] }; game: { phase: string } } }>(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { phase: string } }).game.phase === 'DISCUSSING',
    );
    // 局内 botThoughts 必须严格为空（零泄露）
    expect(started.snapshot.room.botThoughts).toEqual([]);

    // 真人在公屏发言 -> 强制触发陪玩进入模型决策
    host.send({ event: 'send_room_chat', commandId: 's4', content: '这里平时人多吗？大家快说说！' });
    const botReply = await host.waitFor<{ message: { nickname: string; content: string } }>(
      (m) =>
        m.event === 'room_chat_message' &&
        (m.message as { nickname: string }).nickname !== '大笔',
      8000,
    );
    expect(botReply.message.content).toContain('发言有点急');
    expect(callCount).toBeGreaterThanOrEqual(2);
    host.ws.close();
  });
});
