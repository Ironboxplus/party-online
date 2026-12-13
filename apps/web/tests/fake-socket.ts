// 单测公共夹具：内存版 WebSocket 与会话存储，用于驱动真实的 PlatformClient。
import type { KeyValueStorage } from '../src/net/credentials';
import { PlatformClient, type WebSocketLike } from '../src/net/platform-client';

export class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: WebSocketLike['onopen'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onerror: WebSocketLike['onerror'] = null;
  readonly sent: Record<string, unknown>[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  last(event: string) {
    return [...this.sent].reverse().find((m) => m.event === event);
  }
}

export function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

export function createTestClient(storage = memoryStorage()) {
  const sockets: FakeSocket[] = [];
  const client = new PlatformClient({
    url: 'ws://test/ws',
    storage,
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1_000,
  });
  return { client, sockets, storage };
}
