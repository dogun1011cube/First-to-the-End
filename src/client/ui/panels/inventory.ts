/**
 * Inventory panel (equipment + 10 hotbar + 30 backpack slots) and the container panel (storage
 * object + the player's slots). Interactions:
 *   click: pick a slot, click another to move/swap/merge · drag & drop does the same
 *   right-click: split the stack in half · shift+click: quick move (hotbar ↔ backpack, or
 *   into/out of an open container) · double-click: use / equip · drag onto the drop zone: drop.
 */
import { Panel, invSig, type UiHost } from './base';
import { h, clear } from '../dom';
import { fillSlot, slotEl, button } from '../widgets';
import { bindItemTip } from '../tooltip';
import { t } from '../../i18n';
import { errorText, fmt, itemName, objectName, planetName, techName } from '../format';
import { EQUIP_SLOTS, type EquipSlot } from '../../../sim/content/types';
import { HOTBAR, type InventoryState, type ObjectState } from '../../../sim/state';
import { countItem, inventoryWeight } from '../../../sim/actor/inventory';
import { stat } from '../../../sim/actor/stats';
import { audio } from '../../audio';
import { isMachine, machineSection, machineSignature, type MachineSection } from './machine';
import { MAX_REQUESTS, logisticsCapable, portsInRange, requestStatus, requestsOf } from '../../../sim/industry/drones';
import { locationOf } from '../../../sim/world/planets';
import { skyClear } from '../../../sim/world/rocket';
import { CARGO_ROCKET, cargoCheck, cargoFuel, cargoTargets } from '../../../sim/world/cargo';

const SLOT_ICONS: Record<string, string> = { head: '⛑', body: '👕', hands: '🧤', legs: '👖', feet: '👢', accessory: '💍', accessory2: '💍', mainhand: '🗡', offhand: '🛡', back: '🎒' };

type DragSrc = { kind: 'inv' | 'box' | 'equip'; index: number; slot?: EquipSlot };

/** Shared slot-grid behaviour for the player's own inventory. */
abstract class SlotPanel extends Panel {
  protected picked: DragSrc | null = null;
  protected drag: DragSrc | null = null;

  protected inv(): InventoryState | undefined {
    const p = this.player;
    return p ? this.session.sim.state.inventories[p.inventoryId] : undefined;
  }

  protected override onClose(): void {
    this.picked = null;
  }

  /** Build one slot of the player's inventory. */
  protected playerSlot(i: number): HTMLElement {
    const el = slotEl(i < HOTBAR ? 'hot' : '');
    const inv = this.inv();
    fillSlot(el, this.content, inv?.slots[i]);
    if (this.picked?.kind === 'inv' && this.picked.index === i) el.classList.add('picked');
    if (i < HOTBAR && this.player?.selected === i) el.classList.add('selected');
    bindItemTip(el, this.content, () => this.inv()?.slots[i]);
    el.draggable = !!inv?.slots[i];
    el.addEventListener('dragstart', (e) => {
      this.drag = { kind: 'inv', index: i };
      e.dataTransfer?.setData('text/plain', `inv:${i}`);
    });
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      if (this.drag) this.dropOn({ kind: 'inv', index: i }, this.drag);
      this.drag = null;
    });
    el.addEventListener('click', (e) => this.clickInv(i, e as MouseEvent));
    el.addEventListener('dblclick', () => this.useSlot(i));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const s = this.inv()?.slots[i];
      if (s && s.count > 1) this.cmd({ type: 'invSplit', slot: i, count: Math.floor(s.count / 2) }, false);
      this.invalidate();
    });
    return el;
  }

  protected clickInv(i: number, e: MouseEvent): void {
    const inv = this.inv();
    if (!inv) return;
    if (e.shiftKey) {
      this.quickMove(i);
      this.picked = null;
      this.invalidate();
      return;
    }
    if (this.picked) {
      this.dropOn({ kind: 'inv', index: i }, this.picked);
      this.picked = null;
    } else if (inv.slots[i]) {
      this.picked = { kind: 'inv', index: i };
      audio.play('click');
    }
    this.invalidate();
  }

  protected useSlot(i: number): void {
    const s = this.inv()?.slots[i];
    if (!s) return;
    const def = this.content.maps.items.get(s.item);
    this.picked = null;
    if (def?.equip) this.cmd({ type: 'equip', slot: i }, false);
    else if (def?.consumable) this.cmd({ type: 'use', slot: i }, false);
    this.invalidate();
  }

  /** Shift-click: hotbar ↔ backpack. */
  protected quickMove(i: number): void {
    const inv = this.inv();
    if (!inv?.slots[i]) return;
    const range = i < HOTBAR ? [HOTBAR, inv.slots.length] : [0, HOTBAR];
    const item = inv.slots[i]!.item;
    let target = -1;
    for (let j = range[0]!; j < range[1]!; j++) if (inv.slots[j]?.item === item) { target = j; break; }
    if (target < 0) for (let j = range[0]!; j < range[1]!; j++) if (!inv.slots[j]) { target = j; break; }
    if (target >= 0) this.cmd({ type: 'invMove', from: i, to: target });
  }

  protected dropOn(to: DragSrc, from: DragSrc): void {
    if (from.kind === 'inv' && to.kind === 'inv') {
      if (from.index !== to.index) this.cmd({ type: 'invMove', from: from.index, to: to.index }, false);
    } else if (from.kind === 'inv' && to.kind === 'equip' && to.slot) {
      this.cmd({ type: 'equip', slot: from.index, to: to.slot }, false);
    } else if (from.kind === 'equip' && to.kind === 'inv' && from.slot) {
      this.cmd({ type: 'unequip', slot: from.slot }, false);
    }
    this.invalidate();
  }

  protected dropZone(): HTMLElement {
    const z = h('div.dropzone', { 'data-tip': t('inv.dropHint') }, `⬇ ${t('inv.drop')}`);
    z.addEventListener('dragover', (e) => e.preventDefault());
    const dropFrom = (src: DragSrc | null) => {
      if (src?.kind === 'inv') {
        const s = this.inv()?.slots[src.index];
        if (s) this.cmd({ type: 'drop', slot: src.index, count: s.count }, false);
      }
      this.picked = null;
      this.invalidate();
    };
    z.addEventListener('drop', (e) => { e.preventDefault(); dropFrom(this.drag); this.drag = null; });
    z.addEventListener('click', () => dropFrom(this.picked));
    return z;
  }

  protected grid(from: number, to: number, cols = 10): HTMLElement {
    const g = h('div.grid', { style: `grid-template-columns:repeat(${cols}, var(--slot))` });
    for (let i = from; i < to; i++) g.appendChild(this.playerSlot(i));
    return g;
  }
}

export class InventoryPanel extends SlotPanel {
  constructor(host: UiHost) {
    super('inventory', t('panel.inventory'), host, 'wide');
  }

  protected signature(): string {
    const p = this.player;
    if (!p) return '';
    const eq = EQUIP_SLOTS.map((s) => p.equipment[s]?.item ?? '').join(',');
    return `${invSig(this.inv()?.slots)}|${eq}|${p.selected}|${p.wallet}|${JSON.stringify(this.picked)}`;
  }

  protected render(): void {
    const p = this.player, inv = this.inv();
    clear(this.body);
    if (!p || !inv) return;
    const ctx = this.session.sim.ctx;
    // Equipment column.
    const eq = h('div.equip');
    eq.appendChild(h('div.section-title', null, t('inv.equipment')));
    const eqGrid = h('div.grid', { style: 'grid-template-columns:repeat(2, var(--slot))' });
    eq.appendChild(eqGrid);
    for (const slot of EQUIP_SLOTS) {
      const el = slotEl('equip');
      fillSlot(el, this.content, p.equipment[slot]);
      if (!p.equipment[slot]) el.appendChild(h('span.ph', null, SLOT_ICONS[slot] ?? '·'));
      if (!p.equipment[slot]) el.dataset.tip = t(`slot.${slot}`);
      if (p.equipment[slot]) bindItemTip(el, this.content, () => this.player?.equipment[slot]);
      el.addEventListener('click', () => {
        if (this.picked?.kind === 'inv') {
          this.dropOn({ kind: 'equip', index: -1, slot }, this.picked);
          this.picked = null;
        } else if (this.player?.equipment[slot]) this.cmd({ type: 'unequip', slot }, false);
        this.invalidate();
      });
      el.draggable = !!p.equipment[slot];
      el.addEventListener('dragstart', () => (this.drag = { kind: 'equip', index: -1, slot }));
      el.addEventListener('dragover', (e) => e.preventDefault());
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        if (this.drag) this.dropOn({ kind: 'equip', index: -1, slot }, this.drag);
        this.drag = null;
      });
      eqGrid.appendChild(el);
    }
    // Slots.
    const main = h('div.inv-main', null,
      h('div.section-title', null, t('inv.hotbar')), this.grid(0, HOTBAR),
      h('div.section-title', null, t('inv.backpack')), this.grid(HOTBAR, inv.slots.length),
    );
    const w = inventoryWeight(ctx, inv);
    const max = Math.min(inv.maxWeight, stat(ctx, p, 'carry_weight'));
    const foot = h('div.inv-foot', null,
      h('span', { class: w > max ? 'warn' : '' }, t('inv.weight', { w: fmt(w, 1), max: fmt(max, 0) })),
      h('span', null, t('inv.wallet', { n: fmt(p.wallet) })),
      button(t('inv.sort'), () => { this.cmd({ type: 'invSort' }); this.invalidate(); }),
      this.dropZone(),
    );
    this.body.append(h('div.inv-layout', null, eq, main), foot, h('div.hint', null, t('inv.hint')));
  }
}

export class ContainerPanel extends SlotPanel {
  objectId = '';
  private machine: MachineSection | null = null;
  private lastSig = '';

  constructor(host: UiHost) {
    super('container', t('panel.container'), host, 'wide');
  }

  private box(): InventoryState | undefined {
    const o = this.session.sim.state.objects[this.objectId];
    return o?.inventoryId ? this.session.sim.state.inventories[o.inventoryId] : undefined;
  }

  protected override onClose(): void {
    super.onClose();
    if (this.player?.openObject) this.cmd({ type: 'closeContainer' });
  }

  protected signature(): string {
    const p = this.player;
    // Walked away or the container was destroyed: close.
    if (!p || p.openObject !== this.objectId || !this.box()) {
      queueMicrotask(() => this.host.close(this.id));
      return 'closed';
    }
    // Don't rebuild under an open recipe dropdown (it would close it).
    if (document.activeElement?.classList.contains('machine-recipe') || document.activeElement?.classList.contains('logi-input')) return this.lastSig;
    const o = this.session.sim.state.objects[this.objectId];
    const m = isMachine(this.session, o) ? machineSignature(this.session, o!) : '';
    const logi = o ? `${o.state.logi ?? ''}:${o.state.req ?? o.state.reqItem ?? ''}:${o.state.reqCount ?? ''}` : '';
    this.lastSig = `${invSig(this.box()?.slots)}|${invSig(this.inv()?.slots)}|${JSON.stringify(this.picked)}|${m}|${logi}`;
    return this.lastSig;
  }

  protected override live(): void {
    this.machine?.refresh();
  }

  protected override quickMove(i: number): void {
    const s = this.inv()?.slots[i];
    if (s) this.cmd({ type: 'container', dir: 'put', slot: i, count: s.count }, false);
  }

  protected render(): void {
    const box = this.box(), inv = this.inv();
    clear(this.body);
    if (!box || !inv) return;
    const o = this.session.sim.state.objects[this.objectId];
    this.titleEl.textContent = o ? objectName(this.content, o.def) : t('panel.container');
    this.machine = o && isMachine(this.session, o)
      ? machineSection(this.session, o, {
        setRecipe: (recipe) => { this.cmd({ type: 'setRecipe', objectId: o.id, ...(recipe ? { recipe } : {}) }, false); this.invalidate(); },
        rotate: () => { this.cmd({ type: 'rotate', objectId: o.id }, false); this.invalidate(); },
        setFilter: (item) => { this.cmd({ type: 'setFilter', objectId: o.id, ...(item ? { item } : {}) }, false); this.invalidate(); },
        toggle: () => { this.cmd({ type: 'fluidToggle', objectId: o.id }, false); this.invalidate(); },
        setPriority: (prio) => { this.cmd({ type: 'setPriority', objectId: o.id, prio }, false); this.invalidate(); },
        fuse: (a) => { this.cmd('replace' in a ? { type: 'replaceFuse', objectId: o.id } : { type: 'setFuseCut', objectId: o.id, cut: a.cut }, false); this.invalidate(); },
        setCondition: (c) => { this.cmd({ type: 'setCondition', objectId: o.id, ...(c ? c : {}) }, false); this.invalidate(); },
      })
      : null;
    if (this.machine) this.body.appendChild(this.machine.el);
    const g = h('div.grid', { style: 'grid-template-columns:repeat(10, var(--slot))' });
    box.slots.forEach((s, i) => {
      const el = slotEl();
      fillSlot(el, this.content, s);
      bindItemTip(el, this.content, () => this.box()?.slots[i]);
      el.addEventListener('click', (e) => {
        const st = this.box()?.slots[i];
        if (!st) return;
        const n = (e as MouseEvent).shiftKey ? Math.ceil(st.count / 2) : st.count;
        this.cmd({ type: 'container', dir: 'take', slot: i, count: n }, false);
        audio.play('pickup');
        this.invalidate();
      });
      g.appendChild(el);
    });
    const ctx = this.session.sim.ctx;
    this.body.append(
      g,
      h('div.row', null,
        button(t('container.take'), () => { this.cmd({ type: 'containerAll', dir: 'take' }, false); this.invalidate(); }),
        button(t('container.put'), () => { this.cmd({ type: 'containerAll', dir: 'put' }, false); this.invalidate(); }),
        h('span.dim', null, t('inv.weight', { w: fmt(inventoryWeight(ctx, box), 1), max: fmt(box.maxWeight, 0) })),
      ),
      ...(o ? this.logisticsRow(o) : []),
      ...(o ? this.rocketRow(o) : []),
      ...(o ? this.cargoRow(o) : []),
      h('div.section-title', null, t('container.yours')),
      this.grid(0, inv.slots.length),
      h('div.hint', null, t('container.hint')),
    );
  }

  /** A launch pad: what its rocket still needs, and the way to the orbit map. */
  private rocketRow(o: ObjectState): HTMLElement[] {
    const fn = this.content.fn(o.def, 'launchpad');
    const p = this.player;
    if (!fn || !p) return [];
    const ctx = this.session.sim.ctx;
    const here = locationOf(this.content, ctx.state.world);
    const box = this.box();
    const parts = box ? countItem(box, 'rocket_part') : 0, fuel = box ? countItem(box, 'rocket_fuel') : 0;
    const need = this.content.maps.planets.get(here)?.launchFuel ?? 0;
    const state = parts < fn.parts ? 'rocket.noRocket' : fuel < need ? 'rocket.needFuel' : !(fn.dock && ctx.world.geo.params.void) && !skyClear(ctx, o) ? 'rocket.noSky' : 'rocket.ready';
    return [
      h('div.section-title', null, t('rocket.title')),
      h('div.machine-pick.rocket-status', null,
        h('span', { class: `chip ${parts >= fn.parts ? 'good' : ''}` }, t('rocket.parts', { n: parts, need: fn.parts })),
        h('span', { class: `chip ${fuel >= need ? 'good' : ''}` }, t('rocket.fuel', { n: fuel, need })),
        h('span', { class: state === 'rocket.noSky' ? 'bad' : 'dim' }, t(state)),
      ),
      h('div.row', null, button(t('rocket.openMap'), () => this.host.open('orbit', { objectId: o.id }), 'primary rocket-map')),
    ];
  }

  /** A cargo pad: its supplies, and a send button for every visited world. */
  private cargoRow(o: ObjectState): HTMLElement[] {
    const p = this.player;
    if (!this.content.fn(o.def, 'cargopad') || !p) return [];
    const ctx = this.session.sim.ctx;
    const box = this.box();
    const rockets = box ? countItem(box, CARGO_ROCKET) : 0, fuel = box ? countItem(box, 'rocket_fuel') : 0, need = cargoFuel(ctx);
    let goods = 0;
    for (const s of box?.slots ?? []) if (s && s.item !== CARGO_ROCKET && s.item !== 'rocket_fuel') goods += s.count;
    const why = (code: string) => (code.startsWith('need_tech:') ? t('orbit.needTech', { tech: techName(this.content, code.slice(10)) }) : errorText(code));
    const out: HTMLElement[] = [
      h('div.section-title', null, t('cargo.title')),
      h('div.machine-pick.cargo-status', null,
        h('span', { class: `chip ${rockets ? 'good' : ''}` }, t('cargo.rockets', { n: rockets })),
        h('span', { class: `chip ${fuel >= need ? 'good' : ''}` }, t('cargo.fuel', { n: fuel, need })),
        h('span', { class: `chip ${goods ? 'good' : ''}` }, t('cargo.goods', { n: goods })),
      ),
    ];
    const targets = cargoTargets(ctx);
    if (!targets.length) out.push(h('div.dim', null, t('cargo.none')));
    for (const to of targets) {
      const chk = cargoCheck(ctx, p, o.id, to);
      const send = button(t('cargo.send', { planet: planetName(this.content, to) }), () => {
        const r = this.cmd({ type: 'cargoLaunch', objectId: o.id, to }, false);
        const left = Number((r.data as { left?: number } | undefined)?.left ?? 0);
        if (r.ok && left > 0) this.host.toast(t('cargo.sentLeft', { n: Number((r.data as { sent?: number }).sent ?? 0), left }), 'warn');
        this.invalidate();
      }, 'small cargo-send');
      if (chk.error) send.setAttribute('disabled', '');
      out.push(h('div.row.cargo-dest', null, send, h('span', { class: chk.error ? 'dim' : 'good' }, chk.error ? why(chk.error) : t('rocket.ready'))));
    }
    out.push(h('div.hint', null, t('cargo.hint')));
    return out;
  }

  /**
   * Drone logistics for a plain chest within a drone port's range: off, provider, or requester of
   * up to MAX_REQUESTS items, each up to a count.
   */
  private logisticsRow(o: ObjectState): HTMLElement[] {
    const ctx = this.session.sim.ctx;
    if (!logisticsCapable(ctx, o) || !portsInRange(ctx, o).length) return [];
    const mode = String(o.state.logi ?? 'none');
    const set = (m: string, extra: Record<string, unknown> = {}) => { this.cmd({ type: 'setLogistics', objectId: o.id, mode: m, ...extra }, false); this.invalidate(); };
    const asked = requestsOf(o);
    const row = h('div.machine-pick.prio-pick', { role: 'group', 'aria-label': t('logi.title') });
    for (const m of ['none', 'provide', 'request']) {
      const b = button(t(`logi.${m}`), () => {
        if (m !== 'request' || asked.length || !item.value) set(m);
        else set('request', { item: item.value, count: Math.max(1, Math.min(9999, Math.floor(Number(count.value) || 1))) });
      }, 'small');
      b.setAttribute('aria-pressed', String(m === mode));
      b.classList.toggle('active', m === mode);
      row.appendChild(b);
    }
    // What to ask for: anything in the chest or the player's bag, or what it already asks for.
    const choices = new Set<string>();
    for (const st of this.box()?.slots ?? []) if (st) choices.add(st.item);
    for (const st of this.inv()?.slots ?? []) if (st) choices.add(st.item);
    for (const q of asked) choices.add(q.item);
    choices.delete('death_pack');
    const item = h('select.logi-input', { 'aria-label': t('logi.item') }) as HTMLSelectElement;
    for (const id of [...choices].sort((a, b) => itemName(this.content, a).localeCompare(itemName(this.content, b)))) item.appendChild(h('option', { value: id }, itemName(this.content, id)));
    const unasked = [...choices].find((id) => !asked.some((q) => q.item === id));
    if (unasked) item.value = unasked;
    const count = h('input.logi-input', { type: 'number', min: '1', max: '9999', value: '10', 'aria-label': t('logi.count') }) as HTMLInputElement;
    const out: HTMLElement[] = [h('div.section-title', null, t('logi.title')), row];
    if (mode === 'request') {
      for (const q of requestStatus(ctx, o)) {
        const drop = button('✕', () => set('unrequest', { item: q.item }), 'small');
        drop.title = t('logi.unrequest', { item: itemName(this.content, q.item) });
        drop.setAttribute('aria-label', drop.title);
        out.push(h('div.machine-pick.logi-req', null,
          h('span', null, t(q.short > 0 ? 'logi.status' : 'logi.statusMet', { item: itemName(this.content, q.item), have: q.have, want: q.count, short: q.short })), drop));
      }
      if (!asked.length) out.push(h('div.dim', null, t('logi.noRequests')));
    }
    if (choices.size && (mode !== 'request' || asked.length < MAX_REQUESTS || asked.some((q) => q.item === item.value))) {
      out.push(h('div.machine-pick', null,
        h('span', null, t('logi.ask')), item, count,
        button(t('logi.setRequest'), () => { if (item.value) set('request', { item: item.value, count: Math.max(1, Math.min(9999, Math.floor(Number(count.value) || 1))) }); }, 'small')));
    } else if (mode === 'request' && asked.length >= MAX_REQUESTS) {
      out.push(h('div.dim', null, t('logi.full', { n: MAX_REQUESTS })));
    }
    if (mode === 'provide') out.push(h('div.dim', null, t('logi.providing')));
    out.push(h('div.hint', null, t('logi.hint', { n: MAX_REQUESTS })));
    return out;
  }

  /** Clicking your own slot puts the stack into the container. */
  protected override clickInv(i: number, e: MouseEvent): void {
    const s = this.inv()?.slots[i];
    if (!s) return;
    const n = e.shiftKey ? Math.ceil(s.count / 2) : s.count;
    this.cmd({ type: 'container', dir: 'put', slot: i, count: n }, false);
    audio.play('pickup');
    this.invalidate();
  }
}
