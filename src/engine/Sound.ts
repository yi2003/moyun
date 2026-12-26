/** Procedural audio: nothing is loaded, both textures are filtered noise driven by motion. */
export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private stirGain!: GainNode;
  private stirFilter!: BiquadFilterNode;
  private brushGain!: GainNode;
  private brushFilter!: BiquadFilterNode;
  private nextGurgle = 0;
  private tap: MediaStreamAudioDestinationNode | null = null;

  constructor(private muted: boolean) {}

  /** Must be called from a user gesture; browsers keep audio locked until then. */
  unlock() {
    if (this.muted) return;
    if (!this.ctx) this.build();
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  /** What the user hears, as a track for recording. Follows mute; call from a user gesture. */
  capture(): MediaStreamTrack | null {
    if (!this.ctx) this.build();
    if (!this.ctx) return null;
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    if (!this.tap) {
      this.tap = new MediaStreamAudioDestinationNode(this.ctx);
      this.master.connect(this.tap);
    }
    return this.tap.stream.getAudioTracks()[0] ?? null;
  }

  private build() {
    if (typeof AudioContext === 'undefined') return;
    const ctx = (this.ctx = new AudioContext());
    this.master = new GainNode(ctx, { gain: this.muted ? 0 : 0.8 });
    this.master.connect(ctx.destination);

    const noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const d = noise.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < d.length; i++) {
      const white = Math.random() * 2 - 1;
      brown = (brown + 0.04 * white) / 1.04;
      d[i] = white * 0.35 + brown * 2.2;
    }
    const source = (rate: number) => {
      const s = new AudioBufferSourceNode(ctx, { buffer: noise, loop: true, playbackRate: rate });
      s.start();
      return s;
    };

    this.stirFilter = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 420, Q: 1.4 });
    const soften = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 1300 });
    this.stirGain = new GainNode(ctx, { gain: 0 });
    source(0.7).connect(this.stirFilter).connect(soften).connect(this.stirGain).connect(this.master);

    this.brushFilter = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 2600, Q: 0.7 });
    const thin = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 900 });
    this.brushGain = new GainNode(ctx, { gain: 0 });
    source(1).connect(this.brushFilter).connect(thin).connect(this.brushGain).connect(this.master);
  }

  /** v: stirring speed 0..1 */
  stir(v: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.stirGain.gain.setTargetAtTime(v * 0.34, t, 0.09);
    this.stirFilter.frequency.setTargetAtTime(260 + 620 * v, t, 0.12);
    if (v > 0.12 && t > this.nextGurgle) {
      this.nextGurgle = t + 0.09 + Math.random() * 0.35;
      this.blip(240 + Math.random() * 420, 0.028 + 0.03 * v, 0.07);
    }
  }

  /** v: brush speed 0..1, press 0..1, dry 0..1 (dry bristles hiss higher) */
  brush(v: number, press: number, dry: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.brushGain.gain.setTargetAtTime(Math.pow(v, 0.7) * (0.35 + 0.65 * press) * 0.16, t, 0.035);
    this.brushFilter.frequency.setTargetAtTime(1500 + 1900 * v + 1600 * dry, t, 0.05);
  }

  drop() {
    this.blip(900 + Math.random() * 500, 0.11, 0.12);
  }

  private blip(freq: number, gain: number, length: number) {
    const ctx = this.ctx;
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    const osc = new OscillatorNode(ctx, { type: 'sine', frequency: freq });
    osc.frequency.exponentialRampToValueAtTime(freq * 1.9, t + length);
    const g = new GainNode(ctx, { gain: 0 });
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + length + 0.02);
  }

  dispose() {
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.tap = null;
  }
}
