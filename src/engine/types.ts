export type BrushId = 0 | 1 | 2 | 3;
export type PaperId = 0 | 1 | 2;
export type Speed = 1 | 2 | 4;

export interface BrushPreset {
  zh: string;
  en: string;
  /** Belly radius at full pressure, in paper units before `Stroke.scale`. */
  radius: number;
}

export const BRUSHES: readonly BrushPreset[] = [
  { zh: '小楷', en: 'Fine', radius: 4.5 },
  { zh: '中楷', en: 'Medium', radius: 11 },
  { zh: '大楷', en: 'Large', radius: 22 },
  { zh: '斗笔', en: 'Oversized', radius: 44 },
];

export interface PaperPreset {
  zh: string;
  en: string;
  swatch: string;
  /** Capillary flow rate, wetting threshold, pigment mobility, drying speed. */
  rate: number;
  gate: number;
  mobility: number;
  dry: number;
}

export const PAPERS: readonly PaperPreset[] = [
  { zh: '生宣', en: 'Raw Xuan', swatch: '#f2ebdc', rate: 0.15, gate: 0.2, mobility: 0.72, dry: 1 },
  { zh: '毛边纸', en: 'Maobian', swatch: '#e3d2a4', rate: 0.075, gate: 0.6, mobility: 0.55, dry: 1.15 },
  { zh: '红宣', en: 'Festive Red', swatch: '#b0200f', rate: 0.09, gate: 0.42, mobility: 0.6, dry: 1.05 },
];

/** One recorded input sample: position in paper units, time in ms, pen data (pressure < 0 = no pen). */
export interface Sample {
  x: number;
  y: number;
  t: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
}

export const SAMPLE_STRIDE = 6;

/** Everything needed to redraw a stroke; the brush engine is deterministic given this. */
export interface Stroke {
  brush: BrushId;
  scale: number;
  load: number;
  water: number;
  seed: number;
  /** Start time on the artwork's clock, ms. */
  start: number;
  /** Packed samples, SAMPLE_STRIDE floats each; t is relative to `start`. */
  points: Float32Array;
}

/** Growable buffer of brush footprints, 12 floats each (see STAMP_VS). */
export const DAB_STRIDE = 12;

export class DabBuffer {
  data = new Float32Array(DAB_STRIDE * 512);
  count = 0;
  x0 = Infinity;
  y0 = Infinity;
  x1 = -Infinity;
  y1 = -Infinity;

  push(
    x: number, y: number, r: number, s: number,
    tipX: number, tipY: number, dirX: number, dirY: number,
    dry: number, pigment: number, water: number, seed: number,
  ) {
    let i = this.count * DAB_STRIDE;
    if (i + DAB_STRIDE > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const d = this.data;
    d[i++] = x; d[i++] = y; d[i++] = r; d[i++] = s;
    d[i++] = tipX; d[i++] = tipY; d[i++] = dirX; d[i++] = dirY;
    d[i++] = dry; d[i++] = pigment; d[i++] = water; d[i] = seed;
    this.count++;
    const e = r + Math.hypot(tipX, tipY) + 3;
    this.x0 = Math.min(this.x0, x - e);
    this.y0 = Math.min(this.y0, y - e);
    this.x1 = Math.max(this.x1, x + e);
    this.y1 = Math.max(this.y1, y + e);
  }

  reset() {
    this.count = 0;
    this.x0 = this.y0 = Infinity;
    this.x1 = this.y1 = -Infinity;
  }
}
