/**
 * Browser smoke test (Playwright + the preinstalled Chromium). Expects a built dist/ (npm run
 * build); starts `vite preview` unless SMOKE_URL points at a running server. Plays the real game
 * through its UI: title over the live demo world → new world → character creation → walk, mine,
 * craft a workbench and place it, open every panel, fight a creature, trade at the trader camp
 * (sell logs, buy a torch), smelt iron in a generator-powered electric furnace,
 * carry the ingots away with a filtered inserter and a belt, build a house that a settler moves
 * into (see their goal, talk to them, open the village panel with a traveller and a fever on, change a work
 * priority, buy from the walking merchant), pump water into a tank and let it out of an outlet, sort
 * stone off a belt into a chest and lift coal up a ramp belt, read the factory panel's charts, mark a chair for taking down in plan mode, save and quit to the title,
 * continue, check the world came back, and look at the night. Also: a signal belt that holds logs
 * by a circuit condition set in its panel, the drone port's battery line, a settler's age in their
 * panel, a caravan walking between two far trader camps, and a rocket from the orbit map to Ember,
 * a breathable room with gravity on the station, floating outside it, the trip home and a cargo
 * rocket back to the station. Also checks that terrain chunks come
 * from the worldgen Web Worker. Fails on any step error or uncaught
 * console error. Screenshots go to SMOKE_OUT (default smoke-output/); SMOKE_DPR sets their scale.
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
  server = spawn('npx', ['vite', 'preview', '--port', '4174', '--strictPort'], { stdio: 'pipe', detached: true });
  url = 'http://localhost:4174/';
  let stderr = '';
  server.stderr.on('data', (d) => { stderr += String(d); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('preview server did not start')), 20000);
    server.stdout.on('data', (d) => { if (String(d).includes('4174')) { clearTimeout(timer); resolve(); } });
    server.on('exit', (c) => reject(new Error(`preview exited ${c}: ${stderr.trim().split('\n').slice(0, 3).join(' ')}`)));
  });
}

const errors = [];
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: Number(process.env.SMOKE_DPR ?? 1) });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); else if (process.env.SMOKE_VERBOSE) console.log('[console]', m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
const step = async (name, fn) => { const t0 = Date.now(); await fn(); console.log(`✓ ${name} (${Date.now() - t0} ms)`); };
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });

// ── page-side helpers ──
const player = () => page.evaluate(() => { const p = window.__ftte.scene.session.player; return { x: p.location.x, y: p.location.y, hp: p.vitals.health, alive: p.status.alive }; });
const items = () => page.evaluate(() => {
  const s = window.__ftte.scene.session; const out = {};
  for (const st of s.sim.state.inventories[s.player.inventoryId].slots) if (st) out[st.item] = (out[st.item] ?? 0) + st.count;
  return out;
});
const total = (inv) => Object.values(inv).reduce((a, b) => a + b, 0);
const tick = () => page.evaluate(() => window.__ftte.scene.session.sim.state.meta.tick);
/** Screen position (CSS px) of the centre of world tile (tx, ty). */
const tileScreen = (tx, ty) => page.evaluate(([tx, ty]) => {
  const sc = window.__ftte.scene; const cam = sc.worldCam; const W = sc.session.sim.world.width;
  const near = (x, ref) => x + W * Math.round((ref - x) / W);
  return { x: (near(tx + 0.5, sc.camX) * 8 - cam.worldView.x) * cam.zoom, y: ((ty + 0.5) * 8 - cam.worldView.y) * cam.zoom };
}, [tx, ty]);
const selectItem = async (item) => {
  const idx = await page.evaluate((item) => { const s = window.__ftte.scene.session; return s.sim.state.inventories[s.player.inventoryId].slots.findIndex((x) => x?.item === item); }, item);
  if (idx < 0 || idx > 9) throw new Error(`${item} is not on the hotbar (slot ${idx})`);
  await page.keyboard.press(`Digit${(idx + 1) % 10}`);
  await page.waitForTimeout(150);
};

try {
  await step('title screen over the live demo world', async () => {
    await page.goto(`${url}?debug=1`);
    await page.waitForSelector('.title-menu button');
    await page.waitForFunction(() => window.__ftte?.scene?.session, null, { timeout: 30000 });
    const t0 = await tick();
    await page.waitForTimeout(800);
    if ((await tick()) <= t0) throw new Error('demo world simulation is not running');
    await shot('01-title');
  });

  await step('new world → character creation → start', async () => {
    await page.getByRole('button', { name: /새 세계|New World/ }).click();
    await page.fill('#nw-name', 'Smoke World');
    await page.fill('#nw-seed', 'smoke-seed-1');
    await page.getByRole('button', { name: /작음|Small/ }).click();
    await shot('02-new-world');
    await page.getByRole('button', { name: /^(다음|Next)$/ }).click();
    await page.fill('#cc-name', 'Tester');
    await shot('03-character');
    await page.getByRole('button', { name: /모험 시작|Start Adventure/ }).click();
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
  });

  await step('world renders and simulates', async () => {
    await page.waitForTimeout(2000);
    const info = await page.evaluate(() => {
      const sc = window.__ftte.scene; const t = sc.session.sim.world.tiles;
      return { chunks: sc.chunks.count, tick: sc.session.sim.state.meta.tick, seed: sc.session.sim.state.meta.seed, worldgen: sc.worldgen?.state, worker: t.pregenUsed, generated: t.generatedCount };
    });
    console.log('  ', JSON.stringify(info));
    if (info.worldgen !== 'ready' || info.worker === 0) throw new Error(`worldgen worker not in use (${info.worldgen}, ${info.worker} of ${info.generated} chunks)`);
    if (info.seed !== 'smoke-seed-1') throw new Error('world seed from the form was not used');
    if (info.chunks < 4) throw new Error('terrain chunks did not load');
    if (info.tick < 30) throw new Error('simulation is not advancing');
    await shot('04-world');
  });

  await step('movement (walk + jump)', async () => {
    const a = await player();
    await page.keyboard.down('KeyD');
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Space'); await page.waitForTimeout(350); }
    await page.keyboard.up('KeyD');
    await page.keyboard.down('KeyA');
    await page.waitForTimeout(300);
    await page.keyboard.up('KeyA');
    const b = await player();
    console.log(`   moved ${(b.x - a.x).toFixed(2)} tiles`);
    if (Math.abs(b.x - a.x) < 1) throw new Error('player did not move');
  });

  await step('mining with the pickaxe', async () => {
    await selectItem('stone_pickaxe');
    const before = total(await items());
    // The walk step ends with jumps: wait until the player has landed, then mine the tile that holds
    // them up (on a ledge edge that is not always the one straight below the centre).
    const ground = () => page.evaluate(() => {
      const s = window.__ftte.scene.session; const p = s.player.location; const y = Math.floor(p.y);
      for (const dx of [0, -0.5, 0.5]) { const x = Math.floor(p.x + dx); if (s.sim.world.solidAt(x, y)) return { x, y }; }
      return null;
    });
    let g = await ground();
    for (let i = 0; i < 25 && !g; i++) { await page.waitForTimeout(200); g = await ground(); }
    if (!g) throw new Error('player is not standing on ground');
    const pos = await tileScreen(g.x, g.y); // the tile under the feet
    await page.mouse.move(pos.x, pos.y);
    await page.mouse.down();
    await page.waitForTimeout(3000);
    await page.mouse.up();
    await page.waitForTimeout(800);
    const after = total(await items());
    console.log(`   items ${before} → ${after}`);
    if (after <= before) throw new Error('mining produced nothing');
  });

  await step('craft a workbench through the crafting panel', async () => {
    if (!(await page.evaluate(() => window.__ftte.debug.give('log', 3)))) throw new Error('debug give failed');
    await page.keyboard.press('KeyC');
    await page.waitForSelector('.panel-crafting.open');
    await page.fill('.panel-crafting input.search', 'workbench');
    await page.waitForTimeout(300);
    await shot('05-crafting');
    let crafted = false;
    for (const row of await page.$$('.panel-crafting .recipe')) {
      await row.click();
      await page.waitForTimeout(120);
      const btn = await page.$('.panel-crafting .recipe-detail .btn.primary:not([disabled])');
      if (btn) { await btn.click(); crafted = true; break; }
    }
    if (!crafted) throw new Error('no craftable workbench recipe');
    await page.waitForTimeout(5000);
    await page.keyboard.press('KeyC');
    if (!(await items()).workbench) throw new Error('workbench not crafted');
  });

  await step('place the workbench where the ghost turns green', async () => {
    await selectItem('workbench');
    const p = await player();
    const spots = await page.evaluate(() => {
      const s = window.__ftte.scene.session; const W = s.sim.world; const p = s.player; const out = [];
      for (const dx of [2, -2, 3, -3, 1, -1, 4, -4]) {
        const x = Math.floor(p.location.x) + dx; let y = Math.floor(p.location.y) - 5;
        while (y < p.location.y + 4 && !W.solidAt(x, y + 1)) y++;
        out.push({ x, y });
      }
      return out;
    });
    let placed = false;
    for (const sp of spots) {
      const pos = await tileScreen(sp.x, sp.y);
      await page.mouse.move(pos.x, pos.y);
      await page.waitForTimeout(150);
      const green = await page.evaluate(() => { const g = window.__ftte.scene.entities.ghost; return g.visible && g.tintTopLeft === 0xb0ffb0; });
      if (!green) continue;
      await shot('06-ghost');
      await page.mouse.down(); await page.waitForTimeout(200); await page.mouse.up();
      await page.waitForTimeout(400);
      placed = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).some((o) => o.def === 'workbench'));
      if (placed) break;
    }
    void p;
    if (!placed) throw new Error('could not place the workbench');
  });

  await step('every panel opens and closes', async () => {
    for (const [key, panel] of [['KeyE', 'inventory'], ['KeyC', 'crafting'], ['KeyK', 'character'], ['KeyT', 'research'], ['KeyM', 'map'], ['KeyF', 'factory']]) {
      await page.keyboard.press(key);
      await page.waitForSelector(`.panel-${panel}.open`, { timeout: 3000 });
      await page.waitForTimeout(panel === 'map' ? 1200 : 250);
      await shot(`07-panel-${panel}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector(`.panel-${panel}.open`, { state: 'detached', timeout: 3000 }).catch(async () => {
        if (await page.$(`.panel-${panel}.open`)) throw new Error(`${panel} panel did not close`);
      });
    }
    if (await page.$('.modal')) await page.keyboard.press('Escape');
  });

  await step('combat: strike a creature with a knife', async () => {
    await page.evaluate(() => window.__ftte.debug.give('flint_knife', 1));
    await selectItem('flint_knife');
    const id = await page.evaluate(() => window.__ftte.debug.spawn('gel_blob', 2));
    if (!id) throw new Error('could not spawn a creature');
    const hp = () => page.evaluate((id) => window.__ftte.scene.session.sim.state.creatures[id]?.hp ?? 0, id);
    const hp0 = await hp();
    // A hopping blob knocks the player back, so keep closing in (up to 24 tries) until a swing lands.
    let swings = 0;
    for (let k = 0; k < 24 && swings < 6 && (await hp()) > 0; k++) {
      const c = await page.evaluate((id) => { const s = window.__ftte.scene.session; const c = s.sim.state.creatures[id]; return c && { x: c.x, y: c.y, dx: c.x - s.player.location.x }; }, id);
      if (!c) break;
      // Step towards it when it is out of knife reach.
      if (Math.abs(c.dx) > 1.6) { const key = c.dx > 0 ? 'KeyD' : 'KeyA'; await page.keyboard.down(key); await page.waitForTimeout(160); await page.keyboard.up(key); continue; }
      const pos = await tileScreen(c.x - 0.5, c.y - 1);
      await page.mouse.move(pos.x, pos.y);
      await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up();
      swings++;
      await page.waitForTimeout(500);
      if (swings < 4) await shot('08-combat');
      if ((await hp()) < hp0) break;
    }
    const hp1 = await hp();
    console.log(`   creature hp ${hp0.toFixed(1)} → ${hp1.toFixed(1)} (${swings} swings)`);
    if (!(hp1 < hp0)) throw new Error(`attacks did not damage the creature (${swings} swings)`);
  });

  await step('trade at the trader camp', async () => {
    const id = await page.evaluate(() => window.__ftte.debug.gotoStructure('trader_camp'));
    if (!id) throw new Error('no trader camp in this world');
    await page.waitForTimeout(1500);
    const stall = await page.evaluate(() => { const o = Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall'); return o && { x: o.x, y: o.y }; });
    if (!stall) throw new Error('caravan stall was not generated');
    await page.evaluate((st) => window.__ftte.debug.teleport(st.x - 1, st.y + 1), stall);
    await page.waitForTimeout(600);
    await shot('08b-trader-camp');
    await page.evaluate(() => window.__ftte.debug.give('log', 20));
    const pos = await tileScreen(stall.x + 1, stall.y - 1);
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-market.open', { timeout: 3000 });
    const wallet = () => page.evaluate(() => window.__ftte.scene.session.player.wallet);
    const w0 = await wallet();
    await page.locator('.panel-market .trade-row', { hasText: /통나무|Log/ }).last().getByRole('button', { name: /모두 팔기|Sell all/ }).click();
    await page.waitForTimeout(300);
    const w1 = await wallet();
    const torches = (await items()).torch_item ?? 0;
    await page.locator('.panel-market .trade-row', { hasText: /횃불|Torch/ }).first().getByRole('button', { name: /^(1개 사기|Buy 1)$/ }).click();
    await page.waitForTimeout(300);
    const w2 = await wallet();
    await shot('08c-trade');
    console.log(`   wallet ${w0} → ${w1} (sold logs) → ${w2} (bought a torch)`);
    if (!(w1 > w0)) throw new Error('selling logs paid nothing');
    if (!(w2 < w1) || ((await items()).torch_item ?? 0) !== torches + 1) throw new Error('buying a torch failed');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    if (await page.$('.panel-market.open')) throw new Error('trade panel did not close');
  });

  await step('power a furnace from a generator', async () => {
    // Build past the camp's east end (the camp spans the stall's x - 8 … + 14).
    const stallX = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall').x);
    await page.evaluate((x) => window.__ftte.debug.teleport(x + 20), stallX);
    await page.waitForTimeout(500);
    const ids = await page.evaluate(() => {
      const d = window.__ftte.debug;
      d.tech('iron_working');
      const gen = d.place('burner_generator', 2), fur = d.place('electric_furnace', 4), chest = d.place('chest', 6);
      if (!gen || !fur || !chest) return null;
      d.fill(gen, 'coal', 4); d.fill(chest, 'iron_ore', 6); d.fill(chest, 'coal', 3);
      return { gen, fur, chest };
    });
    if (!ids) throw new Error('could not place the power test machines');
    await page.waitForTimeout(400);
    const fo = await page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, ids.fur);
    const pos = await tileScreen(fo.x + 1, fo.y - 1);
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-container.open .machine-recipe', { timeout: 3000 });
    const value = await page.$$eval('select.machine-recipe option', (os) => os.find((o) => /(철광석|Iron Ore) 2/.test(o.textContent))?.value);
    if (!value) throw new Error('electric furnace does not offer iron smelting');
    await page.selectOption('select.machine-recipe', value);
    const ingots = () => page.evaluate((id) => {
      const s = window.__ftte.scene.session.sim.state;
      return s.inventories[s.objects[id].inventoryId].slots.reduce((n, x) => n + (x?.item === 'iron_ingot' ? x.count : 0), 0);
    }, ids.chest);
    const t0 = Date.now();
    while ((await ingots()) < 1 && Date.now() - t0 < 20000) await page.waitForTimeout(500);
    await shot('08d-power');
    const st = await page.evaluate((ids) => { const s = window.__ftte.scene.session.sim.state; return { gen: s.objects[ids.gen].state, fur: s.objects[ids.fur].state }; }, ids);
    console.log(`   furnace ${st.fur.status}, generator ${st.gen.output} W, ingots ${await ingots()}`);
    if ((await ingots()) < 1) throw new Error(`no ingot smelted (furnace ${st.fur.status}, powered ${st.fur.powered})`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  });

  await step('carry ingots away with an inserter and a belt', async () => {
    // furnace chest (dx 6–7) → inserter (8, filtered to ingots) → belts (9–10) → chest (11–12); a pole links the inserter.
    const ids = await page.evaluate(() => {
      const d = window.__ftte.debug, s = window.__ftte.scene.session;
      s.player.location.facing = 1;
      const ins = d.place('inserter', 8), b1 = d.place('conveyor_belt', 9), b2 = d.place('conveyor_belt', 10), chest = d.place('chest', 11), pole = d.place('power_pole', 13);
      return ins && b1 && b2 && chest && pole ? { ins, chest } : null;
    });
    if (!ids) throw new Error('could not place the logistics line');
    const ins = await page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, ids.ins);
    const home = await player();
    await page.evaluate((o) => window.__ftte.debug.teleport(o.x - 1, o.y + 1), ins);
    await page.waitForTimeout(300);
    const pos = await tileScreen(ins.x, ins.y);
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-machine.open .machine-filter', { timeout: 3000 });
    // Wait for an ingot to show up in the source chest so the filter can offer it.
    const t0 = Date.now();
    while (!(await page.$$eval('select.machine-filter option', (os) => os.some((o) => o.value === 'iron_ingot'))) && Date.now() - t0 < 20000) await page.waitForTimeout(400);
    await page.selectOption('select.machine-filter', 'iron_ingot');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.evaluate((p) => window.__ftte.debug.teleport(p.x, p.y), home);
    const moved = () => page.evaluate((id) => {
      const s = window.__ftte.scene.session.sim.state;
      return s.inventories[s.objects[id].inventoryId].slots.reduce((n, x) => n + (x?.item === 'iron_ingot' ? x.count : 0), 0);
    }, ids.chest);
    const t1 = Date.now();
    while ((await moved()) < 1 && Date.now() - t1 < 20000) await page.waitForTimeout(400);
    await shot('08e-logistics');
    const st = await page.evaluate((id) => window.__ftte.scene.session.sim.state.objects[id].state, ids.ins);
    console.log(`   inserter ${st.status} (filter ${st.filter}), ingots delivered ${await moved()}`);
    if ((await moved()) < 1) throw new Error(`no ingot reached the far chest (inserter ${st.status}, powered ${st.powered})`);
    if (st.filter !== 'iron_ingot') throw new Error('the inserter filter was not set from its panel');
  });

  await step('pump water into a tank, let it out through an outlet', async () => {
    const stallX = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall').x);
    await page.evaluate((x) => { window.__ftte.debug.teleport(x + 110); window.__ftte.debug.timeOfDay(0.45); }, stallX);
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__ftte.debug.clearCreatures(90));
    // A flat stone floor; a walled pool with a pump; a pipe over the wall to a tank; a pipe and an outlet; power on the left.
    const rig = await page.evaluate(() => {
      const d = window.__ftte.debug, s = window.__ftte.scene.session, w = s.sim.world, T = w.tiles, stone = w.reg.tid('stone');
      const x0 = Math.floor(s.player.location.x) + 4, gy = Math.floor(s.player.location.y) - 1;
      for (let x = x0 - 9; x <= x0 + 34; x++) {
        for (let y = gy - 30; y <= gy; y++) { T.setFg(x, y, 0, 0); T.setLiquid(x, y, 0, 0); }
        T.setFg(x, gy + 1, stone, 1);
      }
      for (let dy = 0; dy <= 3; dy++) { T.setFg(x0 - 1, gy - dy, stone, 1); T.setFg(x0 + 4, gy - dy, stone, 1); }
      for (let dx = 0; dx <= 3; dx++) { T.setLiquid(x0 + dx, gy, 255, 1); T.setLiquid(x0 + dx, gy - 1, 255, 1); }
      const ids = { pump: d.placeAt('electric_pump', x0 + 1, gy), tank: d.placeAt('fluid_tank', x0 + 8, gy), outlet: d.placeAt('outlet', x0 + 11, gy) };
      for (const [x, y] of [[x0 + 1, gy - 2], [x0 + 1, gy - 3], [x0 + 2, gy - 3], [x0 + 3, gy - 3], [x0 + 4, gy - 3], [x0 + 5, gy - 3], [x0 + 6, gy - 3], [x0 + 7, gy - 3], [x0 + 7, gy - 2], [x0 + 10, gy]]) d.placeAt('pipe', x, y);
      const gen = d.placeAt('burner_generator', x0 - 7, gy);
      d.placeAt('power_pole', x0 - 4, gy);
      d.fill(gen, 'coal', 10);
      s.sim.state.objects[ids.outlet].state.closed = true;
      return { ...ids, x0, gy };
    });
    if (!rig.pump || !rig.tank || !rig.outlet) throw new Error('could not build the pump rig');
    const net = () => page.evaluate((id) => {
      const s = window.__ftte.scene.session.sim.state;
      let n = 0;
      for (const o of Object.values(s.objects)) if (['pipe', 'fluid_tank', 'electric_pump', 'outlet'].includes(o.def)) n += Number(o.state.liq ?? 0);
      return { n, pump: s.objects[id].state.status };
    }, rig.pump);
    const t0 = Date.now();
    while ((await net()).n < 600 && Date.now() - t0 < 15000) await page.waitForTimeout(400);
    const filled = await net();
    console.log(`   network holds ${filled.n} units, pump ${filled.pump}`);
    if (filled.n < 600) throw new Error(`the pump did not fill the tank (pump ${filled.pump})`);
    await page.evaluate((x) => window.__ftte.debug.teleport(x + 6), rig.x0);
    await page.waitForTimeout(400);
    await shot('08j-fluids');
    // Open the outlet from its panel: liquid comes out.
    const pos = await tileScreen(rig.x0 + 11, rig.gy);
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-machine.open .progress-fill.fluid', { timeout: 3000 });
    const panel = await page.textContent('.panel-machine');
    if (!/물|Water/.test(panel ?? '')) throw new Error(`outlet panel does not show the water: ${panel}`);
    await page.locator('.panel-machine').getByRole('button', { name: /^(열기|Open)$/ }).click();
    await page.waitForTimeout(1500);
    const out = await page.evaluate((r) => {
      const s = window.__ftte.scene.session; const o = s.sim.state.objects[r.outlet];
      return { closed: !!o.state.closed, liq: s.sim.world.tiles.liq(r.x0 + 11, r.gy) + s.sim.world.tiles.liq(r.x0 + 12, r.gy) + s.sim.world.tiles.liq(r.x0 + 13, r.gy) };
    }, rig);
    if (out.closed) throw new Error('the outlet did not open from its panel');
    if (out.liq <= 0) throw new Error('no water came out of the open outlet');
    await shot('08k-outlet');
    await page.keyboard.press('Escape');
    await page.evaluate((id) => { window.__ftte.scene.session.sim.state.objects[id].state.closed = true; }, rig.outlet);
  });

  await step('a sorter belt drops stone into the chest below; a ramp belt lifts items a row', async () => {
    const rig = await page.evaluate(() => {
      const d = window.__ftte.debug, s = window.__ftte.scene.session, w = s.sim.world, T = w.tiles, stone = w.reg.tid('stone');
      const x1 = Math.floor(s.player.location.x) + 14, gy = Math.floor(s.player.location.y) - 1;
      s.player.location.facing = 1;
      // Sorter line two rows up on blocks; the sorter sits over a chest.
      for (const [x, y] of [[x1, gy - 1], [x1 + 1, gy - 1], [x1 + 4, gy - 1], [x1 + 4, gy], [x1 + 5, gy], [x1 + 6, gy], [x1 + 11, gy], [x1 + 12, gy], [x1 + 13, gy]]) T.setFg(x, y, stone, 1);
      const below = d.placeAt('chest', x1 + 2, gy);
      const end = d.placeAt('chest', x1 + 5, gy - 1);
      for (const x of [x1, x1 + 1, x1 + 3, x1 + 4]) d.placeAt('conveyor_belt', x, gy - 2);
      const sorter = d.placeAt('sorter_belt', x1 + 2, gy - 2);
      // Ramp line: two belts on the floor, a ramp a row up, a belt and a chest beyond it.
      d.placeAt('conveyor_belt', x1 + 8, gy);
      d.placeAt('conveyor_belt', x1 + 9, gy);
      const ramp = d.placeAt('ramp_belt', x1 + 10, gy - 1);
      d.placeAt('conveyor_belt', x1 + 11, gy - 1);
      const top = d.placeAt('chest', x1 + 12, gy - 1);
      d.give('stone', 1); d.give('log', 1);
      return { x1, gy, below, end, sorter, ramp, top };
    });
    if (!rig.below || !rig.end || !rig.sorter || !rig.ramp || !rig.top) throw new Error('could not build the belt lines');
    await page.evaluate(() => window.__ftte.debug.clearCreatures(90));
    await page.evaluate((r) => window.__ftte.debug.teleport(r.x1 + 2, r.gy + 1), rig);
    await page.waitForTimeout(600);
    // The camera eases after a teleport: if the first click lands before it settles, click again.
    for (let i = 0; i < 2; i++) {
      const pos = await tileScreen(rig.x1 + 2, rig.gy - 2);
      await page.mouse.click(pos.x, pos.y, { button: 'right' });
      if (await page.waitForSelector('.panel-machine.open .machine-filter', { timeout: 3000 }).then(() => true, () => i === 1 && Promise.reject(new Error('the sorter belt panel did not open')))) break;
      await page.keyboard.press('Escape');
    }
    await page.selectOption('select.machine-filter', 'stone');
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');
    await page.evaluate((r) => {
      const d = window.__ftte.debug;
      d.teleport(r.x1 - 6, r.gy + 1);
      ['log', 'stone', 'log', 'stone'].forEach((it, i) => d.dropAt(it, 1, r.x1 + 0.4 + i * 0.6, r.gy - 2));
      ['coal', 'coal', 'coal'].forEach((it, i) => d.dropAt(it, 1, r.x1 + 8.4 + i * 0.6, r.gy));
      d.teleport(r.x1 + 6, r.gy + 1);
    }, rig);
    const count = (id, item) => page.evaluate(([id, item]) => {
      const s = window.__ftte.scene.session.sim.state;
      return s.inventories[s.objects[id].inventoryId].slots.reduce((n, x) => n + (x?.item === item ? x.count : 0), 0);
    }, [id, item]);
    await page.waitForTimeout(1300);
    await shot('08l-belts');
    const t0 = Date.now();
    while (((await count(rig.below, 'stone')) < 2 || (await count(rig.end, 'log')) < 2 || (await count(rig.top, 'coal')) < 3) && Date.now() - t0 < 10000) await page.waitForTimeout(400);
    const got = { stoneBelow: await count(rig.below, 'stone'), logBelow: await count(rig.below, 'log'), logEnd: await count(rig.end, 'log'), coalTop: await count(rig.top, 'coal') };
    console.log(`   sorted ${got.stoneBelow} stone below, ${got.logEnd} logs on; ramp lifted ${got.coalTop} coal`);
    if (got.stoneBelow !== 2 || got.logBelow !== 0 || got.logEnd !== 2) throw new Error(`sorter result ${JSON.stringify(got)}`);
    if (got.coalTop !== 3) throw new Error(`ramp delivered ${got.coalTop}/3`);
  });

  await step('a signal belt holds logs while its chest has enough (circuit condition from its panel)', async () => {
    const rig = await page.evaluate(() => {
      const d = window.__ftte.debug, s = window.__ftte.scene.session;
      d.clearCreatures(90);
      const a = d.place('conveyor_belt', 18), b = d.place('conveyor_belt', 19), gate = d.place('signal_belt', 20), chest = d.place('chest', 21);
      d.give('log', 1); // the condition list offers what is in the chest or the bag
      const o = gate && s.sim.state.objects[gate];
      return a && b && gate && chest ? { gate, chest, x: o.x, y: o.y } : null;
    });
    if (!rig) throw new Error('could not build the signal belt line');
    await page.evaluate((r) => window.__ftte.debug.teleport(r.x - 1, r.y + 1), rig);
    await page.waitForTimeout(600);
    // Right-click a signal belt: its panel (it does not flip). Click again if the camera was still easing.
    for (let i = 0; i < 2; i++) {
      const pos = await tileScreen(rig.x, rig.y);
      await page.mouse.click(pos.x, pos.y, { button: 'right' });
      if (await page.waitForSelector('.panel-machine.open .circuit-row', { timeout: 3000 }).then(() => true, () => i === 1 && Promise.reject(new Error('the signal belt panel did not open')))) break;
      await page.keyboard.press('Escape');
    }
    await page.selectOption('.panel-machine.open select.circuit-item', 'log');
    await page.selectOption('.panel-machine.open select.circuit-op', '<');
    await page.fill('.panel-machine.open input.circuit-count', '2');
    await page.locator('.panel-machine.open .circuit-row').getByRole('button', { name: /^(적용|Apply)$/ }).click();
    await page.waitForTimeout(300);
    const cond = await page.evaluate((id) => window.__ftte.scene.session.sim.state.objects[id].state.cond, rig.gate);
    if (cond !== 'log<2') throw new Error(`condition not set from the panel (${cond})`);
    await page.keyboard.press('Escape');
    // Four logs ride in: two reach the chest, two wait at the signal belt.
    await page.evaluate((r) => {
      const d = window.__ftte.debug;
      d.teleport(r.x - 10, r.y + 1);
      for (let i = 0; i < 4; i++) d.dropAt('log', 1, r.x - 2 + 0.3 + i * 0.6, r.y);
    }, rig);
    const inChest = () => page.evaluate((id) => {
      const s = window.__ftte.scene.session.sim.state;
      return s.inventories[s.objects[id].inventoryId].slots.reduce((n, x) => n + (x?.item === 'log' ? x.count : 0), 0);
    }, rig.chest);
    const onBelt = () => page.evaluate((r) => Object.values(window.__ftte.scene.session.sim.state.drops)
      .filter((d) => d.stack.item === 'log' && Math.abs(d.x - r.x) < 4).reduce((n, d) => n + d.stack.count, 0), rig);
    const t0 = Date.now();
    while (((await inChest()) < 2 || (await onBelt()) !== 2) && Date.now() - t0 < 10000) await page.waitForTimeout(300);
    await page.waitForTimeout(1500);
    const got = { chest: await inChest(), waiting: await onBelt() };
    console.log(`   chest ${got.chest} logs, ${got.waiting} held at the signal belt`);
    if (got.chest !== 2 || got.waiting !== 2) throw new Error(`signal belt result ${JSON.stringify(got)}`);
    await page.evaluate((r) => window.__ftte.debug.teleport(r.x - 4, r.y + 1), rig);
    await page.waitForTimeout(700);
    await shot('08l2-signal-belt');
  });

  await step('the factory panel charts power and lists the grids', async () => {
    await page.keyboard.press('KeyF');
    await page.waitForSelector('.panel-factory.open .chart-svg path', { timeout: 5000 });
    await page.waitForTimeout(1200);
    const tiles = await page.textContent('.panel-factory .stat-tiles');
    const nets = await page.locator('.panel-factory .net-row').count();
    const made = await page.locator('.panel-factory .bar-row').count();
    console.log(`   ${tiles?.replace(/\s+/g, ' ')} · ${nets} networks · ${made} items made`);
    if (!/\d+ W/.test(tiles ?? '')) throw new Error(`no power figures: ${tiles}`);
    if (nets < 2) throw new Error('the grid and pipe networks are not listed');
    const box = await page.locator('.panel-factory .chart-svg').first().boundingBox();
    await page.mouse.move(box.x + box.width * 0.97, box.y + box.height * 0.5);
    await page.waitForSelector('.panel-factory .chart-tip.show', { timeout: 3000 });
    await shot('08m-factory');
    await page.locator('.panel-factory').getByRole('button', { name: /표로 보기|Show as table/ }).click();
    await page.waitForSelector('.panel-factory .data-table tbody tr', { timeout: 3000 });
    await page.keyboard.press('KeyF');
    await page.waitForTimeout(200);
    if (await page.locator('.panel-factory.open').count()) throw new Error('F did not close the factory panel');
  });

  await step('drones carry stone between marked chests; a machine priority from its panel', async () => {
    const stallX = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall').x);
    await page.evaluate((x) => { window.__ftte.debug.teleport(x + 150); window.__ftte.debug.timeOfDay(0.45); }, stallX);
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__ftte.debug.clearCreatures(90));
    const ids = await page.evaluate(() => {
      const d = window.__ftte.debug;
      d.tech('electronics');
      d.give('stone', 2); d.give('coal', 1); // the request list offers what is in the chest or the bag
      const gen = d.place('burner_generator', 2), port = d.place('drone_port', 4), a = d.place('chest', 7), b = d.place('chest', 16);
      if (!gen || !port || !a || !b) return null;
      d.fill(gen, 'coal', 8); d.fill(a, 'stone', 30); d.fill(a, 'coal', 10);
      return { gen, port, a, b };
    });
    if (!ids) throw new Error('could not place the drone test');
    const objAt = (id) => page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, id);
    const open = async (id, side = -1) => {
      const o = await objAt(id);
      // Stand beside it (things further than arm's reach do not open).
      await page.evaluate(([o, side]) => window.__ftte.debug.teleport(o.x + side, o.y + 1), [o, side]);
      await page.waitForTimeout(300);
      const pos = await tileScreen(o.x + 0.5, o.y - 0.5);
      await page.mouse.click(pos.x, pos.y, { button: 'right' });
      await page.waitForSelector('.panel.open', { timeout: 3000 });
      await page.waitForTimeout(200);
    };
    // The source chest: a provider, from its panel.
    await open(ids.a);
    await page.locator('.panel.open').getByRole('button', { name: /^(공급|Provider)$/ }).click();
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    // The far chest asks for 12 stone.
    await open(ids.b);
    await page.selectOption('.panel.open select.logi-input', 'stone');
    await page.fill('.panel.open input.logi-input', '12');
    await page.locator('.panel.open').getByRole('button', { name: /^(요청 정하기|Set request)$/ }).click();
    await page.waitForTimeout(300);
    // …and 5 coal: a requester asks for several items, each to its own count.
    await page.selectOption('.panel.open select.logi-input', 'coal');
    await page.fill('.panel.open input.logi-input', '5');
    await page.locator('.panel.open').getByRole('button', { name: /^(요청 정하기|Set request)$/ }).click();
    await page.waitForTimeout(300);
    await shot('08n-logistics-chest');
    await page.keyboard.press('Escape');
    const st = await page.evaluate((ids) => { const s = window.__ftte.scene.session.sim.state; return [s.objects[ids.a].state.logi, s.objects[ids.b].state.logi, s.objects[ids.b].state.req]; }, ids);
    if (st.join() !== 'provide,request,stone=12;coal=5') throw new Error(`chest marks not set from their panels: ${st.join()}`);
    const stone = () => page.evaluate((id) => {
      const s = window.__ftte.scene.session.sim.state;
      return s.inventories[s.objects[id].inventoryId].slots.reduce((n, x) => n + (x?.item === 'stone' ? x.count : 0), 0);
    }, ids.b);
    const t0 = Date.now();
    let flying = false;
    while ((await stone()) < 12 && Date.now() - t0 < 20000) {
      await page.waitForTimeout(300);
      if (!flying && await page.evaluate((id) => (window.__ftte.scene.session.sim.state.ext.drones?.[id] ?? []).some((d) => d.s === 'deliver'), ids.port)) {
        flying = true;
        await shot('08o-drones');
      }
    }
    const coal = () => page.evaluate((id) => {
      const s = window.__ftte.scene.session.sim.state;
      return s.inventories[s.objects[id].inventoryId].slots.reduce((n, x) => n + (x?.item === 'coal' ? x.count : 0), 0);
    }, ids.b);
    while ((await coal()) < 5 && Date.now() - t0 < 30000) await page.waitForTimeout(300);
    console.log(`   requester holds ${await stone()} stone and ${await coal()} coal`);
    if ((await stone()) !== 12) throw new Error(`drones delivered ${await stone()}/12 stone`);
    if ((await coal()) !== 5) throw new Error(`drones delivered ${await coal()}/5 coal`);
    // Construction plans in range: a drone takes down a block of the hillside (top first), then
    // fetches stone from the provider and builds it back in the hole.
    const spot = await page.evaluate((ids) => {
      const s = window.__ftte.scene.session, w = s.sim.world, a = s.sim.state.objects[ids.a];
      const why = [];
      for (let x = a.x + 3; x < a.x + 9; x++) {
        for (let y = a.y - 2; y <= a.y + 1; y++) {
          if (!w.solidAt(x, y) || !w.solidAt(x, y + 1) || w.objectAt(x, y)) continue;
          const r = s.sim.command(s.playerId, { type: 'planRemove', x: x + 0.5, y: y + 0.5 });
          if (r.ok) return { x, y };
          why.push(`${x - a.x},${y - a.y}:${r.error}`);
        }
      }
      return { why: why.join(' ') || 'no solid block beside the chest' };
    }, ids);
    if (!spot || spot.why !== undefined) throw new Error(`could not plan a removal for the drones (${spot?.why})`);
    const tileAt = () => page.evaluate((spot) => { const w = window.__ftte.scene.session.sim.world; return w.reg.tiles[w.tiles.fg(w.wrap(spot.x), spot.y)]?.id ?? 'air'; }, spot);
    const was = await tileAt();
    const t1 = Date.now();
    let working = false;
    const watch = async (label) => {
      if (!working && await page.evaluate((id) => (window.__ftte.scene.session.sim.state.ext.drones?.[id] ?? []).some((d) => d.s === 'build'), ids.port)) {
        working = true;
        await shot(label);
      }
    };
    while ((await tileAt()) !== 'air' && Date.now() - t1 < 25000) { await page.waitForTimeout(300); await watch('08o2-drone-remove'); }
    if ((await tileAt()) !== 'air') throw new Error(`the drones did not take down the ${was} block`);
    const planned = await page.evaluate((spot) => { const s = window.__ftte.scene.session; return s.sim.command(s.playerId, { type: 'planPlace', item: 'stone', x: spot.x + 0.5, y: spot.y + 0.5 }); }, spot);
    if (!planned.ok) throw new Error(`could not plan a stone block in the hole (${planned.error})`);
    working = false;
    const t2 = Date.now();
    while ((await tileAt()) !== 'stone' && Date.now() - t2 < 25000) { await page.waitForTimeout(300); await watch('08o3-drone-build'); }
    const portBuilt = await page.evaluate((id) => window.__ftte.scene.session.sim.state.objects[id].state.built ?? 0, ids.port);
    console.log(`   drones took down ${was} at ${spot.x},${spot.y} and built stone there: ${await tileAt()} (port count ${portBuilt})`);
    if ((await tileAt()) !== 'stone' || portBuilt < 2) throw new Error('the drones did not build the construction plan');
    // The port's panel: its fleet, and a priority set from the buttons.
    await open(ids.port, 2);
    await page.locator('.panel.open').getByRole('button', { name: /^(높음|High)$/ }).click();
    await page.waitForTimeout(300);
    await shot('08p-droneport');
    const prio = await page.evaluate((id) => window.__ftte.scene.session.sim.state.objects[id].state.prio, ids.port);
    if (prio !== 1) throw new Error(`priority not set from the panel (${prio})`);
    // Drones run on batteries: the panel says how full they are.
    const portText = await page.textContent('.panel.open');
    if (!/배터리 평균 \d+%|Battery \d+% on average/.test(portText)) throw new Error('the drone port panel shows no battery line');
    await page.keyboard.press('Escape');
  });

  await step('overload: a fuse box cuts the low-priority arc smelter; the circuit factory offers circuits', async () => {
    const stallX = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall').x);
    await page.evaluate((x) => { window.__ftte.debug.teleport(x + 190); window.__ftte.debug.timeOfDay(0.45); }, stallX);
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__ftte.debug.clearCreatures(90));
    // generator (120 W) · fuse box · arc smelter (250 W) · its chest; the circuit factory further on, unpowered.
    const ids = await page.evaluate(() => {
      const d = window.__ftte.debug;
      d.tech('electricity'); d.tech('electronics');
      const gen = d.place('burner_generator', 2), fuse = d.place('fuse_box', 4), arc = d.place('arc_smelter', 5), chest = d.place('chest', 8), cf = d.place('circuit_factory', 13);
      if (!gen || !fuse || !arc || !chest || !cf) return null;
      d.fill(gen, 'coal', 10); d.fill(chest, 'quartz', 10); d.fill(chest, 'coal', 10);
      return { gen, fuse, arc, chest, cf };
    });
    if (!ids) throw new Error('could not place the overload test');
    const objAt = (id) => page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, id);
    const open = async (id, dx = 1, dy = -1) => {
      const o = await objAt(id);
      await page.evaluate((o) => window.__ftte.debug.teleport(o.x - 1, o.y + 1), o);
      await page.waitForTimeout(300);
      const pos = await tileScreen(o.x + dx - 0.5, o.y + dy);
      await page.mouse.click(pos.x, pos.y, { button: 'right' });
      await page.waitForSelector('.panel.open', { timeout: 3000 });
      await page.waitForTimeout(200);
    };
    // The arc smelter: silicon from quartz, at low priority.
    await open(ids.arc, 1.5);
    const value = await page.$$eval('.panel.open select.machine-recipe option', (os) => os.find((o) => /(실리콘|Silicon)/.test(o.textContent))?.value);
    if (!value) throw new Error('the arc smelter does not offer silicon');
    await page.selectOption('.panel.open select.machine-recipe', value);
    await page.locator('.panel.open').getByRole('button', { name: /^(낮음|Low)$/ }).click();
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    // 250 W asked of 120 W: the fuse blows and cuts the smelter, the generator stays cool.
    const state = () => page.evaluate((ids) => { const s = window.__ftte.scene.session.sim.state.objects; return { blown: !!s[ids.fuse].state.blown, cut: !!s[ids.arc].state.cutOff, heat: Number(s[ids.gen].state.heat ?? 0), prio: s[ids.arc].state.prio }; }, ids);
    const t0 = Date.now();
    while (!(await state()).blown && Date.now() - t0 < 15000) await page.waitForTimeout(300);
    await page.waitForTimeout(1500);
    const st = await state();
    console.log(`   fuse blown ${st.blown}, smelter cut ${st.cut} (priority ${st.prio}), generator heat ${st.heat.toFixed(1)}`);
    if (!st.blown || !st.cut || st.prio !== 3) throw new Error('the fuse did not cut the low-priority smelter on overload');
    if (st.heat > 30) throw new Error(`the generator heated up behind a blown fuse (${st.heat})`);
    await open(ids.fuse, 0.5);
    const fuseText = await page.textContent('.panel.open');
    if (!/(퓨즈 끊어짐|Fuse blown)/.test(fuseText ?? '')) throw new Error('the fuse box panel does not show the blown fuse');
    await shot('08q-fuse');
    await page.keyboard.press('Escape');
    // The circuit factory offers circuits from wire, silicon and plastic.
    await open(ids.cf, 1.5);
    const circuit = await page.$$eval('.panel.open select.machine-recipe option', (os) => os.find((o) => /(회로|Circuit)/.test(o.textContent))?.value);
    if (!circuit) throw new Error('the circuit factory does not offer circuits');
    await page.selectOption('.panel.open select.machine-recipe', circuit);
    await page.waitForTimeout(300);
    await shot('08r-circuit-factory');
    await page.keyboard.press('Escape');
  });

  await step('a trade route from a trading post to the trader camp', async () => {
    const stallX = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall').x);
    await page.evaluate((x) => { window.__ftte.debug.teleport(x + 70); window.__ftte.debug.timeOfDay(0.45); }, stallX);
    await page.waitForTimeout(500);
    await page.evaluate(() => window.__ftte.debug.clearCreatures(60));
    // Something may already stand at the spot (a camp object); try a few nearby spots, all within route range.
    let post = null;
    for (const dx of [2, 6, -3]) {
      post = await page.evaluate((d) => window.__ftte.debug.place('trading_post', d), dx);
      if (post) break;
    }
    if (!post) {
      const why = await page.evaluate(() => { const sc = window.__ftte.scene; const c = sc.session.sim.ctx; const p = sc.session.player; const x = Math.floor(p.location.x + 2), gy = Math.floor(p.location.y) - 1; const hits = []; for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const o = c.world.objectAt(x + i, gy - j); if (o) hits.push(`${o.def}@${o.x},${o.y}`); } return `player ${p.location.x.toFixed(1)},${p.location.y.toFixed(1)}; in the way: ${[...new Set(hits)].join(' ') || 'nothing'}`; });
      throw new Error(`could not place the trading post (${why})`);
    }
    const o = await page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, post);
    await page.evaluate((o) => window.__ftte.debug.teleport(o.x - 1, o.y + 1), o);
    await page.waitForTimeout(300);
    const pos = await tileScreen(o.x + 1, o.y);
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-market.open .trade-routes', { timeout: 3000 });
    await page.locator('.panel-market .trade-routes').getByRole('button', { name: /^(교역로 열기|Open route)$/ }).click();
    await page.waitForTimeout(500);
    const routes = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.ext.trade?.routes ?? {}).map((r) => ({ leg: r.leg, cargo: Object.values(r.cargo).reduce((a, b) => a + b, 0) })));
    const text = await page.textContent('.panel-market .trade-routes');
    console.log(`   routes ${JSON.stringify(routes)}; panel: ${text?.replace(/\s+/g, ' ').slice(0, 120)}`);
    if (routes.length !== 1) throw new Error('the route did not open from the trade panel');
    if (!/(교역로 닫기|Close route)/.test(text ?? '')) throw new Error('the open route is not listed in the trade panel');
    // Hire guards for it from the panel.
    await page.locator('.panel-market .trade-routes').getByRole('button', { name: /^(호위 고용|Hire guards)$/ }).click();
    await page.waitForTimeout(300);
    const escort = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.ext.trade.routes)[0].escort === true);
    const after = await page.textContent('.panel-market .trade-routes');
    console.log(`   guards hired: ${escort}`);
    if (!escort || !/(호위 해고|Dismiss guards)/.test(after ?? '')) throw new Error('hiring guards from the trade panel did not take');
    await shot('08s-trade-route');
    await page.keyboard.press('Escape');
  });

  await step('far trader camps send a caravan that walks between them, on the map too', async () => {
    const camps = await page.evaluate(() => window.__ftte.scene.session.sim.world.gen.structures.filter((s) => s.kind === 'trader_camp').map((s) => ({ x: s.x, y: s.y, w: s.w, h: s.h })));
    if (camps.length < 2) throw new Error(`this world has ${camps.length} trader camp(s); a caravan needs two`);
    // Find each camp (its stall opens a market when the camp is first loaded).
    for (const c of camps) {
      await page.evaluate((c) => {
        const w = window.__ftte.scene.session.sim.world;
        for (let x = c.x - 4; x < c.x + c.w + 4; x += 8) for (let y = c.y - 8; y < c.y + c.h + 8; y += 8) w.tiles.fg(x, y);
        window.__ftte.debug.teleport(c.x + 2);
      }, c);
      await page.waitForTimeout(1500);
    }
    // The camps look for partners once a game minute; do not wait for it.
    await page.evaluate(() => { const s = window.__ftte.scene.session.sim.state; s.ext.trade = s.ext.trade ?? { routes: {} }; s.ext.trade.campCheck = -1e9; });
    await page.waitForFunction(() => Object.values(window.__ftte.scene.session.sim.state.ext.trade?.routes ?? {}).some((r) => r.by === 'world'), null, { timeout: 30000 })
      .catch(() => { throw new Error('the far camps opened no caravan route'); });
    // Halfway along, on dry land: stand there and see the caravan walk by.
    const spot = await page.evaluate(() => {
      const sim = window.__ftte.scene.session.sim, w = sim.world, W = w.width;
      const r = Object.values(sim.state.ext.trade.routes).find((r) => r.by === 'world');
      const from = sim.state.markets[r.to === 'b' ? r.a : r.b], to = sim.state.markets[r.to === 'b' ? r.b : r.a];
      let span = to.x - from.x; span = ((span % W) + W) % W; if (span > W / 2) span -= W;
      let best = null;
      for (let p = 0.1; p < 0.9; p += 0.01) {
        const x = Math.floor((((from.x + span * p) % W) + W) % W), y = w.surfaceY(x);
        if (w.tiles.liq(x, y - 1) > 0) continue;
        if (!best || Math.abs(p - 0.5) < Math.abs(best.p - 0.5)) best = { p, x, y };
      }
      if (best) r.next = sim.ctx.now + r.leg * (1 - best.p);
      return best && { ...best, leg: r.leg, cargo: Object.values(r.cargo).reduce((a, b) => a + b, 0) };
    });
    if (!spot) throw new Error('the caravan route crosses no dry land');
    await page.evaluate((sp) => { const d = window.__ftte.debug; d.timeOfDay(0.45); d.teleport(sp.x - 7); d.clearCreatures(80); }, spot);
    await page.waitForTimeout(2500);
    const seen = await page.evaluate(() => {
      const out = [];
      const walk = (o) => { if (o.list) o.list.forEach(walk); if (o.texture?.key === 'caravan' && o.visible) out.push(o.frame.name); };
      window.__ftte.scene.children.list.forEach(walk);
      return out;
    });
    console.log(`   caravan route of ${Math.round(spot.leg)} s a leg (${spot.cargo} goods aboard); sprites in view: ${seen.length}`);
    if (!seen.length) throw new Error('no caravan is drawn halfway along its route');
    await shot('08s2-caravan');
    // An ambush sprung on it with the player by: beasts appear, the caravan halts; once they are
    // gone it goes on, and the player is paid.
    const before = await page.evaluate(() => {
      const sim = window.__ftte.scene.session.sim;
      const r = Object.values(sim.state.ext.trade.routes).find((r) => r.by === 'world');
      if (!Object.keys(r.cargo).length) r.cargo = { [Object.keys(sim.state.markets[r.to === 'b' ? r.a : r.b].goods)[0]]: 12 };
      r.ambush = { at: sim.ctx.now - 1 };
      return window.__ftte.scene.session.player.wallet;
    });
    await page.waitForFunction(() => Object.values(window.__ftte.scene.session.sim.state.ext.trade.routes).some((r) => r.by === 'world' && r.halt !== undefined), null, { timeout: 20000 })
      .catch(() => { throw new Error('the ambush did not spring with the player by'); });
    await page.waitForTimeout(800);
    const live = await page.evaluate(() => {
      const sim = window.__ftte.scene.session.sim;
      const r = Object.values(sim.state.ext.trade.routes).find((r) => r.by === 'world');
      return { species: r.ambush.species, foes: r.ambush.foes.filter((id) => sim.state.creatures[id]).length };
    });
    console.log(`   ambush: ${JSON.stringify(live)}`);
    if (!live.foes) throw new Error('the ambush spawned no beasts');
    await shot('08s4-caravan-ambush');
    await page.evaluate(() => window.__ftte.debug.clearCreatures(80));
    await page.waitForFunction(() => Object.values(window.__ftte.scene.session.sim.state.ext.trade.routes).some((r) => r.by === 'world' && r.lastAmbush?.outcome === 'defended' && r.halt === undefined), null, { timeout: 20000 })
      .catch(() => { throw new Error('driving the beasts off did not free the caravan'); });
    const paid = await page.evaluate((b) => window.__ftte.scene.session.player.wallet - b, before);
    console.log(`   defended; paid ${paid.toFixed(2)} coin`);
    await page.keyboard.press('KeyM');
    await page.waitForSelector('.panel-map.open', { timeout: 3000 });
    await page.waitForTimeout(1500);
    await shot('08s3-caravan-map');
    await page.keyboard.press('Escape');
  });

  await step('a pump jack on an oil field fills its tank; the oil refinery offers its recipes', async () => {
    // Opening a pump jack's panel works out the oil fields; then go to the nearest one.
    await page.evaluate(() => window.__ftte.debug.tech('petrochemistry'));
    const probe = await page.evaluate(() => window.__ftte.debug.place('pump_jack', -8));
    if (!probe) throw new Error('could not place a pump jack');
    const po = await page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, probe);
    await page.evaluate((o) => window.__ftte.debug.teleport(o.x + 4, o.y + 1), po);
    await page.waitForTimeout(300);
    const pp = await tileScreen(po.x + 1, po.y - 1);
    await page.mouse.click(pp.x, pp.y, { button: 'right' });
    await page.waitForSelector('.panel.open', { timeout: 3000 });
    await page.keyboard.press('Escape');
    const field = await page.evaluate(() => {
      const c = window.__ftte.scene.session.sim.ctx, me = window.__ftte.scene.session.player.location.x, W = c.world.width;
      const fields = c.transient.caches.get('oil.fields') ?? [];
      const d = (x) => { const a = ((x - me) % W + W) % W; return Math.min(a, W - a); };
      return fields.slice().sort((a, b) => d(a.x) - d(b.x))[0] ?? null;
    });
    if (!field) throw new Error('no oil fields worked out');
    await page.evaluate((x) => { window.__ftte.debug.teleport(Math.floor(x) - 1); window.__ftte.debug.timeOfDay(0.45); }, field.x);
    await page.waitForTimeout(600);
    await page.evaluate(() => window.__ftte.debug.clearCreatures(90));
    const ids = await page.evaluate(() => {
      const d = window.__ftte.debug;
      const jack = d.place('pump_jack', 0), tank = d.place('fluid_tank', 3), gen = d.place('burner_generator', -2), ref = d.place('oil_refinery', 6);
      if (!jack || !tank || !gen || !ref) return null;
      d.fill(gen, 'coal', 8);
      return { jack, tank, ref };
    });
    if (!ids) throw new Error('could not place the oil rig');
    const oil = () => page.evaluate((id) => Number(window.__ftte.scene.session.sim.state.objects[id].state.liq ?? 0), ids.tank);
    const t0 = Date.now();
    while ((await oil()) < 40 && Date.now() - t0 < 20000) await page.waitForTimeout(400);
    const jo = await page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y, st: o.state }; }, ids.jack);
    await page.evaluate((o) => window.__ftte.debug.teleport(o.x - 1, o.y + 1), jo);
    await page.waitForTimeout(300);
    const jp = await tileScreen(jo.x + 1, jo.y - 1);
    await page.mouse.click(jp.x, jp.y, { button: 'right' });
    await page.waitForSelector('.panel.open', { timeout: 3000 });
    await page.waitForTimeout(300);
    await shot('08q-pumpjack');
    const panel = await page.textContent('.panel.open');
    await page.keyboard.press('Escape');
    console.log(`   pump jack ${jo.st.status}, tank holds ${await oil()} oil (field at ${field.x}, peak ${field.peak})`);
    if ((await oil()) < 40) throw new Error(`the pump jack did not fill its tank (${jo.st.status})`);
    if (!/유전 풍부도 \d+%|Oil field richness \d+%/i.test(panel ?? '')) throw new Error('the pump jack panel does not show the field');
    const ro = await page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, ids.ref);
    await page.evaluate((o) => window.__ftte.debug.teleport(o.x + 4, o.y + 1), ro);
    await page.waitForTimeout(300);
    const rp = await tileScreen(ro.x + 2, ro.y - 1);
    await page.mouse.click(rp.x, rp.y, { button: 'right' });
    await page.waitForSelector('.panel.open select.machine-recipe', { timeout: 3000 });
    const value = await page.$$eval('select.machine-recipe option', (os) => os.find((o) => /(플라스틱|Plastic)/.test(o.textContent))?.value);
    if (!value) throw new Error('the oil refinery does not offer plastic');
    await page.selectOption('select.machine-recipe', value);
    await page.waitForTimeout(400);
    await shot('08r-refinery');
    await page.keyboard.press('Escape');
    // The map marks the field.
    await page.keyboard.press('KeyM');
    await page.waitForSelector('.panel-map.open', { timeout: 3000 });
    await page.waitForTimeout(500);
    await shot('08s-map-oil');
    await page.keyboard.press('KeyM');
    await page.waitForTimeout(200);
  });

  await step('a settler moves into a house; talk, village panel and the walking merchant', async () => {
    // Build away from the camp and the machines, at midday.
    const stallX = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall').x);
    await page.evaluate((x) => { window.__ftte.debug.teleport(x + 60); window.__ftte.debug.timeOfDay(0.4); }, stallX);
    await page.waitForTimeout(500);
    // Nothing hungry nearby: a wolf that finds the newcomer first makes this step a coin toss.
    await page.evaluate(() => window.__ftte.debug.clearCreatures(80));
    const house = await page.evaluate(() => window.__ftte.debug.buildHouse(3));
    if (!house) throw new Error('could not build the test house');
    await page.waitForTimeout(300);
    const verdict = await page.evaluate((bed) => window.__ftte.scene.session.sim.state.ext.settlement?.houses[bed], house.bed);
    if (!verdict?.ok) throw new Error(`house not accepted: ${verdict?.reason}`);
    await page.evaluate((chest) => window.__ftte.debug.fill(chest, 'bread', 6), house.chest);
    const id = await page.evaluate(() => window.__ftte.debug.settleNow());
    if (!id) throw new Error('no settler arrived for the empty house');
    // Bring them to the door and stand inside: they walk in, opening the door.
    const door = await page.evaluate((d) => { const o = window.__ftte.scene.session.sim.state.objects[d]; return { x: o.x, y: o.y }; }, house.door);
    await page.evaluate(([id, door]) => {
      const n = window.__ftte.scene.session.sim.state.ext.settlement.npcs[id];
      n.x = door.x + 3.5; n.y = door.y + 1; n.task = { kind: 'wander', x: door.x - 4, y: door.y + 1, since: window.__ftte.scene.session.sim.state.meta.time, until: window.__ftte.scene.session.sim.state.meta.time + 20 };
      window.__ftte.debug.teleport(door.x - 6, door.y + 1);
    }, [id, door]);
    const inside = () => page.evaluate(([id, door]) => {
      const n = window.__ftte.scene.session.sim.state.ext.settlement.npcs[id];
      if (!n) throw new Error('the settler vanished (killed or left)');
      return n.x < door.x;
    }, [id, door]);
    const t0 = Date.now();
    while (!(await inside()) && Date.now() - t0 < 15000) await page.waitForTimeout(300);
    if (!(await inside())) throw new Error('the settler did not walk in through the door');
    await page.waitForTimeout(600);
    await shot('08f-settler-home');
    // Right-click them: the settler panel (with their personal goal); talk.
    const n = await page.evaluate((id) => {
      const st = window.__ftte.scene.session.sim.state;
      const n = st.ext.settlement.npcs[id];
      n.task.until = st.meta.time + 30;
      n.goal = { id: 'eat_well', base: Math.max(0, n.stats.meals - 4), since: st.meta.time };
      return { x: n.x, y: n.y };
    }, id);
    const pos = await tileScreen(Math.floor(n.x), Math.floor(n.y - 1.5));
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-settler.open', { timeout: 3000 });
    await page.locator('.panel-settler').getByRole('button', { name: /대화하기|Talk/ }).click();
    await page.waitForTimeout(300);
    const talked = await page.evaluate((id) => Object.keys(window.__ftte.scene.session.sim.state.ext.settlement.npcs[id].talkedAt).length, id);
    if (!talked) throw new Error('talking did nothing');
    const goal = await page.textContent('.panel-settler .goal');
    if (!/든든히 먹기|Eat well/.test(goal ?? '') || !/\d+(\.\d)? \/ 12/.test(goal ?? '')) throw new Error(`settler panel goal shows "${goal}"`);
    // Their portrait: the same sprite as in the world, with their hair, beard, hat and trim.
    const portrait = await page.waitForFunction(() => { const img = document.querySelector('.panel-settler img.portrait'); return img && img.complete && img.naturalWidth > 0; }, null, { timeout: 3000 }).then(() => true, () => false);
    if (!portrait) throw new Error('the settler panel has no portrait');
    // Their age, life stage, build and height.
    const years = await page.evaluate((id) => window.__ftte.scene.session.sim.state.ext.settlement.npcs[id].years, id);
    const head = await page.textContent('.panel-settler .char-head');
    if (!(years >= 18) || !(head.includes(`${years}세`) || head.includes(`Age ${years}`)) || !/체형|build/.test(head)) throw new Error(`settler panel body line: "${head}" (age ${years})`);
    await shot('08g-settler-panel');
    await page.keyboard.press('Escape');
    // N: the village panel lists them and their house.
    await page.keyboard.press('KeyN');
    await page.waitForSelector('.panel-village.open', { timeout: 3000 });
    const name = await page.evaluate((id) => { const n = window.__ftte.scene.session.sim.state.ext.settlement.npcs[id]; return [n.name.ko, n.name.en]; }, id);
    const text = await page.textContent('.panel-village');
    if (!name.some((x) => text.includes(x))) throw new Error('village panel does not list the settler');
    // A traveller and a fever (the event director's own functions): both show in the panel.
    const visitor = await page.evaluate(() => window.__ftte.debug.eventNow('visitor'));
    const sick = await page.evaluate(() => window.__ftte.debug.eventNow('sickness'));
    if (!visitor || !sick) throw new Error('village events did not start');
    await page.waitForTimeout(1200);
    const events = await page.textContent('.panel-village .village-events');
    if (!/나그네|traveller/i.test(events) || !/열병|Fever/.test(events)) throw new Error('village panel does not show the events');
    if (!/창고|Stores/.test(text) || !/건설 계획|Construction plans/.test(text)) throw new Error('village panel lacks the stores or plans section');
    // Work priorities: a click on the haul cell moves it one step (1 → 2 → 3 → off → 1).
    const cell = page.locator(`.panel-village button.prio[data-npc="${id}"][data-work="haul"]`);
    const shown = (await cell.textContent()).trim();
    const was = shown === '–' ? 0 : Number(shown);
    await cell.click();
    await page.waitForTimeout(300);
    const haul = await page.evaluate((id) => window.__ftte.scene.session.sim.state.ext.settlement.npcs[id].work?.haul ?? 0, id);
    if (haul !== (was === 0 ? 1 : was >= 3 ? 0 : was + 1)) throw new Error(`priority cell went ${was} → ${haul}`);
    await shot('08h-village');
    await page.keyboard.press('Escape');
    // B: plan mode on — the banner shows. A pickaxe in hand marks the chair for taking down (a red
    // crossed-out frame); a right-click on it cancels the plan. B again turns plan mode off.
    await page.keyboard.press('KeyB');
    await page.waitForSelector('.hud-plan:not(:empty)', { timeout: 2000 });
    await selectItem('stone_pickaxe');
    const chair = await page.evaluate((d) => {
      const st = window.__ftte.scene.session.sim.state; const door = st.objects[d];
      const o = Object.values(st.objects).find((o) => o.def === 'chair' && o.y === door.y && o.x < door.x && o.x > door.x - 11);
      return o && { x: o.x, y: o.y };
    }, house.door);
    if (!chair) throw new Error('the test house has no chair');
    const cp = await tileScreen(chair.x, chair.y);
    await page.mouse.move(cp.x, cp.y);
    await page.mouse.down();
    await page.waitForTimeout(200);
    await page.mouse.up();
    const removal = () => page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.ext.settlement.plans ?? {}).find((p) => p.remove));
    const marked = await removal();
    if (marked?.item !== 'chair') throw new Error(`no removal plan for the chair (${JSON.stringify(marked)})`);
    await page.waitForTimeout(300);
    await shot('08h2-removal-plan');
    await page.mouse.click(cp.x, cp.y, { button: 'right' });
    await page.waitForTimeout(300);
    if (await removal()) throw new Error('right-click did not cancel the removal plan');
    await page.keyboard.press('KeyB');
    // The merchant: bring them over and trade through their market.
    const mid = await page.evaluate(() => window.__ftte.debug.merchantNow());
    if (!mid) throw new Error('the merchant did not come');
    const me = await player();
    await page.evaluate(([mid, me]) => {
      const st = window.__ftte.scene.session.sim.state;
      const m = st.ext.settlement.npcs[mid];
      m.x = me.x - 3; m.y = me.y; m.vx = 0; m.post = { x: m.x, y: m.y };
      m.task = { kind: 'wander', x: m.x, y: m.y, since: st.meta.time, until: st.meta.time + 30 };
    }, [mid, me]);
    await page.waitForTimeout(500);
    const m = await page.evaluate((mid) => { const m = window.__ftte.scene.session.sim.state.ext.settlement.npcs[mid]; return { x: m.x, y: m.y }; }, mid);
    const mp = await tileScreen(Math.floor(m.x), Math.floor(m.y - 1.5));
    await page.mouse.click(mp.x, mp.y, { button: 'right' });
    await page.waitForSelector('.panel-market.open', { timeout: 3000 });
    // Every merchant follows a trade now (peddler, smith, herbalist…): it names the window, and
    // the stall holds that trade's wares. Buy one of the first thing they sell.
    const trade = await page.evaluate((mid) => window.__ftte.scene.session.sim.state.ext.settlement.npcs[mid].trade, mid);
    const title = await page.textContent('.panel-market .panel-title');
    console.log(`   merchant trade ${trade}: "${title}"`);
    if (!trade || !/—/.test(title ?? '')) throw new Error(`the merchant has no trade in the window title (${trade}, ${title})`);
    // Their leaning: dear or cheap, what they look for, what they will not buy.
    const leaning = (await page.textContent('.panel-market .trade-leaning').catch(() => null))?.trim();
    console.log(`   leaning: ${leaning}`);
    if (!leaning) throw new Error('the merchant window does not show their leaning');
    const wares = await page.evaluate((mid) => { const st = window.__ftte.scene.session.sim.state; return Object.keys(st.markets[st.ext.settlement.npcs[mid].marketId].goods); }, mid);
    const before = await items();
    await page.evaluate(() => { window.__ftte.scene.session.player.wallet += 500; });
    await page.waitForTimeout(300);
    await page.locator('.panel-market .trade-row').first().getByRole('button', { name: /^(1개 사기|Buy 1)$/ }).click();
    await page.waitForTimeout(300);
    const after = await items();
    const bought = wares.filter((w) => (after[w] ?? 0) === (before[w] ?? 0) + 1);
    if (!bought.length) throw new Error(`could not buy from the merchant (${wares.join(', ')})`);
    await shot('08i-merchant');
    await page.keyboard.press('Escape');
  });

  await step('village defenses: a palisade with a gate, and a guard post the guards rally to', async () => {
    const door = await page.evaluate(() => {
      const st = window.__ftte.scene.session.sim.state;
      const h = Object.values(st.ext.settlement.houses).find((h) => h.ok && h.doors?.length);
      const o = h && st.objects[h.doors[0]];
      return o ? { x: o.x, y: o.y } : null;
    });
    if (!door) throw new Error('no house door to build beside');
    await page.evaluate((door) => { window.__ftte.debug.teleport(door.x + 6); window.__ftte.debug.clearCreatures(60); }, door);
    await page.waitForTimeout(400);
    const ids = await page.evaluate(() => {
      const d = window.__ftte.debug;
      const post = d.place('guard_post', 1), p1 = d.place('palisade', 4), gate = d.place('gate', 5), p2 = d.place('palisade', 6);
      return post && p1 && gate && p2 ? { post, gate } : null;
    });
    if (!ids) throw new Error('could not place the defenses');
    await page.waitForTimeout(400);
    await shot('08t-palisade-gate');
    // A raid announced from the east: the guards' post is where they gather.
    await page.evaluate(() => {
      const s = window.__ftte.scene.session.sim.state.ext.settlement;
      s.director.pending = { kind: 'raid', at: window.__ftte.scene.session.sim.state.meta.time + 600, side: 1, warned: true };
    });
    await page.keyboard.press('KeyN');
    await page.waitForSelector('.panel-village.open', { timeout: 3000 });
    await page.waitForTimeout(1200);
    const text = await page.textContent('.panel-village');
    const at = text.search(/경비 초소에|at the (east|west) guard post/i);
    const where = at >= 0 ? text.slice(Math.max(0, at - 6), at + 40) : null;
    console.log(`   …${where}…`);
    if (!where) throw new Error('the village panel does not send the guards to the guard post');
    if (!/(오는 상인|Merchants who come)/.test(text)) throw new Error('the village panel does not list the merchant trades');
    await shot('08u-village-defense');
    await page.keyboard.press('KeyN');
    await page.waitForTimeout(200);
    await page.evaluate(() => { delete window.__ftte.scene.session.sim.state.ext.settlement.director.pending; });
  });

  await step('an NPC village: its people, a talk, and its market', async () => {
    const id = await page.evaluate(() => window.__ftte.debug.gotoStructure('village'));
    if (!id) throw new Error('no village in this world');
    await page.evaluate(() => window.__ftte.debug.clearCreatures(80));
    // The slow tier founds it within ten seconds of its ground appearing.
    await page.waitForFunction((id) => window.__ftte.scene.session.sim.state.ext.villages?.list?.[id], id, { timeout: 15000 });
    const v = await page.evaluate((id) => {
      const st = window.__ftte.scene.session.sim.state;
      const v = st.ext.villages.list[id];
      const folk = Object.values(st.ext.settlement.npcs).filter((n) => n.role === 'villager' && n.village === id);
      const stall = st.objects[v.stall];
      return { name: v.name, folk: folk.map((n) => n.id), stall: stall && { x: stall.x, y: stall.y } };
    }, id);
    console.log(`   ${v.name.ko} / ${v.name.en}: ${v.folk.length} people`);
    if (v.folk.length < 3 || !v.stall) throw new Error('the village has too few people or no stall');
    // Stand by the stall on the square (not on a roof), one of them still by the campfire; right-click them.
    const n = await page.evaluate(({ nid, stall }) => {
      const st = window.__ftte.scene.session.sim.state;
      const n = st.ext.settlement.npcs[nid];
      n.x = stall.x + 5.5; n.y = stall.y + 1; n.vx = 0;
      n.task = { kind: 'wander', x: n.x, y: n.y, until: st.meta.time + 60, since: st.meta.time };
      window.__ftte.debug.teleport(stall.x + 1, stall.y + 1);
      return { x: n.x, y: n.y };
    }, { nid: v.folk[0], stall: v.stall });
    await page.waitForTimeout(700);
    await shot('08v-village');
    const pos = await tileScreen(Math.floor(n.x), Math.floor(n.y - 1.5));
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-settler.open', { timeout: 3000 });
    const title = await page.textContent('.panel-settler .panel-title, .panel-settler h2, .panel-settler header');
    const body = await page.textContent('.panel-settler');
    if (!/마을 사람|Villager/.test(title ?? body) || !(body.includes(v.name.ko) || body.includes(v.name.en))) throw new Error(`the panel does not read as a villager of ${v.name.en}: "${(title ?? '').slice(0, 60)}"`);
    if (/일 맡기기|Assign/.test(body) && !/일을 맡길 수는 없지만|take no jobs/.test(body)) throw new Error('a villager offers jobs');
    await page.locator('.panel-settler').getByRole('button', { name: /대화하기|Talk/ }).click();
    await page.waitForTimeout(300);
    const talked = await page.evaluate((nid) => Object.keys(window.__ftte.scene.session.sim.state.ext.settlement.npcs[nid].talkedAt).length, v.folk[0]);
    if (!talked) throw new Error('talking to a villager did nothing');
    await shot('08w-villager-panel');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    // Their market stall sells farm food and goods.
    const sp = await tileScreen(v.stall.x + 1, v.stall.y - 1);
    await page.mouse.click(sp.x, sp.y, { button: 'right' });
    await page.waitForSelector('.panel-market.open', { timeout: 3000 });
    const wares = await page.textContent('.panel-market');
    if (!/빵|Bread/.test(wares)) throw new Error('the village stall does not sell bread');
    await shot('08x-village-market');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  });

  await step("a villager's errand: accept it, see it tracked, gather the goods, hand it in, the quest log", async () => {
    const q = await page.evaluate(() => window.__ftte.debug.questNow('deliver'));
    if (!q) throw new Error('no villager offers a delivery within 60 days');
    // Bring them to the square by the stall and stand next to them, by day.
    const n = await page.evaluate((nid) => {
      const d = window.__ftte.debug, st = window.__ftte.scene.session.sim.state;
      d.timeOfDay(0.42);
      d.clearCreatures(80);
      const n = st.ext.settlement.npcs[nid];
      const v = st.ext.villages.list[n.village];
      const stall = st.objects[v.stall];
      n.x = stall.x + 5.5; n.y = stall.y + 1; n.vx = 0;
      n.task = { kind: 'wander', x: n.x, y: n.y, until: st.meta.time + 120, since: st.meta.time };
      d.teleport(stall.x + 2, stall.y + 1);
      return { x: n.x, y: n.y };
    }, q.npc);
    await page.waitForTimeout(600);
    const pos = await tileScreen(Math.floor(n.x), Math.floor(n.y - 1.5));
    await page.mouse.click(pos.x, pos.y, { button: 'right' });
    await page.waitForSelector('.panel-settler.open .quest-box', { timeout: 3000 });
    await page.locator('.panel-settler .quest-box').getByRole('button', { name: /^(맡기|Accept)$/ }).click();
    await page.waitForTimeout(400);
    const taken = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.ext.quests?.active ?? {}).map((x) => ({ id: x.id, def: x.def, item: x.item, count: x.count })));
    console.log(`   errand ${JSON.stringify(taken)}`);
    if (taken.length !== 1 || taken[0].def !== q.def) throw new Error('accepting the errand from the villager panel did not take');
    await page.waitForSelector('.hud-quests .hgoal', { timeout: 3000 });
    await shot('08y-quest-offer');
    // Gather the goods: the tracker counts them; then hand them in.
    const wallet = await page.evaluate(() => window.__ftte.scene.session.player.wallet);
    await page.evaluate((q) => window.__ftte.debug.give(q.item, q.count), q);
    await page.waitForFunction((q) => (document.querySelector('.hud-quests .hgoal-count')?.textContent ?? '') === `${q.count}/${q.count}`, q, { timeout: 3000 })
      .catch(() => { throw new Error('the HUD tracker does not count the goods in the bag'); });
    await page.locator('.panel-settler .quest-box').getByRole('button', { name: /^(건네기|Hand in)$/ }).click({ timeout: 3000 });
    await page.waitForTimeout(400);
    const after = await page.evaluate((nid) => {
      const st = window.__ftte.scene.session.sim.state, s = window.__ftte.scene.session;
      const qs = st.ext.quests;
      const v = st.ext.settlement.npcs[nid].village;
      return { active: Object.keys(qs.active).length, rep: qs.rep[v]?.[s.playerId] ?? 0, wallet: s.player.wallet, last: qs.log[0]?.outcome };
    }, q.npc);
    console.log(`   handed in: ${JSON.stringify({ ...after, paid: +(after.wallet - wallet).toFixed(2) })}`);
    if (after.active !== 0 || after.last !== 'done' || after.rep < 1 || after.wallet <= wallet) throw new Error('handing the errand in did not pay or finish it');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await page.keyboard.press('KeyJ');
    await page.waitForSelector('.panel-quests.open', { timeout: 3000 });
    const log = await page.textContent('.panel-quests');
    if (!/완료|Done/.test(log) || !/이웃|Neighbour/.test(log)) throw new Error('the quest log does not show the finished errand and the reputation');
    await shot('08z-quest-log');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  });

  await step('save, quit to title, continue', async () => {
    const before = await player();
    const inv = await items();
    const wallet = await page.evaluate(() => window.__ftte.scene.session.player.wallet);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /저장 후 타이틀로|Save & quit to title/ }).click();
    await page.waitForSelector('.title-menu button', { timeout: 20000 });
    await shot('09-title-continue');
    await page.getByRole('button', { name: /이어하기|Continue/ }).click();
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
    await page.waitForTimeout(1000);
    const after = await player();
    const inv2 = await items();
    const drift = Math.hypot(after.x - before.x, after.y - before.y);
    console.log(`   position drift ${drift.toFixed(2)} tiles`);
    if (drift > 2) throw new Error('loaded position differs');
    if (!inv2.flint_knife || (inv2.log ?? 0) !== (inv.log ?? 0)) throw new Error('inventory did not survive the round trip');
    const bench = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).some((o) => o.def === 'workbench'));
    if (!bench) throw new Error('placed workbench did not survive the round trip');
    const after2 = await page.evaluate(() => { const s = window.__ftte.scene.session; return { wallet: s.player.wallet, markets: Object.keys(s.sim.state.markets).length }; });
    if (after2.wallet !== wallet || after2.markets < 1) throw new Error('wallet or markets did not survive the round trip');
    const settlers = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.ext.settlement?.npcs ?? {}).filter((n) => n.role === 'settler').length);
    if (settlers < 1) throw new Error('the settler did not survive the round trip');
    // Changed chunks are saved as their changes against generation where that is shorter.
    const kinds = await page.evaluate((id) => new Promise((resolve, reject) => {
      const rq = indexedDB.open('ftte-2d');
      rq.onerror = () => reject(rq.error);
      rq.onsuccess = () => {
        const all = rq.result.transaction('chunks').objectStore('chunks').index('world').getAll(IDBKeyRange.only(id));
        all.onsuccess = () => {
          const recs = all.result;
          const delta = recs.filter((r) => typeof r.data === 'string' && r.data.startsWith('~'));
          resolve({ chunks: recs.length, delta: delta.length, deltaBytes: delta.reduce((n, r) => n + r.data.length, 0), wholeBytes: recs.filter((r) => !delta.includes(r)).reduce((n, r) => n + String(r.data).length, 0) });
        };
        all.onerror = () => reject(all.error);
      };
    }), await page.evaluate(() => window.__ftte.scene.session.sim.state.meta.id));
    console.log(`   saved chunks ${JSON.stringify(kinds)}`);
    if (!kinds.chunks || !kinds.delta) throw new Error('no chunk was saved as changes against generation');
  });

  await step('night and diagnostics overlay', async () => {
    await page.evaluate(() => window.__ftte.debug.timeOfDay(0.93));
    await page.keyboard.press('F3');
    await page.waitForTimeout(1200);
    await shot('10-night');
    await page.keyboard.press('F3');
  });

  await step('space: a rocket to Ember from the orbit map, the station and a breathable room, then home', async () => {
    const stallX = await page.evaluate(() => Object.values(window.__ftte.scene.session.sim.state.objects).find((o) => o.def === 'trader_stall').x);
    // Dry, level ground with open sky above (a rocket cannot climb out of the sea or a cave).
    const site = await page.evaluate((sx) => {
      const w = window.__ftte.scene.session.sim.world;
      const open = (x, sy) => { for (let y = sy - 1; y >= sy - 30; y--) if (w.solidAt(x, y) || w.tiles.liq(x, y) > 0) return false; return true; };
      for (let dx = 100; dx < 600; dx++) {
        const x = w.wrap(sx + dx), sy = w.surfaceY(x);
        let ok = true;
        for (let i = 0; i < 7 && ok; i++) ok = w.surfaceY(w.wrap(x + i)) === sy && open(w.wrap(x + i), sy);
        if (ok) return { x, sy };
      }
      return null;
    }, stallX);
    if (!site) throw new Error('no dry, open ground for the launch pad');
    await page.evaluate((s) => { const d = window.__ftte.debug; d.teleport(s.x - 1); d.timeOfDay(0.45); d.clearCreatures(80); }, site);
    await page.waitForTimeout(500);
    const pad = await page.evaluate(() => {
      const d = window.__ftte.debug;
      d.tech('rocketry'); d.tech('orbital_mechanics');
      const id = d.place('launch_pad', 2);
      if (!id) return null;
      d.fill(id, 'rocket_part', 4); d.fill(id, 'rocket_fuel', 20);
      d.give('rocket_fuel', 12); // to come back
      const o = window.__ftte.scene.session.sim.state.objects[id];
      return { id, x: o.x, y: o.y };
    });
    if (!pad) throw new Error('could not place the launch pad');
    await page.evaluate((o) => window.__ftte.debug.teleport(o.x - 1, o.y + 1), pad);
    await page.waitForTimeout(800);
    const openPad = async () => {
      for (let i = 0; i < 2; i++) {
        const pos = await tileScreen(pad.x + 2, pad.y);
        await page.mouse.click(pos.x, pos.y, { button: 'right' });
        if (await page.waitForSelector('.panel.open .rocket-map', { timeout: 3000 }).then(() => true, () => i === 1 && Promise.reject(new Error('the launch pad window has no orbit map button')))) break;
        await page.keyboard.press('Escape');
      }
    };
    // A block over the pad: the window says the rocket cannot climb, and the launch is refused.
    const roof = await page.evaluate((o) => {
      const s = window.__ftte.scene.session, w = s.sim.world;
      w.tiles.setFg(o.x + 2, o.y - 8, w.reg.tid('stone'), 1);
      return s.sim.command(s.playerId, { type: 'rocketLaunch', objectId: o.id, to: 'ember' }).error;
    }, pad);
    await openPad();
    const blocked = await page.textContent('.panel.open .rocket-status');
    if (roof !== 'no_sky' || !/막혔|blocked/.test(blocked ?? '')) throw new Error(`a roofed pad: launch ${roof}, window "${blocked}"`);
    await page.keyboard.press('Escape');
    await page.evaluate((o) => window.__ftte.scene.session.sim.world.tiles.setFg(o.x + 2, o.y - 8, 0, 0), pad);
    await page.waitForTimeout(300);
    // Open sky again: the pad's window, then the orbit map.
    await openPad();
    const ready = await page.textContent('.panel.open .rocket-status');
    if (!/발사 준비가 끝났습니다|ready/i.test(ready ?? '')) throw new Error(`the pad is not ready under open sky: "${ready}"`);
    await shot('11a-launch-pad');
    await page.click('.panel.open .rocket-map');
    await page.waitForSelector('.panel-orbit.open .orbit-dest', { timeout: 3000 });
    await page.waitForTimeout(400);
    await page.locator('.panel-orbit .orbit-dest').filter({ hasText: /잿불|Ember/ }).click();
    await page.waitForTimeout(300);
    await shot('11b-orbit-map');
    await page.click('.panel-orbit .orbit-launch');
    await page.waitForFunction(() => window.__ftte.debug.where()?.here === 'ember', null, { timeout: 30000 });
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
    await page.waitForTimeout(2500);
    const ember = await page.evaluate(() => {
      const s = window.__ftte.scene.session, st = s.sim.state, p = s.player;
      const pads = Object.values(st.objects).filter((o) => o.def === 'launch_pad');
      return { where: window.__ftte.debug.where(), pads: pads.length, rocket: pads.some((o) => o.state.rocket), biome: s.sim.world.biomeAt(Math.floor(p.location.x)).id, alive: p.status.alive };
    });
    console.log(`   Ember: ${JSON.stringify(ember)}`);
    if (!ember.where.away.includes('home') || ember.pads !== 1 || !ember.rocket || !ember.alive) throw new Error(`landing on Ember: ${JSON.stringify(ember)}`);
    await shot('11c-ember');
    // The station (flown there directly), a hull room with an oxygen generator: air to breathe.
    await page.evaluate(() => window.__ftte.debug.travel('station'));
    await page.waitForFunction(() => window.__ftte.debug.where()?.here === 'station', null, { timeout: 30000 });
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
    await page.waitForTimeout(1500);
    const room = await page.evaluate(() => window.__ftte.debug.buildStationRoom(3));
    if (!room) throw new Error('could not build the station room');
    const gen = await page.evaluate((id) => { const o = window.__ftte.scene.session.sim.state.objects[id]; return { x: o.x, y: o.y }; }, room.generator);
    await page.evaluate((g) => { const p = window.__ftte.scene.session.player; p.location.x = g.x + 4.5; p.location.y = g.y + 1; p.vitals.oxygen = 40; }, gen);
    const air = () => page.evaluate((id) => {
      const o = window.__ftte.scene.session.sim.state.objects[id], p = window.__ftte.scene.session.player;
      return { status: o.state.status, room: o.state.room ?? 0, o2: Math.round(p.vitals.oxygen) };
    }, room.generator);
    const t0 = Date.now();
    while (((await air()).status !== 'working' || (await air()).o2 <= 45) && Date.now() - t0 < 10000) await page.waitForTimeout(300);
    const a = await air();
    console.log(`   station room: ${JSON.stringify(a)}`);
    if (a.status !== 'working' || a.room < 10 || a.o2 <= 45) throw new Error(`the station room has no air: ${JSON.stringify(a)}`);
    const gpos = await tileScreen(gen.x, gen.y);
    await page.mouse.click(gpos.x, gpos.y, { button: 'right' });
    await page.waitForSelector('.panel-machine.open .machine-status', { timeout: 3000 });
    await page.waitForTimeout(300);
    await shot('11d-station-room');
    await page.keyboard.press('Escape');
    // The gravity generator holds the player on the floor in the room; outside they float.
    const motion = () => page.evaluate((id) => {
      const s = window.__ftte.scene.session, p = s.player, o = s.sim.state.objects[id];
      return { status: o.state.status, room: o.state.room ?? 0, mode: s.sim.ctx.transient.motion[p.id]?.mode, y: +p.location.y.toFixed(2) };
    }, room.gravity);
    const t1 = Date.now();
    while ((await motion()).status !== 'working' && Date.now() - t1 < 6000) await page.waitForTimeout(300);
    await page.evaluate((g) => { const p = window.__ftte.scene.session.player; p.location.x = g.x + 7.5; p.location.y = g.y - 1; }, gen);
    await page.waitForTimeout(1200);
    const inRoom = await motion();
    console.log(`   gravity room: ${JSON.stringify(inRoom)}`);
    if (inRoom.status !== 'working' || inRoom.mode === 'float' || Math.abs(inRoom.y - (gen.y + 1)) > 0.2) throw new Error(`no gravity in the room: ${JSON.stringify(inRoom)}`);
    await page.evaluate((g) => { const p = window.__ftte.scene.session.player; p.location.x = g.x - 6.5; p.location.y = g.y - 7; }, gen);
    await page.waitForTimeout(1200);
    const outside = await motion();
    console.log(`   outside: ${JSON.stringify(outside)}`);
    if (outside.mode !== 'float' || Math.abs(outside.y - (gen.y - 7)) > 0.5) throw new Error(`not floating outside: ${JSON.stringify(outside)}`);
    await shot('11e-weightless');
    // A cargo pad by the dock, to receive goods from home.
    await page.evaluate(() => { window.__ftte.debug.teleport(Math.floor(window.__ftte.scene.session.sim.state.world.spawn.x)); });
    await page.waitForTimeout(500);
    const farPad = await page.evaluate(() => window.__ftte.debug.place('cargo_pad', -7));
    if (!farPad) throw new Error('could not place a cargo pad on the station');
    // Home again: the pad we left from is still there, and both other worlds wait in the save.
    await page.evaluate(() => window.__ftte.debug.travel('home'));
    await page.waitForFunction(() => window.__ftte.debug.where()?.here === 'home', null, { timeout: 30000 });
    await page.waitForSelector('.hud-hotbar', { timeout: 30000 });
    await page.waitForTimeout(1500);
    const home = await page.evaluate((id) => ({ pad: !!window.__ftte.scene.session.sim.state.objects[id], where: window.__ftte.debug.where() }), pad.id);
    console.log(`   home: ${JSON.stringify(home)}`);
    if (!home.pad || !home.where.away.includes('ember') || !home.where.away.includes('station')) throw new Error(`back home: ${JSON.stringify(home)}`);
    // A cargo rocket from home to the station's cargo pad, from the pad's window.
    const cpad = await page.evaluate(() => {
      const d = window.__ftte.debug;
      d.tech('interplanetary_logistics');
      let id = null;
      for (const dx of [3, -6, 8, -11, 14]) if ((id = d.place('cargo_pad', dx))) break;
      if (!id) return null;
      d.fill(id, 'cargo_rocket', 1); d.fill(id, 'rocket_fuel', 10); d.fill(id, 'stone', 25);
      const s = window.__ftte.scene.session, o = s.sim.state.objects[id], T = s.sim.world.tiles;
      // Open sky over it (trees or an overhang would stop the launch).
      for (let i = 0; i < 3; i++) for (let y = o.y - 1; y > o.y - 26; y--) { T.setFg(o.x + i, y, 0, 0); T.setLiquid(o.x + i, y, 0, 0); }
      // Anyone standing on it (a walking merchant come by) steps aside, so the right-click reaches the pad.
      for (const n of Object.values(s.sim.state.ext.settlement?.npcs ?? {})) if (Math.abs(n.x - (o.x + 1)) < 6 && Math.abs(n.y - o.y) < 6) { n.x = o.x + 14; n.vx = 0; }
      return { id, x: o.x, y: o.y };
    });
    if (!cpad) throw new Error('could not place a cargo pad at home');
    await page.waitForTimeout(300);
    const cpos = await tileScreen(cpad.x + 1, cpad.y);
    await page.mouse.click(cpos.x, cpos.y, { button: 'right' });
    const toStation = page.locator('.panel.open .cargo-dest').filter({ hasText: /정거장|[Ss]tation/ }).locator('.cargo-send');
    await toStation.and(page.locator(':not([disabled])')).waitFor({ timeout: 3000 });
    await shot('11f-cargo-pad');
    await toStation.click();
    await page.waitForTimeout(500);
    const cargo = await page.evaluate((far) => {
      const st = window.__ftte.scene.session.sim.state, away = st.away.station;
      const inv = away.inventories[away.objects[far].inventoryId];
      return { arrived: inv.slots.filter(Boolean).map((s) => `${s.item}:${s.count}`) };
    }, farPad);
    console.log(`   cargo: ${JSON.stringify(cargo.arrived)}`);
    if (!cargo.arrived.includes('stone:25')) throw new Error(`cargo did not arrive: ${JSON.stringify(cargo)}`);
    await page.keyboard.press('Escape');
  });

  await step('mods: install the example, reload, and the worldgen worker builds the modded world', async () => {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /저장 후 타이틀로|Save & quit to title/ }).click();
    await page.waitForSelector('.title-menu button', { timeout: 20000 });
    await page.getByRole('button', { name: /^(모드|Mods)$/ }).click();
    await page.getByRole('button', { name: /예시 모드|example mod/ }).click();
    await page.waitForTimeout(300);
    const row = await page.textContent('.mods-screen .mod-list');
    if (!/bluebells/.test(row ?? '')) throw new Error('the example mod was not installed');
    await shot('11-mods');
    await page.getByRole('button', { name: /다시 불러와 적용|Reload to apply/ }).click();
    await page.waitForLoadState('load');
    await page.getByRole('button', { name: /^(모드|Mods) \(1\)$/ }).waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: /새 세계|New World/ }).click();
    await page.fill('#nw-name', 'Smoke Mods');
    await page.getByRole('button', { name: /작음|Small/ }).click();
    await page.getByRole('button', { name: /^(다음|Next)$/ }).click();
    await page.getByRole('button', { name: /모험 시작|Start Adventure/ }).click();
    await page.waitForSelector('.hud-hotbar', { timeout: 60000 });
    await page.waitForTimeout(3000);
    const info = await page.evaluate(() => {
      const sc = window.__ftte.scene, s = sc.session, t = s.sim.world.tiles;
      return { mods: s.sim.state.meta.mods.map((m) => m.id), bluebell: s.content.reg.tileIndex.has('bluebell'), worldgen: sc.worldgen?.state, error: sc.worldgen?.error, worker: t.pregenUsed, generated: t.generatedCount };
    });
    console.log(`   ${JSON.stringify(info)}`);
    if (info.mods.join() !== 'core,bluebells' || !info.bluebell) throw new Error('the modded world does not carry the mod');
    if (info.worldgen !== 'ready' || info.worker === 0) throw new Error(`worldgen worker not in use for the modded world (${info.worldgen} ${info.error}, ${info.worker} of ${info.generated})`);
    await shot('12-modded-world');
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
