/**
 * Synthesized sound effects (WebAudio, no asset files): short noise bursts and tone sweeps for
 * digging, placing, hits, pickups, crafting, UI clicks and alerts. Silently disabled when audio
 * is unavailable; the context starts on the first user gesture as browsers require.
 */
export type Sfx = 'dig' | 'break' | 'place' | 'hit' | 'hurt' | 'pickup' | 'craft' | 'click' | 'jump' | 'death' | 'alert' | 'door' | 'splash';

export class Audio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private last = new Map<Sfx, number>();
  volume = 0.5;

  /** Call from a user gesture. */
  unlock(): void {
    if (this.ctx || typeof window === 'undefined') return;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 0.5;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch {
      this.ctx = null;
    }
  }

  private tone(freq: number, freq2: number, dur: number, type: OscillatorType, vol: number, delay = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, freq2), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private burst(dur: number, freq: number, q: number, vol: number): void {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq * (0.85 + Math.random() * 0.3);
    f.Q.value = q;
    const g = c.createGain();
    const t = c.currentTime;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random() * 0.3);
    src.stop(t + dur + 0.02);
  }

  play(s: Sfx, minGap = 0.05): void {
    if (!this.ctx || !this.master || this.volume <= 0) return;
    const now = this.ctx.currentTime;
    if (now - (this.last.get(s) ?? -1) < minGap) return;
    this.last.set(s, now);
    this.master.gain.value = this.volume * 0.6;
    switch (s) {
      case 'dig': this.burst(0.07, 900, 1.2, 0.35); break;
      case 'break': this.burst(0.16, 500, 0.8, 0.5); this.tone(180, 70, 0.12, 'triangle', 0.25); break;
      case 'place': this.tone(220, 110, 0.08, 'square', 0.12); this.burst(0.05, 300, 1, 0.3); break;
      case 'hit': this.burst(0.08, 1400, 2, 0.4); this.tone(300, 120, 0.08, 'sawtooth', 0.12); break;
      case 'hurt': this.tone(420, 160, 0.18, 'square', 0.18); break;
      case 'pickup': this.tone(660, 990, 0.07, 'square', 0.08); break;
      case 'craft': this.tone(520, 520, 0.08, 'triangle', 0.15); this.tone(780, 780, 0.12, 'triangle', 0.15, 0.08); break;
      case 'click': this.tone(880, 660, 0.04, 'square', 0.06); break;
      case 'jump': this.tone(260, 420, 0.08, 'triangle', 0.08); break;
      case 'death': this.tone(300, 60, 0.7, 'sawtooth', 0.2); break;
      case 'alert': this.tone(440, 440, 0.12, 'square', 0.12); this.tone(330, 330, 0.18, 'square', 0.12, 0.13); break;
      case 'door': this.burst(0.12, 250, 1.5, 0.4); break;
      case 'splash': this.burst(0.25, 1800, 0.6, 0.3); break;
    }
  }
}

export const audio = new Audio();
