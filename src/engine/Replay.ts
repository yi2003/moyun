import { BrushEngine } from './BrushEngine';
import type { Patch } from './InkPaper';
import type { SheetRecorder } from './exporter';
import { SAMPLE_STRIDE, type DabBuffer, type Sample, type Speed, type Stroke } from './types';

/** Longest pause kept between strokes, ms. */
const MAX_GAP = 420;
const MIN_GAP = 90;
/** Time given to the last stroke to bleed and lose its gloss, ms. */
const SETTLE = 3200;

export function readSample(p: Float32Array, i: number): Sample {
  const o = i * SAMPLE_STRIDE;
  return { x: p[o], y: p[o + 1], t: p[o + 2], pressure: p[o + 3], tiltX: p[o + 4], tiltY: p[o + 5] };
}

export const strokeDuration = (s: Stroke) => s.points[s.points.length - SAMPLE_STRIDE + 2] ?? 0;

/** Feeds recorded strokes back through the brush engine on a (compressed) timeline. */
export class Replay {
  recorder: SheetRecorder | null = null;
  private t = -350;
  private index = 0;
  private point = 0;
  private engine: BrushEngine | null = null;
  private starts: number[] = [];
  private total: number;

  constructor(
    private strokes: readonly Stroke[],
    public speed: Speed,
    /** The finished sheet, put back untouched when the replay ends. */
    readonly finished: Patch,
  ) {
    let at = 0;
    strokes.forEach((s, i) => {
      if (i) {
        const prev = strokes[i - 1];
        const gap = s.start - (prev.start + strokeDuration(prev));
        at += Math.min(MAX_GAP, Math.max(MIN_GAP, gap));
      }
      this.starts.push(at);
      at += strokeDuration(s);
    });
    this.total = at;
  }

  get progress() {
    return Math.min(1, Math.max(0, this.t / Math.max(this.total, 1)));
  }

  get done() {
    return this.index >= this.strokes.length && this.t > this.total + SETTLE;
  }

  /** Where the brush is, in paper units: writing, or on its way to the next stroke. Null after the last. */
  get brush(): { x: number; y: number; stroke: Stroke; load: number; press: number | null } | null {
    const stroke = this.strokes[this.index];
    if (!stroke) return null;
    const { engine, point } = this;
    const at = (s: Stroke, i: number) => readSample(s.points, i);
    const between = (a: Sample, b: Sample, k: number) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
    const local = this.t - this.starts[this.index];
    if (engine && point) {
      const a = at(stroke, point - 1);
      const b = at(stroke, Math.min(point, stroke.points.length / SAMPLE_STRIDE - 1));
      const k = b.t > a.t ? Math.min(1, (local - a.t) / (b.t - a.t)) : 0;
      return { ...between(a, b, k), stroke, load: engine.load, press: engine.press };
    }
    const next = at(stroke, 0);
    const prev = this.strokes[this.index - 1];
    if (!prev) return { x: next.x, y: next.y, stroke, load: stroke.load, press: null };
    const last = at(prev, prev.points.length / SAMPLE_STRIDE - 1);
    const gap = this.starts[this.index] - this.starts[this.index - 1] - last.t;
    const k = Math.min(1, Math.max(0, 1 + local / Math.max(gap, 1)));
    return { ...between(last, next, k * k * (3 - 2 * k)), stroke, load: stroke.load, press: null };
  }

  advance(ms: number, out: DabBuffer) {
    this.t += ms * this.speed;
    while (this.index < this.strokes.length) {
      const s = this.strokes[this.index];
      const local = this.t - this.starts[this.index];
      if (local < 0) break;
      this.engine ??= new BrushEngine(s, out);
      const n = s.points.length / SAMPLE_STRIDE;
      while (this.point < n) {
        const q = readSample(s.points, this.point);
        if (q.t > local) break;
        this.engine.push(q);
        this.point++;
      }
      if (this.point < n) break;
      this.engine.end();
      this.engine = null;
      this.point = 0;
      this.index++;
    }
  }
}

/** Runs a whole stroke at once. */
export function drawStroke(s: Stroke, out: DabBuffer) {
  const engine = new BrushEngine(s, out);
  for (let i = 0; i < s.points.length / SAMPLE_STRIDE; i++) engine.push(readSample(s.points, i));
  engine.end();
}
