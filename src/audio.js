/**
 * Web Audio API synthesizer for elevator arrival chimes, queue overflow warnings,
 * tactile button clicks, and subtle occupant arrival cues.
 */
export class SoundEffects {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
  }

  isMuted() {
    return this.muted;
  }

  _ensureContext() {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Classic dual-tone elevator arrival chime (E5 -> A5).
   */
  playArrivalChime() {
    const ctx = this._ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    this._playBellTone(ctx, 659.25, now, 0.48, 0.16); // E5
    this._playBellTone(ctx, 880.0, now + 0.16, 0.72, 0.18); // A5
    return true;
  }

  /**
   * Distinct two-pulse warning buzzer when maximum requests limit is exceeded.
   */
  playWarningBeep() {
    const ctx = this._ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    this._playAlertTone(ctx, 260, now, 0.14, 0.16);
    this._playAlertTone(ctx, 195, now + 0.18, 0.24, 0.18);
    return true;
  }

  /**
   * Subtle tactile button click sound.
   */
  playButtonClick(pitchHz = 780) {
    const ctx = this._ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitchHz, now);
    osc.frequency.exponentialRampToValueAtTime(pitchHz * 0.65, now + 0.035);

    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
    return true;
  }

  /**
   * Gentle chime when a new occupant arrives at a floor.
   */
  playOccupantArrive() {
    const ctx = this._ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    this._playBellTone(ctx, 523.25, now, 0.22, 0.06); // C5 soft
    return true;
  }

  _playBellTone(ctx, freq, startTime, duration, volume) {
    const fundamental = ctx.createOscillator();
    const harmonic = ctx.createOscillator();
    const gain = ctx.createGain();
    const harmonicGain = ctx.createGain();

    fundamental.type = 'sine';
    fundamental.frequency.setValueAtTime(freq, startTime);

    harmonic.type = 'sine';
    harmonic.frequency.setValueAtTime(freq * 2, startTime);

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(volume, startTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    harmonicGain.gain.setValueAtTime(0.001, startTime);
    harmonicGain.gain.linearRampToValueAtTime(volume * 0.25, startTime + 0.01);
    harmonicGain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration * 0.55);

    fundamental.connect(gain);
    harmonic.connect(harmonicGain);
    harmonicGain.connect(gain);
    gain.connect(ctx.destination);

    fundamental.start(startTime);
    harmonic.start(startTime);
    fundamental.stop(startTime + duration + 0.02);
    harmonic.stop(startTime + duration + 0.02);
  }

  _playAlertTone(ctx, freq, startTime, duration, volume) {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, startTime);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(950, startTime);

    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(volume, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}
