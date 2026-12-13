import { S, type Schema } from '../../core/schema';
import type { ContentKind } from './types';

const ID = S.str({ pattern: /^[a-z0-9_.:-]+$/, maxLength: 64 });
const COLOR = S.str({ pattern: /^#[0-9a-fA-F]{6}$/ });
const modifier = S.obj({ stat: S.str(), op: S.str({ enum: ['add', 'mul'] }), value: S.num(), context: S.opt(S.str()) });
const stack = S.obj({ item: ID, count: S.num({ min: 0 }), chance: S.opt(S.num({ min: 0, max: 1 })) });
const damageMap = S.rec(S.num());
const attrMap = S.rec(S.num(), true);

const TOOL_TYPES = ['axe', 'pickaxe', 'hammer', 'sickle', 'shovel', 'drill', 'scanner', 'knife', 'hoe'];
const rgb = S.arr(S.num({ min: 0, max: 2 }), { minItems: 3, maxItems: 3 });
const art = S.obj({ style: S.str(), colors: S.arr(COLOR, { minItems: 1, maxItems: 8 }), accent: S.opt(S.arr(COLOR)) });
const tool = S.obj({
  type: S.str({ enum: TOOL_TYPES }),
  tier: S.int({ min: 0 }), power: S.num({ min: 0 }), speed: S.num({ min: 0 }),
}, { optional: true });

const weapon = S.obj({
  kind: S.str({ enum: ['melee', 'ranged', 'energy', 'utility'] }),
  damage: damageMap, range: S.num({ min: 0 }), cooldown: S.num({ min: 0 }), staminaCost: S.num({ min: 0 }),
  ammo: S.opt(ID), projectileSpeed: S.opt(S.num()), knockback: S.opt(S.num()),
  onHit: S.opt(S.arr(S.obj({ effect: ID, chance: S.num({ min: 0, max: 1 }), duration: S.opt(S.num()) }))),
  components: S.opt(S.arr(S.str())), swing: S.opt(S.str({ enum: ['arc', 'thrust'] })),
}, { optional: true });

const equip = S.obj({
  slot: S.str({ enum: ['head', 'body', 'hands', 'legs', 'feet', 'accessory', 'accessory2', 'mainhand', 'offhand', 'back'] }),
  modifiers: S.opt(S.arr(modifier)), armor: S.opt(damageMap), insulation: S.opt(S.num()), heatProtection: S.opt(S.num()),
  set: S.opt(S.str()), requires: S.opt(S.obj({ attr: attrMap, skill: S.opt(ID) })),
}, { optional: true });

const consumableEffect: Schema = S.obj({ type: S.str({ enum: ['vital', 'effect', 'cure', 'summon'] }), vital: S.opt(S.str()), amount: S.opt(S.num()), id: S.opt(ID), duration: S.opt(S.num()), ids: S.opt(S.arr(ID)), species: S.opt(ID), zones: S.opt(S.arr(S.str({ enum: ['sky', 'surface', 'underground', 'cavern', 'abyss'] }))) });

const objectFunction: Schema = S.obj({ type: S.str({ enum: ['workstation', 'storage', 'bed', 'door', 'light', 'heat', 'research', 'comfort', 'loot', 'market', 'power', 'crafter', 'conveyor', 'inserter', 'fluid', 'sorter', 'merger', 'droneport', 'barrier', 'guardpost', 'fuse', 'watchtower', 'launchpad', 'lifesupport', 'gate', 'gravity', 'cargopad'] }) }, { additional: true });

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
    consumable: S.opt(S.obj({ effects: S.arr(consumableEffect), returns: S.opt(ID) })), fuel: S.opt(S.obj({ energy: S.num({ min: 0 }) })),
    place: S.opt(S.obj({ tile: S.opt(ID), wall: S.opt(ID), object: S.opt(ID) })),
    art: S.opt(S.obj({ shape: S.str(), colors: S.opt(S.arr(COLOR)) })), useTime: S.opt(S.num({ min: 0.05 })),
    tags: S.opt(S.arr(S.str())), perishable: S.opt(S.obj({ days: S.num({ min: 0 }) })),
  }),
  recipes: S.obj({
    id: ID, name: S.text(true), category: S.str(), inputs: S.arr(stack), outputs: S.arr(stack, { minItems: 1 }), byproducts: S.opt(S.arr(stack)),
    time: S.num({ min: 0 }), station: S.opt(S.str()), energy: S.opt(S.num({ min: 0 })),
    requires: S.opt(S.obj({ skills: S.opt(S.arr(ID)), techs: S.opt(S.arr(ID)), level: S.opt(S.int()) })),
    xp: S.opt(S.num()), hidden: S.bool(true), industrial: S.bool(true),
    fluids: S.opt(S.arr(S.obj({ liquid: S.str({ enum: ['water', 'lava', 'oil'] }), amount: S.int({ min: 1 }) }))),
  }),
  tiles: S.obj({
    id: ID, name: S.text(), kind: S.str({ enum: ['solid', 'platform', 'climb', 'trunk', 'leaves', 'plant', 'crop', 'sapling', 'decor'] }),
    material: S.opt(ID), hardness: S.num({ min: -1 }), tool: S.opt(S.str({ enum: TOOL_TYPES })), minTier: S.int({ min: 0 }),
    drops: S.opt(S.arr(stack)), light: S.opt(rgb), transparency: S.opt(S.num({ min: 0, max: 1 })), falls: S.bool(true), span: S.opt(S.int({ min: 0 })),
    ground: S.opt(S.arr(ID)), spread: S.opt(S.obj({ into: ID, from: ID, chancePerDay: S.num({ min: 0, max: 1 }) })),
    friction: S.opt(S.num({ min: 0 })), insulation: S.opt(S.num()), hurts: S.opt(S.num({ min: 0 })),
    grow: S.opt(S.obj({ stages: S.int({ min: 1 }), days: S.num({ min: 0 }), yields: S.opt(S.arr(stack)), tree: S.opt(ID), light: S.opt(S.num()), temp: S.opt(S.arr(S.num(), { minItems: 2, maxItems: 2 })), needsWater: S.bool(true) })),
    blend: S.opt(S.arr(ID)), art, flammable: S.opt(S.num({ min: 0, max: 1 })), natural: S.bool(true),
  }),
  walls: S.obj({
    id: ID, name: S.text(), material: S.opt(ID), hardness: S.num({ min: -1 }), minTier: S.int({ min: 0 }), drops: S.opt(S.arr(stack)),
    natural: S.bool(true), transparency: S.opt(S.num({ min: 0, max: 1 })), insulation: S.opt(S.num()), art,
  }),
  objects: S.obj({
    id: ID, name: S.text(), desc: S.text(true), category: S.str(), size: S.arr(S.int({ min: 1, max: 8 }), { minItems: 2, maxItems: 2 }),
    solid: S.opt(S.str({ enum: ['none', 'full', 'top'] })), ladder: S.opt(S.int({ min: 0, max: 7 })), anchor: S.str({ enum: ['floor', 'wall', 'ceiling', 'floorOrWall', 'any'] }),
    hardness: S.num({ min: -1 }), item: S.opt(ID), drops: S.opt(S.arr(stack)), light: S.opt(rgb), functions: S.opt(S.arr(objectFunction)),
    requires: S.opt(S.obj({ skills: S.opt(S.arr(ID)), techs: S.opt(S.arr(ID)) })),
    art: S.obj({ sprite: S.str(), colors: S.arr(COLOR, { minItems: 1 }), tall: S.opt(S.int({ min: 1, max: 16 })) }), natural: S.bool(true),
  }),
  trees: S.obj({
    id: ID, name: S.text(), trunk: ID, leaves: S.opt(ID), shape: S.str({ enum: ['round', 'pine', 'palm', 'tall', 'cactus', 'dead', 'mushroom', 'bush'] }),
    height: S.arr(S.int({ min: 1 }), { minItems: 2, maxItems: 2 }), seed: S.opt(ID),
  }),
  biomes: S.obj({
    id: ID, name: S.text(), temp: S.arr(S.num(), { minItems: 2, maxItems: 2 }), moisture: S.arr(S.num(), { minItems: 2, maxItems: 2 }),
    special: S.opt(S.str({ enum: ['ocean', 'beach', 'mountain', 'volcanic'] })),
    surface: ID, soil: ID, soilDepth: S.arr(S.int({ min: 0 }), { minItems: 2, maxItems: 2 }), stone: S.opt(ID), wall: ID,
    trees: S.opt(S.arr(S.obj({ tree: ID, density: S.num({ min: 0, max: 1 }) }))), plants: S.opt(S.arr(S.obj({ tile: ID, density: S.num({ min: 0, max: 1 }) }))),
    fauna: S.opt(S.arr(ID)), fertility: S.num({ min: 0, max: 1 }), windiness: S.opt(S.num()), snowy: S.bool(true),
    colors: S.obj({ sky: COLOR, horizon: COLOR, far: COLOR, mid: COLOR, near: COLOR }),
    planets: S.opt(S.arr(ID, { minItems: 1 })),
  }),
  skills: S.obj({
    id: ID, name: S.text(), desc: S.text(true),
    category: S.str({ enum: ['combat', 'engineering', 'construction', 'exploration', 'science', 'economics', 'diplomacy', 'ecology', 'automation', 'spaceflight'] }),
    tier: S.int({ min: 1 }), cost: S.int({ min: 0 }), prerequisites: S.arr(ID), requiresLevel: S.opt(S.int({ min: 1 })),
    effects: S.arr(S.obj({ type: S.str({ enum: ['modifier', 'unlock_recipe', 'unlock_object', 'unlock_action'] }), modifier: S.opt(modifier), id: S.opt(ID) })),
  }),
  techs: S.obj({
    id: ID, name: S.text(), desc: S.text(true),
    field: S.str({ enum: ['physics', 'chemistry', 'biology', 'materials', 'computing', 'robotics', 'energy', 'construction', 'transportation', 'medicine', 'agriculture', 'astronomy', 'space', 'civilization', 'speculative'] }),
    era: S.int({ min: 0 }), cost: S.num({ min: 0 }), items: S.opt(S.arr(stack)), prerequisites: S.arr(ID), anyOf: S.opt(S.arr(ID)),
    unlocks: S.obj({ recipes: S.opt(S.arr(ID)), objects: S.opt(S.arr(ID)), modifiers: S.opt(S.arr(modifier)), capabilities: S.opt(S.arr(S.str())) }),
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
    habitat: S.str({ enum: ['terrestrial', 'aquatic', 'aerial', 'subterranean'] }), biomes: S.arr(S.str({ pattern: /^([a-z0-9_.:-]+|\*)$/ })),
    mass: S.arr(S.num(), { minItems: 2, maxItems: 2 }), temp: S.arr(S.num(), { minItems: 2, maxItems: 2 }),
    diet: S.opt(S.arr(S.str())), hostile: S.bool(true), drops: S.opt(S.arr(stack)), speed: S.num({ min: 0 }), hp: S.num({ min: 1 }),
    damage: S.opt(damageMap), color: COLOR,
    reach: S.opt(S.num({ min: 0.3 })), attackCooldown: S.opt(S.num({ min: 0.2 })), perception: S.opt(S.num({ min: 1 })), nocturnal: S.opt(S.bool()),
    group: S.opt(S.arr(S.int({ min: 1 }), { minItems: 2, maxItems: 2 })), armor: S.opt(damageMap),
    onHit: S.opt(S.arr(S.obj({ effect: ID, chance: S.num({ min: 0, max: 1 }), duration: S.opt(S.num({ min: 0 })) }))),
    body: S.obj({ w: S.num({ min: 0.3, max: 12 }), h: S.num({ min: 0.3, max: 12 }), move: S.str({ enum: ['walk', 'hop', 'fly', 'swim'] }), shape: S.str(), color2: S.opt(COLOR) }),
    zone: S.arr(S.str({ enum: ['surface', 'underground', 'cavern', 'abyss', 'water', 'sky'] }), { minItems: 1 }),
    boss: S.opt(S.obj({ phases: S.int({ min: 1 }), title: S.text(true) })),
  }),
  sets: S.obj({ id: ID, name: S.text(), tiers: S.arr(S.obj({ pieces: S.int({ min: 1 }), modifiers: S.arr(modifier), armor: S.opt(damageMap) }), { minItems: 1 }) }),
  backgrounds: S.obj({ id: ID, name: S.text(), desc: S.text(true), attributes: S.rec(S.num()), items: S.arr(stack), wallet: S.num({ min: 0 }), skills: S.opt(S.arr(ID)) }),
  loot: S.obj({
    id: ID, rolls: S.arr(S.int({ min: 0 }), { minItems: 2, maxItems: 2 }),
    entries: S.arr(S.obj({ item: ID, count: S.arr(S.int({ min: 1 }), { minItems: 2, maxItems: 2 }), weight: S.num({ min: 0 }) })),
    guaranteed: S.opt(S.arr(stack)), coins: S.opt(S.arr(S.num({ min: 0 }), { minItems: 2, maxItems: 2 })),
  }),
  traits: S.obj({
    id: ID, name: S.text(), desc: S.text(true), work: S.opt(S.num({ min: 0.1, max: 5 })), mood: S.opt(S.num({ min: -50, max: 50 })),
    hunger: S.opt(S.num({ min: 0, max: 5 })), rest: S.opt(S.num({ min: 0, max: 5 })), social: S.opt(S.num({ min: 0, max: 5 })),
    mealMood: S.opt(S.num({ min: 0, max: 5 })), brave: S.bool(true), fear: S.opt(S.num({ min: 0, max: 5 })), health: S.opt(S.num({ min: 0.1, max: 5 })),
    skills: S.opt(S.rec(S.num({ min: -10, max: 10 }))), opposes: S.opt(S.arr(ID)),
    argue: S.opt(S.num({ min: 0, max: 10 })), charm: S.opt(S.num({ min: 0, max: 5 })),
  }),
  goals: S.obj({
    id: ID, name: S.text(), desc: S.text(true),
    measure: S.str({ enum: ['friends', 'meals', 'comfort', 'harvested', 'hauled', 'kills', 'festivals', 'skill', 'gifts'] }),
    target: S.num({ min: 1 }), skill: S.opt(S.str({ enum: ['farming', 'hauling', 'combat'] })), mood: S.num({ min: 0, max: 50 }),
    jobs: S.opt(S.arr(S.str({ enum: ['farmer', 'hauler', 'guard', 'idle'] }))), traits: S.opt(S.arr(ID)),
    reward: S.opt(S.obj({
      skills: S.opt(S.rec(S.num({ min: 0, max: 10 }))), opinion: S.opt(S.num({ min: 0, max: 100 })),
      gift: S.opt(ID), inspired: S.opt(S.num({ min: 0, max: 10 })),
    })),
  }),
  quests: S.obj({
    id: ID, name: S.text(), desc: S.text(),
    kind: S.str({ enum: ['deliver', 'hunt', 'visit'] }),
    items: S.opt(S.arr(ID, { minItems: 1 })), species: S.opt(S.arr(ID, { minItems: 1 })),
    place: S.opt(S.str({ enum: ['trader_camp', 'village'] })),
    count: S.opt(S.arr(S.int({ min: 1, max: 999 }), { minItems: 2, maxItems: 2 })),
    days: S.opt(S.num({ min: 0.1, max: 100 })), minDay: S.opt(S.int({ min: 0 })), minRep: S.opt(S.int({ min: 0 })),
    weight: S.opt(S.num({ min: 0 })),
    reward: S.obj({
      coin: S.num({ min: 0, max: 10000 }), perUnit: S.opt(S.num({ min: 0, max: 1000 })),
      item: S.opt(ID), itemCount: S.opt(S.int({ min: 1, max: 999 })), rep: S.opt(S.int({ min: 0, max: 20 })),
    }),
  }),
  cultures: S.obj({
    id: ID, name: S.text(),
    first: S.arr(S.obj({ ko: S.str(), en: S.str() }), { minItems: 1 }), second: S.arr(S.obj({ ko: S.str(), en: S.str() }), { minItems: 1 }),
    skins: S.arr(COLOR, { minItems: 1 }), hairs: S.arr(COLOR, { minItems: 1 }), outfits: S.arr(COLOR, { minItems: 1 }),
    trims: S.opt(S.arr(COLOR, { minItems: 1 })), hats: S.opt(S.arr(S.int({ min: 0, max: 4 }), { minItems: 1 })), beards: S.opt(S.num({ min: 0, max: 1 })),
    merchants: S.opt(S.arr(S.obj({
      id: ID, name: S.text(), desc: S.text(true),
      stock: S.arr(S.obj({ item: ID, target: S.int({ min: 1 }) }), { minItems: 1 }),
      after: S.opt(S.int({ min: 0 })), weight: S.opt(S.num({ min: 0 })),
      markup: S.opt(S.num({ min: 0.5, max: 2 })), others: S.opt(S.num({ min: 0, max: 1.5 })),
      wants: S.opt(S.arr(S.obj({ match: S.str(), mult: S.num({ min: 0.5, max: 2.5 }) }), { minItems: 1 })),
    }))),
  }),
  ores: S.obj({
    id: ID, tile: ID, minY: S.int({ min: 0, max: 1024 }), maxY: S.int({ min: 0, max: 1024 }),
    scale: S.num({ min: 0.5, max: 50 }), threshold: S.num({ min: 0, max: 1 }), planets: S.opt(S.arr(ID, { minItems: 1 })),
  }),
  planets: S.obj({
    id: ID, name: S.text(), desc: S.text(true), kind: S.str({ enum: ['planet', 'station'] }),
    params: S.opt(S.obj({
      seaLevel: S.opt(S.int({ min: 100, max: 600 })), baseTemp: S.opt(S.num({ min: -80, max: 120 })), tempAmp: S.opt(S.num({ min: 0, max: 60 })),
      ocean: S.opt(S.num({ min: -2, max: 2 })), mountains: S.opt(S.num({ min: 0, max: 3 })), roughness: S.opt(S.num({ min: 0, max: 3 })),
      gravity: S.opt(S.num({ min: 0, max: 3 })), atmosphere: S.opt(S.num({ min: 0, max: 1 })),
    })),
    width: S.opt(S.int({ min: 128, max: 16384 })), landing: S.opt(S.arr(ID, { minItems: 1 })),
    launchFuel: S.int({ min: 0, max: 200 }), requires: S.opt(S.arr(ID)),
    orbit: S.obj({ radius: S.num({ min: 0, max: 1 }), angle: S.num(), size: S.num({ min: 1, max: 40 }), color: COLOR }),
    home: S.bool(true),
  }),
};

export const MANIFEST_SCHEMA: Schema = S.obj({
  id: ID, name: S.str(), version: S.str({ pattern: /^\d+\.\d+\.\d+$/ }), gameVersion: S.str(),
  dependencies: S.opt(S.rec(S.str())), description: S.opt(S.str()), author: S.opt(S.str()),
});
