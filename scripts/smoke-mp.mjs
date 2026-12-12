/**
 * Multiplayer browser smoke test. Starts the game server (scripts/server.ts) on a fresh small world
 * and `vite preview` (unless SMOKE_URL points at a running one; expects a built dist/), then two
 * browsers join through the title screen's "Join a server" with new characters. Checks that each
 * sees the other, that walking shows up on the other screen, that chat arrives, that the pause
 * menu lists both players, that a player who leaves disappears for the other, and that the same
 * browser gets its character back on rejoining. Fails on any step error or console error.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = process.env.SMOKE_OUT ?? 'smoke-output';
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.SMOKE_MP_PORT ?? 8797);
const procs = [];

function start(cmd, args, ready, what) {
  const p = spawn(cmd, args, { stdio: 'pipe', detached: true });
  procs.push(p);
  let log = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not start: ${log.slice(-300)}`)), 30000);
    const on = (d) => { log += String(d); if (log.includes(ready)) { clearTimeout(timer); resolve(); } };
    p.stdout.on('data', on);
    p.stderr.on('data', on);
    p.on('exit', (c) => reject(new Error(`${what} exited ${c}: ${log.slice(-300)}`)));
  });
}

const dir = mkdtempSync(join(tmpdir(), 'ftte-mp-'));
let url = process.env.SMOKE_URL;
const errors = [];
let browser = null;
const step = async (name, fn) => { const t0 = Date.now(); await fn(); console.log(`✓ ${name} (${Date.now() - t0} ms)`); };

try {
  await step('server and preview start', async () => {
    await start('npx', ['tsx', 'scripts/server.ts', '--world', join(dir, 'world.json'), '--size', 'small', '--seed', 'smoke-mp', '--preset', 'peaceful', '--port', String(PORT), '--name', 'Smoke Server'], 'listening', 'game server');
    if (!url) {
      await start('npx', ['vite', 'preview', '--port', '4175', '--strictPort'], '4175', 'preview server');
      url = 'http://localhost:4175/';
    }
  });

  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const open = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
    await page.goto(`${url}?debug=1`);
    await page.waitForSelector('.title-menu button');
    return page;
  };
  const joinServer = async (page, name) => {
    await page.getByRole('button', { name: /서버 접속|Join a server/ }).click();
    await page.fill('#join-addr', `localhost:${PORT}`);
    await page.getByRole('button', { name: /^(접속|Connect)$/ }).click();
    if (name) {
      await page.waitForSelector('#cc-name', { timeout: 15000 });
      await page.fill('#cc-name', name);
      await page.getByRole('button', { name: /모험 시작|Start Adventure/ }).click();
    }
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
    await page.waitForTimeout(1500);
  };
  const view = (page) => page.evaluate(() => {
    const s = window.__ftte.scene.session;
    const players = {};
    for (const q of Object.values(s.sim.state.players)) if (q.online !== false) players[q.identity.name] = { x: q.location.x, y: q.location.y, id: q.id };
    return { remote: s.remote, me: s.playerId, players, frames: s.mirror?.frames ?? 0, chunks: window.__ftte.scene.chunks.count };
  });

  let a, b, annId;
  await step('two players join with new characters', async () => {
    a = await open('A');
    await joinServer(a, 'Ann');
    b = await open('B');
    await joinServer(b, 'Bo');
    const va = await view(a), vb = await view(b);
    if (!va.remote || !vb.remote) throw new Error('not remote sessions');
    for (const v of [va, vb]) if (!v.players.Ann || !v.players.Bo) throw new Error(`a player is missing: ${JSON.stringify(v.players)}`);
    if (va.chunks < 4 || vb.chunks < 4) throw new Error(`terrain did not stream (${va.chunks}, ${vb.chunks} chunk views)`);
    annId = va.me;
    console.log('  ', JSON.stringify({ frames: [va.frames, vb.frames], chunks: [va.chunks, vb.chunks] }));
  });

  await step("one player's walk shows on the other's screen", async () => {
    const x0 = (await view(b)).players.Ann.x;
    await a.bringToFront();
    await a.keyboard.down('KeyD');
    await a.waitForTimeout(1200);
    await a.keyboard.up('KeyD');
    await a.waitForTimeout(600);
    const x1 = (await view(b)).players.Ann.x;
    const ax = (await view(a)).players.Ann.x;
    if (Math.abs(x1 - x0) < 3) throw new Error(`Ann did not move on B's screen (${x0} → ${x1})`);
    if (Math.abs(x1 - ax) > 0.5) throw new Error(`A and B disagree on where Ann is (${ax} vs ${x1})`);
    await b.screenshot({ path: `${OUT}/mp-01-two-players.png` });
  });

  await step('chat reaches the other player', async () => {
    await b.bringToFront();
    await b.keyboard.press('Enter');
    await b.keyboard.type('안녕 Ann!');
    await b.keyboard.press('Enter');
    await a.waitForFunction(() => [...document.querySelectorAll('.hud-log .toast')].some((e) => e.textContent?.includes('Bo: 안녕 Ann!')), null, { timeout: 5000 });
  });

  await step('pause menu lists the players online', async () => {
    await a.bringToFront();
    await a.keyboard.press('Escape');
    const text = await a.locator('.pause-players').textContent({ timeout: 3000 });
    if (!text?.includes('Ann') || !text.includes('Bo')) throw new Error(`players line: ${text}`);
    await a.screenshot({ path: `${OUT}/mp-02-pause.png` });
    await a.keyboard.press('Escape');
  });

  await step('a player who leaves disappears; rejoining brings the same character back', async () => {
    await a.keyboard.press('Escape');
    await a.getByRole('button', { name: /서버에서 나가기|Leave the server/ }).click();
    await a.waitForSelector('.title-menu button', { timeout: 15000 });
    await b.waitForFunction(() => !Object.values(window.__ftte.scene.session.sim.state.players).some((q) => q.identity.name === 'Ann' && q.online !== false), null, { timeout: 5000 });
    await joinServer(a, null);
    const v = await view(a);
    if (v.me !== annId) throw new Error(`rejoined as ${v.me}, expected ${annId}`);
    await b.waitForFunction(() => Object.values(window.__ftte.scene.session.sim.state.players).some((q) => q.identity.name === 'Ann' && q.online !== false), null, { timeout: 5000 });
  });

  if (errors.length) throw new Error(`console errors:\n${errors.slice(0, 8).join('\n')}`);
  console.log('multiplayer smoke OK');
} catch (e) {
  console.error('✗', e.message);
  if (errors.length) console.error(errors.slice(0, 8).join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  for (const p of procs) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dir, { recursive: true, force: true });
}
