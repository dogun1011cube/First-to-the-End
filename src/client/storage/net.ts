/**
 * Multiplayer bits kept in this browser: the last server address and, per server, the token that
 * gets the same character back on the next visit (the server knows the character by it).
 */
const KEY = 'ftte.net';

export interface NetPrefs {
  last: string;
  tokens: Record<string, string>;
}

export function loadNetPrefs(): NetPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<NetPrefs>;
    return { last: typeof raw.last === 'string' ? raw.last : '', tokens: raw.tokens && typeof raw.tokens === 'object' ? raw.tokens : {} };
  } catch {
    return { last: '', tokens: {} };
  }
}

function saveNetPrefs(p: NetPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Private mode: the character is new next time.
  }
}

/** "host", "host:port" or a ws(s):// address → a WebSocket URL (default port 8787). */
export function serverUrl(address: string, defaultPort = 8787): string {
  let a = address.trim();
  if (!a) a = 'localhost';
  if (!/^wss?:\/\//i.test(a)) {
    a = a.replace(/^https?:\/\//i, '');
    const hostPart = a.split('/')[0]!;
    const hasPort = /:\d+$/.test(hostPart) || (hostPart.startsWith('[') && /\]:\d+$/.test(hostPart));
    a = `ws://${hasPort ? a : a.replace(hostPart, `${hostPart}:${defaultPort}`)}`;
  }
  return a.replace(/\/+$/, '');
}

/** Whether this browser has played on the server before. */
export function knownServer(url: string): boolean {
  return !!loadNetPrefs().tokens[url];
}

/** This browser's token for the server (made on first use) and the address remembered as last. */
export function tokenFor(url: string, address: string): string {
  const p = loadNetPrefs();
  let token = p.tokens[url];
  if (!token) {
    token = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    p.tokens[url] = token;
  }
  p.last = address.trim();
  saveNetPrefs(p);
  return token;
}
