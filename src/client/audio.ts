/**
 * Procedural WebAudio: short synthesized effects and a weather-driven ambient bed (wind, rain).
 * No external assets; volume follows settings.
 */
export type Sfx = 'wood' | 'stone' | 'plant' | 'craft' | 'build' | 'ui' | 'error' | 'levelup' | 'eat' | 'coin' | 'collapse' | 'hurt' | 'step'
  | 'swing' | 'shoot' | 'hit' | 'crit' | 'block' | 'kill' | 'growl';

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private windGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  volume = 0.6;

  /** Must be called from a user gesture (browser autoplay policy). */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext);
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.ctx.destination);
    const len = this.ctx.sampleRate * 2;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.windGain = this.loopNoise(400, 0.0);
    this.rainGain = this.loopNoise(2500, 0.0);
  }

  private loopNoise(freq: number, gain: number): GainNode {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(this.master!);
    src.start();
    return g;
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  ambient(wind: number, rain: number): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.windGain?.gain.setTargetAtTime(Math.min(0.25, wind * 0.015), t, 0.8);
    this.rainGain?.gain.setTargetAtTime(Math.min(0.2, rain * 0.18), t, 0.8);
  }

  private tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, slide = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private burst(freq: number, dur: number, vol: number, q = 1): void {
    const c = this.ctx!;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random());
    src.stop(t + dur + 0.02);
  }

  play(s: Sfx): void {
    if (!this.ctx || this.volume <= 0) return;
    switch (s) {
      case 'wood': this.burst(300, 0.18, 0.6, 2); this.tone(110, 0.12, 'triangle', 0.25, 0, -40); break;
      case 'stone': this.burst(2200, 0.09, 0.5, 4); this.tone(900, 0.05, 'square', 0.06); break;
      case 'plant': this.burst(4000, 0.12, 0.25, 1); break;
      case 'craft': this.tone(660, 0.12, 'sine', 0.2); this.tone(990, 0.18, 'sine', 0.15, 0.08); break;
      case 'build': this.burst(500, 0.1, 0.5, 3); this.tone(180, 0.08, 'square', 0.1, 0, -60); break;
      case 'ui': this.tone(880, 0.05, 'sine', 0.08); break;
      case 'error': this.tone(180, 0.18, 'sawtooth', 0.08, 0, -40); break;
      case 'levelup': [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.25, 'triangle', 0.15, i * 0.09)); break;
      case 'eat': this.burst(1200, 0.08, 0.3, 2); this.burst(900, 0.08, 0.3, 2); break;
      case 'coin': this.tone(1320, 0.08, 'square', 0.06); this.tone(1760, 0.12, 'square', 0.05, 0.06); break;
      case 'collapse': this.burst(120, 0.8, 0.7, 0.7); break;
      case 'hurt': this.tone(220, 0.15, 'sawtooth', 0.12, 0, -100); break;
      case 'step': this.burst(700, 0.05, 0.06, 1); break;
      case 'swing': this.burst(1800, 0.12, 0.18, 0.8); break;
      case 'shoot': this.tone(320, 0.09, 'triangle', 0.12, 0, 220); this.burst(3000, 0.06, 0.12, 2); break;
      case 'hit': this.burst(600, 0.08, 0.45, 2); this.tone(140, 0.08, 'square', 0.08, 0, -50); break;
      case 'crit': this.burst(900, 0.1, 0.55, 2); this.tone(260, 0.14, 'square', 0.12, 0, -120); break;
      case 'block': this.tone(1400, 0.12, 'square', 0.07); this.burst(2600, 0.06, 0.25, 6); break;
      case 'kill': this.tone(392, 0.12, 'triangle', 0.12); this.tone(523, 0.18, 'triangle', 0.1, 0.08); break;
      case 'growl': this.tone(85, 0.5, 'sawtooth', 0.12, 0, -25); this.burst(200, 0.45, 0.2, 1.5); break;
    }
  }
}
