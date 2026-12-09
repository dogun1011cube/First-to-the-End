import { S, type Schema } from '../../core/schema';
import type { ContentKind } from './types';

const ID = S.str({ pattern: /^[a-z0-9_.:-]+$/, maxLength: 64 });
const COLOR = S.str({ pattern: /^#[0-9a-fA-F]{6}$/ });
const modifier = S.obj({ stat: S.str(), op: S.str({ enum: ['add', 'mul'] }), value: S.num(), context: S.opt(S.str()) });
const stack = S.obj({ item: ID, count: S.num({ min: 0 }), chance: S.opt(S.num({ min: 0, max: 1 })) });
const damageMap = S.rec(S.num());
const attrMap = S.rec(S.num(), true);

const tool = S.obj({
  type: S.str({ enum: ['axe', 'pickaxe', 'hammer', 'sickle', 'shovel', 'drill', 'scanner', 'knife'] }),
  tier: S.int({ min: 0 }), power: S.num({ min: 0 }), speed: S.num({ min: 0 }),
}, { optional: true });

const weapon = S.obj({
  kind: S.str({ enum: ['melee', 'ranged', 'energy', 'utility'] }),
  damage: damageMap, range: S.num({ min: 0 }), cooldown: S.num({ min: 0 }), staminaCost: S.num({ min: 0 }),
  ammo: S.opt(ID), projectileSpeed: S.opt(S.num()), knockback: S.opt(S.num()),
  onHit: S.opt(S.arr(S.obj({ effect: ID, chance: S.num({ min: 0, max: 1 }), duration: S.opt(S.num()) }))),
  components: S.opt(S.arr(S.str())),
}, { optional: true });

const equip = S.obj({
  slot: S.str({ enum: ['head', 'body', 'hands', 'legs', 'feet', 'accessory', 'accessory2', 'mainhand', 'offhand', 'back'] }),
  modifiers: S.opt(S.arr(modifier)), armor: S.opt(damageMap), insulation: S.opt(S.num()), heatProtection: S.opt(S.num()),
  set: S.opt(S.str()), requires: S.opt(S.obj({ attr: attrMap, skill: S.opt(ID) })),
}, { optional: true });

const consumableEffect: Schema = S.obj({ type: S.str({ enum: ['vital', 'effect', 'cure'] }), vital: S.opt(S.str()), amount: S.opt(S.num()), id: S.opt(ID), duration: S.opt(S.num()), ids: S.opt(S.arr(ID)) });

const buildingFunction: Schema = S.obj({ type: S.str() }, { additional: true });

export const CONTENT_SCHEMAS: Record<ContentKind, Schema> = {
  attributes: S.obj({ id: ID, name: S.text(), desc: S.text(true), base: S.num(), min: S.num(), max: S.num() }),
  stats: S.obj({ id: ID, name: S.text(), base: S.num(), attr: attrMap, min: S.opt(S.num()), max: S.opt(S.num()), unit: S.opt(S.str()) }),
  damageTypes: S.obj({ id: ID, name: S.text(), color: COLOR }),
  materials: S.obj({
    id: ID, name: S.text(),
    category: S.str({ enum: ['wood', 'stone', 'metal', 'ore', 'organic', 'mineral', 'fuel', 'liquid', 'gas', 'synthetic', 'exotic', 'ceramic', 'fabric'] }),
    density: S.num({ min: 0 }), hardness: S.num({ min: 0, max: 10 }), durability: S.num({ min: 0, max: 100 }),
    thermal: S.obj({ conductivity: S.num({ min: 0 }), heatCapacity: S.num({ min: 0 }), meltingPoint: S.opt(S.num()), flammability: S.num({ min: 0, max: 1 }) }),
    electrical: S.obj({ conductivity: S.num({ min: 0, max: 1 }) }),
    rarity: S.num({ min: 0, max: 1 }),
    occurrence: S.opt(S.obj({ biomes: S.opt(S.arr(S.str())), geology: S.opt(S.arr(S.str())) })),
    processing: S.opt(S.arr(S.str())), value: S.num({ min: 0 }), color: COLOR,
    structural: S.opt(S.obj({ supportDecay: S.num({ min: 0, max: 1 }), loadCapacity: S.num({ min: 0 }) })),
    recycle: S.opt(S.obj({ into: ID, ratio: S.num({ min: 0, max: 1 }) })),
  }),
  items: S.obj({
    id: ID, name: S.text(), desc: S.text(true),
    category: S.str({ enum: ['material', 'tool', 'weapon', 'armor', 'consumable', 'component', 'placeable', 'blueprint', 'quest', 'container', 'fuel', 'seed', 'ammo', 'artifact', 'data'] }),
    material: S.opt(ID), stackSize: S.int({ min: 1 }), weight: S.num({ min: 0 }), volume: S.num({ min: 0 }), value: S.num({ min: 0 }),
    color: COLOR, icon: S.opt(S.str()), tool, weapon, equip, durability: S.opt(S.num({ min: 1 })),
    consumable: S.opt(S.obj({ effects: S.arr(consumableEffect) })), fuel: S.opt(S.obj({ energy: S.num({ min: 0 }) })),
    placeable: S.opt(ID), tags: S.opt(S.arr(S.str())), perishable: S.opt(S.obj({ days: S.num({ min: 0 }) })),
  }),
  recipes: S.obj({
    id: ID, name: S.text(true), category: S.str(), inputs: S.arr(stack), outputs: S.arr(stack, { minItems: 1 }), byproducts: S.opt(S.arr(stack)),
    time: S.num({ min: 0 }), station: S.opt(S.str()), energy: S.opt(S.num({ min: 0 })),
    requires: S.opt(S.obj({ skills: S.opt(S.arr(ID)), techs: S.opt(S.arr(ID)), level: S.opt(S.int()) })),
    xp: S.opt(S.num()), hidden: S.bool(true), industrial: S.bool(true),
  }),
  buildings: S.obj({
    id: ID, name: S.text(), desc: S.text(true), category: S.str(),
    piece: S.str({ enum: ['foundation', 'wall', 'floor', 'roof', 'door', 'window', 'stairs', 'pillar', 'beam', 'object'] }),
    size: S.arr(S.num({ min: 0.1 }), { minItems: 3, maxItems: 3 }), material: ID, color: S.opt(COLOR),
    cost: S.arr(stack), buildTime: S.num({ min: 0 }), hp: S.num({ min: 1 }),
    placement: S.opt(S.obj({ snap: S.opt(S.num()), maxSlope: S.opt(S.num()), requiresGround: S.bool(true), onWater: S.bool(true), freeform: S.bool(true) })),
    maintenance: S.opt(S.obj({ decayPerDay: S.num({ min: 0 }) })),
    power: S.opt(S.obj({ consume: S.opt(S.num({ min: 0 })), produce: S.opt(S.num({ min: 0 })) })),
    functions: S.opt(S.arr(buildingFunction)),
    impact: S.opt(S.obj({ pollution: S.opt(S.num()), habitat: S.opt(S.num()), noise: S.opt(S.num()), water: S.opt(S.num()) })),
    requires: S.opt(S.obj({ skills: S.opt(S.arr(ID)), techs: S.opt(S.arr(ID)) })),
    workers: S.opt(S.int({ min: 0 })), hidden: S.bool(true),
  }),
  nodes: S.obj({
    id: ID, name: S.text(), kind: S.str({ enum: ['tree', 'rock', 'ore', 'bush', 'plant', 'crystal', 'deposit', 'carcass', 'ruin'] }),
    tool: S.opt(S.str()), minTier: S.int({ min: 0 }), hardness: S.num({ min: 0 }), amount: S.num({ min: 1 }), yields: S.arr(stack, { minItems: 1 }),
    regenPerDay: S.num({ min: 0 }), xp: S.num({ min: 0 }),
    model: S.obj({ shape: S.str(), color: COLOR, color2: S.opt(COLOR), scale: S.num({ min: 0 }) }), habitat: S.opt(S.num()),
  }),
  biomes: S.obj({
    id: ID, name: S.text(), temp: S.arr(S.num(), { minItems: 2, maxItems: 2 }), moisture: S.arr(S.num(), { minItems: 2, maxItems: 2 }),
    ground: COLOR, ground2: COLOR, fertility: S.num({ min: 0, max: 1 }),
    nodes: S.arr(S.obj({ node: ID, density: S.num({ min: 0 }) })), fauna: S.opt(S.arr(ID)), windiness: S.opt(S.num()),
    surface: S.opt(S.obj({ friction: S.num({ min: 0 }), speed: S.num({ min: 0 }) })),
  }),
  skills: S.obj({
    id: ID, name: S.text(), desc: S.text(true),
    category: S.str({ enum: ['combat', 'engineering', 'construction', 'exploration', 'science', 'economics', 'diplomacy', 'ecology', 'automation', 'spaceflight'] }),
    tier: S.int({ min: 1 }), cost: S.int({ min: 0 }), prerequisites: S.arr(ID), requiresLevel: S.opt(S.int({ min: 1 })),
    effects: S.arr(S.obj({ type: S.str({ enum: ['modifier', 'unlock_recipe', 'unlock_building', 'unlock_action'] }), modifier: S.opt(modifier), id: S.opt(ID) })),
  }),
  techs: S.obj({
    id: ID, name: S.text(), desc: S.text(true),
    field: S.str({ enum: ['physics', 'chemistry', 'biology', 'materials', 'computing', 'robotics', 'energy', 'construction', 'transportation', 'medicine', 'agriculture', 'astronomy', 'space', 'civilization', 'speculative'] }),
    era: S.int({ min: 0 }), cost: S.num({ min: 0 }), items: S.opt(S.arr(stack)), prerequisites: S.arr(ID), anyOf: S.opt(S.arr(ID)),
    unlocks: S.obj({ recipes: S.opt(S.arr(ID)), buildings: S.opt(S.arr(ID)), modifiers: S.opt(S.arr(modifier)), capabilities: S.opt(S.arr(S.str())) }),
    facility: S.opt(S.str()),
  }),
  effects: S.obj({
    id: ID, name: S.text(), kind: S.str({ enum: ['buff', 'debuff', 'injury', 'environment', 'technology'] }),
    duration: S.num({ min: 0 }), stacking: S.str({ enum: ['refresh', 'stack', 'independent', 'max'] }), maxStacks: S.opt(S.int({ min: 1 })),
    modifiers: S.opt(S.arr(modifier)),
    periodic: S.opt(S.obj({ interval: S.num({ min: 0.05 }), vitals: S.opt(S.rec(S.num())), damage: S.opt(S.obj({ type: ID, amount: S.num() })) })),
    removeOn: S.opt(S.arr(S.str())), color: COLOR, icon: S.opt(S.str()),
  }),
  species: S.obj({
    id: ID, name: S.text(), role: S.str({ enum: ['producer', 'herbivore', 'carnivore', 'omnivore', 'decomposer'] }),
    habitat: S.str({ enum: ['terrestrial', 'aquatic', 'aerial', 'subterranean'] }), biomes: S.arr(ID),
    mass: S.arr(S.num(), { minItems: 2, maxItems: 2 }), temp: S.arr(S.num(), { minItems: 2, maxItems: 2 }),
    diet: S.opt(S.arr(S.str())), hostile: S.bool(true), drops: S.opt(S.arr(stack)), speed: S.num({ min: 0 }), hp: S.num({ min: 1 }),
    damage: S.opt(damageMap), color: COLOR,
    reach: S.opt(S.num({ min: 0.3 })), attackCooldown: S.opt(S.num({ min: 0.2 })), perception: S.opt(S.num({ min: 1 })), nocturnal: S.opt(S.bool()),
    group: S.opt(S.arr(S.int({ min: 1 }), { minItems: 2, maxItems: 2 })), armor: S.opt(damageMap),
    onHit: S.opt(S.arr(S.obj({ effect: ID, chance: S.num({ min: 0, max: 1 }), duration: S.opt(S.num({ min: 0 })) }))),
  }),
  sets: S.obj({ id: ID, name: S.text(), tiers: S.arr(S.obj({ pieces: S.int({ min: 1 }), modifiers: S.arr(modifier), armor: S.opt(damageMap) }), { minItems: 1 }) }),
  backgrounds: S.obj({ id: ID, name: S.text(), desc: S.text(true), attributes: S.rec(S.num()), items: S.arr(stack), wallet: S.num({ min: 0 }), skills: S.opt(S.arr(ID)) }),
};

export const MANIFEST_SCHEMA: Schema = S.obj({
  id: ID, name: S.str(), version: S.str({ pattern: /^\d+\.\d+\.\d+$/ }), gameVersion: S.str(),
  dependencies: S.opt(S.rec(S.str())), description: S.opt(S.str()), author: S.opt(S.str()),
});
