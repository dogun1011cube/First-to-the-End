/** Typed contracts for every cross-system event (SYSTEM 20). */
import type { ItemStack } from './state';

export interface Notice {
  playerId?: string; // undefined = everyone at the site
  key: string; // i18n key
  params?: Record<string, string | number>;
  kind: 'info' | 'good' | 'warn' | 'bad' | 'xp';
}

export interface GameEvents {
  'player.created': { playerId: string };
  'player.respawned': { playerId: string };
  'player.levelUp': { playerId: string; level: number };
  'xp.gained': { playerId: string; amount: number; category: string; source: string };
  'skill.unlocked': { playerId: string; skill: string };
  'inventory.changed': { inventoryId: string };
  'equipment.changed': { playerId: string; slot: string; item?: string };
  'resource.gathered': { playerId: string; siteId: string; nodeId: string; node: string; items: ItemStack[]; x: number; z: number; depleted: boolean };
  'item.crafted': { actor: string; recipe: string; outputs: ItemStack[]; quality: number; station?: string };
  'item.consumed': { playerId: string; item: string };
  'item.broken': { playerId: string; item: string };
  'structure.placed': { structureId: string; def: string; siteId: string; owner: string };
  'structure.built': { structureId: string; def: string; siteId: string; owner: string };
  'structure.destroyed': { structureId: string; def: string; siteId: string; cause: string; owner: string };
  'structure.damaged': { structureId: string; amount: number; cause: string };
  'trade.completed': { marketId: string; buyer: string; seller: string; item: string; count: number; unitPrice: number; total: number; tax: number };
  'price.changed': { marketId: string; item: string; price: number; previous: number };
  'effect.applied': { targetId: string; effect: string; stacks: number };
  'effect.expired': { targetId: string; effect: string };
  'vitals.critical': { playerId: string; vital: string };
  'entity.died': { entityId: string; kind: 'player' | 'creature' | 'npc'; species?: string; killer?: string; siteId: string; x: number; z: number };
  'combat.hit': { attacker: string; target: string; damage: number; crit: boolean; blocked: number; weapon?: string };
  'discovery.made': { playerId: string; discovery: string; kind: string; points: number };
  'tech.unlocked': { factionId: string; tech: string };
  'survey.completed': { playerId: string; siteId: string; x: number; z: number; findings: Array<{ mineral: string; richness: number }> };
  'production.completed': { structureId: string; recipe: string; outputs: ItemStack[]; siteId: string };
  'production.blocked': { structureId: string; reason: string };
  'power.shortage': { siteId: string; network: number; deficit: number; satisfaction: number };
  'pollution.emitted': { siteId: string; x: number; z: number; amount: number; source: string };
  'environment.changed': { siteId: string; region: number; kind: string; delta: number };
  'weather.changed': { siteId: string; weather: string; previous: string };
  'season.changed': { season: number; year: number };
  'day.started': { day: number };
  'population.changed': { settlementId: string; delta: number; population: number; reason: string };
  'settlement.founded': { settlementId: string; founder: string };
  'interaction.started': { playerId: string; action: string; target: string };
  'interaction.completed': { playerId: string; action: string; target: string };
  'interaction.interrupted': { playerId: string; action: string; target: string; reason: string };
  'history.recorded': { kind: string; text: string; importance: number; data?: Record<string, string | number> };
  notice: Notice;
}

export type GameEventType = keyof GameEvents;
