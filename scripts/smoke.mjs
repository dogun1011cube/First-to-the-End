/**
 * Browser smoke test (Playwright + preinstalled Chromium): builds nothing itself — expects a
 * server at SMOKE_URL (default: starts `vite preview` on the built dist/). Creates a world through
 * the real title UI, plays a few seconds (movement, gathering, crafting panel, build mode, save),
 * takes screenshots and fails on uncaught console errors.
 */
import { createRequire } from 'node:module';
// Resolve Playwright through CommonJS so a globally installed copy (NODE_PATH) also works.
const { chromium } = createRequire(import.meta.url)('playwright');
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const OUT = process.env.SMOKE_OUT ?? 'smoke-output';
mkdirSync(OUT, { recursive: true });
let server = null;
let url = process.env.SMOKE_URL;
if (!url) {
  server = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { stdio: 'pipe', detached: true });
  url = 'http://localhost:4173/';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('preview server did not start')), 20000);
    server.stdout.on('data', (d) => { if (String(d).includes('4173')) { clearTimeout(timer); resolve(); } });
    server.on('exit', (c) => reject(new Error(`preview exited ${c}`)));
  });
}

const errors = [];
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); else if (process.env.SMOKE_VERBOSE) console.log('[console]', m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
const step = async (name, fn) => { const t0 = Date.now(); await fn(); console.log(`✓ ${name} (${Date.now() - t0} ms)`); };

try {
  await step('title screen', async () => {
    await page.goto(`${url}?debug=1`);
    await page.waitForSelector('.title-card h1');
    await page.screenshot({ path: `${OUT}/01-title.png` });
  });
  await step('new world form', async () => {
    await page.getByRole('button', { name: /새 세계|New World/ }).click();
    await page.fill('#f-name', 'Tester');
    await page.fill('#f-seed', 'smoke-seed-1');
    await page.screenshot({ path: `${OUT}/02-create.png` });
    await page.click('#f-create');
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
  });
  await step('world renders', async () => {
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${OUT}/03-world.png` });
    const info = await page.evaluate(() => {
      const g = window.__game;
      return { fps: g.frameStats.fps, chunks: g.terrain.count, nodes: g.nodes.visibleCount(), structures: g.structures.count(), tick: g.ctx.state.meta.tick, calls: g.world.renderer.info.render.calls };
    });
    console.log('  ', JSON.stringify(info));
    if (info.chunks < 4) throw new Error('terrain did not load');
    if (info.tick < 10) throw new Error('simulation is not advancing');
  });
  await step('movement', async () => {
    const before = await page.evaluate(() => ({ ...window.__game.player.location }));
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1200);
    await page.keyboard.up('KeyW');
    const after = await page.evaluate(() => ({ ...window.__game.player.location }));
    const moved = Math.hypot(after.x - before.x, after.z - before.z);
    console.log(`   moved ${moved.toFixed(2)} m`);
    if (moved < 1) throw new Error('player did not move');
  });
  await step('gather via first-person UI input', async () => {
    await page.keyboard.press('KeyV'); // first person
    const node = await page.evaluate(() => window.__game.nearestNode(60, 'bush') ?? window.__game.nearestNode(60, 'plant') ?? window.__game.nearestNode(60));
    if (!node) throw new Error('no node nearby');
    const before = await page.evaluate(() => window.__game.ctx.state.inventories[window.__game.player.inventoryId].slots.filter(Boolean).reduce((a, s) => a + s.count, 0));
    // Walk towards the node with W while steering the camera at it.
    for (let i = 0; i < 80; i++) {
      const d = await page.evaluate((n) => { const g = window.__game; g.lookAt(n.x, n.y + 0.5, n.z); const l = g.player.location; return Math.hypot(n.x - l.x, n.z - l.z); }, node);
      if (d < 2.0) break;
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(Math.min(400, d * 120));
      await page.keyboard.up('KeyW');
    }
    await page.evaluate((n) => window.__game.lookAt(n.x, n.y + 0.4, n.z), node);
    await page.waitForTimeout(300);
    const tgt = await page.evaluate(() => window.__game.target && { kind: window.__game.target.kind, id: window.__game.target.id, opts: window.__game.options.map((o) => o.key + ':' + o.label) });
    console.log(`   node ${node.def} target`, JSON.stringify(tgt));
    await page.keyboard.press('KeyE');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/03b-gathering.png` });
    await page.waitForTimeout(4500);
    const after = await page.evaluate(() => window.__game.ctx.state.inventories[window.__game.player.inventoryId].slots.filter(Boolean).reduce((a, s) => a + s.count, 0));
    console.log(`   items ${before} -> ${after}`);
    if (after <= before) throw new Error('gathering through UI produced nothing');
    await page.keyboard.press('KeyQ');
    await page.keyboard.press('KeyV');
  });
  await step('panels open', async () => {
    for (const [key, sel] of [['KeyI', '[data-panel=inventory]'], ['KeyJ', '[data-panel=crafting]'], ['KeyB', '[data-panel=build]'], ['KeyK', '[data-panel=character]'], ['KeyT', '[data-panel=research]'], ['KeyM', '[data-panel=map]'], ['KeyL', '[data-panel=history]']]) {
      await page.keyboard.press(key);
      await page.waitForSelector(sel, { timeout: 3000 });
      await page.waitForTimeout(key === 'KeyM' ? 1500 : 250);
      await page.screenshot({ path: `${OUT}/04-panel-${sel.match(/=(\w+)/)[1]}.png` });
      await page.keyboard.press('Escape');
    }
  });
  await step('build mode ghost', async () => {
    await page.evaluate(() => { const g = window.__game; g.ctx.state.players[g.authority.playerId].status.mode = 'creative'; g.enterBuild('wood_foundation'); });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/05-build.png` });
    const plan = await page.evaluate(() => window.__game.build?.plan ?? null);
    console.log('   plan', JSON.stringify(plan && { ok: plan.ok, error: plan.error, support: plan.support }));
    await page.mouse.click(640, 380);
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
  });
  await step('combat: equip, aim, strike, creature reacts', async () => {
    await page.evaluate(() => { const g = window.__game; g.ctx.state.players[g.authority.playerId].status.mode = 'survival'; g.exitBuild(); });
    const ok = await page.evaluate(() => window.__debug.give('iron_sword', 1));
    if (!ok) throw new Error('debug give failed');
    await page.evaluate(() => {
      const g = window.__game;
      const inv = g.ctx.state.inventories[g.player.inventoryId];
      g.send({ type: 'equip', slot: inv.slots.findIndex((s) => s?.item === 'iron_sword') });
    });
    const ids = await page.evaluate(() => ({
      deer: window.__debug.spawn('deer', 2.2, { frozen: true }),
      wolf: window.__debug.spawn('wolf', 9),
      rabbit: window.__debug.spawn('rabbit', 5, { frozen: true }),
    }));
    if (!ids.deer) throw new Error('could not spawn');
    await page.waitForTimeout(400);
    await page.evaluate((id) => { const g = window.__game; const c = g.ctx.state.sites[g.player.location.siteId].creatures[id]; g.lookAt(c.x, c.y + 0.7, c.z); }, ids.deer);
    await page.waitForTimeout(250);
    const tgt = await page.evaluate(() => window.__game.target?.kind);
    console.log(`   target under crosshair: ${tgt}`);
    const hp0 = await page.evaluate((id) => { const g = window.__game; return g.ctx.state.sites[g.player.location.siteId].creatures[id]?.hp ?? 0; }, ids.deer);
    await page.screenshot({ path: `${OUT}/07-combat-target.png` });
    for (let k = 0; k < 3; k++) {
      await page.mouse.down();
      await page.waitForTimeout(80);
      await page.mouse.up();
      await page.waitForTimeout(900);
    }
    const hp1 = await page.evaluate((id) => { const g = window.__game; return g.ctx.state.sites[g.player.location.siteId].creatures[id]?.hp ?? 0; }, ids.deer);
    console.log(`   deer hp ${hp0.toFixed(1)} -> ${hp1.toFixed(1)}`);
    if (!(hp1 < hp0)) throw new Error('attack did not damage the creature');
    const wolfState = await page.evaluate((id) => { const g = window.__game; return g.ctx.state.sites[g.player.location.siteId].creatures[id]?.ai.state; }, ids.wolf);
    console.log(`   wolf state: ${wolfState}`);
    await page.screenshot({ path: `${OUT}/08-combat-after.png` });
  });
  await step('save', async () => {
    const ok = await page.evaluate(() => window.__game.save('smoke-slot'));
    if (!ok) throw new Error('save failed');
  });
  await step('quit to title and continue', async () => {
    const pos = await page.evaluate(() => ({ ...window.__game.player.location }));
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-panel=menu]');
    await page.getByRole('button', { name: /타이틀로|Quit to title/ }).click();
    await page.waitForSelector('.title-card h1');
    await page.getByRole('button', { name: /이어하기|Continue/ }).click();
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
    await page.waitForTimeout(800);
    const pos2 = await page.evaluate(() => ({ ...window.__game.player.location }));
    const d = Math.hypot(pos.x - pos2.x, pos.z - pos2.z);
    console.log(`   position drift after reload ${d.toFixed(3)} m`);
    if (d > 1.5) throw new Error('loaded position differs');
  });
  await step('night + diagnostics', async () => {
    await page.keyboard.press('F3');
    await page.evaluate(() => { window.__game.ctx.state.meta.time += 600; });
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/06-night.png` });
  });
} catch (e) {
  errors.push(`step failed: ${e.message}`);
  await page.screenshot({ path: `${OUT}/failure.png` }).catch(() => {});
} finally {
  await browser.close();
  if (server) { try { process.kill(-server.pid, 'SIGTERM'); } catch { server.kill(); } }
}

const real = errors.filter((e) => !/GPU stall|WebGL: INVALID|Automatic fallback to software WebGL/.test(e));
if (real.length) {
  console.error('✗ errors:\n' + real.join('\n'));
  process.exit(1);
}
console.log('smoke OK');
process.exit(0);
