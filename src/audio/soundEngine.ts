// Pure Web Audio API broadcast sound engine for WORLDTRACK.
// Generates copyright-free, studio-grade orbital ambience & real-world telemetry SFX
// with zero external MP3 dependencies and safe autoplay unlock.

export interface AudioSettings {
  enabled: boolean;
  masterVolume: number; // 0..1
  ambienceLevel: number; // 0..1
  sfxLevel: number; // 0..1
  sirenEnabled: boolean;
}

const STORAGE_KEY = 'worldtrack_audio_settings_v1';

const DEFAULT_SETTINGS: AudioSettings = {
  enabled: false,
  masterVolume: 0.65,
  ambienceLevel: 0.35,
  sfxLevel: 0.75,
  sirenEnabled: true,
};

function loadSettings(): AudioSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AudioSettings>;
    return {
      enabled: Boolean(parsed.enabled),
      masterVolume: clamp01(parsed.masterVolume ?? DEFAULT_SETTINGS.masterVolume),
      ambienceLevel: clamp01(parsed.ambienceLevel ?? DEFAULT_SETTINGS.ambienceLevel),
      sfxLevel: clamp01(parsed.sfxLevel ?? DEFAULT_SETTINGS.sfxLevel),
      sirenEnabled: parsed.sirenEnabled !== false,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(settings: AudioSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0.5;
  return Math.max(0, Math.min(1, n));
}

class WorldtrackSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambienceGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambienceStarted = false;
  private noiseBuffer: AudioBuffer | null = null;
  private settings: AudioSettings = DEFAULT_SETTINGS;
  private listeners = new Set<(s: AudioSettings) => void>();
  private lastWhooshAt = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      this.settings = loadSettings();
    }
  }

  public getSettings(): AudioSettings {
    return { ...this.settings };
  }

  public subscribe(fn: (s: AudioSettings) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = this.getSettings();
    for (const fn of this.listeners) fn(snap);
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.ambienceGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();

      // Gentle master dynamics compressor keeps 24/7 streams smooth & broadcast-safe
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 3.5;
      comp.attack.value = 0.01;
      comp.release.value = 0.25;

      this.ambienceGain.connect(this.masterGain);
      this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);

      this.noiseBuffer = this.createPinkNoiseBuffer(this.ctx, 4);
      this.applyGains();
    }
    return this.ctx;
  }

  private createPinkNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * seconds;
    const buffer = ctx.createBuffer(2, length, sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const out = buffer.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
        b6 = white * 0.115926;
      }
    }
    return buffer;
  }

  private applyGains(): void {
    if (!this.ctx || !this.masterGain || !this.ambienceGain || !this.sfxGain) return;
    const t = this.ctx.currentTime;
    const masterTarget = this.settings.enabled ? this.settings.masterVolume : 0;
    this.masterGain.gain.cancelScheduledValues(t);
    this.masterGain.gain.setTargetAtTime(masterTarget, t, 0.06);
    this.ambienceGain.gain.setTargetAtTime(this.settings.ambienceLevel * 0.42, t, 0.08);
    this.sfxGain.gain.setTargetAtTime(this.settings.sfxLevel * 0.85, t, 0.04);
  }

  private startAmbience(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.ambienceGain || !this.noiseBuffer || this.ambienceStarted) return;
    this.ambienceStarted = true;

    // Layer 1: Warm deep orbital sub-harmonic bed (A1 + E2 + A2)
    const freqs = [55.0, 82.41, 110.0];
    const droneFilter = ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 185;
    droneFilter.Q.value = 1.4;

    const droneMix = ctx.createGain();
    droneMix.gain.value = 0.24;
    droneFilter.connect(droneMix);
    droneMix.connect(this.ambienceGain);

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx === 0 ? 'sine' : 'triangle';
      osc.frequency.value = f;
      osc.detune.value = (idx - 1) * 4.5;

      const oscGain = ctx.createGain();
      oscGain.gain.value = idx === 0 ? 0.55 : idx === 1 ? 0.22 : 0.1;
      osc.connect(oscGain);
      oscGain.connect(droneFilter);
      osc.start();
    });

    // Subtle breathing filter motion for the orbital drone
    const droneLfo = ctx.createOscillator();
    const droneLfoGain = ctx.createGain();
    droneLfo.type = 'sine';
    droneLfo.frequency.value = 0.07; // 14s calm cycle
    droneLfoGain.gain.value = 48;
    droneLfo.connect(droneLfoGain);
    droneLfoGain.connect(droneFilter.frequency);
    droneLfo.start();

    // Layer 2: Soft ISS cabin / solar-wind pink noise atmosphere
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuffer;
    noiseSrc.loop = true;

    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = 340;
    airFilter.Q.value = 0.65;

    const airGain = ctx.createGain();
    airGain.gain.value = 0.42;

    const airLfo = ctx.createOscillator();
    const airLfoGain = ctx.createGain();
    airLfo.type = 'sine';
    airLfo.frequency.value = 0.045;
    airLfoGain.gain.value = 140;
    airLfo.connect(airLfoGain);
    airLfoGain.connect(airFilter.frequency);
    airLfo.start();

    noiseSrc.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(this.ambienceGain);
    noiseSrc.start();
  }

  public unlockIfEnabled(): void {
    if (!this.settings.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    this.startAmbience();
    this.applyGains();
  }

  public updateSettings(partial: Partial<AudioSettings>): void {
    this.settings = {
      enabled: partial.enabled ?? this.settings.enabled,
      masterVolume: clamp01(partial.masterVolume ?? this.settings.masterVolume),
      ambienceLevel: clamp01(partial.ambienceLevel ?? this.settings.ambienceLevel),
      sfxLevel: clamp01(partial.sfxLevel ?? this.settings.sfxLevel),
      sirenEnabled: partial.sirenEnabled ?? this.settings.sirenEnabled,
    };
    saveSettings(this.settings);
    if (this.settings.enabled) {
      const ctx = this.ensureContext();
      if (ctx) {
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        this.startAmbience();
      }
    }
    this.applyGains();
    this.emit();
  }

  public toggleEnabled(): boolean {
    const next = !this.settings.enabled;
    this.updateSettings({ enabled: next });
    if (next) {
      this.playSatellitePing(true);
    }
    return next;
  }

  private readySfx(force = false): { ctx: AudioContext; out: GainNode } | null {
    if (!force && !this.settings.enabled) return null;
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxGain) return null;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running') return null;
    return { ctx, out: this.sfxGain };
  }

  /** Precision tactile switch click for UI tabs & layer toggles */
  public playUiClick(): void {
    const r = this.readySfx();
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1650, t);
    osc.frequency.exponentialRampToValueAtTime(620, t + 0.028);

    g.gain.setValueAtTime(0.11, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);

    osc.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 0.04);
  }

  /** Smooth cinematic camera fly-to air sweep */
  public playTransitionWhoosh(): void {
    const r = this.readySfx();
    if (!r || !this.noiseBuffer) return;
    const { ctx, out } = r;
    const now = performance.now();
    if (now - this.lastWhooshAt < 650) return;
    this.lastWhooshAt = now;

    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.6;
    filter.frequency.setValueAtTime(180, t);
    filter.frequency.exponentialRampToValueAtTime(920, t + 0.36);
    filter.frequency.exponentialRampToValueAtTime(160, t + 0.92);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.24, t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.95);

    src.connect(filter);
    filter.connect(g);
    g.connect(out);
    src.start(t, Math.random() * 2, 1.0);
  }

  /** Authentic deep tectonic boom + seismograph pulse scaled by magnitude */
  public playEarthquakeAlert(magnitude = 4.5, force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;
    const intensity = Math.max(0.5, Math.min(1.25, magnitude / 5.5));

    // Sub-bass tectonic thump
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(92, t);
    sub.frequency.exponentialRampToValueAtTime(28, t + 0.72);
    subGain.gain.setValueAtTime(0.001, t);
    subGain.gain.linearRampToValueAtTime(0.46 * intensity, t + 0.025);
    subGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.95);
    sub.connect(subGain);
    subGain.connect(out);
    sub.start(t);
    sub.stop(t + 1.0);

    // Filtered rock-rumble burst
    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(220, t);
      lp.frequency.exponentialRampToValueAtTime(65, t + 0.85);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(0.52 * intensity, t + 0.04);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 1.05);
      n.connect(lp);
      lp.connect(ng);
      ng.connect(out);
      n.start(t, Math.random() * 1.5, 1.1);
    }

    // Crisp seismograph telemetry alert tone
    const ping = ctx.createOscillator();
    const pg = ctx.createGain();
    ping.type = 'sine';
    ping.frequency.setValueAtTime(520, t + 0.06);
    ping.frequency.setValueAtTime(390, t + 0.19);
    pg.gain.setValueAtTime(0.0001, t + 0.06);
    pg.gain.linearRampToValueAtTime(0.11 * intensity, t + 0.075);
    pg.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    ping.connect(pg);
    pg.connect(out);
    ping.start(t + 0.06);
    ping.stop(t + 0.46);
  }

  /** Authentic VHF satellite downlink lock double-chirp + soft carrier hiss */
  public playSatellitePing(force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    const notes = [
      { f: 1380, start: 0, dur: 0.075, gain: 0.1 },
      { f: 1960, start: 0.095, dur: 0.12, gain: 0.12 },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.f, t + n.start);
      osc.frequency.linearRampToValueAtTime(n.f * 1.03, t + n.start + n.dur);
      bp.type = 'bandpass';
      bp.frequency.value = n.f;
      bp.Q.value = 3.2;

      g.gain.setValueAtTime(0.0001, t + n.start);
      g.gain.linearRampToValueAtTime(n.gain, t + n.start + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + n.start + n.dur);

      osc.connect(bp);
      bp.connect(g);
      g.connect(out);
      osc.start(t + n.start);
      osc.stop(t + n.start + n.dur + 0.02);
    }

    // Subtle VHF radio squelch burst
    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2400;
      bp.Q.value = 2.0;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.08, t + 0.085);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
      n.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      n.start(t + 0.085, Math.random() * 2, 0.09);
    }
  }

  /** Clean ATC secondary radar transponder ping */
  public playFlightPing(force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046.5, t); // clean radar C6
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    osc.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 0.45);

    // Faint radar echo tail
    const echo = ctx.createOscillator();
    const eg = ctx.createGain();
    echo.type = 'sine';
    echo.frequency.setValueAtTime(1046.5, t + 0.24);
    eg.gain.setValueAtTime(0.0001, t + 0.24);
    eg.gain.linearRampToValueAtTime(0.038, t + 0.25);
    eg.gain.exponentialRampToValueAtTime(0.0001, t + 0.56);
    echo.connect(eg);
    eg.connect(out);
    echo.start(t + 0.24);
    echo.stop(t + 0.6);
  }

  /** Atmospheric storm / wildfire / cyclone pulse */
  public playStormAlert(force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.1;
      bp.frequency.setValueAtTime(260, t);
      bp.frequency.exponentialRampToValueAtTime(760, t + 0.42);
      bp.frequency.exponentialRampToValueAtTime(220, t + 1.0);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.linearRampToValueAtTime(0.32, t + 0.28);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 1.05);
      n.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      n.start(t, Math.random() * 2, 1.1);
    }

    const tone = ctx.createOscillator();
    const g = ctx.createGain();
    tone.type = 'triangle';
    tone.frequency.setValueAtTime(329.6, t);
    tone.frequency.exponentialRampToValueAtTime(246.9, t + 0.45);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.09, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    tone.connect(g);
    g.connect(out);
    tone.start(t);
    tone.stop(t + 0.58);
  }

  /** Soft airy weather observation chime */
  public playWeatherChime(force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    [523.25, 783.99].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t + i * 0.07);
      g.gain.setValueAtTime(0.0001, t + i * 0.07);
      g.gain.linearRampToValueAtTime(0.08 - i * 0.02, t + i * 0.07 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.07 + 0.65);
      osc.connect(g);
      g.connect(out);
      osc.start(t + i * 0.07);
      osc.stop(t + i * 0.07 + 0.7);
    });
  }

  /** Realistic NOAA / Civil Broadcast Emergency Alert Siren (respects sirenEnabled toggle) */
  public playEmergencySiren(severity: 'watch' | 'warning' | 'emergency' = 'warning', force = false): void {
    if (!force && !this.settings.sirenEnabled) return;
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    const cycles = severity === 'emergency' ? 3 : severity === 'warning' ? 2 : 1;
    const cycleDur = 0.62;
    const peakGain = severity === 'emergency' ? 0.24 : 0.17;

    for (let i = 0; i < cycles; i++) {
      const start = t + i * cycleDur;
      const osc = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const g = ctx.createGain();

      osc.type = 'sawtooth';
      osc2.type = 'triangle';
      const lowFreq = severity === 'emergency' ? 560 : 480;
      const highFreq = severity === 'emergency' ? 980 : 760;

      osc.frequency.setValueAtTime(lowFreq, start);
      osc.frequency.exponentialRampToValueAtTime(highFreq, start + cycleDur * 0.45);
      osc.frequency.exponentialRampToValueAtTime(lowFreq, start + cycleDur * 0.94);

      osc2.frequency.setValueAtTime(lowFreq * 1.006, start);
      osc2.frequency.exponentialRampToValueAtTime(highFreq * 1.006, start + cycleDur * 0.45);
      osc2.frequency.exponentialRampToValueAtTime(lowFreq * 1.006, start + cycleDur * 0.94);

      filter.type = 'bandpass';
      filter.frequency.value = 880;
      filter.Q.value = 1.6;

      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(peakGain, start + 0.045);
      g.gain.setValueAtTime(peakGain * 0.92, start + cycleDur * 0.78);
      g.gain.exponentialRampToValueAtTime(0.0001, start + cycleDur * 0.96);

      osc.connect(filter);
      osc2.connect(filter);
      filter.connect(g);
      g.connect(out);

      osc.start(start);
      osc2.start(start);
      osc.stop(start + cycleDur);
      osc2.stop(start + cycleDur);
    }
  }

  /** Deep magnetic shimmer pulse for solar storms / aurora alerts */
  public playSolarStormAlert(force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    [220, 329.63, 493.88].forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t + idx * 0.08);
      osc.frequency.exponentialRampToValueAtTime(f * 1.12, t + idx * 0.08 + 0.9);
      g.gain.setValueAtTime(0.0001, t + idx * 0.08);
      g.gain.linearRampToValueAtTime(0.075, t + idx * 0.08 + 0.14);
      g.gain.exponentialRampToValueAtTime(0.0001, t + idx * 0.08 + 1.05);
      osc.connect(g);
      g.connect(out);
      osc.start(t + idx * 0.08);
      osc.stop(t + idx * 0.08 + 1.1);
    });
  }

  /** Deep Doppler flyby sweep for near-Earth asteroid spotlight */
  public playAsteroidFlyby(force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.exponentialRampToValueAtTime(92, t + 1.15);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.18, t + 0.24);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
    osc.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + 1.25);
  }

  /** Crisp countdown beep for rocket launch spotlight */
  public playLaunchAlert(force = false): void {
    const r = this.readySfx(force);
    if (!r) return;
    const { ctx, out } = r;
    const t = ctx.currentTime;
    [0, 0.22].forEach((offset, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = idx === 1 ? 1174.66 : 880;
      g.gain.setValueAtTime(0.0001, t + offset);
      g.gain.linearRampToValueAtTime(0.11, t + offset + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.14);
      osc.connect(g);
      g.connect(out);
      osc.start(t + offset);
      osc.stop(t + offset + 0.16);
    });
  }

  public playForKind(
    kind:
      | 'global'
      | 'earthquake'
      | 'satellite'
      | 'flight'
      | 'event'
      | 'weather'
      | 'solar'
      | 'asteroid'
      | 'launch',
    magnitude?: number
  ): void {
    if (!this.settings.enabled) return;
    this.playTransitionWhoosh();
    switch (kind) {
      case 'earthquake':
        this.playEarthquakeAlert(magnitude ?? 4.5);
        break;
      case 'satellite':
        this.playSatellitePing();
        break;
      case 'flight':
        this.playFlightPing();
        break;
      case 'event':
        this.playStormAlert();
        break;
      case 'weather':
        this.playWeatherChime();
        break;
      case 'solar':
        this.playSolarStormAlert();
        break;
      case 'asteroid':
        this.playAsteroidFlyby();
        break;
      case 'launch':
        this.playLaunchAlert();
        break;
      default:
        break;
    }
  }
}

export const soundEngine = new WorldtrackSoundEngine();
