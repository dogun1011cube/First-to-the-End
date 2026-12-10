/**
 * Base class for in-game panels (inventory, crafting, character, research, map, container).
 * A panel renders into its body, refreshes a few times per second while open and rebuilds when
 * its data signature changes, so it always reflects the live simulation without per-frame DOM
 * churn.
 */
import type { Session } from '../../game/session';
import type { WorldScene } from '../../game/scene';
import type { ContentDB } from '../../../sim/content/loader';
import type { PlayerState } from '../../../sim/state';
import type { ClientSettings } from '../../settings';
import type { Command, CommandResult } from '../../../sim/commands';
import { h } from '../dom';
import { t } from '../../i18n';
import { hideTip } from '../tooltip';

export interface UiHost {
  session: Session;
  scene: WorldScene;
  settings: ClientSettings;
  toast(text: string, kind?: 'info' | 'good' | 'warn' | 'bad'): void;
  open(id: string, opts?: { objectId?: string; npcId?: string; marketId?: string }): void;
  close(id?: string): void;
}

export abstract class Panel {
  readonly root: HTMLElement;
  protected readonly body: HTMLElement;
  protected readonly titleEl: HTMLElement;
  private sig = '';
  private timer = 0;
  /** Seconds between refresh checks while open. */
  protected interval = 0.25;
  isOpen = false;

  constructor(readonly id: string, title: string, protected readonly host: UiHost, cls = '') {
    this.titleEl = h('div.panel-title', null, title);
    const close = h('button.panel-close', { 'data-tip': t('common.close'), onclick: () => host.close(this.id) }, '✕');
    this.body = h('div.panel-body');
    this.root = h('div.panel', { class: `panel panel-${id} ${cls}`.trim() }, h('div.panel-head', null, this.titleEl, close), this.body);
    this.root.addEventListener('mousedown', (e) => e.stopPropagation());
  }

  protected get session(): Session { return this.host.session; }
  protected get content(): ContentDB { return this.host.session.content; }
  protected get player(): PlayerState | null { return this.host.session.player; }

  protected cmd(c: Command, quietOk = true): CommandResult {
    const r = this.session.command(c);
    if (!r.ok && !quietOk) this.host.toast(r.error ?? 'failed', 'warn');
    this.timer = 0;
    return r;
  }

  open(): void {
    this.isOpen = true;
    this.sig = '';
    this.timer = 0;
    this.root.classList.add('open');
    this.onOpen();
    this.update(0);
  }

  close(): void {
    this.isOpen = false;
    this.root.classList.remove('open');
    hideTip();
    this.onClose();
  }

  protected onOpen(): void {}
  protected onClose(): void {}

  /** Data the panel depends on; the panel re-renders when it changes. */
  protected abstract signature(): string;
  protected abstract render(): void;

  /** Force a rebuild on the next update. */
  invalidate(): void {
    this.sig = '';
    this.timer = 0;
  }

  update(dt: number): void {
    if (!this.isOpen) return;
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = this.interval;
    const s = this.signature();
    if (s !== this.sig) {
      this.sig = s;
      this.render();
    }
    this.live();
  }

  /** Cheap in-place updates (progress bars, counters) between structural re-renders. */
  protected live(): void {}
}

/** Signature of an inventory's contents. */
export function invSig(slots: ReadonlyArray<{ item: string; count: number; inst?: { durability?: number } } | null> | undefined): string {
  if (!slots) return '';
  let s = '';
  for (const x of slots) s += x ? `${x.item}:${x.count}:${Math.round(x.inst?.durability ?? -1)},` : '_,';
  return s;
}
