import { createContext, UnsupportedError, type Formats, type GL, type PxRect } from '../gl/gl';
import { DOMAIN } from '../gl/fluid.glsl';
import { BrushEngine } from './BrushEngine';
import { download, encodeImage, fileName, liveFormat, SheetRecorder, videoMime, type VideoFormat } from './exporter';
import { Fluid } from './Fluid';
import { HeldBrush } from './HeldBrush';
import { getArtwork, pack, putArtwork, unpack, type Artwork } from './gallery';
import { InkPaper, type Patch } from './InkPaper';
import { basinDistance, computeLayout, DISH_RADIUS, STONE_HALF, toStone, union, widen, type Layout, type Rect } from './layout';
import { drawStroke, Replay, strokeDuration } from './Replay';
import { Scene } from './Scene';
import { Snow } from './Snow';
import { Sound } from './Sound';
import {
  BRUSHES, DabBuffer, SAMPLE_STRIDE,
  type BrushId, type PaperId, type Sample, type Speed, type Stroke,
} from './types';

export interface StudioState {
  status: 'ready' | 'unsupported' | 'lost';
  brush: BrushId;
  paper: PaperId;
  /** 0 = thick black ink, 1 = palest wash. */
  water: number;
  load: number;
  snow: boolean;
  muted: boolean;
  collapsed: boolean;
  hint: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasInk: boolean;
  /** The brush is on the paper; the UI steps back. */
  writing: boolean;
  /** The stone is being dragged. */
  dragging: boolean;
  replay: { progress: number; speed: Speed; recording: boolean } | null;
  /** Whole seconds of live writing recorded so far, or null when not recording. */
  recording: number | null;
  layout: Layout;
}

interface Step {
  patch: Patch;
  strokes: readonly Stroke[];
}

interface LiveStroke {
  pointer: number;
  engine: BrushEngine;
  meta: Omit<Stroke, 'points'>;
  t0: number;
  last: Sample;
  points: number[];
  box: { x0: number; y0: number; x1: number; y1: number };
}

type Gesture =
  | { kind: 'write'; live: LiveStroke }
  | { kind: 'stir'; pointer: number; x: number; y: number; t: number }
  | { kind: 'drag'; pointer: number; dx: number; dy: number }
  | { kind: 'water'; pointer: number; next: number };

const UNDO_STEPS = 20;
const PREFS = 'moyun.prefs';
const FRAME = 1 / 60;

/** Rendering effort, best first; the loop walks down when frames run long. */
const QUALITY = [
  { ratio: 2, iterations: 2, flakes: 1 },
  { ratio: 1.5, iterations: 2, flakes: 0.7 },
  { ratio: 1, iterations: 1, flakes: 0.5 },
  { ratio: 0.75, iterations: 1, flakes: 0.3 },
];

/** Owns the canvas, the simulation loop, pointer input and the document. React only observes it. */
export class Studio {
  readonly canvas: HTMLCanvasElement;
  private state: StudioState;
  private listeners = new Set<() => void>();
  private abort = new AbortController();
  private raf = 0;

  private gl!: GL;
  private formats!: Formats;
  private inkPrograms!: ReturnType<typeof InkPaper.programs>;
  private snowPrograms!: ReturnType<typeof Snow.programs>;
  private fluid!: Fluid;
  private scene!: Scene;
  private ink!: InkPaper;
  private snow!: Snow;
  private sound: Sound;

  private strokes: readonly Stroke[] = [];
  private undos: Step[] = [];
  private redos: Step[] = [];
  private artworkId: string | null = null;
  /** performance.now() at the artwork's time zero. */
  private epoch = performance.now();

  private gesture: Gesture | null = null;
  private replay: Replay | null = null;
  /** Records live writing; a replay being exported has its own. */
  private recorder: SheetRecorder | null = null;
  private recorded = 0;
  private dabs = new DabBuffer();
  private drag = { x: 0, y: 0 };
  private lift = 0;
  /** The brush the user sees, on screen and in videos. */
  private held = new HeldBrush();
  private light: [number, number] = [0, 0];
  private stirSpeed = 0;
  private penSeen = 0;

  private lastFrame = 0;
  private backlog = 0;
  private quality = 0;
  private slow = { ema: FRAME, frames: 0 };
  private dirty = true;
  private refit = 0;
  private placed = '';
  private resizer = new ResizeObserver(() => this.onResize());

  constructor(private host: HTMLElement) {
    const prefs = loadPrefs();
    this.sound = new Sound(prefs.muted);
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'absolute top-0 left-0 h-full w-full touch-none select-none';
    host.append(this.canvas);
    const layout = this.measure(prefs.collapsed, null);
    this.state = {
      status: 'ready',
      brush: prefs.brush,
      paper: prefs.paper,
      water: 0,
      load: 0.6,
      snow: false,
      muted: prefs.muted,
      collapsed: prefs.collapsed,
      hint: !prefs.stirred,
      canUndo: false,
      canRedo: false,
      hasInk: false,
      writing: false,
      dragging: false,
      replay: null,
      recording: null,
      layout,
    };
    try {
      this.initGL();
    } catch (e) {
      if (!(e instanceof UnsupportedError)) throw e;
      this.state.status = 'unsupported';
      return;
    }
    this.newSheet();
    this.bind();
    this.raf = requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------------ store

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  };
  getState = () => this.state;

  private set(patch: Partial<StudioState>) {
    this.state = { ...this.state, ...patch };
    this.dirty = true;
    this.listeners.forEach((f) => f());
  }

  private syncHistory() {
    this.set({
      canUndo: this.undos.length > 0,
      canRedo: this.redos.length > 0,
      hasInk: this.strokes.length > 0,
    });
  }

  private savePrefs() {
    const { brush, paper, muted, collapsed, hint } = this.state;
    try {
      localStorage.setItem(PREFS, JSON.stringify({ brush, paper, muted, collapsed, stirred: !hint }));
    } catch {
      /* private mode: preferences simply do not persist */
    }
  }

  // ------------------------------------------------------------------ setup

  private initGL() {
    const { gl, formats } = createContext(this.canvas);
    this.gl = gl;
    this.formats = formats;
    // Create every program up front so drivers can compile them in parallel.
    this.fluid = new Fluid(gl, formats);
    this.inkPrograms = InkPaper.programs(gl);
    this.snowPrograms = Snow.programs(gl);
    this.scene = new Scene(gl, formats);
  }

  private measure(collapsed: boolean, aspect: number | null) {
    return computeLayout(this.host.clientWidth, this.host.clientHeight, collapsed, this.drag, aspect);
  }

  private newSheet(size?: { w: number; h: number }) {
    const { area } = this.state.layout;
    const w = size?.w ?? Math.round(area.w);
    const h = size?.h ?? Math.round(area.h);
    const coarse = matchMedia('(pointer: coarse)').matches;
    const want = Math.min(Math.max(devicePixelRatio, coarse ? 1 : 1.5), 2);
    const density = Math.min(want, Math.sqrt((coarse ? 1.5e6 : 2.6e6) / (w * h)));
    this.dropHistory();
    this.ink?.dispose();
    this.snow?.dispose();
    this.ink = new InkPaper(this.gl, this.formats, this.inkPrograms, w, h, density, this.state.paper);
    this.snow = new Snow(this.gl, this.formats, this.snowPrograms, w, h);
    this.relayout();
  }

  private dropHistory() {
    for (const s of [...this.undos, ...this.redos]) s.patch.target.dispose();
    this.undos = [];
    this.redos = [];
  }

  private relayout() {
    const layout = this.measure(this.state.collapsed, this.ink.w / this.ink.h);
    this.set({ layout });
  }

  /** A blank sheet is recut to the window; one with ink on it only scales. */
  private onResize = () => {
    this.relayout();
    clearTimeout(this.refit);
    this.refit = window.setTimeout(() => this.refitBlank(), 140);
  };

  private refitBlank() {
    if (this.strokes.length || this.undos.length || this.redos.length || this.gesture || this.replay || this.recorder) return;
    this.set({ layout: this.measure(this.state.collapsed, null) });
    const { area } = this.state.layout;
    if (Math.round(area.w) !== this.ink.w || Math.round(area.h) !== this.ink.h) this.newSheet();
  }

  private bind() {
    const { canvas } = this;
    const { signal } = this.abort;
    const on = <K extends keyof HTMLElementEventMap>(k: K, f: (e: HTMLElementEventMap[K]) => void) =>
      canvas.addEventListener(k, f, { signal, passive: false });
    on('pointerdown', this.onDown);
    on('pointermove', this.onMove);
    on('pointerup', this.onUp);
    on('pointercancel', this.onUp);
    on('lostpointercapture', this.onUp);
    on('pointerleave', () => !this.gesture && !this.replay && this.held.release());
    on('contextmenu', (e) => e.preventDefault());
    // iOS still starts selections and scroll gestures from touch events.
    on('touchstart', (e) => e.preventDefault());
    on('touchmove', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      cancelAnimationFrame(this.raf);
      this.gesture = null;
      this.replay = null;
      this.held.drop();
      this.stopRecording();
      this.set({ status: 'lost', writing: false, replay: null });
    }, { signal });
    canvas.addEventListener('webglcontextrestored', () => this.recover(), { signal });
    this.resizer.observe(this.host);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.quiet();
      else this.lastFrame = 0;
      this.recorder?.setPaused(document.hidden);
    }, { signal });
  }

  /** The GPU was reset: rebuild every resource and redraw the strokes from their recording. */
  private recover() {
    this.initGL();
    this.undos = [];
    this.redos = [];
    const { w, h } = this.ink;
    this.newSheet({ w, h });
    for (const s of this.strokes) {
      this.dabs.reset();
      drawStroke(s, this.dabs);
      this.ink.stamp(this.dabs);
      for (let i = 0; i < 40; i++) this.ink.step(1);
    }
    this.dabs.reset();
    this.set({ status: 'ready' });
    this.syncHistory();
    this.lastFrame = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  dispose() {
    this.abort.abort();
    this.resizer.disconnect();
    cancelAnimationFrame(this.raf);
    clearTimeout(this.refit);
    this.replay?.recorder?.cancel();
    this.recorder?.cancel();
    this.sound.dispose();
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.canvas.remove();
  }

  // ------------------------------------------------------------------ input

  private toPaper(x: number, y: number) {
    const { paper } = this.state.layout;
    return { x: ((x - paper.x) / paper.w) * this.ink.w, y: ((y - paper.y) / paper.h) * this.ink.h };
  }

  private hit(x: number, y: number): 'ink' | 'stone' | 'dish' | 'paper' | null {
    const l = this.state.layout;
    if (!l.stone.hidden) {
      if (Math.hypot(x - l.dish.cx, y - l.dish.cy) < DISH_RADIUS * l.dish.scale) return 'dish';
      const s = toStone(l, x, y);
      if (basinDistance(s.x, s.y) < -3) return 'ink';
      if (Math.abs(s.x) < STONE_HALF.w && Math.abs(s.y) < STONE_HALF.h) return 'stone';
    }
    const p = l.paper;
    return x >= p.x && y >= p.y && x <= p.x + p.w && y <= p.y + p.h ? 'paper' : null;
  }

  private onDown = (e: PointerEvent) => {
    e.preventDefault();
    this.sound.unlock();
    if (e.pointerType === 'pen') this.penSeen = e.timeStamp;
    if (this.gesture || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const x = e.clientX;
    const y = e.clientY;
    const target = this.hit(x, y);
    // Rejects the palm that comes with a stylus.
    if (target === 'paper' && e.pointerType === 'touch' && this.penSeen && e.timeStamp - this.penSeen < 3000) return;
    if (this.replay) {
      if (target === 'paper' && !this.replay.recorder) this.stopReplay();
      return;
    }
    if (!target) return;
    this.canvas.setPointerCapture(e.pointerId);
    if (target === 'paper') this.beginStroke(e);
    else if (target === 'ink') {
      this.gesture = { kind: 'stir', pointer: e.pointerId, x, y, t: e.timeStamp };
      this.stirTo(x, y, e.timeStamp + 8);
      this.set({ load: Math.min(1, this.state.load + 0.05) });
    } else if (target === 'dish') {
      this.gesture = { kind: 'water', pointer: e.pointerId, next: 0 };
      this.dripAt(x, y, e.timeStamp);
    } else {
      this.gesture = { kind: 'drag', pointer: e.pointerId, dx: x - this.drag.x, dy: y - this.drag.y };
      this.set({ dragging: true });
    }
    this.updateCursor(e);
  };

  private onMove = (e: PointerEvent) => {
    const { vw, vh } = this.state.layout;
    this.light = [(e.clientX / vw) * 2 - 1, (e.clientY / vh) * 2 - 1];
    if (this.state.paper === 2) this.dirty = true;
    const g = this.gesture;
    // A second finger or a resting palm must not pull the brush away.
    if (g && e.pointerId !== (g.kind === 'write' ? g.live.pointer : g.pointer)) return;
    this.updateCursor(e);
    if (!g) return;
    e.preventDefault();
    if (e.pointerType === 'pen') this.penSeen = e.timeStamp;
    const coalesced = e.getCoalescedEvents?.() ?? [];
    const events = coalesced.length ? coalesced : [e];
    switch (g.kind) {
      case 'write':
        for (const c of events) this.addSample(g.live, this.sampleOf(c, g.live.t0));
        break;
      case 'stir':
        for (const c of events) this.stirTo(c.clientX, c.clientY, c.timeStamp);
        break;
      case 'water':
        this.dripAt(e.clientX, e.clientY, e.timeStamp);
        break;
      case 'drag': {
        this.drag = { x: e.clientX - g.dx, y: e.clientY - g.dy };
        this.relayout();
        break;
      }
    }
  };

  private onUp = (e: PointerEvent) => {
    const g = this.gesture;
    if (!g) return;
    if (e.pointerId !== (g.kind === 'write' ? g.live.pointer : g.pointer)) return;
    if (g.kind === 'write') {
      if (e.type === 'pointerup') this.addSample(g.live, this.sampleOf(e, g.live.t0));
      this.finishStroke(g.live);
    }
    this.gesture = null;
    if (g.kind === 'drag') this.set({ dragging: false });
    this.updateCursor(e);
  };

  private updateCursor(e: PointerEvent) {
    const g = this.gesture;
    const over = g?.kind === 'write' ? 'paper' : this.hit(e.clientX, e.clientY);
    const mouse = e.pointerType === 'mouse';
    // Only a mouse hovers: a lifted finger or pen leaves the view clear.
    const brushy = !this.replay && (g ? g.kind !== 'drag' : mouse && (over === 'paper' || over === 'ink' || over === 'dish'));
    this.canvas.style.cursor =
      g?.kind === 'drag' ? 'grabbing' : brushy ? 'none' : over === 'stone' ? 'grab' : over === 'dish' ? 'pointer' : 'default';
    if (this.replay) return;
    if (brushy) {
      this.held.hold(e.clientX, e.clientY, !g ? 'air' : over === 'ink' ? 'ink' : over === 'dish' ? 'water' : 'paper');
    } else if (mouse) this.held.release(e.clientX, e.clientY);
    else this.held.release();
  }

  private stirTo(x: number, y: number, t: number) {
    const g = this.gesture;
    if (g?.kind !== 'stir') return;
    const l = this.state.layout;
    const a = toStone(l, g.x, g.y);
    const b = toStone(l, x, y);
    const dt = Math.max((t - g.t) / 1000, 0.002);
    g.x = x;
    g.y = y;
    g.t = t;
    this.fluid.stir({
      x0: a.x / DOMAIN + 0.5, y0: a.y / DOMAIN + 0.5,
      x1: b.x / DOMAIN + 0.5, y1: b.y / DOMAIN + 0.5,
      dt,
    });
    if (basinDistance(b.x, b.y) > 0) return;
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    this.stirSpeed = Math.max(this.stirSpeed, Math.min(1, dist / dt / 900));
    // About two turns around the hall fill the brush.
    if (dist > 0) this.set({ load: Math.min(1, this.state.load + dist / 850) });
    if (this.state.hint && dist > 0) {
      this.set({ hint: false });
      this.savePrefs();
    }
  }

  private dripAt(x: number, y: number, t: number) {
    const g = this.gesture;
    if (g?.kind !== 'water' || t < g.next) return;
    g.next = t + 110;
    const { dish } = this.state.layout;
    this.scene.drop((x - dish.cx) / dish.scale, (y - dish.cy) / dish.scale, performance.now() / 1000);
    this.sound.drop();
    this.set({ water: Math.min(1, this.state.water + 0.06) });
  }

  // ------------------------------------------------------------------ strokes

  private sampleOf(e: PointerEvent, t0: number): Sample {
    const pen = e.pointerType === 'pen' && e.pressure > 0;
    const p = this.toPaper(e.clientX, e.clientY);
    return {
      x: p.x,
      y: p.y,
      t: Math.max(0, e.timeStamp - t0),
      pressure: pen ? e.pressure : -1,
      tiltX: pen ? e.tiltX : 0,
      tiltY: pen ? e.tiltY : 0,
    };
  }

  /** Brushes are sized for a desktop sheet; phones get proportionally smaller ones. */
  private get brushScale() {
    return Math.min(1.35, Math.max(0.55, Math.min(this.ink.w, this.ink.h) / 720));
  }

  private beginStroke(e: PointerEvent) {
    const meta = {
      brush: this.state.brush,
      scale: this.brushScale,
      load: this.state.load,
      water: this.state.water,
      seed: Math.random(),
      start: performance.now() - this.epoch,
    };
    this.ink.markBefore();
    const first = this.sampleOf(e, e.timeStamp);
    const live: LiveStroke = {
      pointer: e.pointerId,
      engine: new BrushEngine(meta, this.dabs),
      meta,
      t0: e.timeStamp,
      last: first,
      points: [],
      box: { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
    };
    this.gesture = { kind: 'write', live };
    this.addSample(live, first);
    this.set({ writing: true });
  }

  private addSample(live: LiveStroke, s: Sample) {
    live.engine.push(s);
    const p = live.points;
    const n = p.length;
    const still = (o: number) => o >= 0 && p[o] === s.x && p[o + 1] === s.y && p[o + 3] === s.pressure;
    // While the pointer rests, stretch the last sample instead of recording hundreds of copies.
    if (still(n - SAMPLE_STRIDE) && still(n - 2 * SAMPLE_STRIDE)) p[n - SAMPLE_STRIDE + 2] = s.t;
    else p.push(s.x, s.y, s.t, s.pressure, s.tiltX, s.tiltY);
    live.last = s;
  }

  private finishStroke(live: LiveStroke) {
    live.engine.end();
    this.flush(live);
    const stroke: Stroke = { ...live.meta, points: new Float32Array(live.points) };
    const b = live.box;
    const rect = this.ink.toTexels(b.x0, b.y0, b.x1, b.y1, 44);
    if (rect.w > 0 && rect.h > 0) {
      this.pushUndo(rect);
      this.strokes = [...this.strokes, stroke];
    }
    this.syncHistory();
    this.set({ writing: false, load: live.engine.load });
    this.sound.brush(0, 0, 0);
  }

  private pushUndo(rect: PxRect) {
    this.undos.push({ patch: this.ink.takeBefore(rect), strokes: this.strokes });
    if (this.undos.length > UNDO_STEPS) this.undos.shift()!.patch.target.dispose();
    for (const r of this.redos) r.patch.target.dispose();
    this.redos = [];
  }

  /** Stamps buffered footprints, growing the live stroke's bounding box. */
  private flush(live: LiveStroke | null) {
    const d = this.dabs;
    if (!d.count) return;
    if (live) {
      live.box.x0 = Math.min(live.box.x0, d.x0);
      live.box.y0 = Math.min(live.box.y0, d.y0);
      live.box.x1 = Math.max(live.box.x1, d.x1);
      live.box.y1 = Math.max(live.box.y1, d.y1);
    }
    this.ink.stamp(d);
    d.reset();
  }

  // ------------------------------------------------------------------ commands

  setBrush(brush: BrushId) {
    this.set({ brush });
    this.savePrefs();
  }

  setPaper(paper: PaperId) {
    if (this.replay) return;
    this.set({ paper });
    this.ink.setPaper(paper);
    this.savePrefs();
  }

  setWater(water: number) {
    this.set({ water });
  }

  refill() {
    this.set({ load: 1 });
    this.sound.unlock();
    this.sound.drop();
    const a = Math.random() * 6.28;
    const x = 0.5 + Math.cos(a) * 0.12;
    const y = 0.6 + Math.sin(a) * 0.1;
    this.fluid.stir({ x0: x, y0: y, x1: x + 0.05, y1: y - 0.03, dt: 0.05 });
  }

  toggleSnow() {
    this.set({ snow: !this.state.snow });
  }

  toggleMuted() {
    const muted = !this.state.muted;
    this.set({ muted });
    this.sound.setMuted(muted);
    this.sound.unlock();
    this.savePrefs();
  }

  toggleStone() {
    this.drag = { x: 0, y: 0 };
    this.set({ collapsed: !this.state.collapsed });
    this.savePrefs();
    this.relayout();
    this.refitBlank();
  }

  undo() {
    this.travel(this.undos, this.redos);
  }

  redo() {
    this.travel(this.redos, this.undos);
  }

  private travel(from: Step[], to: Step[]) {
    if (this.gesture || this.replay) return;
    const step = from.pop();
    if (!step) return;
    to.push({ patch: this.ink.takeCurrent(step.patch.rect), strokes: this.strokes });
    this.ink.restore(step.patch, QUALITY[this.quality].iterations);
    step.patch.target.dispose();
    this.strokes = step.strokes;
    this.syncHistory();
  }

  clear() {
    if (this.gesture || this.replay || !this.strokes.length) return;
    this.ink.markBefore();
    this.pushUndo(this.ink.full);
    this.ink.clear();
    this.strokes = [];
    this.artworkId = null;
    this.syncHistory();
  }

  startReplay(speed: Speed = this.state.replay?.speed ?? 1, format?: VideoFormat): Promise<Blob | null> {
    if (!this.strokes.length || this.gesture || this.replay || this.recorder) return Promise.resolve(null);
    const replay = new Replay(this.strokes, speed, this.ink.takeCurrent(this.ink.full));
    this.replay = replay;
    this.ink.clear();
    this.held.release();
    const mime = format && videoMime(format);
    if (format && mime) {
      const r = this.ratio;
      const { paper } = this.state.layout;
      replay.recorder = new SheetRecorder(format, mime, paper.w * r, paper.h * r);
    }
    this.set({ replay: { progress: 0, speed, recording: !!replay.recorder } });
    return new Promise((resolve) => (this.replayDone = resolve));
  }
  private replayDone: ((video: Blob | null) => void) | null = null;

  setReplaySpeed(speed: Speed) {
    if (!this.replay || !this.state.replay) return;
    this.replay.speed = speed;
    this.set({ replay: { ...this.state.replay, speed } });
  }

  /** Ends the replay early or on completion and puts the finished sheet back. */
  stopReplay(completed = false) {
    const r = this.replay;
    if (!r) return;
    this.replay = null;
    this.dabs.reset();
    this.ink.clear();
    this.ink.restore(r.finished, 1);
    r.finished.target.dispose();
    this.held.release();
    this.sound.brush(0, 0, 0);
    this.set({ replay: null });
    const done = this.replayDone;
    this.replayDone = null;
    if (r.recorder && completed) r.recorder.finish().then((b) => done?.(b), () => done?.(null));
    else {
      r.recorder?.cancel();
      done?.(null);
    }
  }

  // ------------------------------------------------------------------ recording

  /** Films the whole desk with sound while the user writes. Resolves once stopped: true if a video was saved. */
  async record(): Promise<boolean> {
    const format = liveFormat();
    if (!format || this.recorder || this.replay || this.state.status !== 'ready') return false;
    const r = this.ratio;
    const { vw, vh } = this.state.layout;
    const recorder = new SheetRecorder(format, videoMime(format, true)!, vw * r, vh * r, this.sound.capture());
    this.recorder = recorder;
    this.recorded = 0;
    this.set({ recording: 0 });
    try {
      const blob = await recorder.done;
      if (!blob.size) return false;
      download(blob, fileName(format));
      return true;
    } finally {
      // Still set if the browser ended the recording by itself.
      if (this.recorder === recorder) this.stopRecording();
    }
  }

  stopRecording() {
    const r = this.recorder;
    if (!r) return;
    this.recorder = null;
    this.set({ recording: null });
    r.finish().catch(() => {}); // record() reports it
    this.refitBlank();
  }

  // ------------------------------------------------------------------ files

  exportPNG(): Promise<Blob> {
    return encodeImage(this.scene.snapshot(this.ink, this.snow, this.ink.tw, this.ink.th), 'image/png');
  }

  async downloadPNG() {
    download(await this.exportPNG(), fileName('png'));
  }

  async downloadVideo(format: VideoFormat): Promise<boolean> {
    const blob = await this.startReplay(1, format);
    if (!blob?.size) return false;
    download(blob, fileName(format));
    return true;
  }

  async save() {
    if (this.replay || !this.strokes.length) return;
    const { ink } = this;
    const id = (this.artworkId ??= crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
    // Read everything back first: the user may keep writing while this encodes.
    const strokes = [...this.strokes];
    const packed = ink.readPacked() as Uint8Array<ArrayBuffer>;
    const k = Math.min(1, 520 / Math.max(ink.w, ink.h));
    const thumb = this.scene.snapshot(ink, this.snow, Math.round(ink.w * k), Math.round(ink.h * k));
    this.dirty = true;
    await putArtwork({
      id,
      savedAt: Date.now(),
      w: ink.w,
      h: ink.h,
      paper: this.state.paper,
      strokes,
      state: { tw: ink.tw, th: ink.th, ...(await pack(packed)) },
      thumb: await encodeImage(thumb, 'image/jpeg', 0.88),
    });
  }

  async open(id: string) {
    this.stopRecording(); // the next sheet may have another shape
    const a: Artwork | undefined = await getArtwork(id);
    if (!a) throw new Error('Artwork not found');
    const data = await unpack(a.state);
    if (this.replay) this.stopReplay();
    this.gesture = null;
    this.held.drop();
    this.set({ paper: a.paper });
    this.newSheet({ w: a.w, h: a.h });
    this.ink.writePacked(data, a.state.tw, a.state.th);
    this.strokes = a.strokes;
    this.artworkId = a.id;
    const last = a.strokes.at(-1);
    this.epoch = performance.now() - (last ? last.start + strokeDuration(last) + 600 : 0);
    this.savePrefs();
    this.syncHistory();
  }

  /** Forgets the link to a saved copy, so the next save makes a new one. */
  detach(id: string) {
    if (this.artworkId === id) this.artworkId = null;
  }

  // ------------------------------------------------------------------ loop

  private get ratio() {
    return Math.min(devicePixelRatio || 1, QUALITY[this.quality].ratio);
  }

  /** What is being filmed, in CSS pixels. */
  private get shot(): Rect | null {
    const { paper, vw, vh } = this.state.layout;
    const replayed = this.replay?.recorder;
    if (replayed) return widen(paper, replayed.aspect);
    return this.recorder && widen({ x: 0, y: 0, w: vw, h: vh }, this.recorder.aspect);
  }

  /** What the canvas shows: the window, and any desk beyond it that the film needs. */
  private get view(): Rect {
    const { vw, vh } = this.state.layout;
    const window = { x: 0, y: 0, w: vw, h: vh };
    const { shot } = this;
    return shot ? union(window, shot) : window;
  }

  private get brushLook() {
    const { state, ink } = this;
    const { paper, vw, vh } = state.layout;
    const b = this.replay?.brush;
    const radius = b ? BRUSHES[b.stroke.brush].radius * b.stroke.scale : BRUSHES[state.brush].radius * this.brushScale;
    return {
      radius: (radius * paper.w) / ink.w,
      load: b ? b.load : state.load,
      water: b ? b.stroke.water : state.water,
      maxLength: Math.min(vw, vh) * 0.52,
    };
  }

  private quiet() {
    this.sound.stir(0);
    this.sound.brush(0, 0, 0);
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const elapsed = this.lastFrame ? (now - this.lastFrame) / 1000 : FRAME;
    this.lastFrame = now;
    const dt = Math.min(elapsed, 0.1);
    const q = QUALITY[this.quality];

    // Whole 60 Hz steps with a little slack, so 59.9 Hz displays do not stutter.
    this.backlog += dt;
    let steps = Math.floor(this.backlog * 60 + 0.25);
    this.backlog -= steps / 60;
    steps = Math.min(steps, 3);

    const g = this.gesture;
    let inkSteps = steps;
    if (g?.kind === 'write') {
      this.tickStroke(g.live, now);
      this.flush(g.live);
    } else if (this.replay) {
      inkSteps = steps * this.replay.speed;
      this.tickReplay(dt);
    }

    const busy =
      steps > 0 &&
      (this.ink.wet || this.fluid.active || this.snow.active || this.state.snow || !!g || !!this.replay || this.lift > 0);

    if (busy) {
      for (let i = 0; i < inkSteps; i++) this.ink.step(q.iterations);
      const l = this.state.layout;
      if (this.fluid.active && !l.stone.hidden) for (let i = 0; i < Math.min(steps, 2); i++) this.fluid.step();
      if (this.state.snow || this.snow.active) {
        const f = this.view;
        const a = this.toPaper(f.x, f.y);
        const b = this.toPaper(f.x + f.w, f.y + f.h);
        for (let i = 0; i < Math.min(steps, 2); i++) {
          this.snow.step(this.state.snow, this.ink, [a.x, a.y, b.x, b.y], q.flakes);
        }
      }
      this.lift += ((g?.kind === 'drag' ? 1 : 0) - this.lift) * 0.2;
      if (this.lift < 0.01) this.lift = 0;
    }
    if (g?.kind === 'stir' && this.state.load < 1) this.set({ load: Math.min(1, this.state.load + dt * 0.15) });
    this.sound.stir(this.stirSpeed);
    this.stirSpeed *= Math.exp(-dt * 7);
    if (this.stirSpeed < 0.01) this.stirSpeed = 0;

    if (this.held.update(elapsed, this.brushLook)) this.dirty = true;

    if (this.recorder) {
      // Film every frame, so pauses between strokes keep their length.
      this.dirty = true;
      this.recorded += elapsed;
      const seconds = Math.floor(this.recorded);
      if (seconds !== this.state.recording) this.set({ recording: seconds });
    }

    const rippling = now / 1000 - this.scene.drops[0].t < 3;
    if (busy || this.dirty || rippling) {
      this.dirty = false;
      this.render(now);
      this.watchSpeed(elapsed);
    } else {
      this.slow = { ema: FRAME, frames: 0 };
    }

    if (this.replay?.done) this.stopReplay(true);
  };

  private render(now: number) {
    const { canvas } = this;
    const { layout, water } = this.state;
    const ratio = this.ratio;
    const shot = this.shot;
    const frame = this.view;
    const w = Math.max(1, Math.round(frame.w * ratio));
    const h = Math.max(1, Math.round(frame.h * ratio));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    // Whatever only the video needs hangs over the edges of the window.
    const place = [frame.x, frame.y, frame.w, frame.h].map((v) => `${v}px`);
    if (place.join() !== this.placed) {
      this.placed = place.join();
      const [left, top, width, height] = place;
      Object.assign(canvas.style, { left, top, width, height });
    }
    const exporting = this.replay?.recorder;
    this.scene.render({
      layout, frame, ratio, canvasW: w, canvasH: h,
      ink: this.ink, snow: this.snow, fluid: this.fluid,
      dilute: water, light: this.light, time: now / 1000, lift: this.lift,
      hideStone: !!exporting,
      brush: this.held.pose,
    });
    if (shot) (exporting ?? this.recorder)?.capture(canvas, { ...shot, x: shot.x - frame.x, y: shot.y - frame.y }, ratio);
  }

  /** Keeps a resting brush alive: no pointer events arrive, but ink still pools under it. */
  private tickStroke(live: LiveStroke, now: number) {
    const t = now - live.t0 - 12;
    if (t > live.last.t + 9) this.addSample(live, { ...live.last, t });
    const { engine } = live;
    this.held.press = engine.press;
    this.sound.brush(engine.motion, engine.press, engine.dry);
    if (Math.abs(engine.load - this.state.load) > 0.004) this.set({ load: engine.load });
  }

  private tickReplay(dt: number) {
    const r = this.replay!;
    r.advance(dt * 1000, this.dabs);
    this.flush(null);
    const b = r.brush;
    if (b) {
      const { paper } = this.state.layout;
      const x = paper.x + (b.x / this.ink.w) * paper.w;
      this.held.hold(x, paper.y + (b.y / this.ink.h) * paper.h, b.press === null ? 'air' : 'paper');
      if (b.press !== null) this.held.press = b.press;
    } else this.held.release();
    const s = this.state.replay!;
    if (Math.abs(r.progress - s.progress) > 0.004 || (r.progress === 1 && s.progress !== 1)) {
      this.set({ replay: { ...s, progress: r.progress } });
    }
  }

  /** Trades resolution for frame rate when the GPU cannot keep up. */
  private watchSpeed(elapsed: number) {
    if (elapsed > 0.25) return; // tab switch or a one-off hitch
    const s = this.slow;
    s.ema += (elapsed - s.ema) * 0.06;
    if (++s.frames < 50 || s.ema < 1 / 45 || this.replay?.recorder) return;
    if (this.quality < QUALITY.length - 1) {
      this.quality++;
      this.slow = { ema: FRAME, frames: 0 };
    }
  }
}

function loadPrefs() {
  const prefs = { brush: 1 as BrushId, paper: 0 as PaperId, muted: false, collapsed: false, stirred: false };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS) ?? '{}');
    if ([0, 1, 2, 3].includes(raw.brush)) prefs.brush = raw.brush;
    if ([0, 1, 2].includes(raw.paper)) prefs.paper = raw.paper;
    prefs.muted = raw.muted === true;
    prefs.collapsed = raw.collapsed === true;
    prefs.stirred = raw.stirred === true;
  } catch {
    /* unreadable preferences fall back to defaults */
  }
  return prefs;
}
