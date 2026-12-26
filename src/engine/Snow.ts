import {
  createTarget, drawTo, PingPong, Program,
  type Formats, type GL, type Target,
} from '../gl/gl';
import * as S from '../gl/snow.glsl';
import type { InkPaper } from './InkPaper';

const MAX_FLAKES = 4200;
const STRIDE = 32;
const DT = 1 / 60;
/** Tallest snow cap, in paper units. */
const CAP = 11;

/** Falling flakes (transform feedback) and the caps they build on ink (a small GPU automaton). */
export class Snow {
  private field: PingPong;
  private surface: Target;
  private buffers: WebGLBuffer[];
  private vaos: WebGLVertexArrayObject[];
  private feedback: WebGLTransformFeedback;
  private cur = 0;
  private time = Math.random() * 100;
  private fade = 0;
  /** Seconds of melting left after the snow is switched off. */
  private linger = 0;
  private count = 0;

  static programs(gl: GL) {
    return {
      step: new Program(gl, 'snow.step', S.SNOW_STEP_FS),
      surface: new Program(gl, 'snow.surface', S.SNOW_SURFACE_FS),
      flakes: new Program(gl, 'snow.flakes', S.NULL_FS, S.FLAKE_STEP_VS, S.FLAKE_FEEDBACK),
      deposit: new Program(gl, 'snow.deposit', S.DEPOSIT_FS, S.DEPOSIT_VS),
      draw: new Program(gl, 'snow.draw', S.FLAKE_FS, S.FLAKE_VS),
    };
  }

  constructor(
    private gl: GL,
    formats: Formats,
    private p: ReturnType<typeof Snow.programs>,
    private w: number,
    private h: number,
  ) {
    this.field = new PingPong(gl, Math.round(w), Math.round(h), formats.rgba16f);
    this.surface = createTarget(gl, Math.round(w), Math.round(h), formats.rg16f);

    const init = new Float32Array(MAX_FLAKES * 8);
    for (let i = 0; i < MAX_FLAKES; i++) {
      init[i * 8 + 1] = -1000;
      init[i * 8 + 2] = Math.pow(Math.random(), 1.5);
      init[i * 8 + 3] = Math.random();
      init[i * 8 + 4] = 3;
    }
    this.buffers = [0, 1].map(() => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, init, gl.DYNAMIC_COPY);
      return b;
    });
    this.vaos = this.buffers.map((b) => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      for (let i = 0; i < 2; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, STRIDE, i * 16);
      }
      return vao;
    });
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.feedback = gl.createTransformFeedback()!;
    this.reset();
  }

  get active() {
    return this.fade > 0 || this.linger > 0;
  }
  get visibility() {
    return Math.max(this.fade, Math.min(1, this.linger));
  }
  get dusk() {
    return this.fade;
  }
  get tex() {
    return this.surface.tex;
  }

  /**
   * One fixed step. `bounds` is the visible desk in paper units, so flakes also drift past the
   * edges of the sheet.
   */
  step(on: boolean, ink: InkPaper, bounds: readonly number[], amount: number) {
    this.fade = Math.min(1, Math.max(0, this.fade + (on ? DT / 1.2 : -DT / 1.4)));
    this.linger = on ? 4 : Math.max(0, this.linger - DT);
    if (!this.active) {
      this.reset();
      return;
    }
    this.time += DT;
    const { gl, p } = this;
    const size = [this.w, this.h];
    const area = (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
    this.count = Math.min(MAX_FLAKES, Math.round((area / 420) * amount));

    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);

    // 1. Move flakes.
    p.flakes.use({
      uField: this.field.read.tex,
      uSurface: this.surface.tex,
      uInk: ink.inkTex,
      uSize: size,
      uBounds: bounds,
      uTime: this.time,
      uDt: DT,
      uSpawn: on,
    });
    // The last target may be one of the textures read here, which WebGL rejects as a feedback loop.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(this.vaos[this.cur]);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.feedback);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, this.buffers[1 - this.cur]);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, this.count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    this.cur = 1 - this.cur;

    // 2. Flakes that touched ink leave their mass behind. The field is sampled from the write
    //    copy because the read copy is the render target here.
    if (on) {
      p.deposit.use({ uSize: size, uCap: CAP, uGain: 0.085 / amount, uField: this.field.write.tex });
      gl.bindVertexArray(this.vaos[this.cur]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.field.read.fbo);
      gl.viewport(0, 0, this.field.w, this.field.h);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArrays(gl.POINTS, 0, this.count);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);

    // 3. Let it slump, climb and (when switched off) melt.
    p.step.use({
      uField: this.field.read.tex,
      uInk: ink.inkTex,
      uTexel: [1 / this.field.w, 1 / this.field.h],
      uCap: CAP,
      uMelt: on ? 0.00004 : 0.006,
    });
    drawTo(gl, this.field.write);
    this.field.swap();
    p.surface.use({ uField: this.field.read.tex });
    drawTo(gl, this.surface);
  }

  /** Draws flakes over the current framebuffer. Rect in device pixels. */
  draw(rect: readonly number[], res: readonly number[], pxPerUnit: number) {
    if (this.fade <= 0) return;
    const { gl } = this;
    this.p.draw.use({ uPaperRect: rect, uSize: [this.w, this.h], uRes: res, uPx: pxPerUnit, uFade: this.fade });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vaos[this.cur]);
    gl.drawArrays(gl.POINTS, 0, this.count);
    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  /** Forgets settled snow (used when the sheet is swapped or wiped). */
  reset() {
    this.field.clear();
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.surface.fbo);
    gl.clearColor(-1, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  dispose() {
    const { gl } = this;
    this.field.dispose();
    this.surface.dispose();
    this.buffers.forEach((b) => gl.deleteBuffer(b));
    this.vaos.forEach((v) => gl.deleteVertexArray(v));
    gl.deleteTransformFeedback(this.feedback);
  }
}
