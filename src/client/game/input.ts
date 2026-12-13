/**
 * Keyboard and mouse state. Keys are read from DOM events (so UI panels and the world share one
 * source); typing into text fields never moves the character. Mouse buttons over the game canvas
 * map to use (left) and interact (right).
 */
export type Action =
  | 'left' | 'right' | 'up' | 'down' | 'jump' | 'run'
  | 'inventory' | 'crafting' | 'character' | 'research' | 'map' | 'village' | 'factory' | 'quests' | 'plan' | 'pause' | 'drop' | 'quicksave' | 'zoomIn' | 'zoomOut' | 'debug' | 'respawn' | 'help' | 'chat'
  | 'hot0' | 'hot1' | 'hot2' | 'hot3' | 'hot4' | 'hot5' | 'hot6' | 'hot7' | 'hot8' | 'hot9';

const BINDINGS: Record<string, Action> = {
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
  Space: 'jump', ShiftLeft: 'run', ShiftRight: 'run',
  KeyE: 'inventory', KeyI: 'inventory', Tab: 'inventory', KeyC: 'crafting', KeyK: 'character', KeyT: 'research', KeyM: 'map', KeyN: 'village', KeyF: 'factory', KeyJ: 'quests', KeyB: 'plan', Escape: 'pause', KeyQ: 'drop',
  F5: 'quicksave', Equal: 'zoomIn', NumpadAdd: 'zoomIn', Minus: 'zoomOut', NumpadSubtract: 'zoomOut', F3: 'debug', KeyR: 'respawn', KeyH: 'help', F1: 'help', Enter: 'chat', NumpadEnter: 'chat',
  Digit1: 'hot0', Digit2: 'hot1', Digit3: 'hot2', Digit4: 'hot3', Digit5: 'hot4', Digit6: 'hot5', Digit7: 'hot6', Digit8: 'hot7', Digit9: 'hot8', Digit0: 'hot9',
};

const HELD: Action[] = ['left', 'right', 'up', 'down', 'jump', 'run'];

export class InputState {
  private held = new Set<Action>();
  private pressed: Action[] = [];
  mouseX = 0;
  mouseY = 0;
  mouseLeft = false;
  mouseRight = false;
  rightClicked = false;
  wheel = 0;
  overCanvas = false;
  /** When false (title screen, modal text entry), world inputs are ignored. */
  enabled = true;
  private onKeyDown = (e: KeyboardEvent) => {
    const tgt = e.target as HTMLElement | null;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'SELECT' || tgt.isContentEditable)) {
      if (e.code === 'Escape') this.pressed.push('pause');
      return;
    }
    const a = BINDINGS[e.code];
    if (!a) return;
    if (['Tab', 'F5', 'F3', 'F1', 'Space'].includes(e.code) || e.code.startsWith('Arrow')) e.preventDefault();
    if (!e.repeat) this.pressed.push(a);
    if (HELD.includes(a)) this.held.add(a);
  };
  private onKeyUp = (e: KeyboardEvent) => {
    const a = BINDINGS[e.code];
    if (a) this.held.delete(a);
  };
  private onBlur = () => {
    this.held.clear();
    this.mouseLeft = false;
    this.mouseRight = false;
  };

  attach(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  detach(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  isHeld(a: Action): boolean {
    return this.enabled && this.held.has(a);
  }

  /** Drain discrete key presses since the last call. */
  takePressed(): Action[] {
    const p = this.pressed;
    this.pressed = [];
    return p;
  }

  takeWheel(): number {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  releaseAll(): void {
    this.onBlur();
  }
}

export const input = new InputState();
