/**
 * Visual effects: pooled particles (tile debris in the tile's colors, hit sparks, smoke, splashes,
 * campfire embers), floating combat/pickup text, screen-space precipitation (rain streaks, snow,
 * sand, hidden in front of solid ground), world-space fog under the light map, the lightning
 * flash and camera shake requests.
 */
import Phaser from 'phaser';
import type { RGBA } from '../art/pixel';
import { TS } from '../art/tileart';

interface Particle {
  img: Phaser.GameObjects.Image;
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  life: number;
  max: number;
  fade: boolean;
  alive: boolean;
}

const color = (c: RGBA) => Phaser.Display.Color.GetColor(Math.round(c[0]), Math.round(c[1]), Math.round(c[2]));

export class Effects {
  private parts: Particle[] = [];
  private free: Particle[] = [];
  private texts: Array<{ t: Phaser.GameObjects.Text; vy: number; life: number }> = [];
  private weather: Phaser.GameObjects.Image[] = [];
  private weatherKind: 'rain' | 'snow' | 'sand' | null = null;
  private fog: Phaser.GameObjects.Rectangle;
  flash = 0;
  shake = 0;
  enabled = true;
  weatherEnabled = true;

  constructor(private readonly scene: Phaser.Scene, private readonly worldLayer: Phaser.GameObjects.Layer, private readonly screenLayer: Phaser.GameObjects.Layer) {
    // Fog lives in world space under the light overlay, so caves and night stay dark behind it.
    this.fog = scene.add.rectangle(0, 0, 10, 10, 0xb8c0c8, 0).setOrigin(0, 0);
    worldLayer.add(this.fog);
  }

  private spawn(x: number, y: number, vx: number, vy: number, c: number, life: number, size = 1, g = 40, fade = true, add = false): void {
    if (!this.enabled) return;
    let p = this.free.pop();
    if (!p) {
      const img = this.scene.add.image(0, 0, 'px').setOrigin(0.5);
      this.worldLayer.add(img);
      p = { img, x: 0, y: 0, vx: 0, vy: 0, g: 0, life: 0, max: 0, fade: true, alive: false };
      this.parts.push(p);
    }
    Object.assign(p, { x, y, vx, vy, g, life, max: life, fade, alive: true });
    p.img.setVisible(true).setTint(c).setScale(size / 2).setAlpha(1).setBlendMode(add ? Phaser.BlendModes.ADD : Phaser.BlendModes.NORMAL);
  }

  /** Debris burst when a tile breaks (x,y in tiles). */
  debris(x: number, y: number, c: RGBA, n = 7): void {
    for (let i = 0; i < n; i++) this.spawn((x + Math.random()) * TS, (y + Math.random()) * TS, (Math.random() - 0.5) * 50, -Math.random() * 50 - 10, color(c), 0.5 + Math.random() * 0.4, 1 + (Math.random() < 0.4 ? 1 : 0), 160);
  }

  /** Small chips while mining. */
  chips(x: number, y: number, c: RGBA): void {
    if (Math.random() < 0.5) this.spawn((x + Math.random()) * TS, (y + Math.random()) * TS, (Math.random() - 0.5) * 30, -Math.random() * 30, color(c), 0.3, 1, 140);
  }

  sparks(x: number, y: number, c = 0xffe0a0, n = 6): void {
    for (let i = 0; i < n; i++) this.spawn(x * TS, y * TS, (Math.random() - 0.5) * 90, (Math.random() - 0.7) * 80, c, 0.25 + Math.random() * 0.2, 1, 120, true, true);
  }

  blood(x: number, y: number, c = 0xb02020): void {
    for (let i = 0; i < 6; i++) this.spawn(x * TS, y * TS, (Math.random() - 0.5) * 60, -Math.random() * 60, c, 0.5, 1, 200);
  }

  splash(x: number, y: number, lava = false): void {
    for (let i = 0; i < 8; i++) this.spawn(x * TS, y * TS, (Math.random() - 0.5) * 60, -Math.random() * 70 - 20, lava ? 0xffa030 : 0x9cc8ff, 0.5, 1, 200, true, lava);
  }

  smoke(x: number, y: number, n = 1): void {
    for (let i = 0; i < n; i++) this.spawn(x * TS + (Math.random() - 0.5) * 4, y * TS, (Math.random() - 0.5) * 6, -12 - Math.random() * 8, 0x8a8a90, 1.4, 2, -2);
  }

  ember(x: number, y: number): void {
    this.spawn(x * TS + (Math.random() - 0.5) * 6, y * TS, (Math.random() - 0.5) * 10, -25 - Math.random() * 20, 0xffa040, 0.8, 1, -8, true, true);
  }

  poof(x: number, y: number): void {
    for (let i = 0; i < 10; i++) this.spawn(x * TS, y * TS, (Math.random() - 0.5) * 40, (Math.random() - 0.5) * 40, 0xd8d8e0, 0.6, 2, 0);
  }

  text(x: number, y: number, s: string, c = '#ffffff', big = false): void {
    const t = this.scene.add.text(x * TS, y * TS, s, { fontFamily: 'system-ui, sans-serif', fontSize: big ? '10px' : '7px', fontStyle: 'bold', color: c, stroke: '#000000', strokeThickness: 2 }).setOrigin(0.5, 1).setResolution(4);
    this.worldLayer.add(t);
    this.texts.push({ t, vy: -14, life: 1.1 });
  }

  /**
   * `view` is the world camera's visible rectangle in world pixels (the fog covers it);
   * `daylight` (0..1) shades the fog from night blue-grey to day grey. `visibleAt` (screen px →
   * 0..1) hides precipitation in front of solid ground and dims it in the dark.
   */
  update(dt: number, screenW: number, screenH: number, precip: 'rain' | 'snow' | 'sand' | null, intensity: number, fog: number, wind: number, view?: { x: number; y: number; width: number; height: number }, daylight = 1, visibleAt?: (sx: number, sy: number) => number): void {
    for (const p of this.parts) {
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; p.img.setVisible(false); this.free.push(p); continue; }
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.img.setPosition(p.x, p.y);
      if (p.fade) p.img.setAlpha(Math.min(1, p.life / (p.max * 0.5)));
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const f = this.texts[i]!;
      f.life -= dt;
      f.t.y += f.vy * dt;
      f.vy *= 0.96;
      f.t.setAlpha(Math.min(1, f.life * 2));
      if (f.life <= 0) { f.t.destroy(); this.texts.splice(i, 1); }
    }
    this.flash = Math.max(0, this.flash - dt * 2.5);
    this.shake = Math.max(0, this.shake - dt * 4);
    // Weather (screen space).
    const kind = this.weatherEnabled ? precip : null;
    const want = kind ? Math.round((kind === 'rain' ? 140 : kind === 'snow' ? 110 : 90) * intensity * (screenW * screenH) / (1280 * 720)) : 0;
    if (kind !== this.weatherKind) {
      this.weatherKind = kind;
      for (const w of this.weather) w.setVisible(false);
    }
    while (this.weather.length < want) {
      const img = this.scene.add.image(Math.random() * screenW, Math.random() * screenH, 'px').setOrigin(0.5);
      img.setData('s', 0.6 + Math.random() * 0.8);
      this.screenLayer.add(img);
      this.weather.push(img);
    }
    for (let i = 0; i < this.weather.length; i++) {
      const w = this.weather[i]!;
      if (i >= want || !kind) { w.setVisible(false); continue; }
      const s = w.getData('s') as number;
      w.setVisible(true);
      if (kind === 'rain') {
        w.setTint(0x9ab8e8).setAlpha(0.55).setScale(0.5, 5 * s).setRotation(-wind * 0.04);
        w.x += wind * 18 * dt * s;
        w.y += 620 * dt * s;
      } else if (kind === 'snow') {
        w.setTint(0xffffff).setAlpha(0.85).setScale(1.1 * s).setRotation(0);
        w.x += (wind * 10 + Math.sin(w.y * 0.02 + i) * 14) * dt;
        w.y += 50 * dt * s;
      } else {
        w.setTint(0xd8b070).setAlpha(0.6).setScale(1.2 * s, 0.6).setRotation(0);
        w.x += (120 + wind * 30) * dt * s;
        w.y += Math.sin(w.x * 0.03 + i) * 20 * dt;
      }
      if (w.y > screenH + 10) { w.y = -10; w.x = Math.random() * screenW; }
      if (w.x > screenW + 10) w.x = -10;
      if (w.x < -10) w.x = screenW + 10;
      if (visibleAt) {
        const v = visibleAt(w.x, w.y);
        if (v <= 0.02) w.setVisible(false);
        else w.setAlpha(w.alpha * v);
      }
    }
    if (view) this.fog.setPosition(view.x - 16, view.y - 16).setSize(view.width + 32, view.height + 32);
    const day = Math.max(0, Math.min(1, daylight));
    const base = kind === 'sand' ? [0xc8, 0xa0, 0x60] : [0xb8, 0xc0, 0xc8];
    const night = [0x1c, 0x22, 0x2c];
    const col = (base[0]! * day + night[0]! * (1 - day)) << 16 | (base[1]! * day + night[1]! * (1 - day)) << 8 | (base[2]! * day + night[2]! * (1 - day));
    this.fog.setFillStyle(col, Math.min(0.45, fog));
  }

  destroy(): void {
    for (const p of this.parts) p.img.destroy();
    for (const f of this.texts) f.t.destroy();
    for (const w of this.weather) w.destroy();
    this.fog.destroy();
    this.parts = [];
    this.free = [];
    this.texts = [];
    this.weather = [];
  }
}
