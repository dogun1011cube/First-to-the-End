/** Typed contracts for every cross-system event. */
import type { ItemStack } from './state';

export interface Notice {
  playerId?: string; // undefined = everyone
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
  'resource.gathered': { playerId: string; tile: string; x: number; y: number };
  'item.crafted': { actor: string; recipe: string; outputs: ItemStack[]; quality: number; station?: string };
  'item.consumed': { playerId: string; item: string };
  'item.broken': { playerId: string; item: string };
  'item.picked': { playerId: string; item: string; count: number };
  /** A belt delivered items into a storage object. */
  'item.delivered': { objectId: string; item: string; count: number };
  'tile.broken': { x: number; y: number; tile: string; by: string };
  'tile.tilled': { x: number; y: number; by: string };
  'wall.broken': { x: number; y: number; wall: string; by: string };
  'tree.felled': { x: number; y: number; logs: number; by: string };
  'block.placed': { playerId: string; item: string; x: number; y: number };
  /** A settler built a construction plan. */
  'fuse.blown': { objectId: string; x: number; y: number };
  'generator.tripped': { objectId: string; x: number; y: number };
  'plan.built': { planId: string; npcId: string; item: string; layer: string; x: number; y: number; removed?: boolean };
  'structure.collapsed': { x: number; y: number };
  'object.placed': { objectId: string; def: string; owner: string; x: number; y: number };
  /** Just before an object leaves the world (its state can still be read). */
  'object.removing': { objectId: string; def: string; cause: string };
  'object.removed': { objectId: string; def: string; cause: string; owner: string; x: number; y: number };
  'door.toggled': { objectId: string; open: boolean };
  'door.broken': { objectId: string; def: string; x: number; y: number; by?: string };
  /** A settler learned a little of a trade from someone far better at it (settlement/social). */
  'npc.taught': { teacher: string; learner: string; skill: string; gain: number };
  'container.looted': { objectId: string; playerId: string; table: string };
  'plant.grown': { x: number; y: number; plant: string; result: string };
  'liquid.reacted': { x: number; y: number; result: string };
  'creature.spawned': { creatureId: string; species: string; x: number; y: number };
  'trade.completed': { marketId: string; buyer: string; seller: string; item: string; count: number; unitPrice: number; total: number; tax: number };
  'price.changed': { marketId: string; item: string; price: number; previous: number };
  'route.opened': { routeId: string; from: string; to: string; by: string };
  'village.founded': { villageId: string };
  'route.closed': { routeId: string };
  'caravan.departed': { routeId: string };
  'quest.accepted': { questId: string; playerId: string; def: string };
  'quest.finished': { questId: string; playerId: string; def: string; outcome: string };
  'caravan.ambushed': { routeId: string; outcome: string; lost: number; live: boolean };
  'caravan.arrived': { routeId: string; marketId: string; sold: number; coin: number; loaded: number };
  'effect.applied': { targetId: string; effect: string; stacks: number };
  'effect.expired': { targetId: string; effect: string };
  'vitals.critical': { playerId: string; vital: string };
  'entity.died': { entityId: string; kind: 'player' | 'creature' | 'npc'; species?: string; killer?: string; x: number; y: number };
  'combat.hit': { attacker: string; target: string; damage: number; crit: boolean; blocked: number; weapon?: string };
  'discovery.made': { playerId: string; discovery: string; kind: string; points: number };
  'tech.unlocked': { factionId: string; tech: string };
  'weather.changed': { zone: number; weather: string; previous: string };
  'season.changed': { season: number; year: number };
  'day.started': { day: number };
  'time.skipped': { seconds: number; reason: string };
  'history.recorded': { kind: string; text: string; importance: number; data?: Record<string, string | number> };
  notice: Notice;
}

export type GameEventType = keyof GameEvents;
