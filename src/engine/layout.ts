export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Everything in CSS pixels, y down. */
export interface Layout {
  vw: number;
  vh: number;
  portrait: boolean;
  /** Area the sheet may occupy. */
  area: Rect;
  paper: Rect;
  stone: { cx: number; cy: number; scale: number; turned: boolean; hidden: boolean };
  dish: { cx: number; cy: number; scale: number };
}

/** Stone body half-size in stone units; must match sdStone(). */
export const STONE_HALF = { w: 112, h: 150 };
export const DISH_RADIUS = 40;

/** Height the toolbar needs, matching its CSS. */
export const TOOLBAR = { wide: 72, compact: 116 };

export function isPortrait(vw: number, vh: number) {
  return vw < 760 && vh > vw;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * @param aspect sheet aspect ratio to preserve, or null to fill the available area
 * @param drag user offset of the inkstone group
 */
export function computeLayout(
  vw: number,
  vh: number,
  collapsed: boolean,
  drag: { x: number; y: number },
  aspect: number | null,
): Layout {
  const portrait = isPortrait(vw, vh);
  const m = portrait ? 12 : clamp(Math.min(vw, vh) * 0.028, 10, 28);
  const bar = portrait ? TOOLBAR.compact : TOOLBAR.wide;
  const areaH = vh - m - bar;
  let area: Rect;
  let stone: Layout['stone'];
  let dish: Layout['dish'];

  if (portrait) {
    const scale = clamp(vw / 390, 0.8, 1.35) * 0.56;
    const strip = STONE_HALF.w * 2 * scale + 22;
    area = { x: m, y: m, w: vw - 2 * m, h: areaH - (collapsed ? 6 : strip) };
    const group = STONE_HALF.h * 2 * scale + 22 + DISH_RADIUS * 2 * scale * 1.2;
    const left = (vw - group) / 2;
    const cy = vh - bar - strip / 2 + 3;
    stone = { cx: left + STONE_HALF.h * scale, cy, scale, turned: true, hidden: collapsed };
    dish = { cx: left + group - DISH_RADIUS * scale * 1.2, cy, scale: scale * 1.2 };
  } else {
    const scale = clamp(Math.min(vw / 1350, areaH / 460), 0.5, 1.15);
    const col = STONE_HALF.w * 2 * scale + m * 1.6;
    area = { x: m, y: m, w: vw - 2 * m - (collapsed ? 0 : col), h: areaH };
    const cx = vw - m - STONE_HALF.w * scale;
    const total = (STONE_HALF.h * 2 + 26 + DISH_RADIUS * 2) * scale;
    const top = m + (areaH - total) / 2;
    stone = { cx, cy: top + STONE_HALF.h * scale, scale, turned: false, hidden: collapsed };
    dish = { cx, cy: top + total - DISH_RADIUS * scale, scale };
  }

  // Keep a graspable part of the stone on screen wherever it was dragged.
  const dx = clamp(stone.cx + drag.x, 40, vw - 40) - stone.cx;
  const dy = clamp(stone.cy + drag.y, 40, vh - 40) - stone.cy;
  stone.cx += dx;
  stone.cy += dy;
  dish.cx += dx;
  dish.cy += dy;

  let paper = area;
  if (aspect) {
    const w = Math.min(area.w, area.h * aspect);
    const h = w / aspect;
    paper = { x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) / 2, w, h };
  }
  return { vw, vh, portrait, area, paper, stone, dish };
}

/** The smallest rectangle of the given aspect ratio around `r`, with the same centre. */
export function widen(r: Rect, aspect: number): Rect {
  const w = Math.max(r.w, r.h * aspect);
  const h = Math.max(r.h, r.w / aspect);
  return { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h };
}

/** Both rectangles, out to whole pixels. */
export function union(a: Rect, b: Rect): Rect {
  // The slack keeps rounding errors from adding a pixel.
  const x = Math.min(a.x, Math.floor(b.x + 1e-3));
  const y = Math.min(a.y, Math.floor(b.y + 1e-3));
  const x1 = Math.max(a.x + a.w, Math.ceil(b.x + b.w - 1e-3));
  const y1 = Math.max(a.y + a.h, Math.ceil(b.y + b.h - 1e-3));
  return { x, y, w: x1 - x, h: y1 - y };
}

/** Matches sdBasin() in GLSL: negative inside the carved well. Input in stone units. */
export function basinDistance(x: number, y: number): number {
  const hall = Math.hypot(x, y - 32) - 84;
  const qx = Math.abs(x) - 80 + 26;
  const qy = Math.abs(y + 84) - 32 + 26;
  const pool = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - 26;
  const h = clamp(0.5 + (0.5 * (pool - hall)) / 26, 0, 1);
  return pool * (1 - h) + hall * h - 26 * h * (1 - h);
}

/** Screen point -> stone units, undoing the quarter turn used in portrait. */
export function toStone(l: Layout, x: number, y: number) {
  const px = (x - l.stone.cx) / l.stone.scale;
  const py = (y - l.stone.cy) / l.stone.scale;
  return l.stone.turned ? { x: py, y: px } : { x: px, y: py };
}
