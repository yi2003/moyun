import { BRUSHES, type DabBuffer, type Sample, type Stroke } from './types';

/** Integration step, seconds. Fixed, so replays do not depend on the original frame rate. */
const H = 0.004;
/** A resting right-handed brush lands with its tip pointing up and to the left. */
const REST_X = -0.66;
const REST_Y = -0.75;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const ease = (tau: number) => 1 - Math.exp(-H / tau);

/**
 * Turns pointer samples into brush footprints.
 *
 * Without a pen, pressure is inferred: a slow or resting pointer lets the belly of the brush sink
 * into the paper, speed lifts it onto its tip, sharp turns press down briefly. The tuft itself is
 * a tear-drop whose tip trails the direction of travel, which is what shapes the stroke ends.
 */
export class BrushEngine {
  /** Remaining ink, 0..1. Read by the studio while the stroke is running. */
  load: number;

  private R: number;
  private samples: Sample[] = [];
  /** Index of the next spline segment to integrate. */
  private seg = 0;
  private clock = 0;

  private x = 0;
  private y = 0;
  private speed = 0;
  private dirX = 0;
  private dirY = 0;
  private pressure = 0.1;
  private dwell = 0;
  private tipX = 0;
  private tipY = 0;
  private reservoir: number;
  private travelled = 0;

  private lastX = 0;
  private lastY = 0;
  private lastR = 0;
  private lastTipX = 0;
  private lastTipY = 0;
  private lastS = 0;
  private started = false;

  constructor(
    private stroke: Omit<Stroke, 'points'>,
    private out: DabBuffer,
  ) {
    this.R = BRUSHES[stroke.brush].radius * stroke.scale;
    this.load = stroke.load;
    this.reservoir = Math.min(1, 0.12 + stroke.load * 1.5);
  }

  push(s: Sample) {
    const n = this.samples.length;
    const last = this.samples[n - 1];
    if (last && s.t <= last.t) s = { ...s, t: last.t + 0.5 };
    this.samples.push(s);
    if (!this.started) {
      this.started = true;
      this.x = this.lastX = s.x;
      this.y = this.lastY = s.y;
      this.clock = s.t;
      return;
    }
    // A segment needs the sample after it for its end tangent.
    while (this.seg + 2 < this.samples.length) this.run(this.seg++);
  }

  /** Lifts the brush: a slow lift stops cleanly, a fast one flicks out to a point. */
  end() {
    while (this.seg + 1 < this.samples.length) this.run(this.seg++);
    if (!this.started) return;
    const last = this.samples[this.samples.length - 1];
    const flick = smooth(0.45, 1.3, this.speed / this.speedRef());

    if (flick <= 0.02) {
      // Let the tuft catch up with the pointer and settle.
      for (let i = 0; i < 12; i++) this.advance(last.x, last.y, last);
      if (!this.out.count && this.lastR === 0) this.emit(1);
      return;
    }
    let vx = this.dirX * this.speed;
    let vy = this.dirY * this.speed;
    const limit = this.R * 6;
    let gone = 0;
    let p = this.pressure;
    for (let i = 0; i < 60 && p > 0.015 && gone < limit; i++) {
      const decay = Math.exp(-H / 0.055);
      vx *= decay;
      vy *= decay;
      const catchUp = ease(0.02);
      this.x += vx * H + (last.x - this.x) * catchUp * (1 - flick);
      this.y += vy * H + (last.y - this.y) * catchUp * (1 - flick);
      gone += Math.hypot(vx, vy) * H;
      p *= Math.exp(-H / (0.03 + 0.02 * flick));
      this.pressure = p;
      this.move(Math.hypot(vx, vy) * H, this.dirX, this.dirY);
      this.emitTo(this.radius(true));
    }
  }

  /** Normalised motion, pressure and dryness, for the sound of the brush. */
  get motion() {
    return Math.min(1, this.speed / (this.speedRef() * 2.2));
  }
  get press() {
    return Math.min(1, this.pressure);
  }
  get dry() {
    return this.dryness();
  }

  private speedRef() {
    return (520 + 13 * this.R) * Math.max(this.stroke.scale, 0.6);
  }

  private radius(lifting = false) {
    const floor = lifting ? 0 : 0.05;
    return Math.max(0.3, this.R * (floor + (1 - floor) * this.pressure));
  }

  /** Integrates the Catmull-Rom segment i -> i+1 (non-uniform tangents, so timing jitter is harmless). */
  private run(i: number) {
    const s = this.samples;
    const a = s[i];
    const b = s[i + 1];
    const p = s[Math.max(0, i - 1)];
    const n = s[Math.min(s.length - 1, i + 2)];
    const dt = b.t - a.t;
    const m0 = dt / Math.max(b.t - p.t, 1e-3);
    const m1 = dt / Math.max(n.t - a.t, 1e-3);
    const ax = (b.x - p.x) * m0;
    const ay = (b.y - p.y) * m0;
    const bx = (n.x - a.x) * m1;
    const by = (n.y - a.y) * m1;
    while (this.clock + H * 1000 <= b.t) {
      this.clock += H * 1000;
      const u = clamp((this.clock - a.t) / dt, 0, 1);
      const u2 = u * u;
      const u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1;
      const h10 = u3 - 2 * u2 + u;
      const h01 = 3 * u2 - 2 * u3;
      const h11 = u3 - u2;
      this.advance(
        h00 * a.x + h10 * ax + h01 * b.x + h11 * bx,
        h00 * a.y + h10 * ay + h01 * b.y + h11 * by,
        a,
      );
    }
  }

  /** One fixed step of the tuft towards (tx, ty). */
  private advance(tx: number, ty: number, input: Sample) {
    const pen = input.pressure >= 0;
    const follow = ease(pen ? 0.006 : 0.016);
    const dx = (tx - this.x) * follow;
    const dy = (ty - this.y) * follow;
    this.x += dx;
    this.y += dy;
    const ds = Math.hypot(dx, dy);
    this.speed += (ds / H - this.speed) * ease(0.028);

    let turn = 0;
    if (ds > 1e-3) {
      const nx = dx / ds;
      const ny = dy / ds;
      const first = this.dirX === 0 && this.dirY === 0;
      turn = first ? 0 : 1 - (nx * this.dirX + ny * this.dirY);
      const k = first ? 1 : 1 - Math.exp(-ds / (this.R * 0.35 + 1.5));
      const mx = this.dirX + (nx - this.dirX) * k;
      const my = this.dirY + (ny - this.dirY) * k;
      const m = Math.hypot(mx, my);
      // A full reversal passes through zero; snap to the new heading there.
      this.dirX = m > 0.05 ? mx / m : nx;
      this.dirY = m > 0.05 ? my / m : ny;
    }

    const v = this.speed / this.speedRef();
    if (v < 0.07) this.dwell += H;
    else this.dwell = Math.max(0, this.dwell - H * 4);

    let target: number;
    if (pen) {
      target = 0.04 + 1.08 * Math.pow(input.pressure, 0.85) * (1 - 0.18 * smooth(0.6, 2.5, v));
    } else {
      target = 0.17 + 0.76 / (1 + Math.pow(v * 1.05, 1.7));
      target += 0.3 * (1 - Math.exp(-this.dwell / 0.4));
      target += 0.22 * smooth(0.15, 1, turn);
    }
    const tau = target > this.pressure ? 0.05 + this.R * 0.0011 : 0.05;
    this.pressure += (target - this.pressure) * ease(pen ? 0.014 : tau);

    this.move(ds, this.dirX, this.dirY, input);
    this.emitTo(this.radius());
  }

  /** Drags the tip behind the belly and spends ink. */
  private move(ds: number, dirX: number, dirY: number, input?: Sample) {
    const r = this.radius();
    const tilt = input && input.pressure >= 0 ? Math.min(Math.hypot(input.tiltX, input.tiltY) / 60, 1) : 0;
    const length = r * (1.35 + 0.8 * tilt);
    let gx = -dirX * 0.94 + REST_X * 0.2;
    let gy = -dirY * 0.94 + REST_Y * 0.2;
    if (dirX === 0 && dirY === 0) {
      gx = REST_X;
      gy = REST_Y;
    }
    if (tilt > 0.25 && input) {
      const m = Math.hypot(input.tiltX, input.tiltY);
      gx += (-input.tiltX / m) * tilt;
      gy += (-input.tiltY / m) * tilt;
    }
    const gm = Math.hypot(gx, gy) || 1;
    const held = Math.hypot(this.tipX, this.tipY);
    if (held < 1e-3) {
      this.tipX = REST_X * length;
      this.tipY = REST_Y * length;
    } else {
      // Hairs only swing round while they are being dragged.
      const k = 1 - Math.exp(-ds / (r * 1.1 + 0.5));
      const ux = this.tipX / held + ((gx / gm) - this.tipX / held) * k;
      const uy = this.tipY / held + ((gy / gm) - this.tipY / held) * k;
      const m = Math.hypot(ux, uy) || 1;
      // Passing through a reversal the tuft folds up instead of whipping round.
      const l = length * clamp(m, 0.25, 1);
      this.tipX = (ux / m) * l;
      this.tipY = (uy / m) * l;
    }

    this.travelled += ds;
    const v = this.speed / this.speedRef();
    const spend = (ds / this.R) * (0.35 + 0.65 * this.pressure);
    this.load = Math.max(0, this.load - spend / 165);
    this.reservoir -= (spend / 46) * (0.6 + 0.4 * v);
    // Ink wicks down from the belly to the tip whenever the brush slows.
    const supply = Math.min(1, this.load * 1.7);
    if (supply > this.reservoir) this.reservoir += (supply - this.reservoir) * ease(0.35 + 0.5 * Math.min(v, 2));
    this.reservoir = clamp(this.reservoir, 0, 1);
  }

  private dryness() {
    const v = this.speed / this.speedRef();
    const water = this.stroke.water;
    const d =
      0.62 * smooth(0.62, 0.0, this.reservoir) +
      0.5 * smooth(1.0, 3.4, v) * (1.15 - 0.45 * this.load) +
      0.5 * smooth(0.22, 0.0, this.load);
    return clamp(d * (1 - 0.35 * water), 0, 0.93);
  }

  /** Emits evenly spaced footprints from the previous one to the current state. */
  private emitTo(r: number) {
    const dx = this.x - this.lastX;
    const dy = this.y - this.lastY;
    const dist = Math.hypot(dx, dy);
    const spacing = Math.max(0.45, Math.min(r, this.lastR || r) * 0.07);
    const grown = Math.abs(r - this.lastR) > Math.max(0.12, r * 0.015);
    if (dist < spacing && !grown) return;
    const n = Math.max(1, Math.ceil(dist / spacing));
    const fromX = this.lastX;
    const fromY = this.lastY;
    const fromR = this.lastR || r * 0.3;
    const fromTX = this.lastR ? this.lastTipX : this.tipX;
    const fromTY = this.lastR ? this.lastTipY : this.tipY;
    const fromS = this.lastS;
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      this.dab(
        fromX + dx * k,
        fromY + dy * k,
        fromR + (r - fromR) * k,
        fromTX + (this.tipX - fromTX) * k,
        fromTY + (this.tipY - fromTY) * k,
        fromS + (this.travelled - fromS) * k,
      );
    }
    this.lastX = this.x;
    this.lastY = this.y;
    this.lastR = r;
    this.lastTipX = this.tipX;
    this.lastTipY = this.tipY;
    this.lastS = this.travelled;
  }

  private emit(scale: number) {
    this.dab(this.x, this.y, this.radius() * scale, this.tipX, this.tipY, this.travelled);
  }

  private dab(x: number, y: number, r: number, tipX: number, tipY: number, s: number) {
    const water = this.stroke.water;
    const dry = this.dryness();
    const pigment = 0.07 + 1.0 * Math.pow(1 - water, 1.6);
    // Small brushes simply carry less water, which keeps fine script crisp on raw paper.
    const body = 0.5 + 0.5 * Math.min(1, r / 16);
    const wet = (0.72 + 0.42 * water) * body * (1 - 0.6 * dry);
    this.out.push(x, y, r, s, tipX, tipY, this.dirX, this.dirY, dry, pigment, wet, this.stroke.seed);
  }
}
