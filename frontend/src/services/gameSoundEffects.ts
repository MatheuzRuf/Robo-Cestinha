export type GameSoundKind = 'score2' | 'score3' | 'miss' | 'rebound' | 'steal' | 'intercept' | 'foul' | 'buzzer';

export class GameSoundEffects {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted: boolean;
  private disposed = false;
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(options: { muted?: boolean } = {}) {
    this.muted = options.muted ?? false;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.cancelPending();
  }

  cancelPending(): void {
    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPending();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.noiseBuffer = null;
    }
  }

  play(kind: GameSoundKind, delayMs = 0): void {
    if (this.disposed || this.muted) return;

    if (delayMs > 0) {
      const timer = setTimeout(() => {
        this.pendingTimers.delete(timer);
        this.playNow(kind);
      }, delayMs);
      this.pendingTimers.add(timer);
      return;
    }
    this.playNow(kind);
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed || typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      if (this.ctx.state !== 'running') return null;
      return this.ctx;
    } catch {
      return null;
    }
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const length = Math.floor(ctx.sampleRate * 0.7);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private playNow(kind: GameSoundKind): void {
    if (this.disposed || this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      switch (kind) {
        case 'score2':
          this.synthSwish(ctx, false);
          break;
        case 'score3':
          this.synthSwish(ctx, true);
          break;
        case 'miss':
          this.synthRimClank(ctx);
          break;
        case 'rebound':
          this.synthRebound(ctx);
          break;
        case 'steal':
          this.synthSteal(ctx, false);
          break;
        case 'intercept':
          this.synthSteal(ctx, true);
          break;
        case 'foul':
          this.synthFoulWhistle(ctx);
          break;
        case 'buzzer':
          this.synthBuzzer(ctx);
          break;
      }
    } catch {
      // Never let audio synthesis interrupt match playback.
    }
  }

  private synthSwish(ctx: AudioContext, isThree: boolean): void {
    const now = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = this.getNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.8, now);
    filter.frequency.setValueAtTime(isThree ? 2600 : 2100, now);
    filter.frequency.exponentialRampToValueAtTime(650, now + 0.22);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(isThree ? 0.24 : 0.18, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.26);

    const tone = ctx.createOscillator();
    const toneGain = ctx.createGain();
    tone.type = 'triangle';
    tone.frequency.setValueAtTime(isThree ? 587.33 : 523.25, now + 0.03);
    if (isThree) {
      tone.frequency.setValueAtTime(880, now + 0.11);
    }
    toneGain.gain.setValueAtTime(0.001, now + 0.03);
    toneGain.gain.linearRampToValueAtTime(isThree ? 0.12 : 0.07, now + 0.05);
    toneGain.gain.exponentialRampToValueAtTime(0.001, now + (isThree ? 0.32 : 0.18));

    tone.connect(toneGain).connect(ctx.destination);
    tone.start(now + 0.03);
    tone.stop(now + (isThree ? 0.34 : 0.2));

    if (isThree) {
      const crowd = ctx.createBufferSource();
      crowd.buffer = this.getNoiseBuffer(ctx);
      const crowdFilter = ctx.createBiquadFilter();
      crowdFilter.type = 'bandpass';
      crowdFilter.frequency.setValueAtTime(950, now + 0.06);
      crowdFilter.Q.setValueAtTime(0.9, now + 0.06);

      const crowdGain = ctx.createGain();
      crowdGain.gain.setValueAtTime(0.001, now + 0.06);
      crowdGain.gain.linearRampToValueAtTime(0.08, now + 0.18);
      crowdGain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

      crowd.connect(crowdFilter).connect(crowdGain).connect(ctx.destination);
      crowd.start(now + 0.06);
      crowd.stop(now + 0.58);
    }
  }

  private synthRimClank(ctx: AudioContext): void {
    const now = ctx.currentTime;
    const frequencies = [335, 518];
    for (const freq of frequencies) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.82, now + 0.14);

      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.16);
    }
  }

  private synthRebound(ctx: AudioContext): void {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.1);

    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  private synthSteal(ctx: AudioContext, isIntercept: boolean): void {
    const now = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = this.getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(isIntercept ? 1400 : 1800, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.1);

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isIntercept ? 440 : 320, now);
    osc.frequency.exponentialRampToValueAtTime(isIntercept ? 660 : 140, now + 0.11);

    oscGain.gain.setValueAtTime(0.09, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    osc.connect(oscGain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  private synthFoulWhistle(ctx: AudioContext): void {
    const now = ctx.currentTime;
    const carrier = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();

    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(2820, now);
    carrier.frequency.setValueAtTime(2940, now + 0.08);

    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(34, now);
    lfoGain.gain.setValueAtTime(75, now);
    lfo.connect(lfoGain).connect(carrier.frequency);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.02);
    gain.gain.setValueAtTime(0.11, now + 0.2);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.27);

    carrier.connect(gain).connect(ctx.destination);
    lfo.start(now);
    carrier.start(now);
    lfo.stop(now + 0.28);
    carrier.stop(now + 0.28);
  }

  private synthBuzzer(ctx: AudioContext): void {
    const now = ctx.currentTime;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(780, now);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.001, now);
    masterGain.gain.linearRampToValueAtTime(0.14, now + 0.03);
    masterGain.gain.setValueAtTime(0.14, now + 0.48);
    masterGain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);

    filter.connect(masterGain).connect(ctx.destination);

    for (const freq of [148, 155.5, 222]) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + 0.68);
    }
  }
}
