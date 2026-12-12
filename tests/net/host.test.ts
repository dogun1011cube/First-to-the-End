/**
 * Multiplayer: the state diff, the host with in-memory connections, and client mirrors that apply
 * what the host sends. Two clients join one world; what one does shows up in the other's copy.
 */
import { describe, expect, it } from 'vitest';
import { content } from '../helpers';
import { createGameState } from '../../src/sim/world/create';
import { copy, diff, apply } from '../../src/net/diff';
import { GameHost } from '../../src/net/host';
import { Mirror } from '../../src/net/mirror';
import { PROTOCOL, FRAME_INTERVAL, modsKey, type Frame, type ServerMsg } from '../../src/net/protocol';
import { CHUNK_SHIFT, CHUNK_MASK } from '../../src/sim/world/constants';

function world() {
  return createGameState(content(), { name: 'Net', seed: 'net-seed', size: 'small', preset: 'peaceful' });
}

class Peer {
  inbox: ServerMsg[] = [];
  mirror: Mirror | null = null;
  playerId = '';
  id: number;
  constructor(readonly host: GameHost) {
    this.id = host.connect({ send: (text) => this.onText(text) });
  }
  private onText(text: string): void {
    const m = JSON.parse(text) as ServerMsg;
    this.inbox.push(m);
    if (m.t === 'welcome' || m.t === 'rewelcome') {
      this.playerId = m.playerId;
      this.mirror = new Mirror(copy(m.state), content());
    } else if (m.t === 'frame') this.mirror?.applyFrame(m as Frame);
  }
  hello(name: string, token: string, mods = modsKey(this.host.state)): void {
    this.host.receive(this.id, JSON.stringify({ t: 'hello', protocol: PROTOCOL, name, token, mods }));
  }
  cmd(seq: number, cmd: Record<string, unknown>): void {
    this.host.receive(this.id, JSON.stringify({ t: 'cmd', seq, cmd }));
  }
  last<T extends ServerMsg['t']>(t: T): Extract<ServerMsg, { t: T }> | undefined {
    for (let i = this.inbox.length - 1; i >= 0; i--) if (this.inbox[i]!.t === t) return this.inbox[i] as Extract<ServerMsg, { t: T }>;
    return undefined;
  }
}

function run(host: GameHost, seconds: number): void {
  const n = Math.ceil(seconds / FRAME_INTERVAL);
  for (let i = 0; i < n; i++) host.update(FRAME_INTERVAL);
}

describe('state diff', () => {
  it('round-trips nested changes, deletions and array growth and shrink', () => {
    const a = { n: 1, s: 'x', o: { k: 1, gone: true, deep: { list: [1, 2, 3] } }, arr: [{ id: 1 }, { id: 2 }], keep: [1] };
    const b = { n: 2, s: 'x', o: { k: 1, deep: { list: [1, 5] }, added: { z: [1] } }, arr: [{ id: 1, v: 3 }, { id: 2 }, { id: 3 }], keep: [1] };
    const c = copy(a);
    const ops = diff(a, b);
    apply(c as unknown as Record<string, unknown>, ops);
    expect(c).toEqual(b);
    // Nothing changed: no operations.
    expect(diff(b, copy(b))).toEqual([]);
    // Rounded: drifts below a thousandth send nothing, and what is sent is rounded.
    expect(diff({ v: 1.2341, w: 0 }, { v: 1.23412, w: -2e-17 }, [], [], true)).toEqual([[0, ['v'], 1.234]]);
    expect(diff({ v: 1.234 }, { v: 1.23412 }, [], [], true)).toEqual([]);
    // Operations hold copies: changing the source afterwards does not change them.
    const before = JSON.stringify(ops);
    b.o.added.z.push(9);
    expect(JSON.stringify(ops)).toBe(before);
  });

  it('a whole world state survives a diff from an older copy', () => {
    const s = world();
    const old = copy(s);
    s.meta.time += 100;
    s.meta.name = 'Renamed';
    delete (s.markets as Record<string, unknown>)[Object.keys(s.markets)[0] ?? 'none'];
    const ops = diff(old, s);
    apply(old as unknown as Record<string, unknown>, ops);
    expect(JSON.stringify(old)).toBe(JSON.stringify(s));
  });
});

describe('game host', () => {
  it('welcomes two players, refuses wrong mods and duplicate tokens, and keeps their copies in step', () => {
    const host = new GameHost(world(), content());
    const a = new Peer(host), b = new Peer(host), bad = new Peer(host);
    a.hello('Ann', 'token-a');
    b.hello('Bo', 'token-b');
    bad.hello('Eve', 'token-e', ['core@0.0.0']);
    expect(a.last('welcome')?.playerId).toBeTruthy();
    expect(b.last('welcome')?.playerId).toBeTruthy();
    expect(a.playerId).not.toBe(b.playerId);
    expect(bad.last('refused')?.reason).toBe('mods');
    const dup = new Peer(host);
    dup.hello('Ann again', 'token-a');
    expect(dup.last('refused')?.reason).toBe('already_here');
    expect(host.playersOnline).toBe(2);

    run(host, 1);
    expect(a.inbox.filter((m) => m.t === 'frame').length).toBeGreaterThan(20);
    // Both copies see both players where the server has them.
    const pa = host.state.players[a.playerId]!;
    for (const peer of [a, b]) {
      const mine = peer.mirror!.state.players[a.playerId]!;
      expect(mine.location.y).toBeCloseTo(pa.location.y, 5);
      expect(peer.mirror!.state.meta.tick).toBe(host.state.meta.tick);
    }

    // A moves right; B's copy shows it.
    const x0 = pa.location.x;
    host.receive(a.id, JSON.stringify({ t: 'input', input: { right: true, run: true } }));
    run(host, 1);
    host.receive(a.id, JSON.stringify({ t: 'input', input: {} }));
    run(host, 0.5);
    const moved = host.state.players[a.playerId]!.location.x - x0;
    expect(Math.abs(moved)).toBeGreaterThan(2);
    expect(b.mirror!.state.players[a.playerId]!.location.x).toBeCloseTo(host.state.players[a.playerId]!.location.x, 4);
    // B's motion copy knows A is moving or has stopped (motion is streamed for every player).
    expect(b.mirror!.sim.ctx.transient.motion[a.playerId]).toBeTruthy();

    // A whole-state comparison after a while: the mirror equals the server as the wire rounds it
    // (fractions to thousandths), bar positions drawn ahead.
    run(host, 2);
    const strip = (s: unknown) => JSON.stringify(s, (k, v) => (k === 'location' ? undefined : v));
    expect(strip(b.mirror!.state)).toBe(strip(copy(host.state, true)));
  });

  it('players already playing learn about a newcomer and stay equal to the server', () => {
    const host = new GameHost(world(), content());
    const a = new Peer(host);
    a.hello('Ann', 'token-a');
    run(host, 1);
    const b = new Peer(host);
    b.hello('Bo', 'token-b');
    run(host, 0.5);
    const seen = a.mirror!.state.players[b.playerId];
    expect(seen?.identity.name).toBe('Bo');
    const strip = (s: unknown) => JSON.stringify(s, (k, v) => (k === 'location' ? undefined : v));
    expect(strip(a.mirror!.state)).toBe(strip(copy(host.state, true)));
    expect(strip(b.mirror!.state)).toBe(strip(copy(host.state, true)));
    // And again when a third joins and the second leaves.
    const c = new Peer(host);
    c.hello('Cy', 'token-c');
    host.disconnect(b.id);
    run(host, 0.5);
    expect(a.mirror!.state.players[b.playerId]!.online).toBe(false);
    expect(strip(a.mirror!.state)).toBe(strip(copy(host.state, true)));
    expect(strip(c.mirror!.state)).toBe(strip(copy(host.state, true)));
  });

  it('streams chunks around the player and sends changed tiles to clients that hold them', () => {
    const host = new GameHost(world(), content());
    const a = new Peer(host), b = new Peer(host);
    a.hello('Ann', 'token-a');
    b.hello('Bo', 'token-b');
    run(host, 1.5);
    const p = host.state.players[a.playerId]!;
    const tx = Math.floor(p.location.x) + 2, ty = Math.floor(p.location.y) + 1;
    const tiles = host.sim.world.tiles;
    const cx = tx >> CHUNK_SHIFT, cy = ty >> CHUNK_SHIFT;
    const mirrorTiles = b.mirror!.sim.world.tiles;
    expect(mirrorTiles.peekChunk(cx, cy)).toBeTruthy();
    expect(mirrorTiles.fg(tx, ty)).toBe(tiles.fg(tx, ty));
    // The server digs the tile out (as mining would); both copies get the change.
    const before = tiles.fg(tx, ty);
    expect(before).not.toBe(0);
    tiles.setFg(tx, ty, 0);
    run(host, 0.2);
    expect(b.mirror!.sim.world.tiles.fg(tx, ty)).toBe(0);
    expect(a.mirror!.sim.world.tiles.fg(tx, ty)).toBe(0);
    // The whole chunk agrees cell for cell.
    const local = ((ty & CHUNK_MASK) << CHUNK_SHIFT) | (tx & CHUNK_MASK);
    expect(mirrorTiles.peekChunk(cx, cy)!.fg[local]).toBe(0);
    expect(Array.from(mirrorTiles.peekChunk(cx, cy)!.fg)).toEqual(Array.from(tiles.peekChunk(cx, cy)!.fg));
  });

  it('runs commands for the sender, answers with results and broadcasts chat', () => {
    const host = new GameHost(world(), content());
    const a = new Peer(host), b = new Peer(host);
    a.hello('Ann', 'token-a');
    b.hello('Bo', 'token-b');
    run(host, 0.2);
    a.cmd(1, { type: 'select', slot: 3 });
    a.cmd(2, { type: 'nonsense' });
    a.cmd(3, { type: 'chat', text: 'hello there' });
    run(host, 0.2);
    const results = a.inbox.filter((m): m is Extract<ServerMsg, { t: 'result' }> => m.t === 'result');
    expect(results.map((r) => [r.seq, r.ok])).toEqual([[1, true], [2, false], [3, true]]);
    expect(b.mirror!.state.players[a.playerId]!.selected).toBe(3);
    // Chat reaches everyone; an error notice reaches only its sender.
    const notices = (p: Peer) => p.inbox.flatMap((m) => (m.t === 'frame' ? m.notices ?? [] : []));
    expect(notices(b).some((n) => n.key === 'msg.chat' && n.params?.text === 'hello there' && n.params?.name === 'Ann')).toBe(true);
    expect(notices(a).some((n) => n.key === 'msg.chat')).toBe(true);
    expect(notices(b).some((n) => n.key.startsWith('err.'))).toBe(false);
  });

  it('a player who leaves goes offline and gets the same character back with the same token', () => {
    const host = new GameHost(world(), content());
    const a = new Peer(host);
    a.hello('Ann', 'token-a');
    run(host, 0.3);
    const id = a.playerId;
    host.disconnect(a.id);
    expect(host.state.players[id]!.online).toBe(false);
    run(host, 0.3);
    // A token the world never saw, without a name, must make a character first.
    const stranger = new Peer(host);
    stranger.hello('', 'token-new');
    expect(stranger.last('refused')?.reason).toBe('new_character');
    const again = new Peer(host);
    again.hello('', 'token-a');
    expect(again.playerId).toBe(id);
    expect(host.state.players[id]!.online).toBe(true);
    expect(host.state.players[id]!.identity.name).toBe('Ann');
    expect(Object.keys(host.state.players)).toHaveLength(1);
  });

  it('a full server refuses newcomers and a frame stays small when nothing happens', () => {
    const host = new GameHost(world(), content(), undefined, { maxPlayers: 1 });
    const a = new Peer(host), b = new Peer(host);
    a.hello('Ann', 'token-a');
    b.hello('Bo', 'token-b');
    expect(b.last('refused')?.reason).toBe('full');
    run(host, 3);
    // After the chunks around the player have streamed, an idle frame is a few kilobytes at most.
    host.broadcast();
    expect(host.lastFrameBytes).toBeLessThan(8000);
  });
});
