/**
 * Trade panel for a trading post / caravan stall: what the market sells (stock, marginal unit price,
 * buy 1 / 10) next to what you carry that it will buy (unit price, sell 1 / all), with the wallet,
 * the market's till and tax. Prices come from the sim's own quotes, so what you see is what the
 * command charges. Closes itself when you walk out of range or the post is destroyed.
 */
import { Panel, invSig, type UiHost } from './base';
import { h, clear } from '../dom';
import { button } from '../widgets';
import { getLang, t } from '../../i18n';
import { errorText, fmt, itemName, objectName, tradeName } from '../format';
import { bindItemTip } from '../tooltip';
import { iconUrl } from '../../render/art';
import { audio } from '../../audio';
import { marketAccess, marketIdFor, quoteBuy, quoteSell, wantMult } from '../../../sim/economy/market';
import { DAY, type MarketState } from '../../../sim/state';
import { MAX_ROUTES, routesOf, routeTargets, type TradeRoute } from '../../../sim/economy/routes';
import { ESCORT_FEE } from '../../../sim/economy/ambush';
import { wrapDx } from '../../../sim/world/constants';
import { npcName, type SettlementState } from '../../../sim/settlement/state';

export class TradePanel extends Panel {
  objectId = '';
  /** A market not tied to an object (a visiting merchant). */
  marketId = '';
  private search = '';
  private searchEl: HTMLInputElement | null = null;
  private lists: HTMLElement[] = [];

  constructor(host: UiHost) {
    super('market', t('panel.trade'), host, 'wide');
    this.interval = 0.3;
  }

  private get key(): string {
    return this.marketId || marketIdFor(this.objectId);
  }

  private market(): MarketState | undefined {
    return this.session.sim.state.markets[this.key];
  }

  protected override onOpen(): void {
    this.search = '';
    setTimeout(() => this.searchEl?.focus({ preventScroll: true }), 0);
  }

  protected signature(): string {
    const p = this.player, m = this.market();
    if (!p || !m || marketAccess(this.session.sim.ctx, p, m)) {
      queueMicrotask(() => this.host.close(this.id));
      return 'closed';
    }
    const goods = Object.entries(m.goods).map(([k, g]) => `${k}:${g.stock}`).join(',');
    const routes = routesOf(this.session.sim.ctx, m.id).map((r) => `${r.id}:${r.trips}:${r.to}:${Math.ceil((r.next - this.session.sim.ctx.now) / (DAY / 24))}:${r.escort ? 1 : 0}${r.guarded ? 1 : 0}:${r.halt ?? ''}:${r.lastAmbush?.time ?? ''}`).join(',');
    return `${p.wallet}|${m.treasury}|${goods}|${invSig(this.session.sim.state.inventories[p.inventoryId]?.slots)}|${this.search}|${routes}`;
  }

  /** Where another market lies from this one: its name, direction and distance. */
  private placeText(from: MarketState, to: MarketState | undefined): string {
    if (!to) return '?';
    const o = to.objectId ? this.session.sim.state.objects[to.objectId] : undefined;
    const dx = wrapDx(from.x ?? 0, to.x ?? 0, this.session.sim.world.width);
    return t('route.place', { name: o ? objectName(this.content, o.def) : to.name, dir: t(dx >= 0 ? 'route.east' : 'route.west'), n: Math.round(Math.abs(dx)) });
  }

  /** Trade routes from (or to) this market; at the player's own post, open and close them. */
  private routesSection(m: MarketState): HTMLElement | null {
    const ctx = this.session.sim.ctx, p = this.player;
    const o = m.objectId ? this.session.sim.state.objects[m.objectId] : undefined;
    const mine = !!p && !!o && (o.owner === p.id || p.social.factions.includes(o.owner));
    const list = routesOf(ctx, m.id);
    if (!mine && !list.length) return null;
    const box = h('div.trade-routes', null, h('div.section-title', null, t('route.title', { n: list.length, m: MAX_ROUTES })));
    const markets = this.session.sim.state.markets;
    for (const r of list) {
      const other = markets[r.a === m.id ? r.b : r.a];
      const toward = markets[r.to === 'a' ? r.a : r.b];
      const hours = Math.max(1, Math.ceil((r.next - ctx.now) / (DAY / 24)));
      const carried = Object.values(r.cargo).reduce((a, n) => a + n, 0);
      const lines: Array<HTMLElement | null> = [
        h('div', null, `⇄ ${this.placeText(m, other)} · ${t('route.leg', { h: Math.round(r.leg / (DAY / 24)) })}`),
        h('div.dim', null, t(toward?.id === m.id ? 'route.coming' : 'route.going', { h: hours, n: carried })),
        r.last ? h('div.dim', null, t('route.last', { place: r.last.at === m.id ? t('route.here') : this.placeText(m, markets[r.last.at]), sold: r.last.sold, coin: fmt(r.last.coin, 0), loaded: r.last.loaded })) : null,
        r.halt !== undefined ? h('div.warn', null, `⚠ ${t('route.halted')}`) : null,
        r.guarded ? h('div.dim', null, `🛡 ${t('route.escorted')}`) : r.escort ? h('div.dim', null, `🛡 ${t('route.escortHired')}`) : null,
        r.lastAmbush ? h('div.dim', null, t(`route.lastAmbush.${r.lastAmbush.outcome}`, { n: r.lastAmbush.lost })) : null,
        r.robbed || r.defended ? h('div.dim', null, t('route.record', { d: r.defended ?? 0, r: r.robbed ?? 0 })) : null,
      ];
      const own = mine && r.a === m.id;
      const close = own ? button(t('route.close'), () => this.routeCmd({ type: 'closeTradeRoute', route: r.id }), 'small') : null;
      const guard = own ? button(t(r.escort ? 'route.escortDismiss' : 'route.escortHire'), () => this.routeCmd({ type: 'routeEscort', route: r.id, on: !r.escort }), 'small') : null;
      if (guard) guard.title = t('route.escortTip', { fee: ESCORT_FEE });
      const btns = own ? h('div.route-btns', null, guard!, close!) : '';
      box.appendChild(h('div.route-row', null, h('div.route-text', null, ...lines.filter((x): x is HTMLElement => !!x)), btns));
    }
    if (mine && o) {
      const own = list.filter((r: TradeRoute) => r.a === m.id || r.b === m.id).length;
      const targets = routeTargets(ctx, m);
      if (own >= MAX_ROUTES) box.appendChild(h('div.dim', null, t('route.full')));
      else if (!targets.length) box.appendChild(h('div.dim', null, t(own ? 'route.allLinked' : 'route.none')));
      else {
        const sel = h('select', null, ...targets.map((x) => h('option', { value: x.market.id }, this.placeText(m, x.market))));
        const open = button(t('route.open'), () => this.routeCmd({ type: 'openTradeRoute', post: o.id, to: (sel as HTMLSelectElement).value }), 'small');
        box.appendChild(h('div.row', null, sel, open));
      }
      box.appendChild(h('div.hint', null, t('route.hint')));
    }
    return box;
  }

  private routeCmd(c: { type: 'openTradeRoute'; post: string; to: string } | { type: 'closeTradeRoute'; route: string } | { type: 'routeEscort'; route: string; on: boolean }): void {
    const r = this.cmd(c);
    if (r.ok) audio.play('craft');
    else this.host.toast(errorText(r.error ?? 'failed'), 'warn');
    this.invalidate();
    this.update(0);
  }

  private trade(kind: 'buy' | 'sell', item: string, count: number): void {
    const r = this.cmd({ type: kind, market: this.key, item, count });
    if (r.ok) audio.play(kind === 'buy' ? 'pickup' : 'craft');
    else this.host.toast(errorText(r.error ?? 'failed'), 'warn');
    this.invalidate();
    this.update(0);
  }

  private matches(item: string): boolean {
    const q = this.search.trim().toLowerCase();
    return !q || item.includes(q) || itemName(this.content, item).toLowerCase().includes(q);
  }

  protected render(): void {
    const p = this.player, m = this.market();
    const scrolls = this.lists.map((l) => l.scrollTop);
    const hadFocus = document.activeElement === this.searchEl;
    const caret = this.searchEl?.selectionStart ?? null;
    clear(this.body);
    if (!p || !m) return;
    const ctx = this.session.sim.ctx;
    const o = this.session.sim.state.objects[this.objectId];
    const merchant = m.npcId ? (this.session.sim.state.ext.settlement as SettlementState | undefined)?.npcs[m.npcId] : undefined;
    this.titleEl.textContent = o ? objectName(this.content, o.def)
      : merchant?.trade ? t('trade.titleTrade', { trade: tradeName(this.content, merchant.trade), name: npcName(merchant, getLang()) })
      : merchant ? `${t('panel.trade')} — ${npcName(merchant, getLang())}` : t('panel.trade');
    this.searchEl = h('input.search', { type: 'search', placeholder: t('trade.search'), value: this.search });
    this.searchEl.addEventListener('input', () => { this.search = this.searchEl!.value; this.invalidate(); this.update(0); });

    const icon = (item: string, count?: number) => {
      const el = h('div.slot.trade-icon', null, h('img.icon', { src: iconUrl(item), alt: '' }));
      bindItemTip(el, this.content, () => ({ item, count: count ?? 1 }));
      return el;
    };

    // What the market sells.
    const buyList = h('div.trade-list');
    const goods = Object.entries(m.goods).filter(([item, g]) => g.stock > 0 && this.matches(item));
    goods.sort((a, b) => itemName(this.content, a[0]).localeCompare(itemName(this.content, b[0])));
    for (const [item, g] of goods) {
      const one = quoteBuy(ctx, m, item, 1, p);
      if (!one) continue;
      const n10 = Math.min(10, g.stock);
      const q10 = n10 > 1 ? quoteBuy(ctx, m, item, n10, p) : null;
      const b1 = button(t('trade.buyN', { n: 1 }), () => this.trade('buy', item, 1), 'small');
      b1.disabled = p.wallet + 1e-9 < one.total;
      const row = h('div.trade-row', null,
        icon(item),
        h('div.trade-name', null, h('div', null, itemName(this.content, item)), h('div.dim', null, t('trade.stock', { n: g.stock }))),
        h('div.trade-price', null, t('trade.price', { n: fmt(one.unit, 2) })),
        b1,
      );
      if (q10) {
        const b10 = button(t('trade.buyN', { n: n10 }), () => this.trade('buy', item, n10), 'small');
        b10.disabled = p.wallet + 1e-9 < q10.total;
        b10.dataset.tip = t('trade.total', { n: fmt(q10.total, 2) });
        row.appendChild(b10);
      }
      buyList.appendChild(row);
    }
    if (!buyList.childElementCount) buyList.appendChild(h('div.empty-note', null, t('trade.nothingToBuy')));

    // What you carry that it buys (one row per item kind).
    const sellList = h('div.trade-list');
    const have = new Map<string, number>();
    for (const s of this.session.sim.state.inventories[p.inventoryId]?.slots ?? []) if (s) have.set(s.item, (have.get(s.item) ?? 0) + s.count);
    const sellable = [...have].filter(([item]) => {
      const def = this.content.maps.items.get(item);
      return def && def.value > 0 && !def.tags?.includes('no_trade') && this.matches(item);
    });
    sellable.sort((a, b) => itemName(this.content, a[0]).localeCompare(itemName(this.content, b[0])));
    let refused = 0;
    for (const [item, n] of sellable) {
      const want = wantMult(ctx, m, item);
      if (want <= 0) { refused++; continue; }
      const one = quoteSell(ctx, m, item, 1, p);
      if (!one) continue;
      const all = n > 1 ? quoteSell(ctx, m, item, Math.min(n, 999), p) : null;
      const s1 = button(t('trade.sellN', { n: 1 }), () => this.trade('sell', item, 1), 'small');
      s1.disabled = m.treasury + 1e-9 < one.total + one.tax;
      const row = h('div.trade-row', null,
        icon(item, n),
        h('div.trade-name', null, h('div', null, itemName(this.content, item)), h('div.dim', null, t('trade.have', { n }),
          want > 1 ? h('span.good', null, ` · ★ ${t('trade.wanted', { m: fmt(want, 2) })}`) : null)),
        h('div.trade-price', null, t('trade.price', { n: fmt(one.unit, 2) })),
        s1,
      );
      if (all) {
        const sa = button(t('trade.sellAll'), () => this.trade('sell', item, Math.min(n, 999)), 'small');
        sa.disabled = m.treasury + 1e-9 < all.total + all.tax;
        sa.dataset.tip = t('trade.total', { n: fmt(all.total, 2) });
        row.appendChild(sa);
      }
      sellList.appendChild(row);
    }
    if (!sellList.childElementCount) sellList.appendChild(h('div.empty-note', null, t('trade.nothingToSell')));
    if (refused) sellList.appendChild(h('div.dim', null, t('trade.notWanted', { n: refused })));

    // A trader's leanings: dearer or cheaper wares, what they look for, what they turn down.
    const leaning = h('div.trade-leaning');
    const markup = m.markup ?? 1;
    if (Math.abs(markup - 1) > 0.005) leaning.appendChild(h(markup > 1 ? 'span.chip.warn' : 'span.chip.good', null, t(markup > 1 ? 'trade.dear' : 'trade.cheap', { p: Math.round(Math.abs(markup - 1) * 100) })));
    if (m.wants?.length) {
      const names = m.wants.map((w) => w.match.startsWith('cat:') ? t(`cat.${w.match.slice(4)}`) : w.match.startsWith('tag:') ? w.match.slice(4) : itemName(this.content, w.match));
      const shown = names.slice(0, 8).join(', ') + (names.length > 8 ? ' …' : '');
      leaning.appendChild(h('span.dim', null, t('trade.wants', { list: shown })));
    }
    if (m.others !== undefined && m.others < 1) leaning.appendChild(h('span.dim', null, m.others <= 0 ? t('trade.othersNone') : t('trade.othersLow', { p: Math.round(m.others * 100) })));

    this.body.append(
      h('div.trade-top', null,
        h('div.big-num', null, t('inv.wallet', { n: fmt(p.wallet, 2) })),
        h('div.dim', null, t('trade.till', { n: fmt(m.treasury, 0) })),
        h('div.dim', null, t('trade.tax', { p: Math.round(m.taxRate * 100) })),
        this.searchEl,
      ),
      h('div.trade-cols', null,
        h('div.trade-col', null, h('div.section-title', null, t('trade.buy')), buyList),
        h('div.trade-col', null, h('div.section-title', null, t('trade.sell')), sellList),
      ),
      h('div.hint', null, t(merchant ? 'trade.hintMerchant' : 'trade.hint')),
    );
    if (leaning.childElementCount) this.body.insertBefore(leaning, this.body.querySelector('.trade-cols'));
    const routes = this.routesSection(m);
    if (routes) this.body.insertBefore(routes, this.body.querySelector('.hint'));
    // Keep each list where it was scrolled (a purchase rebuilds the rows).
    this.lists = [buyList, sellList];
    this.lists.forEach((l, i) => { l.scrollTop = scrolls[i] ?? 0; });
    if (hadFocus) {
      this.searchEl.focus({ preventScroll: true });
      if (caret !== null) this.searchEl.setSelectionRange(caret, caret);
    }
  }
}
