/**
 * Modal panel framework. One panel is open at a time; panels re-render when the simulation reports
 * relevant changes (event-driven dirty flags) or on a refresh interval, preserving scroll positions.
 */
import type { Game } from '../game';
import { h, clear } from './dom';
import { t, onLangChange } from '../i18n';
import { inventoryPanel, containerPanel } from './panel-inventory';
import { craftingPanel, buildPanel } from './panel-craft';
import { marketPanel, researchPanel, characterPanel } from './panel-progress';
import { mapPanel, historyPanel } from './panel-world';
import { menuPanel, settingsPanel, helpPanel } from './panel-menu';

export interface PanelContext {
  game: Game;
  arg?: string;
  /** Ask for a re-render on the next frame. */
  invalidate(): void;
  close(): void;
  open(name: string, arg?: string): void;
  /** Per-panel UI state that survives re-renders (selection, filters, scroll). */
  state: Record<string, unknown>;
}

export interface PanelDef {
  title(pc: PanelContext): string;
  render(body: HTMLElement, pc: PanelContext): void;
  /** Re-render periodically while open (ms). */
  refreshMs?: number;
  /** Events that mark the panel dirty. */
  events?: string[];
  wide?: boolean;
  /** Called every frame while open (e.g. map animation). */
  tick?(pc: PanelContext, dt: number): void;
  onClose?(pc: PanelContext): void;
}

const DEFS: Record<string, PanelDef> = {
  inventory: inventoryPanel,
  container: containerPanel,
  crafting: craftingPanel,
  build: buildPanel,
  market: marketPanel,
  research: researchPanel,
  character: characterPanel,
  map: mapPanel,
  history: historyPanel,
  menu: menuPanel,
  settings: settingsPanel,
  help: helpPanel,
};

export class Panels {
  readonly root: HTMLElement;
  private frame: HTMLElement;
  private titleEl: HTMLElement;
  private body: HTMLElement;
  private current: string | null = null;
  private arg?: string;
  private dirty = false;
  private sinceRender = 0;
  private states: Record<string, Record<string, unknown>> = {};
  private unsub: Array<() => void> = [];
  dragging = false;

  constructor(container: HTMLElement, private game: Game) {
    this.titleEl = h('div', { class: 'title' });
    this.body = h('div', { class: 'body' });
    this.frame = h('div', { class: 'panel' },
      h('div', { class: 'head' }, this.titleEl, h('button', { class: 'close', title: t('common.close'), onclick: () => this.close() }, '✕')),
      this.body);
    this.root = h('div', { class: 'panels', onmousedown: (e: MouseEvent) => { if (e.target === this.root) this.close(); } }, this.frame);
    this.root.style.display = 'none';
    container.appendChild(this.root);
    const events = new Set<string>();
    for (const d of Object.values(DEFS)) for (const e of d.events ?? []) events.add(e);
    for (const e of events) {
      this.unsub.push(game.ctx.events.on(e as never, () => {
        if (this.current && DEFS[this.current]!.events?.includes(e)) this.dirty = true;
      }, { name: `panels:${e}` }));
    }
    onLangChange(() => { if (this.current) this.dirty = true; });
  }

  isOpen(): boolean {
    return this.current !== null;
  }

  get name(): string | null {
    return this.current;
  }

  open(name: string, arg?: string): void {
    const def = DEFS[name];
    if (!def) return;
    if (this.current && this.current !== name) DEFS[this.current]!.onClose?.(this.pc());
    this.current = name;
    this.arg = arg;
    this.root.style.display = '';
    this.frame.classList.toggle('wide', !!def.wide);
    this.frame.dataset.panel = name;
    this.game.input.unlock();
    this.render();
    this.game.opts.audio.play('ui');
  }

  toggle(name: string, arg?: string): void {
    if (this.current === name) this.close();
    else this.open(name, arg);
  }

  close(): void {
    if (!this.current) return;
    DEFS[this.current]!.onClose?.(this.pc());
    this.current = null;
    this.root.style.display = 'none';
    clear(this.body);
  }

  private pc(): PanelContext {
    const name = this.current!;
    return {
      game: this.game,
      arg: this.arg,
      invalidate: () => { this.dirty = true; },
      close: () => this.close(),
      open: (n, a) => this.open(n, a),
      state: (this.states[name] ??= {}),
    };
  }

  private render(): void {
    if (!this.current) return;
    const def = DEFS[this.current]!;
    const pc = this.pc();
    // Preserve scroll offsets of scrollable regions.
    const scrolls = [...this.body.querySelectorAll<HTMLElement>('.scroll')].map((e) => e.scrollTop);
    const focusedId = (document.activeElement as HTMLElement | null)?.id;
    clear(this.body);
    this.titleEl.textContent = def.title(pc);
    def.render(this.body, pc);
    this.body.querySelectorAll<HTMLElement>('.scroll').forEach((e, i) => { if (scrolls[i] !== undefined) e.scrollTop = scrolls[i]!; });
    if (focusedId) {
      const el = document.getElementById(focusedId) as HTMLInputElement | null;
      if (el) { el.focus(); if (typeof el.selectionStart === 'number') el.setSelectionRange(el.value.length, el.value.length); }
    }
    this.dirty = false;
    this.sinceRender = 0;
  }

  update(dt: number): void {
    if (!this.current) return;
    const def = DEFS[this.current]!;
    def.tick?.(this.pc(), dt);
    this.sinceRender += dt * 1000;
    const due = this.dirty || (def.refreshMs !== undefined && this.sinceRender >= def.refreshMs);
    if (due && !this.dragging && this.sinceRender > 120) this.render();
  }

  dispose(): void {
    for (const u of this.unsub) u();
    this.root.remove();
  }
}
