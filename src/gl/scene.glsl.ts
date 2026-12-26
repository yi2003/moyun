import { NOISE, STONE_SDF } from './common.glsl';
import { DOMAIN } from './fluid.glsl';

/** Dark walnut desk with the sheet's contact shadow. Rendered once per layout into a texture. */
export const DESK_FS = `${NOISE}
in vec2 vUv;
out vec4 o;
uniform vec2 uView;
/** Part of the desk to draw; reaches past the view when a video needs more of it. */
uniform vec4 uFrame;
uniform vec4 uPaper;

float sdBox(vec2 p, vec2 b) {
  vec2 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}

void main() {
  vec2 p = uFrame.xy + vUv * uFrame.zw;
  float plankH = 176.0;
  float row = floor((p.y + 60.0) / plankH);
  float fy = mod(p.y + 60.0, plankH);
  vec2 q = vec2(p.x + row * 731.0, p.y + row * 97.0);

  // Cathedral grain: stretched noise warping concentric growth rings.
  float warp = fbm(vec2(q.x / 420.0, q.y / 60.0));
  float rings = sin((q.y / 11.0 + warp * 15.0) + 2.6 * fbm(vec2(q.x / 190.0, q.y / 34.0)));
  float fineG = fbm(vec2(q.x / 46.0, q.y / 1.7));
  float pores = smoothstep(0.62, 0.86, vnoise(vec2(q.x / 21.0, q.y / 0.95)));
  float tone = 0.5 + 0.19 * rings + 0.42 * (fineG - 0.5) + 0.16 * (hash12(vec2(row, 3.0)) - 0.5);

  vec3 col = mix(vec3(0.080, 0.042, 0.025), vec3(0.268, 0.150, 0.086), clamp(tone, 0.0, 1.0));
  col *= 1.0 - 0.34 * pores;
  float seam = min(fy, plankH - fy);
  col *= mix(0.32, 1.0, smoothstep(0.0, 1.7, seam));
  col += vec3(0.05, 0.03, 0.018) * smoothstep(3.4, 1.8, abs(fy - 2.6)) * 0.4;

  // Warm lamp from the upper left, lacquer sheen following the grain.
  vec2 l = (p - vec2(uView.x * 0.22, uView.y * 0.05)) / max(uView.x, uView.y);
  float lamp = exp(-dot(l, l) * 2.2);
  col *= 0.48 + 0.95 * lamp;
  col += vec3(0.16, 0.10, 0.055) * pow(lamp, 5.0) * (0.35 + 0.5 * fineG);

  float d = sdBox(p - uPaper.xy - uPaper.zw * 0.5 - vec2(5.0, 8.0), uPaper.zw * 0.5 - 2.0);
  col *= 1.0 - 0.62 * exp(-max(d, 0.0) / 13.0);
  float d2 = sdBox(p - uPaper.xy - uPaper.zw * 0.5 - vec2(1.0, 1.5), uPaper.zw * 0.5);
  col *= 1.0 - 0.5 * exp(-max(d2, 0.0) / 2.4);
  col += (hash12(p * 1.37) - 0.5) * 0.012;
  o = vec4(col, 1.0);
}`;

export const COPY_FS = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform vec3 uTint;
void main() { o = vec4(texture(uTex, vec2(vUv.x, 1.0 - vUv.y)).rgb * uTint, 1.0); }`;

/** Lattice window reflected by every wet surface. e = reflection direction (xy). */
const WINDOW = `
vec3 window(vec2 e) {
  vec2 w = (e - vec2(-0.30, -0.36)) * mat2(0.97, 0.22, -0.22, 0.97) / vec2(0.25, 0.30);
  float pane = smoothstep(1.06, 0.92, max(abs(w.x), abs(w.y)));
  vec2 c = abs(fract((w * 0.5 + 0.5) * vec2(3.0, 4.0)) - 0.5);
  float bars = smoothstep(0.47, 0.41, max(c.x, c.y));
  vec3 sky = mix(vec3(1.0, 0.95, 0.86), vec3(0.78, 0.88, 1.0), w.y * 0.5 + 0.5);
  float glow = exp(-dot(w, w) * 0.42);
  return sky * (pane * bars * 0.95 + glow * 0.13);
}`;

/** Slate inkstone with live ink. Rendered through RECT_VS with premultiplied alpha. */
export const STONE_FS = `${NOISE}${STONE_SDF}${WINDOW}
in vec2 vUv;
in vec2 vPx;
out vec4 o;
uniform sampler2D uDye, uWave, uPrs, uVel;
uniform vec2 uCenter;
uniform float uScale, uTurned, uDilute, uDusk, uLift;

/** Carved relief of the slab, in stone units. */
float relief(vec2 p, float dO, float dB) {
  float h = 7.0 * smoothstep(0.0, 9.0, -dO) + 2.0 * smoothstep(0.0, 26.0, -dO);
  h += 2.6 * exp(-pow((dB - 7.0) / 4.0, 2.0));
  h -= 1.7 * exp(-pow((dO + 11.5) / 1.0, 2.0));
  h -= 13.0 * smoothstep(2.5, -7.0, dB);
  h += (fbm(p * 0.30) - 0.5) * 1.1 + (vnoise(p * 1.6) - 0.5) * 0.22;
  // Two cloud scrolls cut into the shoulders where the pool narrows into the hall.
  vec2 s = vec2(abs(p.x) - 93.0, p.y + 34.0);
  float a = atan(s.y, s.x), r = length(s);
  float scroll = abs(fract((r - a * 1.05) / 6.6) - 0.5) * 6.6;
  h -= 1.3 * smoothstep(1.5, 0.4, scroll) * smoothstep(12.0, 10.0, r) * smoothstep(3.0, 6.0, dB);
  return h;
}

void main() {
  vec2 p = (vPx - uCenter) / uScale;
  if (uTurned > 0.5) p = vec2(p.y, p.x);
  float px = 1.0 / uScale;
  float dO = sdStone(p) + (vnoise(p * 0.13) - 0.5) * 1.6;
  float dB = sdBasin(p);

  float body = smoothstep(px, -px, dO);
  vec2 off = vec2(7.0, 11.0) * (1.0 + uLift);
  if (uTurned > 0.5) off = off.yx;
  float ds = sdStone(p - off);
  float shadow = 0.60 * exp(-max(ds, 0.0) / (10.0 + 8.0 * uLift)) * smoothstep(60.0, 20.0, dO);
  if (body <= 0.0) { o = vec4(0.0, 0.0, 0.0, shadow); return; }

  vec2 e = vec2(0.7, 0.0);
  float h0 = relief(p, dO, dB);
  float hx = relief(p + e.xy, sdStone(p + e.xy), sdBasin(p + e.xy)) - relief(p - e.xy, sdStone(p - e.xy), sdBasin(p - e.xy));
  float hy = relief(p + e.yx, sdStone(p + e.yx), sdBasin(p + e.yx)) - relief(p - e.yx, sdStone(p - e.yx), sdBasin(p - e.yx));
  vec3 n = normalize(vec3(-hx, -hy, 2.0));
  if (uTurned > 0.5) n.xy = n.yx;
  vec3 L = normalize(vec3(-0.50, -0.62, 0.72));
  vec3 H = normalize(L + vec3(0, 0, 1));

  // Duan slate: blue-violet ground, drifting cloud figure, a few silver veins.
  float figure = fbm(p * 0.022 + 3.0);
  float speck = vnoise(p * 1.1);
  vec3 slate = mix(vec3(0.115, 0.122, 0.150), vec3(0.205, 0.188, 0.212), figure);
  slate = mix(slate, vec3(0.17, 0.21, 0.20), smoothstep(0.5, 0.75, fbm(p * 0.035 + 20.0)) * 0.6);
  float vein = abs(fbm(p * 0.018 + vec2(7.0, 1.0)) - 0.47);
  slate += vec3(0.20, 0.21, 0.23) * smoothstep(0.0065, 0.0, vein) * 0.35 * speck;
  slate *= 0.86 + 0.28 * speck;
  float diff = max(dot(n, L), 0.0);
  float spec = pow(max(dot(n, H), 0.0), 26.0);
  float ao = mix(0.35, 1.0, smoothstep(-9.0, 5.0, dB));
  vec3 col = slate * (0.24 + 1.12 * diff) * ao + vec3(0.62, 0.64, 0.68) * spec * 0.17 * ao;

  // Ink surface, slightly below the lip.
  float level = -4.5;
  float inkMask = smoothstep(level + px, level - px, dB);
  if (inkMask > 0.0) {
    vec2 uv = p / ${DOMAIN}.0 + 0.5;
    const float T = 1.0 / 256.0;
    vec2 dx = vec2(T * 1.5, 0), dy = vec2(0, T * 1.5);
    #define SURF(q) (texture(uWave, q).x * 1.25 + texture(uPrs, q).x * 0.0075 + texture(uDye, q).x * 0.16)
    vec2 g = vec2(SURF(uv + dx) - SURF(uv - dx), SURF(uv + dy) - SURF(uv - dy));
    // Meniscus: the film climbs the last few pixels of the carved wall.
    vec2 gb = vec2(sdBasin(p + e.xy) - sdBasin(p - e.xy), sdBasin(p + e.yx) - sdBasin(p - e.yx)) / 1.4;
    float climb = exp((dB - level) / 2.6);
    g += gb * climb * 1.5;
    if (uTurned > 0.5) g = g.yx;
    vec3 ni = normalize(vec3(-g * 1.5, 1.0));

    float c = texture(uDye, uv).x;
    vec2 vel = texture(uVel, uv).xy;
    // Watery streaks are pale smoke; full-strength ink is almost black.
    float thick = clamp(c - uDilute * 0.62, 0.0, 1.2);
    vec3 pale = mix(vec3(0.150, 0.158, 0.185), vec3(0.30, 0.31, 0.33), uDilute);
    vec3 inkCol = mix(pale, vec3(0.010, 0.010, 0.014), smoothstep(0.08, 0.86, thick));
    // The hall shelves up towards the bottom, where thin ink lets the slate through.
    float depth = mix(0.62, 1.0, smoothstep(100.0, -20.0, p.y)) * mix(1.0, 0.62, uDilute);
    vec3 bed = slate * (0.55 + 0.4 * diff);
    vec3 liquid = mix(bed, inkCol, clamp(depth + 0.3 * thick, 0.0, 1.0));

    vec2 place = (vPx - uCenter) / uScale / 150.0;
    vec3 R = reflect(vec3(0, 0, -1), ni);
    vec2 env = R.xy * 1.05 + place * 0.52;
    float fres = 0.55 + 0.45 * pow(1.0 - ni.z, 2.0);
    liquid += window(env) * fres * 0.80;
    liquid += vec3(1.0, 0.96, 0.88) * pow(max(dot(ni, H), 0.0), 140.0) * 0.75;
    liquid += vec3(0.30, 0.36, 0.46) * smoothstep(0.02, 0.5, length(ni.xy)) * 0.20;
    liquid += vec3(0.05, 0.055, 0.07) * clamp(length(vel) / 260.0, 0.0, 1.0);
    // Shadow the wall casts on the ink.
    float wall = smoothstep(0.0, 14.0, -(sdBasin(p + (uTurned > 0.5 ? vec2(-7.0, -5.0) : vec2(-5.0, -7.0))) - level));
    liquid *= mix(0.42, 1.0, wall);
    col = mix(col, liquid, inkMask);
  }
  col *= mix(vec3(1.0), vec3(0.74, 0.80, 0.90), uDusk);
  float alpha = max(body, shadow);
  o = vec4(col * body, alpha);
}`;

/** Celadon water dish; ripples are analytic, from the last few drops. */
export const DISH_FS = `${NOISE}${WINDOW}
in vec2 vUv;
in vec2 vPx;
out vec4 o;
uniform vec2 uCenter;
uniform float uScale, uTime, uDilute, uDusk;
uniform vec3 uDrop0, uDrop1, uDrop2, uDrop3;

float ripple(vec2 p, vec3 d) {
  float age = uTime - d.z;
  if (age < 0.0 || age > 3.0) return 0.0;
  float r = length(p - d.xy), front = age * 46.0;
  return sin((r - front) * 0.62) * exp(-pow((r - front * 0.72) / 11.0, 2.0)) * exp(-age * 1.7);
}
float surface(vec2 p) {
  return ripple(p, uDrop0) + ripple(p, uDrop1) + ripple(p, uDrop2) + ripple(p, uDrop3);
}

void main() {
  vec2 p = (vPx - uCenter) / uScale;
  float r = length(p), px = 1.0 / uScale;
  float body = smoothstep(px, -px, r - 40.0);
  float shadow = 0.55 * exp(-max(length(p - vec2(5.0, 8.0)) - 39.0, 0.0) / 9.0) * smoothstep(66.0, 50.0, r);
  if (body <= 0.0) { o = vec4(0.0, 0.0, 0.0, shadow); return; }

  vec2 dir = p / max(r, 1e-3);
  float rim = (r - 36.0) / 4.0;
  vec3 n = r > 32.0 ? normalize(vec3(dir * rim * 1.1, 1.0)) : normalize(vec3(-dir * r / 46.0, 1.0));
  vec3 L = normalize(vec3(-0.50, -0.62, 0.72));
  vec3 H = normalize(L + vec3(0, 0, 1));
  vec3 glaze = mix(vec3(0.52, 0.64, 0.58), vec3(0.68, 0.76, 0.69), smoothstep(28.0, 38.0, r));
  float crackle = abs(fbm(p * 0.16 + 8.0) - 0.5);
  glaze *= 1.0 - 0.13 * smoothstep(0.012, 0.0, crackle);
  vec3 col = glaze * (0.30 + 0.80 * max(dot(n, L), 0.0));
  col += pow(max(dot(n, H), 0.0), 60.0) * 0.55;

  float pool = smoothstep(31.5 + px, 31.5 - px, r);
  if (pool > 0.0) {
    float e = 0.8;
    vec2 g = vec2(surface(p + vec2(e, 0)) - surface(p - vec2(e, 0)), surface(p + vec2(0, e)) - surface(p - vec2(0, e)));
    g += dir * exp((r - 31.5) / 1.8) * 0.9;
    vec2 bent = p + g * 7.0;
    float br = length(bent);
    vec3 bed = mix(vec3(0.40, 0.55, 0.52), vec3(0.56, 0.68, 0.61), smoothstep(8.0, 31.0, br));
    bed *= 1.0 - 0.13 * smoothstep(0.012, 0.0, abs(fbm(bent * 0.16 + 8.0) - 0.5));
    bed *= 0.62 + 0.36 * smoothstep(-34.0, 26.0, dot(bent, vec2(0.62, 0.78)));
    // A little ink always finds its way into the water.
    float wisp = smoothstep(0.42, 0.72, fbm(bent * 0.07 + vec2(uTime * 0.02, 3.0)));
    bed *= 1.0 - 0.32 * wisp * (1.0 - uDilute);
    vec3 ni = normalize(vec3(-g * 0.55, 1.0));
    vec3 R = reflect(vec3(0, 0, -1), ni);
    bed += window(R.xy + p / 40.0 * 0.62) * 0.52;
    bed += pow(max(dot(ni, H), 0.0), 120.0) * 0.6;
    col = mix(col, bed, pool);
  }
  col *= mix(vec3(0.88, 0.86, 0.82), vec3(0.66, 0.72, 0.80), uDusk);
  o = vec4(col * body, max(body, shadow));
}`;
