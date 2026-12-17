import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createAppServer, type AppServerInstance } from '../src/app.js';
import {
  FreeGlmClient,
  createDefaultBotManager,
  extractJsonObject,
  isAllowedFreeGlmModel,
} from '../src/bots/index.js';
import {
  ChatEngagementGate,
  hasHumanReady,
  isRepetitiveChat,
  renderDrawStrokesToPngDataUrl,
} from '../src/bots/drivers/shared.js';
import type { GenericRoomSnapshot } from '@online/shared';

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
    expect(isAllowedFreeGlmModel('Qwen/Qwen3.5-4B')).toBe(true);
    expect(isAllowedFreeGlmModel('glm-4-flash-250414')).toBe(true);
    expect(isAllowedFreeGlmModel('glm-4.5-flash')).toBe(true);
    expect(isAllowedFreeGlmModel('glm-4v-flash')).toBe(true);
    expect(isAllowedFreeGlmModel('Qwen/Qwen3-32B')).toBe(false);
    expect(isAllowedFreeGlmModel('deepseek-ai/DeepSeek-V3')).toBe(false);
    expect(isAllowedFreeGlmModel('glm-4-plus')).toBe(false);
    expect(isAllowedFreeGlmModel('glm-4-air')).toBe(false);
    expect(isAllowedFreeGlmModel('gpt-4o')).toBe(false);
  });

  it('硅基流动通道仅请求免费 Qwen/Qwen3.5-4B，按难度控制 enable_thinking 并兼容 <think> 块', async () => {
    const captured: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = (async (url, init) => {
      captured.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '<think>先想一下</think>{"thought":"稳住","decision":"speak","chat":"我觉得先看票型"}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const client = new FreeGlmClient({ provider: 'siliconflow', apiKey: 'sf-test', fetchImpl: mockFetch });
    expect(client.getProvider()).toBe('siliconflow');
    const rNormal = await client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'u' });
    expect(rNormal?.chat).toBe('我觉得先看票型');
    expect(captured[0]!.url).toBe('https://api.siliconflow.cn/v1/chat/completions');
    expect(captured[0]!.body.model).toBe('Qwen/Qwen3.5-4B');
    expect(captured[0]!.body.enable_thinking).toBe(false);

    await client.completeJson({ difficulty: 'master', systemPrompt: 's', userPrompt: 'u' });
    expect(captured[1]!.body.model).toBe('Qwen/Qwen3.5-4B');
    expect(captured[1]!.body.enable_thinking).toBe(true);
    expect(captured[1]!.body.thinking_budget).toBe(256);
  });

  it('自建主模型通道支持 /models 自动发现模型、预留思考回答余量、换模型热刷新、主通道故障自动回退智谱免费模型且看图走 glm-4v-flash', async () => {
    let loadedModel = 'model-a';
    let customFail = false;
    const calls: Array<{ url: string; model?: string; maxTokens?: number; reasoningBudget?: number }> = [];
    const mockFetch: typeof fetch = (async (url, init) => {
      const u = String(url);
      if (u.endsWith('/models')) {
        calls.push({ url: u });
        return new Response(JSON.stringify({ data: [{ id: loadedModel }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        model?: string;
        max_tokens?: number;
        reasoning_budget_tokens?: number;
      };
      calls.push({
        url: u,
        model: body.model,
        maxTokens: body.max_tokens,
        reasoningBudget: body.reasoning_budget_tokens,
      });
      if (u.startsWith('http://custom.local/v1')) {
        if (customFail) {
          return new Response('unavailable', { status: 503 });
        }
        if (body.model !== loadedModel) {
          return new Response('model not found', { status: 404 });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: `{"thought":"ok","decision":"speak","chat":"来自${body.model}"}` } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: body.model?.includes('v-') ? '大熊猫' : '{"thought":"fb","decision":"speak","chat":"兜底回复"}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const client = new FreeGlmClient({
      provider: 'custom',
      baseUrl: 'http://custom.local/v1',
      apiKey: 'local-key',
      model: 'auto',
      fallbackGlmApiKey: 'glm-fb',
      fetchImpl: mockFetch,
    });
    expect(client.getProvider()).toBe('custom');

    // 1) 自动发现 model-a 并请求，且 max_tokens 严格大于 reasoning_budget_tokens（预留充足 JSON 回答余量）
    const r1 = await client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'u' });
    expect(r1?.chat).toBe('来自model-a');
    const firstCustomCall = calls.find((c) => c.url.endsWith('/chat/completions'));
    expect(firstCustomCall?.reasoningBudget).toBeGreaterThanOrEqual(896);
    expect((firstCustomCall?.maxTokens ?? 0) - (firstCustomCall?.reasoningBudget ?? 0)).toBeGreaterThanOrEqual(512);

    // 2) 远程换模型为 model-b -> 首次旧模型名 404 后自动刷新 /models 并命中 model-b
    loadedModel = 'model-b';
    const r2 = await client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'u' });
    expect(r2?.chat).toBe('来自model-b');

    // 3) 自建服务离线 -> 自动无缝回退智谱免费 glm-4-flash-250414
    customFail = true;
    const r3 = await client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'u' });
    expect(r3?.chat).toBe('兜底回复');
    expect(calls.some((c) => c.url.includes('open.bigmodel.cn') && c.model === 'glm-4-flash-250414')).toBe(true);

    // 4) 你画我猜看图猜词自动走智谱免费 glm-4v-flash
    const vision = await client.guessImage({ pngDataUrl: 'data:image/png;base64,AA==', prompt: '猜词' });
    expect(vision).toBe('大熊猫');
    expect(calls.some((c) => c.url.includes('open.bigmodel.cn') && c.model === 'glm-4v-flash')).toBe(true);
  });

  it('高优先级必做动作（如投票）优先于排队中的普通闲聊拿到推理槽', async () => {
    const startedOrder: string[] = [];
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let unblockFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      unblockFirst = resolve;
    });

    const mockFetch: typeof fetch = (async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content?: string }> };
      const tag = body.messages?.[1]?.content ?? '';
      startedOrder.push(tag);
      if (tag === 'first') {
        releaseFirst();
        await firstGate;
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: `{"tag":"${tag}"}` } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const client = new FreeGlmClient({
      provider: 'custom',
      baseUrl: 'http://custom.local/v1',
      model: 'fixed-model',
      maxConcurrent: 1,
      fetchImpl: mockFetch,
    });

    const pFirst = client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'first' });
    await firstStarted;
    const pChat1 = client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'chat-1', priority: 'normal' });
    const pChat2 = client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'chat-2', priority: 'normal' });
    const pVote = client.completeJson({ difficulty: 'normal', systemPrompt: 's', userPrompt: 'vote-high', priority: 'high' });

    unblockFirst();
    const [rFirst, rChat1, rChat2, rVote] = await Promise.all([pFirst, pChat1, pChat2, pVote]);
    expect(rFirst?.tag).toBe('first');
    expect(rVote?.tag).toBe('vote-high');
    expect(rChat1?.tag).toBe('chat-1');
    expect(rChat2?.tag).toBe('chat-2');
    expect(startedOrder).toEqual(['first', 'vote-high', 'chat-1', 'chat-2']);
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
  }, 15_000);

  it('防复读守卫与存活真人准备判定：拦截自身/公屏复读，且只要求存活真人全员准备', () => {
    const snap: GenericRoomSnapshot = {
      stateVersion: 1,
      serverTime: 10_000,
      room: {
        roomCode: 'T001',
        gameId: 'classic-werewolf',
        hostPlayerId: 'h1',
        members: [
          { playerId: 'h1', nickname: '甲', isHost: true, isConnected: true, isReady: true, joinedAt: 1, voiceMutedByUser: false, colorIndex: 0 },
          { playerId: 'h2', nickname: '乙', isHost: false, isConnected: true, isReady: true, joinedAt: 2, voiceMutedByUser: false, colorIndex: 1 },
          { playerId: 'b1', nickname: '陪玩1', isHost: false, isConnected: true, isReady: true, joinedAt: 3, voiceMutedByUser: false, colorIndex: 2, isBot: true },
          { playerId: 'b2', nickname: '陪玩2', isHost: false, isConnected: true, isReady: true, joinedAt: 4, voiceMutedByUser: false, colorIndex: 3, isBot: true },
        ],
        voicePolicy: { canPublish: true, canPublishAudio: true, canPublishVideo: false, canPublishScreen: false, canSubscribe: true, reason: 'OPEN_MIC', updatedAt: 1 },
        chatMessages: [
          { id: 'm1', playerId: 'b1', nickname: '陪玩1', colorIndex: 2, content: '昨晚信息不多，我先听听前面发言。', sentAt: 5_000 },
          { id: 'm2', playerId: 'h1', nickname: '甲', colorIndex: 0, content: '我觉得乙有点可疑。', sentAt: 6_000 },
        ],
        botThoughts: [],
      },
      game: { phase: 'DAY_DISCUSS' },
    };

    // 1) 防复读：拦截自己近乎相同的复读句与公屏高度雷同句，放行全新观点
    expect(isRepetitiveChat('昨晚信息不多，我先听听前面发言', snap, 'b1', 1_000)).toBe(true);
    expect(isRepetitiveChat('我也觉得乙有点可疑！', snap, 'b2', 1_000)).toBe(true);
    expect(isRepetitiveChat('我是预言家，昨晚查了甲是金水。', snap, 'b1', 1_000)).toBe(false);
    // 跨局时间过滤：minSentAt 晚于旧消息时不被旧局聊天误拦
    expect(isRepetitiveChat('昨晚信息不多，我先听听前面发言', snap, 'b1', 9_000)).toBe(false);

    // 2) 房间级发言间隔节流：b1 刚说完，b2 未被点名时会被短间隔节流；但真人一发新消息即刻清零冷却并放行互动
    const gate = new ChatEngagementGate();
    expect(gate.tryConsumeSpeech('T001', 'p1', snap, 'b1', '我报平民，先听后置位归票。', { minSentAt: 1_000 })).toBe(true);
    expect(gate.tryConsumeSpeech('T001', 'p1', snap, 'b2', '我怀疑刚才沉默的那位。', { minSentAt: 1_000 })).toBe(false);
    const humanTrigger = gate.shouldTriggerOnChat(
      'T001',
      'p1',
      snap,
      { playerId: 'b2', nickname: '陪玩2', difficulty: 'normal', persona: { id: 'p', nickname: '陪玩2', labelZh: '常规', styleZh: '自然' } },
      { id: 'm3', playerId: 'h1', nickname: '甲', colorIndex: 0, content: '大家快说说看法！', sentAt: 7_000 },
    );
    expect(humanTrigger).toEqual({ trigger: true, isHumanSpeaker: true, mentionedMe: false });
    expect(
      gate.tryConsumeSpeech('T001', 'p1', snap, 'b2', '我怀疑刚才沉默的那位。', {
        isHumanTriggered: true,
        minSentAt: 1_000,
      }),
    ).toBe(true);

    // 3) hasHumanReady：两位存活真人必须全员准备；若 h2 已出局则仅看存活的 h1；无存活真人时自动放行
    expect(hasHumanReady(snap, ['h1'], ['h1', 'h2', 'b1', 'b2'])).toBe(false);
    expect(hasHumanReady(snap, ['h1', 'h2'], ['h1', 'h2', 'b1', 'b2'])).toBe(true);
    expect(hasHumanReady(snap, ['h1'], ['h1', 'b1', 'b2'])).toBe(true);
    expect(hasHumanReady(snap, [], ['b1', 'b2'])).toBe(true);
  });

  it('经典狼人杀公投结果缓冲 + 留遗言环节 + 再开新局彻底清空旧局公屏上下文', async () => {
    const server = createAppServer({
      port: 0,
      voiceConfig: {},
      classicWerewolfOptions: {
        timing: {
          dawnDurationMs: 60,
          voteResultDurationMs: 120,
          lastWordsDurationMs: 5_000,
        },
        fixedDealProvider: () => ['WEREWOLF', 'WEREWOLF', 'SEER', 'WITCH', 'HUNTER', 'VILLAGER'],
      },
    });
    servers.push(server);
    const info = await server.start();

    const clients = await Promise.all(Array.from({ length: 6 }, () => connectWs(info.wsUrl)));
    const host = clients[0]!;
    host.send({ event: 'create_room', commandId: 'lw-c0', gameId: 'classic-werewolf', nickname: '玩家1' });
    const joined0 = await host.waitFor<{ roomCode: string; playerId: string }>((m) => m.event === 'room_joined');
    const roomCode = joined0.roomCode;
    const playerIds: string[] = [joined0.playerId];

    for (let i = 1; i < 6; i += 1) {
      clients[i]!.send({ event: 'join_room', commandId: `lw-j${i}`, roomCode, nickname: `玩家${i + 1}` });
      const j = await clients[i]!.waitFor<{ playerId: string }>((m) => m.event === 'room_joined');
      playerIds.push(j.playerId);
      clients[i]!.send({ event: 'toggle_ready', commandId: `lw-r${i}`, ready: true });
      await clients[i]!.waitFor((m) => m.event === 'command_ack' && m.commandId === `lw-r${i}`);
    }

    host.send({ event: 'game_command', commandId: 'lw-start', action: 'start_round', payload: { enableSheriff: false } });
    const nightSnap = await host.waitFor<{ snapshot: { game: { roundId: string; phase: string } } }>(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { phase: string } }).game.phase === 'NIGHT',
    );
    const round1 = nightSnap.snapshot.game.roundId;

    // 第 1 夜：空刀 + 预言家查验 + 女巫跳过 -> 进入 DAY_DISCUSS
    clients[0]!.send({ event: 'game_command', commandId: 'lw-w0', action: 'wolf_kill', payload: { roundId: round1, targetPlayerId: null } });
    clients[1]!.send({ event: 'game_command', commandId: 'lw-w1', action: 'wolf_kill', payload: { roundId: round1, targetPlayerId: null } });
    clients[2]!.send({ event: 'game_command', commandId: 'lw-s', action: 'seer_check', payload: { roundId: round1, targetPlayerId: playerIds[5] } });
    await clients[3]!.waitFor(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { nightStep: string | null } }).game.nightStep === 'WITCH',
    );
    clients[3]!.send({
      event: 'game_command',
      commandId: 'lw-wi',
      action: 'witch_action',
      payload: { roundId: round1, useAntidote: false, poisonTargetId: null },
    });

    await host.waitFor(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { phase: string } }).game.phase === 'DAY_DISCUSS',
    );

    // 第 1 局发一条公屏聊天，验证后续再开第 2 局时彻底清空
    host.send({ event: 'send_room_chat', commandId: 'lw-chat1', content: '第一局专属机密线索' });
    await host.waitFor((m) => m.event === 'room_chat_message');

    // 全员准备进入公投，把 3 号预言家投出局（剩余 2 狼 2 神 1 民，对局未结束 -> 进入 VOTE_RESULT -> LAST_WORDS）
    for (let i = 0; i < 6; i += 1) {
      clients[i]!.send({ event: 'game_command', commandId: `lw-rtv${i}`, action: 'ready_to_vote', payload: { roundId: round1, ready: true } });
    }
    await host.waitFor(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { phase: string } }).game.phase === 'DAY_VOTE',
    );
    for (let i = 0; i < 6; i += 1) {
      const target = i === 2 ? playerIds[0] : playerIds[2];
      clients[i]!.send({ event: 'game_command', commandId: `lw-v${i}`, action: 'submit_vote', payload: { roundId: round1, targetPlayerId: target } });
    }

    // 必须先经过 VOTE_RESULT 公示缓冲，再进入 LAST_WORDS 遗言环节！
    await host.waitFor(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { phase: string } }).game.phase === 'VOTE_RESULT',
    );
    const lwSnap = await clients[2]!.waitFor<{
      snapshot: {
        room: { voicePolicy: { canPublishAudio: boolean; reason: string } };
        game: { phase: string; lastWordsPlayerId: string | null };
      };
    }>((m) => m.event === 'room_snapshot' && (m.snapshot as { game: { phase: string } }).game.phase === 'LAST_WORDS');
    expect(lwSnap.snapshot.game.lastWordsPlayerId).toBe(playerIds[2]);
    // 遗言环节：被放逐者临时开放麦与公屏聊天权限
    expect(lwSnap.snapshot.room.voicePolicy.canPublishAudio).toBe(true);

    clients[2]!.send({ event: 'send_room_chat', commandId: 'lw-msg', content: '我是预言家被抗推了，注意 1 号！' });
    await clients[2]!.waitFor((m) => m.event === 'room_chat_message' && (m.message as { content: string }).content.includes('我是预言家'));

    // 被放逐者主动点击结束遗言 -> 进入第 2 夜
    clients[2]!.send({ event: 'game_command', commandId: 'lw-done', action: 'finish_last_words', payload: { roundId: round1 } });
    const night2 = await host.waitFor<{ snapshot: { game: { phase: string; dayNumber: number } } }>(
      (m) =>
        m.event === 'room_snapshot' &&
        (m.snapshot as { game: { phase: string; dayNumber: number } }).game.phase === 'NIGHT' &&
        (m.snapshot as { game: { dayNumber: number } }).game.dayNumber === 2,
    );
    expect(night2.snapshot.game.dayNumber).toBe(2);

    // 第 2 夜：狼刀唯一的 6 号平民，女巫不救不毒 -> 天亮屠民立刻 GAME_OVER
    clients[0]!.send({ event: 'game_command', commandId: 'lw-n2w0', action: 'wolf_kill', payload: { roundId: round1, targetPlayerId: playerIds[5] } });
    clients[1]!.send({ event: 'game_command', commandId: 'lw-n2w1', action: 'wolf_kill', payload: { roundId: round1, targetPlayerId: playerIds[5] } });
    await clients[3]!.waitFor(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { nightStep: string | null; dayNumber: number } }).game.dayNumber === 2 && (m.snapshot as { game: { nightStep: string | null } }).game.nightStep === 'WITCH',
    );
    clients[3]!.send({
      event: 'game_command',
      commandId: 'lw-n2wi',
      action: 'witch_action',
      payload: { roundId: round1, useAntidote: false, poisonTargetId: null },
    });
    await host.waitFor(
      (m) => m.event === 'room_snapshot' && (m.snapshot as { game: { phase: string } }).game.phase === 'GAME_OVER',
    );

    // 返回大厅 -> 全员准备 -> 再开第 2 局 -> 校验第 1 局公屏聊天已彻底清空（零跨局上下文污染）
    host.send({ event: 'game_command', commandId: 'lw-lob', action: 'return_to_lobby', payload: { roundId: round1 } });
    await host.waitFor((m) => m.event === 'command_ack' && m.commandId === 'lw-lob');
    for (let i = 1; i < 6; i += 1) {
      clients[i]!.send({ event: 'toggle_ready', commandId: `lw-r2-${i}`, ready: true });
      await clients[i]!.waitFor((m) => m.event === 'command_ack' && m.commandId === `lw-r2-${i}`);
    }
    host.send({ event: 'game_command', commandId: 'lw-start2', action: 'start_round', payload: { enableSheriff: false } });
    const round2Snap = await host.waitFor<{ snapshot: { room: { chatMessages: unknown[] }; game: { phase: string; roundId: string } } }>(
      (m) =>
        m.event === 'room_snapshot' &&
        (m.snapshot as { game: { phase: string; roundId: string } }).game.phase === 'NIGHT' &&
        (m.snapshot as { game: { roundId: string } }).game.roundId !== round1,
    );
    expect(round2Snap.snapshot.room.chatMessages).toEqual([]);

    for (const c of clients) c.ws.close();
  }, 15_000);
});
