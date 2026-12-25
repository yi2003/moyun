import { createTarget, drawTo, PingPong, Program, type Formats, type GL, type Target, type UniformValue } from '../gl/gl';
import * as S from '../gl/fluid.glsl';

const SIM = 256;
const DYE = 512;
const JACOBI = 20;
const DT = 1 / 60;

export interface Stir {
  /** Domain UVs of the segment travelled. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Seconds the segment took. */
  dt: number;
}

/** 256² Navier–Stokes solver for the ink in the stone, plus a ripple layer for the surface. */
export class Fluid {
  private vel: PingPong;
  private prs: PingPong;
  private dye: PingPong;
  private wave: PingPong;
  private div: Target;
  private curl: Target;
  private mask: Target;
  private p: Record<string, Program>;
  private pending: Stir[] = [];
  private phase = 0;
  /** Seconds of motion left before the surface is visually still. */
  private energy = 4;
  private primed = false;

  constructor(
    private gl: GL,
    f: Formats,
  ) {
    this.vel = new PingPong(gl, SIM, SIM, f.rg16f);
    this.prs = new PingPong(gl, SIM, SIM, f.r16f);
    this.wave = new PingPong(gl, SIM, SIM, f.rg16f);
    this.dye = new PingPong(gl, DYE, DYE, f.r16f);
    this.div = createTarget(gl, SIM, SIM, f.r16f);
    this.curl = createTarget(gl, SIM, SIM, f.r16f);
    this.mask = createTarget(gl, SIM, SIM, f.rgba8);
    this.p = {
      mask: new Program(gl, 'fluid.mask', S.MASK_FS),
      advect: new Program(gl, 'fluid.advect', S.ADVECT_FS),
      advectDye: new Program(gl, 'fluid.advectDye', S.ADVECT_DYE_FS),
      dyeInit: new Program(gl, 'fluid.dyeInit', S.DYE_INIT_FS),
      splat: new Program(gl, 'fluid.splat', S.SPLAT_FS),
      curl: new Program(gl, 'fluid.curl', S.CURL_FS),
      vorticity: new Program(gl, 'fluid.vorticity', S.VORTICITY_FS),
      divergence: new Program(gl, 'fluid.divergence', S.DIVERGENCE_FS),
      pressure: new Program(gl, 'fluid.pressure', S.PRESSURE_FS),
      gradient: new Program(gl, 'fluid.gradient', S.GRADIENT_FS),
      wave: new Program(gl, 'fluid.wave', S.WAVE_FS),
    };
  }

  get active() {
    return this.energy > 0;
  }

  get textures() {
    return { uDye: this.dye.read.tex, uWave: this.wave.read.tex, uPrs: this.prs.read.tex, uVel: this.vel.read.tex };
  }

  stir(s: Stir) {
    this.pending.push(s);
    this.energy = 7;
  }

  /** Advances one fixed 1/60 s step. */
  step() {
    const { gl, p } = this;
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    if (!this.primed) this.prime();
    this.energy -= DT;

    this.pass(p.advect, this.vel, { uVel: this.vel.read.tex, uSrc: this.vel.read.tex, uDt: DT, uDamp: 0.988 });
    this.applyStirs();

    this.pass(p.curl, this.curl, { uVel: this.vel.read.tex });
    this.pass(p.vorticity, this.vel, { uVel: this.vel.read.tex, uCurl: this.curl.tex, uStrength: 14, uDt: DT });
    this.pass(p.divergence, this.div, { uVel: this.vel.read.tex });
    for (let i = 0; i < JACOBI; i++) {
      this.pass(p.pressure, this.prs, { uPrs: this.prs.read.tex, uDiv: this.div.tex });
    }
    this.pass(p.gradient, this.vel, { uPrs: this.prs.read.tex, uVel: this.vel.read.tex });
    // Velocities are in simulation texels, so the dye pass keeps the simulation texel size too.
    this.pass(p.advectDye, this.dye, { uVel: this.vel.read.tex, uSrc: this.dye.read.tex, uDt: DT, uRelax: 0.0035 });
    this.pass(p.wave, this.wave, { uWave: this.wave.read.tex });
    this.pass(p.wave, this.wave, { uWave: this.wave.read.tex });
  }

  private applyStirs() {
    const { p } = this;
    for (const s of this.pending.splice(0)) {
      const dt = Math.max(s.dt, 1 / 240);
      let vx = ((s.x1 - s.x0) * SIM) / dt;
      let vy = ((s.y1 - s.y0) * SIM) / dt;
      const speed = Math.hypot(vx, vy);
      const cap = 700;
      if (speed > cap) {
        vx *= cap / speed;
        vy *= cap / speed;
      }
      const seg = [s.x0, s.y0, s.x1, s.y1];
      const k = Math.min(speed / cap, 1);
      this.phase += 0.35 + k * 0.5;
      this.pass(p.splat, this.vel, { uSrc: this.vel.read.tex, uSeg: seg, uValue: [vx * 0.32, vy * 0.32, 0], uRadius: 0.0022 });
      // Alternate dark and watery streaks: this is what makes the swirls legible in black ink.
      const streak = Math.sin(this.phase) * (0.1 + 0.32 * k) - 0.03;
      this.pass(p.splat, this.dye, { uSrc: this.dye.read.tex, uSeg: seg, uValue: [streak, 0, 0], uRadius: 0.0007 });
      this.pass(p.splat, this.wave, { uSrc: this.wave.read.tex, uSeg: seg, uValue: [0, -0.05 - 0.22 * k, 0], uRadius: 0.0006 });
    }
  }

  private prime() {
    this.primed = true;
    this.pass(this.p.mask, this.mask, {});
    this.pass(this.p.dyeInit, this.dye, {});
  }

  private pass(prog: Program, to: PingPong | Target, values: Record<string, UniformValue>) {
    prog.use({ uTexel: [1 / SIM, 1 / SIM], uMask: this.mask.tex, ...values });
    if (to instanceof PingPong) {
      drawTo(this.gl, to.write);
      to.swap();
    } else {
      drawTo(this.gl, to);
    }
  }
}
