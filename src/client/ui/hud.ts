/**
 * Heads-up display: vitals, level/xp, wallet, clock/weather/temperature, crosshair + target info +
 * interaction prompt, action progress, hotbar, effects, notices, build-mode info, death and sleep
 * overlays, and the F3 diagnostics overlay. DOM nodes are created once; per-frame updates only
 * touch text/styles whose values changed.
 */
import type { Game } from '../game';
import type { Notice } from '../../sim/events';
import { h, clear, itemIcon, fmt, money, localizeParams } from './dom';
import { t, L, hasKey } from '../i18n';
import { stat } from '../../sim/actor/stats';
import { xpForLevel } from '../../sim/actor/progression';
import { exposure } from '../../sim/actor/survival';
import { siteWeather, dayFraction, dayNumber, seasonOf } from '../../sim/world/weather';
import { getInventory, countItem, inventoryWeight } from '../../sim/actor/inventory';
import { nodeAmount, getSite, findNode } from '../../sim/world/site';
import { structuralStore } from '../../sim/build/structural';
import { DAY } from '../../sim/state';
import { weaponOf, cooldownRemaining, attackCooldown, isUnaware } from '../../sim/combat/combat';

const VITALS: Array<{ id: 'health' | 'stamina' | 'hunger' | 'thirst' | 'fatigue' | 'oxygen'; color: string; invert?: boolean }> = [
  { id: 'health', color: '#ef4444' },
  { id: 'stamina', color: '#facc15' },
  { id: 'hunger', color: '#f59e0b' },
  { id: 'thirst', color: '#38bdf8' },
  { id: 'fatigue', color: '#a78bfa', invert: true },
  { id: 'oxygen', color: '#67e8f9' },
];

class Text {
  private v = '';
  constructor(readonly el: HTMLElement) {}
  set(s: string): void {
    if (s !== this.v) { this.v = s; this.el.textContent = s; }
  }
}

export class Hud {
  readonly root: HTMLElement;
  selectedHotbar = 0;
  private vitals = new Map<string, { row: HTMLElement; fill: HTMLElement; val: Text }>();
  private level: Text;
  private xpFill: HTMLElement;
  private wallet: Text;
  private clock: Text;
  private weather: Text;
  private temp: Text;
  private weight: Text;
  private targetName: Text;
  private targetInfo: Text;
  private prompt: HTMLElement;
  private promptKey = '';
  private progress: HTMLElement;
  private progressFill: HTMLElement;
  private progressLabel: Text;
  private hotbar: HTMLElement;
  private hotbarKey = '';
  private effects: HTMLElement;
  private effectsKey = '';
  private notices: HTMLElement;
  private buildInfo: HTMLElement;
  private buildText: Text;
  private buildCost: HTMLElement;
  private buildKey = '';
  private death: HTMLElement;
  private deathText: Text;
  private sleep: HTMLElement;
  private sleepText: Text;
  private diag: HTMLElement;
  private diagOn = false;
  private diagTimer = 0;
  private compass: Text;
  private hidden = false;
  private bodyTemp: { fill: HTMLElement; text: Text };
  private crosshair: HTMLElement;
  private hitMarker: HTMLElement;
  private cooldown: HTMLElement;
  private cooldownFill: HTMLElement;
  private hurt: HTMLElement;
  private combat: Text;
  private targetBar: HTMLElement;
  private targetBarFill: HTMLElement;

  constructor(container: HTMLElement, private game: Game) {
    this.root = h('div', { class: 'hud' });
    container.appendChild(this.root);
    // Vitals
    const vit = h('div', { class: 'hud-vitals panel-glass' });
    const lvl = h('div', { class: 'hud-level' });
    this.level = new Text(h('span', { class: 'lv' }));
    this.xpFill = h('div', { class: 'fill' });
    this.wallet = new Text(h('span', { class: 'wallet' }));
    lvl.append(this.level.el, h('div', { class: 'xpbar' }, this.xpFill), this.wallet.el);
    vit.appendChild(lvl);
    for (const v of VITALS) {
      const fill = h('div', { class: 'fill', style: { background: v.color } });
      const val = new Text(h('span', { class: 'val' }));
      const row = h('div', { class: `vital vital-${v.id}` }, h('span', { class: 'lbl' }, t(`hud.${v.id}`)), h('div', { class: 'bar' }, fill), val.el);
      vit.appendChild(row);
      this.vitals.set(v.id, { row, fill, val });
    }
    const btFill = h('div', { class: 'marker' });
    const btText = new Text(h('span', { class: 'val' }));
    vit.appendChild(h('div', { class: 'vital vital-temp' }, h('span', { class: 'lbl' }, t('hud.temp')), h('div', { class: 'bar temp' }, btFill), btText.el));
    this.bodyTemp = { fill: btFill, text: btText };
    this.weight = new Text(h('div', { class: 'weight' }));
    vit.appendChild(this.weight.el);
    this.effects = h('div', { class: 'hud-effects' });
    vit.appendChild(this.effects);
    this.root.appendChild(vit);
    // Clock / weather
    const env = h('div', { class: 'hud-env panel-glass' });
    this.clock = new Text(h('div', { class: 'clock' }));
    this.weather = new Text(h('div', { class: 'weather' }));
    this.temp = new Text(h('div', { class: 'temp' }));
    this.compass = new Text(h('div', { class: 'compass' }));
    env.append(this.clock.el, this.weather.el, this.temp.el, this.compass.el);
    this.root.appendChild(env);
    // Crosshair + target + prompt
    this.crosshair = h('div', { class: 'crosshair' });
    this.hitMarker = h('div', { class: 'hitmarker' });
    this.cooldownFill = h('div', { class: 'fill' });
    this.cooldown = h('div', { class: 'hud-cooldown' }, this.cooldownFill);
    this.hurt = h('div', { class: 'hud-hurt' });
    this.combat = new Text(h('div', { class: 'hud-combat' }));
    this.root.append(this.hurt, this.crosshair, this.hitMarker, this.cooldown, this.combat.el);
    const tgt = h('div', { class: 'hud-target' });
    this.targetName = new Text(h('div', { class: 'name' }));
    this.targetInfo = new Text(h('div', { class: 'info' }));
    this.prompt = h('div', { class: 'prompt' });
    this.targetBarFill = h('div', { class: 'fill' });
    this.targetBar = h('div', { class: 'tbar' }, this.targetBarFill);
    tgt.append(this.targetName.el, this.targetBar, this.targetInfo.el, this.prompt);
    this.root.appendChild(tgt);
    // Progress
    this.progressFill = h('div', { class: 'fill' });
    this.progressLabel = new Text(h('span'));
    this.progress = h('div', { class: 'hud-progress' }, h('div', { class: 'bar' }, this.progressFill), this.progressLabel.el);
    this.root.appendChild(this.progress);
    // Hotbar
    this.hotbar = h('div', { class: 'hud-hotbar' });
    this.root.appendChild(this.hotbar);
    // Notices
    this.notices = h('div', { class: 'hud-notices' });
    this.root.appendChild(this.notices);
    // Build info
    this.buildText = new Text(h('div', { class: 'title' }));
    this.buildCost = h('div', { class: 'cost' });
    this.buildInfo = h('div', { class: 'hud-build panel-glass' }, this.buildText.el, this.buildCost);
    this.root.appendChild(this.buildInfo);
    // Death overlay
    this.deathText = new Text(h('div', { class: 'sub' }));
    this.death = h('div', { class: 'overlay death' },
      h('div', { class: 'big' }, t('hud.dead')), this.deathText.el,
      h('button', { class: 'primary', onclick: () => this.game.send({ type: 'respawn' }) }, t('hud.respawn')));
    this.root.appendChild(this.death);
    this.sleepText = new Text(h('div', { class: 'sub' }));
    this.sleep = h('div', { class: 'overlay sleep' }, h('div', { class: 'big' }, t('hud.sleeping')), this.sleepText.el, h('div', { class: 'hint' }, t('hud.wake')));
    this.root.appendChild(this.sleep);
    // Diagnostics
    this.diag = h('pre', { class: 'hud-diag' });
    this.root.appendChild(this.diag);
  }

  toggleDiagnostics(): void {
    this.diagOn = !this.diagOn;
  }

  toggleHidden(): void {
    this.hidden = !this.hidden;
    this.root.classList.toggle('hidden', this.hidden);
  }

  notice(n: Notice): void {
    const key = n.key;
    const params = localizeParams(this.game.ctx, n.params ?? {});
    const text = hasKey(key) ? t(key, params) : key.startsWith('err.') ? t('err.generic', { code: String(n.params?.detail ?? key.slice(4)) }) : key;
    const el = h('div', { class: `notice ${n.kind}` }, text);
    this.notices.prepend(el);
    while (this.notices.children.length > 6) this.notices.lastChild!.remove();
    setTimeout(() => el.classList.add('fade'), n.kind === 'bad' ? 6500 : 4200);
    setTimeout(() => el.remove(), n.kind === 'bad' ? 7200 : 5000);
  }

  update(dt: number): void {
    const g = this.game, ctx = g.ctx, p = g.player;
    // Vitals
    const maxH = stat(ctx, p, 'max_health'), maxS = stat(ctx, p, 'max_stamina');
    for (const v of VITALS) {
      const e = this.vitals.get(v.id)!;
      const val = p.vitals[v.id];
      const max = v.id === 'health' ? maxH : v.id === 'stamina' ? maxS : 100;
      const f = Math.max(0, Math.min(1, val / max));
      e.fill.style.width = `${f * 100}%`;
      e.val.set(`${Math.round(val)}`);
      const low = v.invert ? f > 0.8 : f < 0.2;
      e.row.classList.toggle('low', low);
      if (v.id === 'oxygen') e.row.style.display = val < 99.5 ? '' : 'none';
    }
    const bt = p.vitals.bodyTemp;
    this.bodyTemp.fill.style.left = `${50 + Math.max(-50, Math.min(50, bt * 5))}%`;
    this.bodyTemp.text.set(`${bt >= 0 ? '+' : ''}${bt.toFixed(1)}°`);
    const next = xpForLevel(p.progression.level);
    this.level.set(t('hud.level', { n: p.progression.level }));
    this.xpFill.style.width = `${Math.min(100, (p.progression.xp / next) * 100)}%`;
    this.wallet.set(money(p.wallet));
    const inv = getInventory(ctx, p.inventoryId);
    const w = inventoryWeight(ctx, inv), carry = stat(ctx, p, 'carry_weight');
    this.weight.set(`${t('hud.weight', { w: fmt(w, 1), max: fmt(carry, 0) })}${w > carry ? ` · ${t('hud.encumbered')}` : ''}`);
    this.weight.el.classList.toggle('low', w > carry);
    // Effects
    const effKey = p.effects.map((e) => `${e.id}:${e.stacks}`).join(',');
    if (effKey !== this.effectsKey) {
      this.effectsKey = effKey;
      clear(this.effects);
      for (const e of p.effects) {
        const def = ctx.content.effect(e.id);
        if (!def) continue;
        const kind = def.kind;
        this.effects.appendChild(h('span', { class: `effect ${kind}`, title: def.kind }, `${L(def.name)}${e.stacks > 1 ? ` ×${e.stacks}` : ''}`));
      }
    }
    // Clock & weather
    const now = ctx.now;
    const frac = dayFraction(now);
    const hours = Math.floor(frac * 24), mins = Math.floor((frac * 24 - hours) * 60);
    const season = seasonOf(now);
    this.clock.set(`${t('hud.day', { d: dayNumber(now) + 1, time: `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}` })} · ${t(`season.${season.season}`)}`);
    const wk = siteWeather(ctx, p.location.siteId).kind;
    this.weather.set(t(`weather.${wk}`));
    if ((this.diagTimer += dt) > 0.25 || !this.temp.el.textContent) {
      const ex = exposure(ctx, p);
      this.temp.set(`${t('hud.ambient', { t: fmt(ex.ambient, 0) })} · ${t('hud.feels', { t: fmt(ex.effective, 0) })}${ex.shelter.roof ? ` · ${t('hud.sheltered')}` : ''}`);
      if (this.diagOn) this.renderDiagnostics();
      this.diagTimer = 0;
    }
    const yaw = ((g.camYaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    // forward (sin, cos): yaw 0 faces +z which we call south on the map (north = -z).
    const heading = (Math.PI - yaw + Math.PI * 2) % (Math.PI * 2);
    this.compass.set(`${dirs[Math.round(heading / (Math.PI / 4)) % 8]} · ${Math.round(p.location.x)}, ${Math.round(p.location.z)} · ↑${Math.round(p.location.y)}m`);
    this.diag.style.display = this.diagOn ? '' : 'none';
    // Target
    this.updateTarget();
    // Progress
    const a = ctx.transient.actions[p.id];
    if (a && Number.isFinite(a.duration)) {
      this.progress.style.display = '';
      this.progressFill.style.width = `${Math.min(100, a.progress * 100)}%`;
      const label = hasKey(`act.${a.kind}`) ? t(`act.${a.kind}`) : a.kind;
      const extra = a.kind === 'craft' && Number(a.data.remaining ?? 1) > 1 ? ` (${a.data.remaining})` : '';
      this.progressLabel.set(`${label}${extra} · ${Math.floor(a.progress * 100)}%`);
    } else if (a && a.kind === 'study') {
      this.progress.style.display = '';
      this.progressFill.style.width = '100%';
      this.progressLabel.set(`${t('act.study')} — ${t('act.cancel')} [Q]`);
    } else this.progress.style.display = 'none';
    // Hotbar
    const hbKey = JSON.stringify([p.hotbar, inv.slots.map((s) => s && `${s.item}:${s.count}`), Object.values(p.equipment).map((s) => s?.item), this.selectedHotbar]);
    if (hbKey !== this.hotbarKey) {
      this.hotbarKey = hbKey;
      clear(this.hotbar);
      p.hotbar.forEach((item, i) => {
        const equippedIt = item && Object.values(p.equipment).some((s) => s?.item === item);
        const count = item ? countItem(inv, item) : 0;
        const stack = item ? { item, count: Math.max(1, count) } : null;
        const slot = h('div', { class: `hb-slot${i === this.selectedHotbar ? ' sel' : ''}${equippedIt ? ' equipped' : ''}${item && count === 0 && !equippedIt ? ' empty' : ''}` },
          h('span', { class: 'key' }, i + 1), itemIcon(ctx, stack, { size: 42, count: false }), item && count > 0 ? h('span', { class: 'count' }, count) : null);
        slot.title = item ? L(ctx.content.maps.items.get(item)?.name) : '';
        this.hotbar.appendChild(slot);
      });
    }
    // Build info
    if (g.build) {
      const def = ctx.content.maps.buildings.get(g.build.def)!;
      const plan = g.build.plan;
      const key = `${def.id}|${plan?.ok}|${plan?.error}|${Math.round((plan?.support ?? 1) * 20)}|${inv.slots.map((s) => s && `${s.item}:${s.count}`).join()}`;
      this.buildInfo.style.display = '';
      if (key !== this.buildKey) {
        this.buildKey = key;
        const reason = plan && !plan.ok ? ` — ${t('build.invalid', { reason: hasKey(`err.${(plan.error ?? '').split(':')[0]}`) ? t(`err.${(plan.error ?? '').split(':')[0]}`) : plan.error ?? '' })}` : '';
        this.buildText.set(`${t('build.mode', { name: L(def.name) })}${reason}`);
        this.buildText.el.classList.toggle('bad', !!plan && !plan.ok);
        clear(this.buildCost);
        for (const c of def.cost) {
          const have = countItem(inv, c.item);
          this.buildCost.appendChild(h('span', { class: have >= c.count ? 'ok' : 'missing' }, `${L(ctx.content.maps.items.get(c.item)?.name)} ${have}/${c.count}`));
        }
        if (plan && plan.support < 1) this.buildCost.appendChild(h('span', { class: plan.support < 0.3 ? 'missing' : 'ok' }, t('build.support', { n: Math.round(plan.support * 100) })));
      }
    } else this.buildInfo.style.display = 'none';
    // Overlays
    this.death.style.display = p.status.alive ? 'none' : '';
    if (!p.status.alive && g.input.hit('KeyR')) g.send({ type: 'respawn' });
    const sleeping = g.isSleeping();
    this.sleep.style.display = sleeping ? '' : 'none';
    if (sleeping) this.sleepText.set(`${t('hud.fatigue')} ${Math.round(p.vitals.fatigue)}`);
    this.crosshair.classList.toggle('active', g.options.length > 0);
    this.updateCombat(dt);
  }

  private updateCombat(dt: number): void {
    const g = this.game, ctx = g.ctx, p = g.player;
    void dt;
    // Hit marker (my hits) and hurt vignette (damage taken / low health pulse).
    const hm = g.hitMarker;
    this.hitMarker.style.opacity = hm.age < 0.25 ? String(1 - hm.age / 0.25) : '0';
    this.hitMarker.classList.toggle('crit', hm.crit);
    const max = stat(ctx, p, 'max_health');
    const low = p.status.alive && p.vitals.health < max * 0.3 ? 0.25 + 0.15 * Math.sin(performance.now() / 180) : 0;
    const flash = g.hurtAge < 0.6 ? 0.7 * (1 - g.hurtAge / 0.6) : 0;
    this.hurt.style.opacity = String(Math.max(low, flash));
    // Attack readiness.
    const w = weaponOf(ctx, p);
    const rem = cooldownRemaining(ctx, p.id);
    const total = attackCooldown(ctx, p, w);
    this.cooldown.style.display = rem > 0.03 && !g.build ? '' : 'none';
    this.cooldownFill.style.width = `${Math.round((1 - rem / Math.max(0.05, total)) * 100)}%`;
    // Weapon / ammo / guard line.
    const parts: string[] = [];
    if (w.equipped && (w.def.kind === 'ranged' || w.def.kind === 'energy') && w.def.ammo) {
      const n = countItem(getInventory(ctx, p.inventoryId), w.def.ammo);
      parts.push(`${L(ctx.content.maps.items.get(w.def.ammo)?.name)} ${n}`);
    }
    if (ctx.transient.inputs[p.id]?.block) parts.push(`🛡 ${t('combat.blocking')}`);
    this.combat.set(parts.join(' · '));
  }

  private updateTarget(): void {
    const g = this.game, ctx = g.ctx, tg = g.target;
    let name = '', info = '';
    let bar: { frac: number; color: string } | null = null;
    if (tg && !g.build) {
      const far = g.reachTo(tg) > 3.8 && tg.kind !== 'creature';
      switch (tg.kind) {
        case 'node': {
          const n = findNode(ctx, g.player.location.siteId, tg.id);
          const amt = n ? nodeAmount(ctx, getSite(ctx, g.player.location.siteId), n, tg.def) : 0;
          name = L(tg.def.name);
          info = `${Math.floor(amt)}/${tg.def.amount}${tg.def.tool ? ` · ${t(`tool.${tg.def.tool}`)} T${tg.def.minTier}` : ''}`;
          break;
        }
        case 'structure': {
          name = L(tg.def.name);
          const sup = structuralStore(ctx)[tg.s.siteId]?.[tg.s.id];
          info = `HP ${Math.round(tg.s.hp)}/${tg.def.hp}`;
          if (tg.s.built < 1) info += ` · ${t('hud.underConstruction', { n: Math.floor(tg.s.built * 100) })}`;
          if (tg.def.piece !== 'object' || sup) info += ` · ${t('build.support', { n: Math.round((sup?.support ?? tg.s.support) * 100) })}`;
          if (sup && sup.load > 0) info += ` · ${t('hud.load', { n: Math.round((sup.load / Math.max(1, sup.capacity)) * 100) })}`;
          if (tg.s.condition < 0.99) info += ` · ${t('hud.condition', { n: Math.round(tg.s.condition * 100) })}`;
          if (tg.s.state.crop) info += ` · ${L(ctx.content.maps.items.get(String(tg.s.state.crop))?.name)} ${Math.floor(Number(tg.s.state.growth ?? 0) * 100)}%`;
          const fuel = Number(tg.s.state.fuel ?? 0);
          if (ctx.content.fn(tg.s.def, 'heat')?.fuel) info += ` · ${t('hud.fuel', { n: Math.round(fuel) })}`;
          break;
        }
        case 'item': {
          const def = ctx.content.maps.items.get(tg.gi.stack.item);
          name = `${def ? L(def.name) : tg.gi.stack.item} ×${tg.gi.stack.count}`;
          break;
        }
        case 'water':
          name = tg.fresh ? t('hud.freshWater') : t('hud.saltWater');
          break;
        case 'creature': {
          const c = tg.c;
          const sp = ctx.content.maps.species.get(c.species);
          name = `${sp ? L(sp.name) : c.species}${c.boss ? ` · ${t('combat.alpha')}` : ''}`;
          const tag = sp?.hostile ? t('combat.hostile') : sp && (sp.role === 'carnivore' || sp.role === 'omnivore') && sp.mass[1] >= 30 ? t('combat.neutral') : t('combat.prey');
          info = `HP ${Math.ceil(c.hp)}/${c.maxHp} · ${tag} · ${hasKey(`ai.${c.ai.state}`) ? t(`ai.${c.ai.state}`) : c.ai.state}${isUnaware(c) ? ` · ${t('combat.sneak')}` : ''}`;
          bar = { frac: c.hp / c.maxHp, color: c.boss ? '#ff8c1a' : sp?.hostile ? '#e04848' : '#7ad06a' };
          break;
        }
        case 'ground':
          break;
      }
      if (far && name) info = `${info}${info ? ' · ' : ''}${t('err.too_far')}`;
    }
    this.targetName.set(name);
    this.targetInfo.set(info);
    this.targetBar.style.display = bar ? '' : 'none';
    if (bar) {
      this.targetBarFill.style.width = `${Math.max(0, Math.min(100, bar.frac * 100))}%`;
      this.targetBarFill.style.background = bar.color;
    }
    const opts = g.options;
    const key = opts.map((o) => `${o.key}:${o.label}`).join('|');
    if (key !== this.promptKey) {
      this.promptKey = key;
      clear(this.prompt);
      for (const o of opts) {
        if (o.key === 'LMB' && opts.some((x) => x.key === 'E' && x.label === o.label)) continue;
        this.prompt.appendChild(h('div', { class: 'opt' }, h('kbd', null, o.key === 'LMB' ? '🖱' : o.key), o.label));
      }
    }
  }

  private renderDiagnostics(): void {
    const g = this.game, ctx = g.ctx;
    const r = g.world.renderer.info;
    const lines = [
      `${t('diag.fps', { n: Math.round(g.frameStats.fps) })} · frame ${g.frameStats.frameMs.toFixed(1)}ms (sim ${g.frameStats.simMs.toFixed(1)} / render ${g.frameStats.renderMs.toFixed(1)})`,
      `${t('diag.tick', { n: ctx.state.meta.tick })} · t=${ctx.now.toFixed(1)}s · day ${(ctx.now / DAY).toFixed(2)}`,
      `${t('diag.draw', { n: r.render.calls })} · tris ${fmt(r.render.triangles)} · geo ${r.memory.geometries}`,
      `${t('diag.chunks', { n: g.terrain.count })} · nodes ${g.nodes.visibleCount()} · structures ${g.structures.count()}`,
      `${t('diag.creatures')} ${Object.keys(ctx.state.sites[g.player.location.siteId]?.creatures ?? {}).length} (${t('diag.drawn')} ${g.creatures.count()}) · ${t('diag.projectiles')} ${ctx.transient.projectiles.length}`,
      `${t('diag.systems')}:`,
      ...g.authority.stats().sort((a, b) => b.avgMs - a.avgMs).slice(0, 10).map((s) => `  ${s.id.padEnd(18)} ${s.avgMs.toFixed(3)}ms (max ${s.maxMs.toFixed(2)}) ×${s.runs}${s.errors ? ` ERR ${s.errors}` : ''}`),
    ];
    this.diag.textContent = lines.join('\n');
  }

  dispose(): void {
    this.root.remove();
  }
}
