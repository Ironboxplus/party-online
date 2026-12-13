/**
 * 本地真实 TCP/WebSocket 故障注入代理（127.0.0.1:0 -> 上游真实 wsUrl）。
 *
 * 用于在自动化测试中无 mock 地模拟真实复杂弱网环境：
 * - 双向可配置基础延迟 + 随机抖动（按方向 FIFO 保序投递，贴近真实 TCP 行为）；
 * - 硬切断底层 TCP socket（模拟移动网络隧道断流/黑洞，无优雅 close 握手）；
 * - 客户端上行重复包风暴注入（同一帧连续重发 N 次）；
 * - 非对称单向丢包/静默（可只卡住某 1 名玩家，其余玩家走正常链路）。
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';

export interface FaultProxyConfig {
  /** 基础单向延迟（ms） */
  baseDelayMs: number;
  /** 附加随机抖动上限（ms），实际延迟在 [baseDelayMs, baseDelayMs + jitterMs] */
  jitterMs: number;
  /** 是否静默丢弃客户端发往服务端的业务消息 */
  dropClientToServer: boolean;
  /** 是否静默丢弃服务端发往客户端的业务消息 */
  dropServerToClient: boolean;
  /** 下一次客户端发往服务端的消息重复投递次数（默认 1 不重复） */
  duplicateNextClientMessageCount: number;
}

interface ProxyPair {
  readonly downstream: WebSocket;
  readonly upstream: WebSocket;
  c2sQueue: Promise<void>;
  s2cQueue: Promise<void>;
  closed: boolean;
}

export class WsFaultProxy {
  private readonly targetWsUrl: string;
  private readonly httpServer: http.Server;
  private readonly wss: WebSocketServer;
  private readonly pairs = new Set<ProxyPair>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  readonly config: FaultProxyConfig;
  private port = 0;

  constructor(
    targetWsUrl: string,
    initialConfig: Partial<FaultProxyConfig> = {},
  ) {
    this.targetWsUrl = targetWsUrl;
    this.config = {
      baseDelayMs: initialConfig.baseDelayMs ?? 0,
      jitterMs: initialConfig.jitterMs ?? 0,
      dropClientToServer: initialConfig.dropClientToServer ?? false,
      dropServerToClient: initialConfig.dropServerToClient ?? false,
      duplicateNextClientMessageCount:
        initialConfig.duplicateNextClientMessageCount ?? 1,
    };

    this.httpServer = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    this.wss = new WebSocketServer({ server: this.httpServer, path: '/ws' });
    this.wss.on('connection', (downstream) => {
      this.handleIncomingClient(downstream);
    });
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.port}/ws`;
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => {
      this.httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = this.httpServer.address() as AddressInfo;
    this.port = addr.port;
    return this.wsUrl;
  }

  /**
   * 硬切断所有经过本代理的活跃 TCP 连接（模拟突发断网/NAT 断开）。
   */
  severAllConnections(): void {
    for (const pair of [...this.pairs]) {
      pair.closed = true;
      try {
        pair.downstream.terminate();
      } catch {
        // ignore
      }
      try {
        pair.upstream.terminate();
      } catch {
        // ignore
      }
      this.pairs.delete(pair);
    }
  }

  async close(): Promise<void> {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.severAllConnections();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => resolve());
    });
  }

  private nextDelayMs(): number {
    const base = Math.max(0, this.config.baseDelayMs);
    const jitter = Math.max(0, this.config.jitterMs);
    if (base === 0 && jitter === 0) return 0;
    return base + Math.floor(Math.random() * (jitter + 1));
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        this.timers.delete(t);
        resolve();
      }, ms);
      this.timers.add(t);
    });
  }

  private handleIncomingClient(downstream: WebSocket): void {
    const upstream = new WebSocket(this.targetWsUrl);
    const upstreamReady = new Promise<void>((resolve, reject) => {
      upstream.once('open', () => resolve());
      upstream.once('error', (err) => reject(err));
    });

    const pair: ProxyPair = {
      downstream,
      upstream,
      c2sQueue: upstreamReady.catch(() => {}),
      s2cQueue: Promise.resolve(),
      closed: false,
    };
    this.pairs.add(pair);

    // 真实 TCP 流水线保序调度：每帧入站即并发开始延迟计时，并通过串行队列严格保证 FIFO 交付顺序
    downstream.on('message', (data, isBinary) => {
      const dupCount = Math.max(1, this.config.duplicateNextClientMessageCount);
      if (this.config.duplicateNextClientMessageCount > 1) {
        this.config.duplicateNextClientMessageCount = 1;
      }

      const payload = isBinary ? data : data.toString('utf8');
      const inFlightDelay = this.sleep(this.nextDelayMs());

      pair.c2sQueue = pair.c2sQueue.then(async () => {
        await inFlightDelay;
        if (pair.closed || this.config.dropClientToServer) return;
        if (upstream.readyState !== WebSocket.OPEN) return;
        for (let i = 0; i < dupCount; i++) {
          if (upstream.readyState === WebSocket.OPEN) {
            upstream.send(payload, { binary: isBinary });
          }
        }
      });
    });

    upstream.on('message', (data, isBinary) => {
      const payload = isBinary ? data : data.toString('utf8');
      const inFlightDelay = this.sleep(this.nextDelayMs());

      pair.s2cQueue = pair.s2cQueue.then(async () => {
        await inFlightDelay;
        if (pair.closed || this.config.dropServerToClient) return;
        if (downstream.readyState === WebSocket.OPEN) {
          downstream.send(payload, { binary: isBinary });
        }
      });
    });

    const closeBoth = () => {
      if (pair.closed) return;
      pair.closed = true;
      this.pairs.delete(pair);
      if (
        downstream.readyState === WebSocket.OPEN ||
        downstream.readyState === WebSocket.CONNECTING
      ) {
        try {
          downstream.close();
        } catch {
          // ignore
        }
      }
      if (
        upstream.readyState === WebSocket.OPEN ||
        upstream.readyState === WebSocket.CONNECTING
      ) {
        try {
          upstream.close();
        } catch {
          // ignore
        }
      }
    };

    downstream.on('close', closeBoth);
    downstream.on('error', closeBoth);
    upstream.on('close', closeBoth);
    upstream.on('error', closeBoth);
  }
}
