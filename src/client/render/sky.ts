/**
 * Backdrop rendered by a separate unzoomed camera: a bright sky gradient driven by the sun's
 * elevation and cloud cover, a big pixel sun and a moon on their arcs, twinkling stars, puffy
 * drifting clouds, far snowy mountains, floating islands, three ranges of rolling hills with round
 * trees colored by the local biome, and a cave backdrop that fades in underground. The art comes
 * from art/skyart.ts; this file only places and tints it.
 */
import Phaser from 'phaser';
import { PixelBuf, hex, mix, tone, type RGBA } from '../art/pixel';
import { paintCave, paintCloud, paintHills, paintIslands, paintMoon, paintPeaks, paintStars, paintSun, SKY_LAYER_H, type HillOpts } from '../art/skyart';
import { bufToCanvas } from './art';
import { Rng } from '../../core/rng';
import { clamp, lerp } from '../../core/math';

/** Biome colors the backdrop is tinted with. */
export interface SkyBiome {
  far: RGBA;
  mid: RGBA;
  near: RGBA;
}

export interface SkyFrame {
  dt: number;
  /** Screen size in pixels. */
  w: number;
  h: number;
  /** Sun elevation -1..1 and day fraction (0.25 sunrise, 0.5 noon). */
  sunEl: number;
  dayFrac: number;
  /** Cloud cover 0..1. */
  cloud: number;
  /** Camera depth in tiles below the local surface (negative above). */
  depth: number;
  /** Camera scroll in screen pixels. */
  scrollX: number;
  scrollY: number;
  biome: SkyBiome;
  flash?: number;
  /** Thin air shows the biome's own sky colors; no air shows black space. */
  alien?: { air: number; sky?: RGBA; horizon?: RGBA };
  /** Orbit: no ground ranges at all. */
  space?: boolean;
}

interface RangeLayer {
  sprite: Phaser.GameObjects.TileSprite;
  /** Solid color under the painted strip, so a range never ends in mid-air. */
  fill: Phaser.GameObjects.Rectangle;
  /** Horizontal parallax factor, screen fraction of the crest, crest row in the art. */
  factor: number;
  at: number;
  crest: number;
  /** Grey level of the art's bottom row (the fill matches it). */
  foot: number;
  color: (b: SkyBiome) => RGBA;
}

const HILLS: Array<HillOpts & { factor: number; at: number; color: (b: SkyBiome) => RGBA }> = [
  { base: 70, amp: 34, trees: 34, bumps: 6, ledge: false, factor: 0.07, at: 0.44, color: (b) => tone(mix(b.far, b.mid, 0.5), 0.36, 0.6) },
  { base: 56, amp: 30, trees: 44, bumps: 7, ledge: true, factor: 0.13, at: 0.5, color: (b) => tone(b.mid, 0.46, 0.55) },
  { base: 44, amp: 24, trees: 30, bumps: 8, ledge: true, factor: 0.22, at: 0.57, color: (b) => tone(b.near, 0.52, 0.5) },
];

const toColor = (c: RGBA) => Phaser.Display.Color.GetColor(Math.round(c[0]), Math.round(c[1]), Math.round(c[2]));

export class SkyRenderer {
  private gradTex: Phaser.Textures.CanvasTexture;
  private grad: Phaser.GameObjects.Image;
  private stars: Phaser.GameObjects.TileSprite;
  private sun: Phaser.GameObjects.Image;
  private moon: Phaser.GameObjects.Image;
  private clouds: Phaser.GameObjects.Image[] = [];
  private ranges: RangeLayer[] = [];
  private islands: Phaser.GameObjects.TileSprite;
  private cave: Phaser.GameObjects.TileSprite;
  private lastGrad = '';
  private cloudRng = new Rng(77);
  private keys: string[] = [];
  private objs: Phaser.GameObjects.GameObject[] = [];
  /** Smoothed camera depth, so the ranges glide instead of jumping at cliffs. */
  private depthS = 0;
  private first = true;

  /** Register a canvas texture under a key unique to this renderer (removed again in destroy). */
  private tex(name: string, buf: PixelBuf): string {
    const key = `sky:${name}`;
    if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
    this.scene.textures.addCanvas(key, bufToCanvas(buf));
    this.keys.push(key);
    return key;
  }

  private range(name: string, buf: PixelBuf, factor: number, at: number, color: (b: SkyBiome) => RGBA): RangeLayer {
    // Crest = average top row of the painted range.
    let sum = 0;
    for (let x = 0; x < buf.w; x += 4) { let y = 0; while (y < buf.h - 1 && !buf.alpha(x, y)) y++; sum += y; }
    const crest = sum / Math.ceil(buf.w / 4);
    const foot = buf.get(0, buf.h - 1)[0];
    const fill = this.scene.add.rectangle(0, 0, 10, 10, 0xffffff).setOrigin(0, 0);
    const sprite = this.scene.add.tileSprite(0, 0, 10, SKY_LAYER_H, this.tex(name, buf)).setOrigin(0, 0);
    this.layer.add([fill, sprite]);
    const r: RangeLayer = { sprite, fill, factor, at, crest, foot, color };
    this.ranges.push(r);
    return r;
  }

  constructor(private readonly scene: Phaser.Scene, private readonly layer: Phaser.GameObjects.Layer, seed: number) {
    if (scene.textures.exists('sky:grad')) scene.textures.remove('sky:grad');
    this.gradTex = scene.textures.createCanvas('sky:grad', 1, 64)!;
    this.keys.push('sky:grad');
    this.gradTex.setFilter(Phaser.Textures.FilterMode.LINEAR);
    this.grad = scene.add.image(0, 0, 'sky:grad').setOrigin(0, 0);
    layer.add(this.grad);
    this.stars = scene.add.tileSprite(0, 0, 10, 10, this.tex('stars', paintStars(new Rng(seed ^ 0x5a5a)))).setOrigin(0, 0);
    this.sun = scene.add.image(0, 0, this.tex('sun', paintSun()));
    this.moon = scene.add.image(0, 0, this.tex('moon', paintMoon()));
    layer.add([this.stars, this.sun, this.moon]);
    const rng = new Rng(seed);
    // Far mountains (blue with snow caps), then the floating islands and clouds in front of them.
    this.range('peaks', paintPeaks(rng), 0.03, 0.34, (b) => tone(mix(b.far, hex('#7a9ee0'), 0.5), 0.5, 0.74));
    this.islands = scene.add.tileSprite(0, 0, 10, 150, this.tex('islands', paintIslands(rng))).setOrigin(0, 0);
    layer.add(this.islands);
    for (let i = 0; i < 4; i++) this.tex(`cloud${i}`, paintCloud(new Rng(seed + i * 31)));
    for (let i = 0; i < 10; i++) {
      const c = scene.add.image(this.cloudRng.range(0, 1600), 0, `sky:cloud${i % 4}`).setOrigin(0.5);
      c.setData('speed', this.cloudRng.range(3, 9));
      c.setData('depth', this.cloudRng.range(0.55, 1));
      c.setData('fy', this.cloudRng.range(0.05, 0.42));
      this.clouds.push(c);
      layer.add(c);
    }
    HILLS.forEach((d, i) => this.range(`hills${i}`, paintHills(rng, d), d.factor, d.at, d.color));
    this.cave = scene.add.tileSprite(0, 0, 10, 10, this.tex('cavebg', paintCave(new Rng(seed ^ 0xcafe)))).setOrigin(0, 0).setAlpha(0);
    layer.add(this.cave);
    this.objs = [this.grad, this.stars, this.sun, this.moon, this.islands, ...this.clouds, ...this.ranges.flatMap((r) => [r.fill, r.sprite]), this.cave];
  }

  destroy(): void {
    for (const o of this.objs) o.destroy();
    this.objs = [];
    for (const k of this.keys) if (this.scene.textures.exists(k)) this.scene.textures.remove(k);
    this.keys = [];
  }

  update(f: SkyFrame): void {
    const { dt, w, h, sunEl, dayFrac, scrollX, alien } = f;
    let cloud = f.cloud;
    // Sky gradient colors (another planet's thin air takes its biome's colors; vacuum is black).
    const day = clamp((sunEl + 0.15) / 0.45, 0, 1);
    const dusk = clamp(1 - Math.abs(sunEl) / 0.3, 0, 1);
    const vacuum = !!alien && alien.air < 0.05;
    const dayZen = vacuum ? hex('#04060c') : alien?.sky ?? hex('#2f7de6');
    const dayHor = vacuum ? hex('#0a0e1a') : alien?.horizon ?? hex('#b8e2ff');
    let zen = mix(hex('#0a1030'), dayZen, vacuum ? 0 : day);
    let hor = mix(hex('#1c2850'), dayHor, vacuum ? 0.3 : day);
    if (!vacuum) {
      hor = mix(hor, hex('#ffa86a'), dusk * 0.75);
      zen = mix(zen, hex('#4a4a9a'), dusk * 0.4);
    }
    if (vacuum) cloud = 0;
    const grey = mix(hex('#262a38'), hex('#9aa6b8'), day);
    zen = mix(zen, grey, cloud * 0.55);
    hor = mix(hor, grey, cloud * 0.5);
    const flash = f.flash ?? 0;
    if (flash > 0) { zen = mix(zen, hex('#ffffff'), flash); hor = mix(hor, hex('#ffffff'), flash); }
    const under = clamp((f.depth - 12) / 30, 0, 1);
    zen = mix(zen, hex('#000000'), under * 0.9);
    hor = mix(hor, hex('#000000'), under * 0.9);
    const key = `${zen.map(Math.round).join()}|${hor.map(Math.round).join()}`;
    if (key !== this.lastGrad) {
      this.lastGrad = key;
      const ctx = this.gradTex.context;
      const img = ctx.createImageData(1, 64);
      for (let y = 0; y < 64; y++) {
        const c = mix(zen, hor, Math.pow(y / 63, 1.25));
        img.data[y * 4] = c[0]; img.data[y * 4 + 1] = c[1]; img.data[y * 4 + 2] = c[2]; img.data[y * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      this.gradTex.refresh();
    }
    this.grad.setDisplaySize(w, h);
    // Stars fade in at night.
    this.stars.setSize(w, h).setAlpha((vacuum ? 1 : clamp(-sunEl * 3, 0, 1) * (1 - cloud)) * (1 - under));
    this.stars.tilePositionX = scrollX * 0.02;
    // Sun/moon arcs (dayFrac 0.25 = sunrise, 0.5 = noon).
    const arc = (fr: number) => {
      const a = (fr - 0.25) * Math.PI * 2; // 0 at sunrise
      return { x: w * (0.08 + 0.84 * ((fr - 0.25 + 1) % 1) * 2), y: h * 0.8 - Math.sin(a) * h * 0.66 };
    };
    const sp = arc(dayFrac), mp = arc((dayFrac + 0.5) % 1);
    const bodyScale = Math.max(2, Math.round(h / 250));
    this.sun.setPosition(sp.x, sp.y).setVisible(sunEl > -0.1 && under < 1).setScale(bodyScale).setAlpha(1 - cloud * 0.7);
    this.moon.setPosition(mp.x, mp.y).setVisible(sunEl < 0.1 && under < 1).setScale(bodyScale).setAlpha(1 - cloud * 0.6);
    // Daylight tint shared by the colored art (clouds, islands).
    const lightTint = mix(hex('#3a4470'), hex('#ffffff'), day);
    const dayColor = toColor(mix(lightTint, hex('#ffc8a0'), dusk * 0.35));
    // Ranges glide vertically with the camera's height over the ground (smoothed).
    this.depthS = this.first ? f.depth : this.depthS + (f.depth - this.depthS) * Math.min(1, dt * 2.5);
    this.first = false;
    const lift = clamp(-this.depthS, -40, 60);
    const pscale = Math.max(2, Math.round(h / 300));
    // Floating islands (home-like skies only).
    const isScale = pscale;
    this.islands.setScale(isScale);
    this.islands.width = Math.ceil(w / isScale) + 2;
    this.islands.tilePositionX = (scrollX * 0.045) / isScale;
    this.islands.setPosition(0, h * 0.06 + lift * 0.8);
    this.islands.setTint(dayColor).setAlpha(alien || f.space ? 0 : 1 - under);
    // Clouds drift.
    const cloudAlpha = clamp(0.55 + cloud, 0, 1) * (1 - under);
    const scale = Math.max(2, Math.round(h / 240));
    const cloudTint = toColor(mix(mix(lightTint, hex('#ffd8c0'), dusk * 0.4), hex('#c8ccd4'), cloud * 0.5));
    this.clouds.forEach((c, i) => {
      const depthF = c.getData('depth') as number;
      const bx = ((c.getData('bx') as number | undefined) ?? c.x) + (c.getData('speed') as number) * dt * scale * 0.5;
      c.setData('bx', bx % 1e6);
      const span = w + 400;
      const px = (((bx - scrollX * 0.05 * depthF) % span) + span) % span - 200;
      c.setPosition(px, h * (c.getData('fy') as number) + lift * 0.5);
      c.setScale(scale * depthF).setAlpha(vacuum ? 0 : cloudAlpha * (i < 4 + cloud * 6 ? 1 : 0)).setTint(cloudTint);
    });
    // Mountain and hill ranges, tinted by biome and daylight, with haze toward the horizon color.
    const night = hex('#0c1430');
    this.ranges.forEach((r, i) => {
      let c = r.color(f.biome);
      c = mix(c, hor, (this.ranges.length - 1 - i) * 0.03 + cloud * 0.2);
      c = mix(c, night, (1 - day) * 0.78);
      if (dusk > 0) c = mix(c, hex('#ff9a70'), dusk * 0.12 * day);
      const tint = toColor(c);
      r.sprite.setTint(tint).setScale(pscale);
      r.sprite.width = Math.ceil(w / pscale) + 2;
      r.sprite.tilePositionX = (scrollX * r.factor) / pscale;
      const y = lerp(h * r.at - r.crest * pscale + lift * (0.6 + i * 0.9), h + 400, under);
      r.sprite.setPosition(0, y);
      const footY = y + SKY_LAYER_H * pscale - 1;
      r.fill.setFillStyle(toColor([(c[0] * r.foot) / 255, (c[1] * r.foot) / 255, (c[2] * r.foot) / 255, 255]));
      r.fill.setPosition(0, footY).setSize(w, Math.max(0, h - footY + 2));
      const alpha = f.space ? 0 : 1 - under;
      r.sprite.setAlpha(alpha);
      r.fill.setAlpha(alpha);
    });
    // Cave backdrop.
    const cs = Math.max(2, Math.round(h / 240));
    this.cave.setScale(cs).setSize(Math.ceil(w / cs) + 2, Math.ceil(h / cs) + 2);
    this.cave.tilePositionX = (scrollX * 0.3) / cs;
    this.cave.tilePositionY = (f.scrollY * 0.3) / cs;
    this.cave.setAlpha(under);
  }
}
