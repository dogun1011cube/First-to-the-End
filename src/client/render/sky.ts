/**
 * Backdrop rendered by a separate unzoomed camera: sky gradient driven by the sun's elevation and
 * cloud cover, sun and moon on their arcs, twinkling stars, drifting clouds, three procedurally
 * generated parallax mountain/hill layers colored by the local biome, and a cave backdrop that
 * fades in underground.
 */
import Phaser from 'phaser';
import { PixelBuf, hex, mix, shade, type RGBA } from '../art/pixel';
import { bufToCanvas } from './art';
import { Rng } from '../../core/rng';
import { clamp, lerp } from '../../core/math';

const LAYER_W = 640;

function ridge(rng: Rng, w: number, h: number, base: number, amp: number, rough: number): number[] {
  const pts: number[] = [];
  const oct = [rng.range(0, 6.28), rng.range(0, 6.28), rng.range(0, 6.28)];
  for (let x = 0; x < w; x++) {
    const t = (x / w) * Math.PI * 2;
    const v = Math.sin(t * 2 + oct[0]!) * 0.5 + Math.sin(t * 5 + oct[1]!) * 0.3 * rough + Math.sin(t * 11 + oct[2]!) * 0.2 * rough;
    pts.push(Math.round(h - base - amp * (v * 0.5 + 0.5)));
  }
  return pts;
}

function paintLayer(rng: Rng, w: number, h: number, base: number, amp: number, rough: number, c: RGBA, snow = false, trees = false): PixelBuf {
  const b = new PixelBuf(w, h);
  const r = ridge(rng, w, h, base, amp, rough);
  for (let x = 0; x < w; x++) {
    const top = r[x]!;
    for (let y = top; y < h; y++) b.set(x, y, y === top ? mix(c, hex('#ffffff'), 0.12) : c);
    if (snow && top < h - base - amp * 0.7) for (let y = top; y < top + 3; y++) b.set(x, y, mix(c, hex('#ffffff'), 0.7));
    if (trees && rng.chance(0.18)) {
      const th = rng.int(4, 9);
      for (let y = 0; y < th; y++) { const hw = Math.floor((th - y) / 3); for (let dx = -hw; dx <= hw; dx++) b.set(x + dx, top - y, shade(c, 0.9)); }
    }
  }
  return b;
}

export class SkyRenderer {
  private gradTex: Phaser.Textures.CanvasTexture;
  private grad: Phaser.GameObjects.Image;
  private stars: Phaser.GameObjects.TileSprite;
  private sun: Phaser.GameObjects.Image;
  private moon: Phaser.GameObjects.Image;
  private clouds: Phaser.GameObjects.Image[] = [];
  private layers: Phaser.GameObjects.TileSprite[] = [];
  private cave: Phaser.GameObjects.TileSprite;
  private lastGrad = '';
  private cloudRng = new Rng(77);
  private keys: string[] = [];
  private objs: Phaser.GameObjects.GameObject[] = [];

  /** Register a canvas texture under a key unique to this renderer (removed again in destroy). */
  private tex(name: string, canvas: HTMLCanvasElement): string {
    const key = `sky:${name}`;
    if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
    this.scene.textures.addCanvas(key, canvas);
    this.keys.push(key);
    return key;
  }

  constructor(private readonly scene: Phaser.Scene, private readonly layer: Phaser.GameObjects.Layer, seed: number) {
    if (scene.textures.exists('sky:grad')) scene.textures.remove('sky:grad');
    this.gradTex = scene.textures.createCanvas('sky:grad', 1, 64)!;
    this.keys.push('sky:grad');
    this.gradTex.setFilter(Phaser.Textures.FilterMode.LINEAR);
    this.grad = scene.add.image(0, 0, 'sky:grad').setOrigin(0, 0);
    layer.add(this.grad);
    // Stars.
    const sb = new PixelBuf(256, 256);
    const sr = new Rng(seed ^ 0x5a5a);
    for (let i = 0; i < 140; i++) { const c = sr.chance(0.15) ? hex('#ffe8c0') : sr.chance(0.2) ? hex('#c0d8ff') : hex('#ffffff'); sb.set(sr.int(0, 255), sr.int(0, 255), c); }
    for (let i = 0; i < 8; i++) { const x = sr.int(2, 253), y = sr.int(2, 253); sb.set(x, y, hex('#ffffff')); sb.set(x - 1, y, hex('#8090b0')); sb.set(x + 1, y, hex('#8090b0')); sb.set(x, y - 1, hex('#8090b0')); sb.set(x, y + 1, hex('#8090b0')); }
    this.stars = scene.add.tileSprite(0, 0, 10, 10, this.tex('stars', bufToCanvas(sb))).setOrigin(0, 0);
    layer.add(this.stars);
    // Sun & moon.
    const sun = new PixelBuf(24, 24);
    sun.disc(12, 12, 11, hex('#fff2b0', 70)); sun.disc(12, 12, 8, hex('#fff6c8')); sun.disc(12, 12, 6, hex('#ffffff'));
    const sunKey = this.tex('sun', bufToCanvas(sun));
    const moon = new PixelBuf(18, 18);
    moon.disc(9, 9, 8, hex('#e8ecf4')); moon.disc(6, 7, 2, hex('#c8ccd8')); moon.disc(11, 12, 1.6, hex('#c8ccd8')); moon.disc(12, 6, 1.2, hex('#d0d4e0'));
    const moonKey = this.tex('moon', bufToCanvas(moon));
    this.sun = scene.add.image(0, 0, sunKey);
    this.moon = scene.add.image(0, 0, moonKey);
    layer.add([this.sun, this.moon]);
    // Clouds.
    for (let i = 0; i < 3; i++) {
      const cb = new PixelBuf(64, 20);
      const cr = new Rng(seed + i * 31);
      for (let j = 0; j < 7; j++) cb.ellipse(cr.range(12, 52), cr.range(9, 13), cr.range(6, 12), cr.range(4, 7), hex('#ffffff'));
      for (let x = 0; x < 64; x++) for (let y = 13; y < 20; y++) if (cb.alpha(x, y)) cb.set(x, y, hex('#d8e0ec'));
      this.tex(`cloud${i}`, bufToCanvas(cb));
    }
    for (let i = 0; i < 9; i++) {
      const c = scene.add.image(this.cloudRng.range(0, 1600), this.cloudRng.range(20, 220), `sky:cloud${i % 3}`).setOrigin(0.5);
      c.setData('speed', this.cloudRng.range(3, 9));
      c.setData('depth', this.cloudRng.range(0.5, 1));
      this.clouds.push(c);
      layer.add(c);
    }
    // Parallax ranges.
    const rng = new Rng(seed);
    const defs = [
      { base: 30, amp: 70, rough: 1, color: '#d4d4d4', snow: true, trees: false },
      { base: 20, amp: 40, rough: 0.8, color: '#d0d0d0', snow: false, trees: true },
      { base: 10, amp: 26, rough: 0.6, color: '#cccccc', snow: false, trees: true },
    ];
    defs.forEach((d, i) => {
      const key = this.tex(`parallax${i}`, bufToCanvas(paintLayer(rng, LAYER_W, 180, d.base, d.amp, d.rough, hex(d.color), d.snow, d.trees)));
      const ts = scene.add.tileSprite(0, 0, 10, 180, key).setOrigin(0, 1);
      this.layers.push(ts);
      layer.add(ts);
    });
    // Cave backdrop.
    const cb = new PixelBuf(128, 128);
    const cr = new Rng(seed ^ 0xcafe);
    cb.rect(0, 0, 128, 128, hex('#16131a'));
    for (let i = 0; i < 70; i++) cb.ellipse(cr.range(0, 128), cr.range(0, 128), cr.range(3, 12), cr.range(2, 8), cr.chance(0.5) ? hex('#1d1922') : hex('#110e14'));
    for (let i = 0; i < 40; i++) cb.set(cr.int(0, 127), cr.int(0, 127), hex('#262230'));
    this.cave = scene.add.tileSprite(0, 0, 10, 10, this.tex('cavebg', bufToCanvas(cb))).setOrigin(0, 0).setAlpha(0);
    layer.add(this.cave);
    this.objs = [this.grad, this.stars, this.sun, this.moon, ...this.clouds, ...this.layers, this.cave];
  }

  destroy(): void {
    for (const o of this.objs) o.destroy();
    this.objs = [];
    for (const k of this.keys) if (this.scene.textures.exists(k)) this.scene.textures.remove(k);
    this.keys = [];
  }

  /**
   * @param sunEl sun elevation -1..1, @param cloud 0..1, @param depth tiles below local surface
   * (negative above), @param scrollX/scrollY world camera scroll in pixels, @param tint biome tint
   */
  update(dt: number, w: number, h: number, sunEl: number, dayFrac: number, cloud: number, depth: number, scrollX: number, scrollY: number, biomeTint: RGBA, flash = 0, alien?: { air: number; sky?: RGBA; horizon?: RGBA }, space = false): void {
    // Sky gradient colors (another planet's thin air takes its biome's colours; vacuum is black).
    const day = clamp((sunEl + 0.15) / 0.45, 0, 1);
    const dusk = clamp(1 - Math.abs(sunEl) / 0.3, 0, 1);
    const vacuum = !!alien && alien.air < 0.05;
    const dayZen = vacuum ? hex('#04060c') : alien?.sky ?? hex('#3d7fd0');
    const dayHor = vacuum ? hex('#0a0e1a') : alien?.horizon ?? hex('#a8d4f2');
    let zen = mix(hex('#060a1c'), dayZen, vacuum ? 0 : day);
    let hor = mix(hex('#141c3a'), dayHor, vacuum ? 0.3 : day);
    if (!vacuum) {
      hor = mix(hor, hex('#f09a5a'), dusk * 0.75);
      zen = mix(zen, hex('#3a3a7a'), dusk * 0.4);
    }
    if (vacuum) cloud = 0;
    const grey = mix(hex('#20242c'), hex('#8a929c'), day);
    zen = mix(zen, grey, cloud * 0.6);
    hor = mix(hor, grey, cloud * 0.55);
    if (flash > 0) { zen = mix(zen, hex('#ffffff'), flash); hor = mix(hor, hex('#ffffff'), flash); }
    const under = clamp((depth - 12) / 30, 0, 1);
    zen = mix(zen, hex('#000000'), under * 0.9);
    hor = mix(hor, hex('#000000'), under * 0.9);
    const key = `${zen.map(Math.round).join()}|${hor.map(Math.round).join()}`;
    if (key !== this.lastGrad) {
      this.lastGrad = key;
      const ctx = this.gradTex.context;
      const img = ctx.createImageData(1, 64);
      for (let y = 0; y < 64; y++) {
        const c = mix(zen, hor, Math.pow(y / 63, 1.4));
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
    const arc = (f: number) => {
      const a = (f - 0.25) * Math.PI * 2; // 0 at sunrise
      return { x: w * (0.08 + 0.84 * ((f - 0.25 + 1) % 1) * 2), y: h * 0.82 - Math.sin(a) * h * 0.66 };
    };
    const sp = arc(dayFrac), mp = arc((dayFrac + 0.5) % 1);
    this.sun.setPosition(sp.x, sp.y).setVisible(sunEl > -0.1 && under < 1).setScale(Math.max(2, Math.round(h / 300))).setAlpha(1 - cloud * 0.7);
    this.moon.setPosition(mp.x, mp.y).setVisible(sunEl < 0.1 && under < 1).setScale(Math.max(2, Math.round(h / 300))).setAlpha(1 - cloud * 0.6);
    // Clouds drift.
    const cloudAlpha = clamp(0.25 + cloud, 0, 1) * (1 - under);
    const lightTint = mix(hex('#3a4060'), hex('#ffffff'), day);
    const tintCloud = Phaser.Display.Color.GetColor(lightTint[0], lightTint[1], lightTint[2]);
    const scale = Math.max(2, Math.round(h / 260));
    this.clouds.forEach((c, i) => {
      const depthF = c.getData('depth') as number;
      const bx = ((c.getData('bx') as number | undefined) ?? c.x) + (c.getData('speed') as number) * dt * scale * 0.5;
      c.setData('bx', bx % 1e6);
      const span = w + 400;
      const px = (((bx - scrollX * 0.05 * depthF) % span) + span) % span - 200;
      c.setPosition(px, (c.getData('by') as number | undefined) ?? c.y);
      if (c.getData('by') === undefined) c.setData('by', c.y);
      c.setScale(scale * depthF).setAlpha(vacuum ? 0 : cloudAlpha * (i < 3 + cloud * 6 ? 1 : 0)).setTint(tintCloud);
    });
    // Parallax ranges, tinted by daylight and biome.
    const pscale = Math.max(2, Math.round(h / 300));
    const factors = [0.04, 0.1, 0.2];
    this.layers.forEach((ts, i) => {
      const base = i === 0 ? hex('#6a7c9a') : mix(hex('#4e6a5a'), biomeTint, 0.45 + i * 0.15);
      let c = mix(base, hex('#0a0e1a'), (1 - day) * 0.75);
      c = mix(c, mix(hex('#a8b4c8'), hex('#202430'), 1 - day), (2 - i) * 0.12 + cloud * 0.15); // atmospheric perspective
      ts.setTint(Phaser.Display.Color.GetColor(c[0], c[1], c[2]));
      ts.setScale(pscale);
      ts.width = Math.ceil(w / pscale) + 2;
      ts.tilePositionX = (scrollX * factors[i]!) / pscale;
      const horizon = h * (0.62 + i * 0.08) - (scrollY * factors[i]! * 0.25) % h;
      ts.setPosition(0, lerp(horizon, h + 400, under));
      ts.setAlpha(space ? 0 : 1 - under);
    });
    // Cave backdrop.
    const cs = Math.max(2, Math.round(h / 240));
    this.cave.setScale(cs).setSize(Math.ceil(w / cs) + 2, Math.ceil(h / cs) + 2);
    this.cave.tilePositionX = (scrollX * 0.3) / cs;
    this.cave.tilePositionY = (scrollY * 0.3) / cs;
    this.cave.setAlpha(under);
  }
}
