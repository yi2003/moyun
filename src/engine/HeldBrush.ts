/** What the tuft is touching. */
export type Surface = 'air' | 'paper' | 'ink' | 'water';

/** The brush as the scene draws it. Lengths in CSS pixels. */
export interface BrushPose {
  ground: [number, number];
  tip: [number, number];
  /** Unit vectors along the brush, and along its shadow, away from the tip. */
  axis: [number, number];
  shadowAxis: [number, number];
  drag: [number, number];
  tuft: { length: number; half: number; bound: number };
  shaft: number;
  ferrule: number;
  length: number;
  load: number;
  water: number;
  press: number;
  contact: number;
  height: number;
  sink: number;
  /** 1 in ink, less in clear water. */
  murk: number;
  alpha: number;
}

export interface BrushLook {
  /** Belly radius at full pressure, CSS pixels. */
  radius: number;
  load: number;
  water: number;
  /** Longest the brush may be drawn. */
  maxLength: number;
}

const FADE_OUT = 0.32;
const FADE_IN = 0.09;
/** Slant from upright: leaning right keeps a hand or finger below the tip from covering the tuft. */
const SLANT = 0.65;
const LEAN = 0.13;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Animates the visible brush: where it is, how hard it leans, how far it is lifted. */
export class HeldBrush {
  /** Pressure on the paper, 0..1. */
  press = 0;

  private held = false;
  /** 0 = in full view, 1 = put away. */
  private gone = 1;
  private x = 0;
  private y = 0;
  private lastX = 0;
  private lastY = 0;
  private surface: Surface = 'air';

  private vx = 0;
  private dragX = 0;
  private dragY = 0;
  private weight = 0;
  private contact = 0;
  private sink = 0;
  private murk = 1;
  private radius = 0;
  private load = 0;
  private water = 0;
  private maxLength = 0;

  /** Holds the brush at a point; it comes into view if it was away. */
  hold(x: number, y: number, surface: Surface) {
    if (this.gone >= 1) {
      this.lastX = x;
      this.lastY = y;
      this.vx = this.dragX = this.dragY = this.weight = this.contact = this.sink = 0;
      this.radius = 0; // takes its next look at once
      this.gone = 0.999;
    }
    // A finger covers its own arrival, so nothing may lag behind the touch.
    if (surface !== 'air') this.gone = 0;
    if (surface !== this.surface) this.press = surface === 'ink' ? 0.4 : surface === 'water' ? 0.25 : surface === 'paper' ? 0.3 : 0;
    this.held = true;
    this.x = x;
    this.y = y;
    this.surface = surface;
  }

  /** Lifts the brush out of view, still following the pointer if there is one. */
  release(x = this.x, y = this.y) {
    this.held = false;
    this.surface = 'air';
    this.press = 0;
    this.x = x;
    this.y = y;
  }

  /** Puts the brush away without ceremony. */
  drop() {
    this.release();
    this.gone = 1;
  }

  /** Advances the animation; true while there is something new to draw. */
  update(dt: number, look: BrushLook): boolean {
    if (this.gone >= 1) return false;
    let change = 0;
    const ease = (from: number, to: number, tau: number) => {
      const next = from + (to - from) * (1 - Math.exp(-dt / tau));
      change = Math.max(change, Math.abs(next - from));
      return next;
    };
    const dx = this.x - this.lastX;
    const dy = this.y - this.lastY;
    const moved = Math.hypot(dx, dy);
    this.lastX = this.x;
    this.lastY = this.y;

    this.vx = ease(this.vx, clamp(dx / Math.max(dt, 0.004) / 900, -1, 1), 0.09);
    this.contact = ease(this.contact, this.surface === 'air' ? 0 : 1, 0.045);
    this.weight = ease(this.weight, this.press, 0.05);
    const wet = this.surface === 'ink' || this.surface === 'water';
    this.sink = ease(this.sink, wet ? 1 : 0, 0.07);
    if (wet) this.murk = this.surface === 'ink' ? 1 : 0.55;

    const first = this.radius === 0;
    // Once put down it keeps the look it had.
    if (this.held || first) {
      this.radius = first ? look.radius : ease(this.radius, look.radius, 0.07);
      this.load = first ? look.load : ease(this.load, look.load, 0.09);
      this.water = first ? look.water : ease(this.water, look.water, 0.09);
      this.maxLength = look.maxLength;
    }
    // Hairs swing round only while they are pulled along, and spring straight in the air.
    if (this.surface === 'air') {
      this.dragX = ease(this.dragX, 0, 0.08);
      this.dragY = ease(this.dragY, 0, 0.08);
    } else if (moved > 0.01) {
      const k = 1 - Math.exp(-moved / (this.radius * 0.8 + 4));
      this.dragX += (-dx / moved - this.dragX) * k;
      this.dragY += (-dy / moved - this.dragY) * k;
    }
    const gone = this.gone;
    this.gone = this.held ? Math.max(0, gone - dt / FADE_IN) : Math.min(1, gone + dt / FADE_OUT);
    return moved > 0 || gone !== this.gone || change > 0.0015;
  }

  get pose(): BrushPose | null {
    if (this.gone >= 1 || this.radius === 0) return null;
    const { weight, contact } = this;
    const away = 1 - (1 - this.gone) ** 2;
    const rest = 2.2 + this.radius * 0.58;
    const half = rest * (1 + 0.7 * weight * contact);
    const full = rest * 3.3 + 8;
    const tuft = full * (1 - 0.24 * weight * contact);
    const ferrule = 9 + rest * 0.8;
    const length = tuft + Math.max(Math.min(158 + rest * 7, this.maxLength) - full, ferrule + 40);
    const height = (1 - contact) * (5 + rest * 0.25) + (this.held ? 0 : away * 16);
    const slant = SLANT + LEAN * this.vx;
    const axis: [number, number] = [Math.sin(slant), -Math.cos(slant)];
    const sx = axis[0] + 0.34;
    const sy = axis[1] + 0.42;
    const sm = Math.hypot(sx, sy);
    const pull = half * 0.9 * contact * (0.3 + 0.7 * weight);
    // Pushed towards the ferrule, hairs can only fold up so far; the rest of the way they bend aside.
    const across: [number, number] = [-axis[1], axis[0]];
    const back = this.dragX * axis[0] + this.dragY * axis[1];
    const side = this.dragX * across[0] + this.dragY * across[1];
    const along = Math.min(back * pull, tuft * 0.16);
    const aside = side * pull + 0.45 * Math.tanh(side * 5) * (back * pull - along);
    return {
      ground: [this.x, this.y],
      tip: [this.x, this.y - height],
      axis,
      shadowAxis: [sx / sm, sy / sm],
      drag: [axis[0] * along + across[0] * aside, axis[1] * along + across[1] * aside],
      tuft: { length: tuft, half, bound: rest * 0.62 },
      shaft: Math.min(rest * 0.6, 2.4 + rest * 0.14),
      ferrule,
      length,
      load: this.load,
      water: this.water,
      press: weight * contact,
      contact,
      height,
      sink: this.sink * tuft * 0.3,
      murk: this.murk,
      alpha: (1 - this.gone) ** 2,
    };
  }
}
