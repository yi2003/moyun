import {
  createTarget, drawRect, drawTo, Program, RECT_VS,
  type Formats, type GL, type Target,
} from '../gl/gl';
import * as S from '../gl/scene.glsl';
import { BRUSH_FS } from '../gl/brush.glsl';
import { PAPER_VIEW_FS } from '../gl/ink.glsl';
import type { Fluid } from './Fluid';
import type { BrushPose } from './HeldBrush';
import type { InkPaper } from './InkPaper';
import { DISH_RADIUS, STONE_HALF, type Layout, type Rect } from './layout';
import type { Snow } from './Snow';

export interface Drop {
  x: number;
  y: number;
  t: number;
}

/** Composites desk, sheet, inkstone, dish, brush and flakes onto the canvas. */
export class Scene {
  private p: { desk: Program; copy: Program; paper: Program; stone: Program; dish: Program; brush: Program };
  private desk: Target | null = null;
  private deskKey = '';
  readonly drops: Drop[] = Array.from({ length: 4 }, () => ({ x: 0, y: 0, t: -100 }));

  constructor(
    private gl: GL,
    private formats: Formats,
  ) {
    this.p = {
      desk: new Program(gl, 'scene.desk', S.DESK_FS),
      copy: new Program(gl, 'scene.copy', S.COPY_FS),
      paper: new Program(gl, 'scene.paper', PAPER_VIEW_FS, RECT_VS),
      stone: new Program(gl, 'scene.stone', S.STONE_FS, RECT_VS),
      dish: new Program(gl, 'scene.dish', S.DISH_FS, RECT_VS),
      brush: new Program(gl, 'scene.brush', BRUSH_FS, RECT_VS),
    };
  }

  drop(x: number, y: number, t: number) {
    this.drops.pop();
    this.drops.unshift({ x, y, t });
  }

  render(opts: {
    layout: Layout;
    /** Part of the desk the canvas shows, CSS pixels. */
    frame: Rect;
    /** Canvas pixels per CSS pixel. */
    ratio: number;
    canvasW: number;
    canvasH: number;
    ink: InkPaper;
    snow: Snow;
    fluid: Fluid;
    dilute: number;
    light: readonly [number, number];
    time: number;
    lift: number;
    hideStone: boolean;
    brush: BrushPose | null;
  }) {
    const { gl, p } = this;
    const { layout: l, frame: f, ratio, canvasW, canvasH, ink, snow, dilute } = opts;
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    this.updateDesk(l, f, canvasW, canvasH);

    const dusk = snow.dusk;
    p.copy.use({ uTex: this.desk!.tex, uTint: [1 - 0.34 * dusk, 1 - 0.28 * dusk, 1 - 0.16 * dusk] });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasW, canvasH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const res = [canvasW, canvasH];
    const rect = [(l.paper.x - f.x) * ratio, (l.paper.y - f.y) * ratio, l.paper.w * ratio, l.paper.h * ratio];
    this.drawPaper(ink, snow, rect, res, 1, opts.light);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (!l.stone.hidden && !opts.hideStone) {
      const s = l.stone.scale * ratio;
      const hw = ((l.stone.turned ? STONE_HALF.h : STONE_HALF.w) + 60) * s;
      const hh = ((l.stone.turned ? STONE_HALF.w : STONE_HALF.h) + 60) * s;
      const cx = (l.stone.cx - f.x) * ratio;
      const cy = (l.stone.cy - f.y) * ratio;
      p.stone.use({
        ...opts.fluid.textures,
        uRect: [cx - hw, cy - hh, hw * 2, hh * 2],
        uRes: res,
        uFlip: 1,
        uCenter: [cx, cy],
        uScale: s,
        uTurned: l.stone.turned ? 1 : 0,
        uDilute: dilute,
        uDusk: dusk,
        uLift: opts.lift,
      });
      drawRect(gl);

      const ds = l.dish.scale * ratio;
      const r = (DISH_RADIUS + 28) * ds;
      const dx = (l.dish.cx - f.x) * ratio;
      const dy = (l.dish.cy - f.y) * ratio;
      const d = this.drops.map((q) => [q.x, q.y, q.t]);
      p.dish.use({
        uRect: [dx - r, dy - r, r * 2, r * 2],
        uRes: res,
        uFlip: 1,
        uCenter: [dx, dy],
        uScale: ds,
        uTime: opts.time,
        uDilute: dilute,
        uDusk: dusk,
        uDrop0: d[0],
        uDrop1: d[1],
        uDrop2: d[2],
        uDrop3: d[3],
      });
      drawRect(gl);
    }
    if (opts.brush) this.drawBrush(opts.brush, f, ratio, res, dusk);
    gl.disable(gl.BLEND);
    snow.draw(rect, res, rect[2] / ink.w);
  }

  private drawBrush(b: BrushPose, f: Rect, ratio: number, res: number[], dusk: number) {
    const reach = Math.min(b.length, 250);
    const xs = [0, b.axis[0] * b.length, b.shadowAxis[0] * reach];
    const ys = [0, b.axis[1] * b.length, b.shadowAxis[1] * reach];
    const m = b.tuft.half * 2.4 + b.height + 26;
    const [gx, gy] = [b.ground[0] - f.x, b.ground[1] - f.y];
    const x = gx + Math.min(...xs) - m;
    const y = gy + Math.min(...ys) - m;
    const w = gx + Math.max(...xs) + m - x;
    const h = gy + Math.max(...ys) + m - y;
    this.p.brush.use({
      uRect: [x * ratio, y * ratio, w * ratio, h * ratio],
      uRes: res,
      uFlip: 1,
      uRatio: ratio,
      uGround: [gx, gy],
      uTip: [b.tip[0] - f.x, b.tip[1] - f.y],
      uAxis: b.axis,
      uShadowAxis: b.shadowAxis,
      uDrag: b.drag,
      uTuft: [b.tuft.length, b.tuft.half, b.tuft.bound, b.shaft],
      uHandle: [b.ferrule, b.length],
      uState: [b.load, b.water, b.press, b.contact],
      uSink: [b.sink, b.murk],
      uHeight: b.height,
      uAlpha: b.alpha,
      uDusk: dusk,
    });
    drawRect(this.gl);
  }

  private drawPaper(
    ink: InkPaper, snow: Snow, rect: number[], res: number[], flip: 1 | -1, light: readonly [number, number],
  ) {
    this.p.paper.use({
      uInk: ink.inkTex,
      uAlbedo: ink.albedoTex,
      uProps: ink.propsTex,
      uSnow: snow.tex,
      uRect: rect,
      uRes: res,
      uFlip: flip,
      uSize: [ink.w, ink.h],
      uInkTexel: [1 / ink.tw, 1 / ink.th],
      uLight: light,
      uSnowOn: snow.visibility,
      uDusk: snow.dusk * 0.85,
    });
    drawRect(this.gl);
  }

  /** Renders just the sheet and returns its pixels, top row first. */
  snapshot(ink: InkPaper, snow: Snow, w: number, h: number): ImageData {
    const { gl } = this;
    const t = createTarget(gl, w, h, this.formats.rgba8);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, w, h);
    this.drawPaper(ink, snow, [0, 0, w, h], [w, h], -1, [0, 0]);
    const image = new ImageData(w, h);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(image.data.buffer));
    t.dispose();
    return image;
  }

  private updateDesk(l: Layout, f: Rect, w: number, h: number) {
    const key = [w, h, f.x, f.y, f.w, f.h, l.vw, l.vh, l.paper.x, l.paper.y, l.paper.w, l.paper.h].join();
    if (key === this.deskKey) return;
    this.deskKey = key;
    if (!this.desk || this.desk.w !== w || this.desk.h !== h) {
      this.desk?.dispose();
      this.desk = createTarget(this.gl, w, h, this.formats.rgba8);
    }
    this.p.desk.use({
      uView: [l.vw, l.vh],
      uFrame: [f.x, f.y, f.w, f.h],
      uPaper: [l.paper.x, l.paper.y, l.paper.w, l.paper.h],
    });
    drawTo(this.gl, this.desk);
  }
}
