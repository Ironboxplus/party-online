/**
 * 房间恢复凭证：存放在 sessionStorage，按标签页隔离，
 * 同一台机器的多个标签页 / 浏览器上下文可以各自扮演不同玩家。
 */

export interface StoredSession {
  readonly roomCode: string;
  readonly playerId: string;
  readonly recoveryToken: string;
  readonly nickname: string;
}

const SESSION_KEY = 'tongyou.session.v1';
const NICKNAME_KEY = 'tongyou.nickname.v1';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.roomCode === 'string' &&
    typeof v.playerId === 'string' &&
    typeof v.recoveryToken === 'string' &&
    typeof v.nickname === 'string'
  );
}

export function loadSession(storage: KeyValueStorage): StoredSession | null {
  const raw = storage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isStoredSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSession(storage: KeyValueStorage, session: StoredSession): void {
  storage.setItem(SESSION_KEY, JSON.stringify(session));
  storage.setItem(NICKNAME_KEY, session.nickname);
}

export function clearSession(storage: KeyValueStorage): void {
  storage.removeItem(SESSION_KEY);
}

export function loadNickname(storage: KeyValueStorage): string {
  return storage.getItem(NICKNAME_KEY) ?? '';
}

export function saveNickname(storage: KeyValueStorage, nickname: string): void {
  storage.setItem(NICKNAME_KEY, nickname);
}

/** 探测浏览器存储是否可写；隐私模式等不可用时退化为内存存储。 */
function probedStorage(pick: () => Storage): KeyValueStorage {
  try {
    const s = pick();
    const probe = '__tongyou_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    const mem = new Map<string, string>();
    return {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, v),
      removeItem: (k) => void mem.delete(k),
    };
  }
}

/** 浏览器 sessionStorage；不可用时退化为内存存储（仅失去刷新恢复能力）。 */
export function browserSessionStorage(): KeyValueStorage {
  return probedStorage(() => window.sessionStorage);
}

/** 浏览器 localStorage（跨会话的界面偏好，例如新手速览是否看过）；不可用时退化为内存存储。 */
export function browserLocalStorage(): KeyValueStorage {
  return probedStorage(() => window.localStorage);
}
