/** Keyboard/mouse state with per-frame edge detection and pointer lock management. */
export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  private released = new Set<string>();
  private mouseDown = new Set<number>();
  private mousePressed = new Set<number>();
  private mouseReleased = new Set<number>();
  dx = 0;
  dy = 0;
  wheel = 0;
  /** When false (a UI panel is open) gameplay input is suppressed. */
  enabled = true;
  private handlers: Array<[EventTarget, string, EventListener]> = [];
  private lockedAt = 0;

  constructor(private canvas: HTMLElement) {
    const on = (t: EventTarget, ev: string, fn: (e: any) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(ev, fn as EventListener, opts);
      this.handlers.push([t, ev, fn as EventListener]);
    };
    on(window, 'keydown', (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      if (!this.down.has(e.code)) this.pressed.add(e.code);
      this.down.add(e.code);
      if (['Tab', 'Space', 'F3', 'F1'].includes(e.code) || (e.code.startsWith('Arrow') && this.locked)) e.preventDefault();
    });
    on(window, 'keyup', (e: KeyboardEvent) => {
      this.down.delete(e.code);
      this.released.add(e.code);
    });
    on(window, 'blur', () => { this.down.clear(); this.mouseDown.clear(); });
    on(canvas, 'mousedown', (e: MouseEvent) => {
      this.mouseDown.add(e.button);
      this.mousePressed.add(e.button);
    });
    on(window, 'mouseup', (e: MouseEvent) => {
      this.mouseDown.delete(e.button);
      this.mouseReleased.add(e.button);
    });
    on(document, 'pointerlockchange', () => { this.lockedAt = performance.now(); });
    on(window, 'mousemove', (e: MouseEvent) => {
      if (!this.locked) return;
      // Browsers can report one huge spurious delta when the lock engages (cursor warp).
      if (performance.now() - this.lockedAt < 150 || Math.abs(e.movementX) > 250 || Math.abs(e.movementY) > 250) return;
      this.dx += e.movementX;
      this.dy += e.movementY;
    });
    on(canvas, 'wheel', (e: WheelEvent) => { this.wheel += Math.sign(e.deltaY); e.preventDefault(); }, { passive: false });
    on(canvas, 'contextmenu', (e: Event) => e.preventDefault());
  }

  get locked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  lock(): void {
    if (!this.locked) {
      try {
        const r = (this.canvas as HTMLCanvasElement).requestPointerLock?.() as unknown;
        if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {});
      } catch { /* not allowed without user gesture */ }
    }
  }

  unlock(): void {
    if (this.locked) document.exitPointerLock();
  }

  key(code: string): boolean {
    return this.enabled && this.down.has(code);
  }
  /** Edge-triggered; works even when gameplay input is disabled (for panel hotkeys). */
  hit(code: string): boolean {
    return this.pressed.has(code);
  }
  keyReleased(code: string): boolean {
    return this.released.has(code);
  }
  mouse(button: number): boolean {
    return this.enabled && this.mouseDown.has(button);
  }
  click(button: number): boolean {
    return this.enabled && this.mousePressed.has(button);
  }
  mouseUp(button: number): boolean {
    return this.mouseReleased.has(button);
  }

  /** Call at the end of each frame. */
  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
    this.mousePressed.clear();
    this.mouseReleased.clear();
    this.dx = 0;
    this.dy = 0;
    this.wheel = 0;
  }

  dispose(): void {
    for (const [t, ev, fn] of this.handlers) t.removeEventListener(ev, fn);
    this.handlers = [];
  }
}

function isTyping(e: Event): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}
