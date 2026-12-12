/**
 * Art library: turns the procedural pixel buffers into Phaser textures (objects, player sheets,
 * creatures, item icons), keeps the tile/wall atlases as raw 32-bit pixel arrays for the CPU chunk
 * rasterizer, and serves item icons to the DOM UI as cached data URLs.
 */
import Phaser from 'phaser';
import type { ContentDB } from '../../sim/content/loader';
import type { TileRegistry } from '../../sim/content/tiles';
import { buildTileAtlas, buildWallAtlas, tileColor } from '../art/tileart';
import { paintCaravan, paintObject, paintPlayer, paintCreature, PLAYER_FW, PLAYER_FH, PF, type Appearance, type SpriteFrames } from '../art/sprites';
import { paintIcon, ICON } from '../art/icons';
import { PixelBuf, type RGBA } from '../art/pixel';

export interface RawAtlas {
  w: number;
  h: number;
  px: Uint32Array;
}

export function bufToCanvas(b: PixelBuf): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = b.w;
  c.height = b.h;
  const ctx = c.getContext('2d')!;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(b.data), b.w, b.h), 0, 0);
  return c;
}

function rawFrom(b: PixelBuf, tint = 1): RawAtlas {
  const copy = b.clone();
  if (tint !== 1) copy.tint(tint);
  return { w: b.w, h: b.h, px: new Uint32Array(copy.data.buffer) };
}

export class ArtLibrary {
  readonly tiles: RawAtlas;
  readonly walls: RawAtlas;
  readonly tileRGB: RGBA[];
  readonly wallRGB: RGBA[];
  private objects = new Map<string, SpriteFrames>();
  private iconUrls = new Map<string, string>();
  private iconBufs = new Map<string, PixelBuf>();
  private iconPads = new Map<string, number>();

  constructor(private readonly scene: Phaser.Scene, private readonly content: ContentDB, readonly reg: TileRegistry) {
    this.tiles = rawFrom(buildTileAtlas(reg.tiles, (i) => reg.kind[i]!).buf);
    this.walls = rawFrom(buildWallAtlas(reg.walls).buf, 0.78);
    this.tileRGB = reg.tiles.map((t) => (t ? tileColor(t) : [0, 0, 0, 0]));
    this.wallRGB = reg.walls.map((w) => (w ? tileColor(w) : [0, 0, 0, 0]));
    this.makeBasics();
  }

  private addFrames(key: string, frames: PixelBuf[], fw: number, fh: number): void {
    if (this.scene.textures.exists(key)) return;
    const sheet = new PixelBuf(fw * frames.length, fh);
    frames.forEach((f, i) => sheet.blit(f, i * fw, 0));
    const tex = this.scene.textures.addCanvas(key, bufToCanvas(sheet))!;
    frames.forEach((_, i) => tex.add(i, 0, i * fw, 0, fw, fh));
  }

  private makeBasics(): void {
    // 1×1 white pixel for particles and rectangles.
    if (!this.scene.textures.exists('px')) {
      const b = new PixelBuf(2, 2);
      b.rect(0, 0, 2, 2, [255, 255, 255, 255]);
      this.scene.textures.addCanvas('px', bufToCanvas(b));
    }
    // Arrow projectile.
    if (!this.scene.textures.exists('arrow')) {
      const b = new PixelBuf(8, 3);
      b.hline(0, 5, 1, [138, 90, 50, 255]);
      b.set(6, 1, [200, 200, 210, 255]); b.set(7, 1, [230, 230, 240, 255]); b.set(5, 0, [200, 200, 210, 255]); b.set(5, 2, [200, 200, 210, 255]);
      b.set(0, 0, [240, 240, 240, 255]); b.set(0, 2, [240, 240, 240, 255]);
      this.scene.textures.addCanvas('arrow', bufToCanvas(b));
    }
    // Soft glow disc for light flares.
    if (!this.scene.textures.exists('glow')) {
      const b = new PixelBuf(32, 32);
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
        const d = Math.hypot(x - 15.5, y - 15.5) / 16;
        if (d < 1) b.set(x, y, [255, 255, 255, Math.round(255 * (1 - d) ** 2)]);
      }
      const tex = this.scene.textures.addCanvas('glow', bufToCanvas(b))!;
      tex.setFilter(Phaser.Textures.FilterMode.LINEAR);
    }
  }

  objectSprite(defId: string): SpriteFrames | null {
    let s = this.objects.get(defId);
    if (!s) {
      const def = this.content.maps.objects.get(defId);
      if (!def) return null;
      s = paintObject(def);
      this.objects.set(defId, s);
      this.addFrames(`obj:${defId}`, s.frames, s.w, s.h);
    }
    return s;
  }

  playerTexture(a: Appearance, opts: { elder?: boolean } = {}): string {
    const key = `player:${a.body}:${a.skin}:${a.hair}:${a.outfit}:${a.hairStyle ?? 0}:${a.beard ?? 0}:${a.hat ?? 0}:${a.hatColor ?? ''}:${a.trim ?? ''}:${a.grey ?? 0}:${a.height ?? 0}:${opts.elder ? 1 : 0}`;
    if (!this.scene.textures.exists(key)) {
      const sheet = paintPlayer(a, opts);
      const tex = this.scene.textures.addCanvas(key, bufToCanvas(sheet))!;
      for (let i = 0; i < PF.total; i++) tex.add(i, 0, i * PLAYER_FW, 0, PLAYER_FW, PLAYER_FH);
    }
    return key;
  }

  /** The walking trade caravan (four frames). */
  caravanTexture(): { key: string; w: number; h: number; fps: number } {
    const key = 'caravan';
    if (!this.scene.textures.exists(key)) {
      const s = paintCaravan();
      this.addFrames(key, s.frames, s.w, s.h);
      this.caravanFps = s.fps;
    }
    const f = this.scene.textures.getFrame(key, 0);
    return { key, w: f.width, h: f.height, fps: this.caravanFps };
  }
  private caravanFps = 0.16;

  creatureTexture(species: string): { key: string; w: number; h: number } | null {
    const key = `cr:${species}`;
    const sp = this.content.maps.species.get(species);
    if (!sp) return null;
    if (!this.scene.textures.exists(key)) {
      const s = paintCreature(sp);
      this.addFrames(key, s.frames, s.w, s.h);
      return { key, w: s.w, h: s.h };
    }
    const f = this.scene.textures.getFrame(key, 0);
    return { key, w: f.width, h: f.height };
  }

  private iconBuf(itemId: string): PixelBuf | null {
    let b = this.iconBufs.get(itemId);
    if (!b) {
      const def = this.content.maps.items.get(itemId);
      if (!def) return null;
      b = paintIcon(def, {
        tile: (id) => this.content.maps.tiles.get(id),
        wall: (id) => this.content.maps.walls.get(id),
        object: (id) => this.content.maps.objects.get(id),
      });
      this.iconBufs.set(itemId, b);
    }
    return b;
  }

  /** Transparent rows under an item icon's art (so drops can sit on surfaces). */
  iconPad(itemId: string): number {
    let pad = this.iconPads.get(itemId);
    if (pad === undefined) {
      const b = this.iconBuf(itemId);
      pad = 0;
      if (b) {
        outer: for (let y = b.h - 1; y >= 0; y--) {
          for (let x = 0; x < b.w; x++) if (b.alpha(x, y) > 0) break outer;
          pad++;
        }
        if (pad >= b.h) pad = 0;
      }
      this.iconPads.set(itemId, pad);
    }
    return pad;
  }

  /** Phaser texture key of an item icon (drops, held items). */
  iconTexture(itemId: string): string {
    const key = `icon:${itemId}`;
    if (!this.scene.textures.exists(key)) {
      const b = this.iconBuf(itemId) ?? new PixelBuf(ICON, ICON);
      this.scene.textures.addCanvas(key, bufToCanvas(b));
    }
    return key;
  }

  /** Data URL for DOM icons. */
  iconUrl(itemId: string): string {
    let u = this.iconUrls.get(itemId);
    if (!u) {
      const b = this.iconBuf(itemId);
      u = b ? bufToCanvas(b).toDataURL() : '';
      this.iconUrls.set(itemId, u);
    }
    return u;
  }
}

/** Shared icon URL provider for UI code that may run before the scene exists. */
let iconProvider: ((id: string) => string) | null = null;
export function setIconProvider(fn: (id: string) => string): void {
  iconProvider = fn;
}
export function iconUrl(id: string): string {
  return iconProvider ? iconProvider(id) : '';
}
