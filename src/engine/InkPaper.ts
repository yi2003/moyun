import {
  blit, createTarget, createTexture, drawTo, PingPong, Program,
  type Formats, type GL, type PxRect, type Target,
} from '../gl/gl';
import * as S from '../gl/ink.glsl';
import { DAB_STRIDE, PAPERS, type DabBuffer, type PaperId } from './types';

const DT = 1 / 60;
/** Simulated steps after which any stamp is guaranteed dry, so its region can go to sleep. */
const LIFE = 60 * 7.5;
const MAX_DABS = 4096;
const BLEED_MARGIN = 34;

interface Region extends PxRect {
  born: number;
  until: number;
}

export interface Patch {
  target: Target;
  rect: PxRect;
  /** Step counter when the patch was taken; lets a restore catch up with the drying around it. */
  step: number;
}

/**
 * The sheet: wet/dry ink state plus the procedural paper it soaks into.
 * Only regions touched in the last few seconds are simulated. Outside them both ping-pong textures
 * hold identical, fully dry ink; every method here preserves that invariant.
 */
export class InkPaper {
  readonly tw: number;
  readonly th: number;
  private ink: PingPong;
  private before: Target;
  private paper: Target;
  private regions: Region[] = [];
  private stepCount = 0;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;

  static programs(gl: GL) {
    return {
      paper: new Program(gl, 'ink.paper', S.PAPER_FS),
      stamp: new Program(gl, 'ink.stamp', S.STAMP_FS, S.STAMP_VS),
      bleed: new Program(gl, 'ink.bleed', S.BLEED_FS),
      pack: new Program(gl, 'ink.pack', S.PACK_FS),
      unpack: new Program(gl, 'ink.unpack', S.UNPACK_FS),
    };
  }

  constructor(
    private gl: GL,
    private formats: Formats,
    private p: ReturnType<typeof InkPaper.programs>,
    /** Sheet size in paper units (CSS pixels when it was created). */
    readonly w: number,
    readonly h: number,
    /** Texels per paper unit. */
    readonly density: number,
    private kind: PaperId,
  ) {
    this.tw = Math.round(w * density);
    this.th = Math.round(h * density);
    this.ink = new PingPong(gl, this.tw, this.th, formats.rgba16f);
    this.before = createTarget(gl, this.tw, this.th, formats.rgba16f);
    this.paper = createTarget(gl, this.tw, this.th, formats.rgba8, formats.rgba8);

    this.vao = gl.createVertexArray()!;
    this.vbo = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_DABS * DAB_STRIDE * 4, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, DAB_STRIDE * 4, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    this.setPaper(kind);
  }

  get inkTex() {
    return this.ink.read.tex;
  }
  get albedoTex() {
    return this.paper.texs[0];
  }
  get propsTex() {
    return this.paper.texs[1];
  }
  get wet() {
    return this.regions.length > 0;
  }

  setPaper(kind: PaperId) {
    this.kind = kind;
    const { gl } = this;
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    this.p.paper.use({ uSize: [this.w, this.h], uKind: kind });
    drawTo(gl, this.paper);
  }

  /** Presses the buffered footprints into the wet layer. */
  stamp(dabs: DabBuffer) {
    if (!dabs.count) return;
    this.wake(this.toTexels(dabs.x0, dabs.y0, dabs.x1, dabs.y1, BLEED_MARGIN));
    const { gl } = this;
    this.p.stamp.use({ uSize: [this.w, this.h], uProps: this.propsTex });
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.ink.read.fbo);
    gl.viewport(0, 0, this.tw, this.th);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    for (let i = 0; i < dabs.count; i += MAX_DABS) {
      const n = Math.min(MAX_DABS, dabs.count - i);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dabs.data, i * DAB_STRIDE, n * DAB_STRIDE);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    }
    gl.bindVertexArray(null);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }

  /** One fixed 1/60 s step of bleeding and drying. */
  step(iterations: number) {
    if (!this.regions.length) return;
    this.stepCount++;
    for (let i = 0; i < iterations; i++) this.bleed(this.regions, iterations, i);
    const expired = this.regions.filter((r) => r.until <= this.stepCount);
    if (expired.length) {
      this.regions = this.regions.filter((r) => r.until > this.stepCount);
      for (const r of expired) blit(this.gl, this.ink.read, r, this.ink.write, r.x, r.y);
    }
  }

  private bleed(rects: readonly PxRect[], iterations: number, phase: number) {
    const { gl } = this;
    const preset = PAPERS[this.kind];
    // Alternating strides keep the lattice from decoupling and make spread independent of density.
    const base = Math.max(1, Math.round(this.density * (iterations > 1 ? 1 : 1.4)));
    this.p.bleed.use({
      uInk: this.ink.read.tex,
      uProps: this.propsTex,
      uTexel: [1 / this.tw, 1 / this.th],
      uStride: base + ((phase + this.stepCount) & 1),
      uRate: preset.rate,
      uGate: preset.gate,
      uMobility: preset.mobility,
      uDt: DT / iterations,
      uDry: preset.dry,
    });
    gl.enable(gl.SCISSOR_TEST);
    for (const r of rects) {
      gl.scissor(r.x, r.y, r.w, r.h);
      drawTo(gl, this.ink.write);
    }
    gl.disable(gl.SCISSOR_TEST);
    this.ink.swap();
  }

  private wake(rect: PxRect) {
    if (rect.w <= 0 || rect.h <= 0) return;
    const until = this.stepCount + LIFE;
    const last = this.regions.at(-1);
    // Grow the current region while the brush keeps moving nearby; otherwise start a new one.
    if (last && this.stepCount - last.born < 24) {
      const x = Math.min(last.x, rect.x);
      const y = Math.min(last.y, rect.y);
      last.w = Math.max(last.x + last.w, rect.x + rect.w) - x;
      last.h = Math.max(last.y + last.h, rect.y + rect.h) - y;
      last.x = x;
      last.y = y;
      last.until = until;
      return;
    }
    const next = { ...rect, born: this.stepCount, until };
    // A region swallowed by the new one no longer needs its own pass.
    this.regions = this.regions.filter((r) => !contains(next, r));
    this.regions.push(next);
  }

  toTexels(x0: number, y0: number, x1: number, y1: number, margin: number): PxRect {
    const d = this.density;
    const x = Math.max(0, Math.floor((x0 - margin) * d));
    const y = Math.max(0, Math.floor((y0 - margin) * d));
    return {
      x,
      y,
      w: Math.min(this.tw, Math.ceil((x1 + margin) * d)) - x,
      h: Math.min(this.th, Math.ceil((y1 + margin) * d)) - y,
    };
  }

  get full(): PxRect {
    return { x: 0, y: 0, w: this.tw, h: this.th };
  }

  /** Remembers the whole sheet, so a finished stroke can keep just the part it covered. */
  markBefore() {
    blit(this.gl, this.ink.read, this.full, this.before, 0, 0);
    this.beforeStep = this.stepCount;
  }
  private beforeStep = 0;

  takeBefore(rect: PxRect): Patch {
    return this.copy(this.before, rect, this.beforeStep);
  }

  takeCurrent(rect: PxRect): Patch {
    return this.copy(this.ink.read, rect, this.stepCount);
  }

  private copy(src: Target, rect: PxRect, step: number): Patch {
    const target = createTarget(this.gl, rect.w, rect.h, this.formats.rgba16f);
    blit(this.gl, src, rect, target, 0, 0);
    return { target, rect, step };
  }

  /** Puts a patch back and lets it dry for as long as it was away, so no wet seam appears. */
  restore(patch: Patch, iterations: number) {
    const { target, rect } = patch;
    const src = { x: 0, y: 0, w: rect.w, h: rect.h };
    blit(this.gl, target, src, this.ink.read, rect.x, rect.y);
    blit(this.gl, target, src, this.ink.write, rect.x, rect.y);
    const missed = Math.min(this.stepCount - patch.step, LIFE);
    const budget = Math.floor(9e7 / (rect.w * rect.h * iterations));
    const steps = Math.min(missed, Math.max(budget, 12));
    for (let i = 0; i < steps * iterations; i++) this.bleed([rect], iterations, i);
    // Regions other than this rect skipped those swaps; re-sync both textures everywhere.
    blit(this.gl, this.ink.read, rect, this.ink.write, rect.x, rect.y);
    this.regions.push({ ...rect, born: -LIFE, until: this.stepCount + LIFE });
  }

  clear() {
    this.ink.clear();
    this.regions = [];
  }

  /** Reads back all pigment as 16-bit values in the first two bytes of each texel. */
  readPacked(): Uint8Array {
    const { gl } = this;
    const t = createTarget(gl, this.tw, this.th, this.formats.rgba8);
    gl.disable(gl.BLEND);
    this.p.pack.use({ uInk: this.inkTex });
    drawTo(gl, t);
    const rgba = new Uint8Array(this.tw * this.th * 4);
    gl.readPixels(0, 0, this.tw, this.th, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    t.dispose();
    const out = new Uint8Array(this.tw * this.th * 2);
    // Planar high/low bytes compress far better than interleaved ones.
    const n = this.tw * this.th;
    for (let i = 0; i < n; i++) {
      out[i] = rgba[i * 4];
      out[n + i] = rgba[i * 4 + 1];
    }
    return out;
  }

  writePacked(planar: Uint8Array, tw: number, th: number) {
    const { gl } = this;
    const n = tw * th;
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      rgba[i * 4] = planar[i];
      rgba[i * 4 + 1] = planar[n + i];
    }
    const tex = createTexture(gl, tw, th, this.formats.rgba8, gl.NEAREST, gl.CLAMP_TO_EDGE);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    this.p.unpack.use({ uPacked: tex });
    drawTo(gl, this.ink.read);
    drawTo(gl, this.ink.write);
    gl.deleteTexture(tex);
    this.regions = [];
  }

  dispose() {
    this.ink.dispose();
    this.before.dispose();
    this.paper.dispose();
    this.gl.deleteBuffer(this.vbo);
    this.gl.deleteVertexArray(this.vao);
  }
}

function contains(a: PxRect, b: PxRect) {
  return a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
}
