/**
 * 按 id 去重、按发送时间保序合并消息列表（房间公屏聊天与经典狼人杀狼队私聊共用）。
 *
 * 服务端对实时消息只做增量推送（room_chat_message / plugin_event），不会为每条消息重发快照；
 * 快照里的历史与增量消息因此需要在客户端合并：同 id 以后到者为准，按 sentAt 稳定排序，超出上限丢弃最旧的。
 */
export interface TimedMessage {
  readonly id: string;
  readonly sentAt: number;
}

export function mergeById<T extends TimedMessage>(existing: readonly T[], incoming: readonly T[], cap = 200): T[] {
  if (incoming.length === 0) return existing as T[];
  const byId = new Map<string, T>();
  for (const m of existing) byId.set(m.id, m);
  let changed = false;
  for (const m of incoming) {
    const prev = byId.get(m.id);
    if (prev === m) continue;
    if (!prev || prev.sentAt !== m.sentAt || JSON.stringify(prev) !== JSON.stringify(m)) changed = true;
    byId.set(m.id, m);
  }
  if (!changed) return existing as T[];
  const merged = [...byId.values()].sort((a, b) => a.sentAt - b.sentAt);
  return merged.length > cap ? merged.slice(merged.length - cap) : merged;
}
