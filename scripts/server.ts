/**
 * Multiplayer server: runs one world for everyone who connects with the game's "Join a server"
 * screen. The world is kept in a world file (the same FTTE-WORLD format the game's world list
 * exports and imports), saved every few minutes and when the server stops.
 *
 *   npm run server -- --world my-world.json            (load it, or create it if missing)
 *   npm run server -- --world w.json --seed amber --size medium --preset standard --port 8787
 *   options: --name "Server name"  --max 8 (players at once)  --save 5 (minutes between saves)
 *
 * A single-player world can be hosted by exporting it from the world list and passing the file.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { WebSocketServer, type WebSocket } from 'ws';
import { loadGameContent } from '../src/sim/content/coreMod';
import { createGameState } from '../src/sim/world/create';
import { loadGame, serializeGame, validateChunks } from '../src/sim/persistence';
import type { GameState } from '../src/sim/state';
import type { SavedChunks } from '../src/sim/world/chunks';
import { GameHost } from '../src/net/host';
import { DEFAULT_PORT } from '../src/net/protocol';

const args = process.argv.slice(2);
const opt = (name: string, def: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1]! : def;
};
const file = opt('world', 'server-world.json');
const port = Number(opt('port', String(DEFAULT_PORT)));
const saveMin = Math.max(0.5, Number(opt('save', '5')));
const log = (line: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);

const content = loadGameContent().db;

function loadWorld(): { state: GameState; chunks?: SavedChunks } {
  if (!existsSync(file)) {
    const state = createGameState(content, {
      name: opt('name', 'Server world'), seed: opt('seed', String(Date.now())),
      size: opt('size', 'medium') as 'small' | 'medium' | 'large' | 'huge', preset: opt('preset', 'standard'),
    });
    log(`created a new world "${state.meta.name}" (seed ${state.meta.seed}) → ${file}`);
    return { state };
  }
  const data = JSON.parse(readFileSync(file, 'utf8')) as { format?: string; envelope?: unknown; backup?: unknown; chunks?: unknown };
  if (data.format !== 'FTTE-WORLD') throw new Error(`${file} is not a world file (export one from the game's world list)`);
  const chunks = validateChunks(data.chunks);
  if (!chunks) throw new Error(`${file}: damaged chunk data`);
  let res = loadGame(data.envelope, content);
  if (!res.ok) res = loadGame(data.backup, content);
  if (!res.ok || !res.state) throw new Error(`${file}: ${res.error ?? 'invalid save'}`);
  for (const w of res.warnings.slice(0, 5)) log(`load warning: ${w}`);
  log(`loaded "${res.state.meta.name}" (${Object.keys(res.state.players).length} characters)`);
  return { state: res.state, chunks };
}

const { state, chunks } = loadWorld();
const host = new GameHost(state, content, chunks, { name: opt('name', state.meta.name), maxPlayers: Number(opt('max', '8')), log });
let previous: unknown = null;

function save(): void {
  const t0 = Date.now();
  const { state: s, chunks: c } = host.exportSave();
  const envelope = serializeGame(s, s.meta.id);
  const text = JSON.stringify({ format: 'FTTE-WORLD', version: 1, meta: { id: s.meta.id, name: s.meta.name }, envelope, backup: previous, chunks: c });
  // Write beside, then swap: a crash mid-write never leaves a half file.
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
  previous = envelope;
  log(`saved ${file} (${(text.length / 1024).toFixed(0)} KB, ${Date.now() - t0} ms)`);
}

const wss = new WebSocketServer({ port, maxPayload: 64 * 1024 });
wss.on('connection', (ws: WebSocket, req) => {
  const id = host.connect({ send: (text) => ws.readyState === ws.OPEN && ws.send(text), close: () => ws.close() });
  log(`connection from ${req.socket.remoteAddress ?? '?'}`);
  ws.on('message', (data) => host.receive(id, data.toString()));
  ws.on('close', () => host.disconnect(id));
  ws.on('error', () => host.disconnect(id));
});
wss.on('listening', () => log(`"${host.name}" listening on ws://localhost:${port} (players join from the title screen: Join a server)`));

// Fixed-rate loop: the host steps the world by real time and sends frames itself.
let last = performance.now();
const loop = setInterval(() => {
  const now = performance.now();
  host.update(Math.min((now - last) / 1000, 0.25));
  last = now;
}, 1000 / 60);
const autosave = setInterval(() => {
  if (host.playersOnline > 0) save();
}, saveMin * 60000);

let stopping = false;
function stop(): void {
  if (stopping) return;
  stopping = true;
  clearInterval(loop);
  clearInterval(autosave);
  try {
    save();
  } catch (e) {
    log(`save failed: ${(e as Error).message}`);
  }
  wss.close();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// Save once at start so a new world exists on disk right away.
save();
