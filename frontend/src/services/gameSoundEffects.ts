export type GameSoundKind = 'score2' | 'score3' | 'miss' | 'rebound' | 'steal' | 'intercept' | 'foul' | 'buzzer';

interface AmbientNodes {
  source: AudioBufferSourceNode;
  lfoLow: OscillatorNode;
  lfoMid: OscillatorNode;
  masterGain: GainNode;
}

const AMBIENT_BASE_GAIN = 0.048;

export class GameSoundEffects {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private pinkLoopBuffer: AudioBuffer | null = null;
  private ambientNodes: AmbientNodes | null = null;
  private ambientDetailTimer: ReturnType<typeof setTimeout> | null = null;
  private ambientDesired = false;
  private unlockListenerAttached = false;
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
    if (muted) {
      this.cancelPending();
      this.stopAmbient();
    } else if (this.ambientDesired) {
      this.startAmbient();
    }
  }

  setAmbientActive(active: boolean): void {
    this.ambientDesired = active;
    if (this.disposed) return;
    if (active && !this.muted) {
      this.startAmbient();
    } else {
      this.stopAmbient();
    }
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
    this.ambientDesired = false;
    this.cancelPending();
    this.stopAmbient();
    this.detachUnlockListeners();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.noiseBuffer = null;
      this.pinkLoopBuffer = null;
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

  private readonly handleUserGestureUnlock = (): void => {
    this.detachUnlockListeners();
    if (this.disposed || this.muted || !this.ambientDesired) return;
    const ctx = this.ensureContext(true);
    if (ctx && ctx.state === 'running') {
      this.startAmbient();
    } else if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx
        .resume()
        .then(() => {
          if (!this.disposed && !this.muted && this.ambientDesired) {
            this.startAmbient();
          }
        })
        .catch(() => {});
    }
  };

  private attachUnlockListeners(): void {
    if (this.unlockListenerAttached || typeof window === 'undefined') return;
    this.unlockListenerAttached = true;
    window.addEventListener('pointerdown', this.handleUserGestureUnlock, { passive: true });
    window.addEventListener('keydown', this.handleUserGestureUnlock, { passive: true });
  }

  private detachUnlockListeners(): void {
    if (!this.unlockListenerAttached || typeof window === 'undefined') return;
    this.unlockListenerAttached = false;
    window.removeEventListener('pointerdown', this.handleUserGestureUnlock);
    window.removeEventListener('keydown', this.handleUserGestureUnlock);
  }

  private ensureContext(allowSuspended = false): AudioContext | null {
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
      if (!allowSuspended && this.ctx.state !== 'running') {
        this.attachUnlockListeners();
        return null;
      }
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

  private getPinkLoopBuffer(ctx: AudioContext): AudioBuffer {
    if (this.pinkLoopBuffer && this.pinkLoopBuffer.sampleRate === ctx.sampleRate) {
      return this.pinkLoopBuffer;
    }
    const durationSec = 4;
    const length = Math.floor(ctx.sampleRate * durationSec);
    const crossfadeSamples = Math.floor(ctx.sampleRate * 0.25);
    const totalLength = length + crossfadeSamples;
    const raw = new Float32Array(totalLength);

    // Paul Kellet's refined pink-noise filter for warm arena crowd acoustics.
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < totalLength; i += 1) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.09;
      b6 = white * 0.115926;
    }

    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      if (i < crossfadeSamples) {
        const fade = i / crossfadeSamples;
        const tail = raw[length + i];
        data[i] = raw[i] * fade + tail * (1 - fade);
      } else {
        data[i] = raw[i];
      }
    }

    this.pinkLoopBuffer = buffer;
    return buffer;
  }

  private startAmbient(): void {
    if (this.disposed || this.muted || this.ambientNodes) return;
    const ctx = this.ensureContext();
    if (!ctx) {
      this.attachUnlockListeners();
      return;
    }
    this.detachUnlockListeners();

    try {
      const now = ctx.currentTime;
      const source = ctx.createBufferSource();
      source.buffer = this.getPinkLoopBuffer(ctx);
      source.loop = true;

      // Low warm arena rumble (~380Hz) + vocal mid chatter (~1080Hz).
      const lowFilter = ctx.createBiquadFilter();
      lowFilter.type = 'bandpass';
      lowFilter.frequency.setValueAtTime(380, now);
      lowFilter.Q.setValueAtTime(0.7, now);

      const midFilter = ctx.createBiquadFilter();
      midFilter.type = 'bandpass';
      midFilter.frequency.setValueAtTime(1080, now);
      midFilter.Q.setValueAtTime(0.85, now);

      const lowGain = ctx.createGain();
      lowGain.gain.setValueAtTime(0.62, now);
      const midGain = ctx.createGain();
      midGain.gain.setValueAtTime(0.38, now);

      // Slow breathing LFOs so the crowd rises and settles organically.
      const lfoLow = ctx.createOscillator();
      const lfoLowDepth = ctx.createGain();
      lfoLow.type = 'sine';
      lfoLow.frequency.setValueAtTime(0.13, now);
      lfoLowDepth.gain.setValueAtTime(65, now);
      lfoLow.connect(lfoLowDepth).connect(lowFilter.frequency);

      const lfoMid = ctx.createOscillator();
      const lfoMidDepth = ctx.createGain();
      lfoMid.type = 'sine';
      lfoMid.frequency.setValueAtTime(0.19, now);
      lfoMidDepth.gain.setValueAtTime(140, now);
      lfoMid.connect(lfoMidDepth).connect(midFilter.frequency);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.0001, now);
      masterGain.gain.linearRampToValueAtTime(AMBIENT_BASE_GAIN, now + 0.6);

      source.connect(lowFilter).connect(lowGain).connect(masterGain);
      source.connect(midFilter).connect(midGain).connect(masterGain);
      masterGain.connect(ctx.destination);

      source.start(now);
      lfoLow.start(now);
      lfoMid.start(now);

      this.ambientNodes = { source, lfoLow, lfoMid, masterGain };
      this.scheduleAmbientDetail();
    } catch {
      // Never interrupt match playback if ambient audio fails.
    }
  }

  private stopAmbient(): void {
    if (this.ambientDetailTimer) {
      clearTimeout(this.ambientDetailTimer);
      this.ambientDetailTimer = null;
    }
    const nodes = this.ambientNodes;
    if (!nodes) return;
    this.ambientNodes = null;

    const ctx = this.ctx;
    try {
      if (ctx && ctx.state === 'running') {
        const now = ctx.currentTime;
        nodes.masterGain.gain.cancelScheduledValues(now);
        nodes.masterGain.gain.setValueAtTime(Math.max(0.0001, nodes.masterGain.gain.value), now);
        nodes.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.3);
        nodes.source.stop(now + 0.32);
        nodes.lfoLow.stop(now + 0.32);
        nodes.lfoMid.stop(now + 0.32);
      } else {
        nodes.source.stop();
        nodes.lfoLow.stop();
        nodes.lfoMid.stop();
      }
    } catch {
      // Ignore already-stopped audio nodes.
    }
  }

  private swellCrowd(peakMultiplier: number, durationSec: number): void {
    const ctx = this.ctx;
    const nodes = this.ambientNodes;
    if (!ctx || !nodes || ctx.state !== 'running') return;
    try {
      const now = ctx.currentTime;
      const peak = AMBIENT_BASE_GAIN * peakMultiplier;
      nodes.masterGain.gain.cancelScheduledValues(now);
      nodes.masterGain.gain.setValueAtTime(Math.max(AMBIENT_BASE_GAIN, nodes.masterGain.gain.value), now);
      nodes.masterGain.gain.linearRampToValueAtTime(peak, now + 0.14);
      nodes.masterGain.gain.exponentialRampToValueAtTime(AMBIENT_BASE_GAIN, now + durationSec);
    } catch {
      // Ignore transient gain scheduling errors.
    }
  }

  private scheduleAmbientDetail(): void {
    if (this.disposed || this.muted || !this.ambientNodes) return;
    const delayMs = 2200 + Math.random() * 2600;
    this.ambientDetailTimer = setTimeout(() => {
      this.ambientDetailTimer = null;
      if (this.disposed || this.muted || !this.ambientNodes) return;
      const ctx = this.ctx;
      if (ctx && ctx.state === 'running') {
        try {
          if (Math.random() < 0.62) {
            this.synthSneakerSqueak(ctx);
          } else {
            this.synthCourtBounce(ctx);
          }
        } catch {
          // Ignore ambient detail synthesis errors.
        }
      }
      this.scheduleAmbientDetail();
    }, delayMs);
  }

  private synthSneakerSqueak(ctx: AudioContext): void {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    const baseFreq = 2400 + Math.random() * 900;
    const duration = 0.045 + Math.random() * 0.045;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * (0.76 + Math.random() * 0.18), now + duration);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(baseFreq, now);
    filter.Q.setValueAtTime(3.2, now);

    const peak = 0.011 + Math.random() * 0.008;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(filter).connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  private synthCourtBounce(ctx: AudioContext): void {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132 + Math.random() * 18, now);
    osc.frequency.exponentialRampToValueAtTime(58, now + 0.085);

    gain.gain.setValueAtTime(0.026, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);

    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  private playNow(kind: GameSoundKind): void {
    if (this.disposed || this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (this.ambientDesired && !this.ambientNodes) {
      this.startAmbient();
    }

    try {
      switch (kind) {
        case 'score2':
          this.synthSwish(ctx, false);
          this.synthCrowdReaction(ctx, '2pt');
          this.swellCrowd(2.0, 1.2);
          break;
        case 'score3':
          this.synthSwish(ctx, true);
          this.synthCrowdReaction(ctx, '3pt');
          this.swellCrowd(2.7, 1.8);
          break;
        case 'miss':
          this.synthRimClank(ctx);
          break;
        case 'rebound':
          this.synthRebound(ctx);
          break;
        case 'steal':
          this.synthSteal(ctx, false);
          this.synthCrowdReaction(ctx, 'turnover');
          this.swellCrowd(1.7, 0.9);
          break;
        case 'intercept':
          this.synthSteal(ctx, true);
          this.synthCrowdReaction(ctx, 'turnover');
          this.swellCrowd(1.8, 0.95);
          break;
        case 'foul':
          this.synthFoulWhistle(ctx);
          break;
        case 'buzzer':
          this.synthBuzzer(ctx);
          this.synthCrowdReaction(ctx, '3pt');
          this.swellCrowd(2.6, 1.8);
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
  }

  private synthCrowdReaction(ctx: AudioContext, intensity: '2pt' | '3pt' | 'turnover'): void {
    const start = ctx.currentTime + (intensity === 'turnover' ? 0.02 : 0.06);
    const duration = intensity === '3pt' ? 1.7 : intensity === '2pt' ? 1.15 : 0.65;
    const attack = intensity === '3pt' ? 0.16 : intensity === '2pt' ? 0.13 : 0.08;
    const peakGain = intensity === '3pt' ? 0.26 : intensity === '2pt' ? 0.18 : 0.11;

    const pinkBuffer = this.getPinkLoopBuffer(ctx);
    const offset = Math.random() * Math.max(0.1, pinkBuffer.duration - duration - 0.1);

    const cheerSource = ctx.createBufferSource();
    cheerSource.buffer = pinkBuffer;
    cheerSource.loop = true;

    // Layer 1: Warm arena roar body.
    const roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'bandpass';
    roarFilter.Q.setValueAtTime(0.85, start);
    roarFilter.frequency.setValueAtTime(520, start);
    roarFilter.frequency.exponentialRampToValueAtTime(intensity === '3pt' ? 780 : 660, start + attack * 1.4);
    roarFilter.frequency.exponentialRampToValueAtTime(440, start + duration);

    const roarGain = ctx.createGain();
    roarGain.gain.setValueAtTime(0.62, start);

    // Layer 2: Rising excited vocal cheer formant ("YEEAAH!" / "OOH!").
    const vocalFilter = ctx.createBiquadFilter();
    vocalFilter.type = 'bandpass';
    vocalFilter.Q.setValueAtTime(1.4, start);
    vocalFilter.frequency.setValueAtTime(intensity === 'turnover' ? 880 : 1050, start);
    vocalFilter.frequency.exponentialRampToValueAtTime(
      intensity === '3pt' ? 1750 : intensity === '2pt' ? 1480 : 1180,
      start + attack * 1.6,
    );
    vocalFilter.frequency.exponentialRampToValueAtTime(840, start + duration);

    const vocalGain = ctx.createGain();
    vocalGain.gain.setValueAtTime(intensity === '3pt' ? 0.58 : 0.45, start);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, start);
    masterGain.gain.linearRampToValueAtTime(peakGain, start + attack);
    masterGain.gain.setValueAtTime(peakGain * 0.88, start + attack + duration * 0.22);
    masterGain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    cheerSource.connect(roarFilter).connect(roarGain).connect(masterGain);
    cheerSource.connect(vocalFilter).connect(vocalGain).connect(masterGain);
    masterGain.connect(ctx.destination);

    cheerSource.start(start, offset);
    cheerSource.stop(start + duration + 0.04);

    // Layer 3: Subtle applause shimmer on baskets (2PT & 3PT).
    if (intensity !== 'turnover') {
      const clapSource = ctx.createBufferSource();
      clapSource.buffer = this.getNoiseBuffer(ctx);
      clapSource.loop = true;

      const clapFilter = ctx.createBiquadFilter();
      clapFilter.type = 'bandpass';
      clapFilter.frequency.setValueAtTime(2450, start);
      clapFilter.Q.setValueAtTime(1.2, start);

      const clapAmp = ctx.createGain();
      const clapPeak = intensity === '3pt' ? 0.055 : 0.036;
      clapAmp.gain.setValueAtTime(0.0001, start);
      clapAmp.gain.linearRampToValueAtTime(clapPeak, start + attack + 0.06);
      clapAmp.gain.exponentialRampToValueAtTime(0.0001, start + duration * 0.92);

      const clapLfo = ctx.createOscillator();
      const clapLfoDepth = ctx.createGain();
      clapLfo.type = 'sine';
      clapLfo.frequency.setValueAtTime(intensity === '3pt' ? 12.5 : 10.5, start);
      clapLfoDepth.gain.setValueAtTime(clapPeak * 0.35, start);
      clapLfo.connect(clapLfoDepth).connect(clapAmp.gain);

      clapSource.connect(clapFilter).connect(clapAmp).connect(ctx.destination);
      clapSource.start(start);
      clapLfo.start(start);
      clapSource.stop(start + duration);
      clapLfo.stop(start + duration);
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
