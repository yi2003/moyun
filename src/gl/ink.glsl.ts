import { NOISE } from './common.glsl';

/**
 * Ink state texture (RGBA16F):
 *   r = wet pigment (mobile), g = water, b = dry pigment (locked), a = unused.
 * Paper props texture (RGBA8):
 *   r = grain height, g = capillary conductivity, ba = fibre direction as cos/sin of the double angle.
 */

/** Generates one sheet of paper: albedo + gold-fleck mask, and the fibre field that guides bleeding. */
export const PAPER_FS = `${NOISE}
in vec2 vUv;
layout(location = 0) out vec4 oAlbedo;
layout(location = 1) out vec4 oProps;
uniform vec2 uSize;
uniform int uKind;

struct Fib { float ink; vec2 dir; };

Fib fibres(vec2 p, float cell, float len, float width, float seed) {
  Fib acc = Fib(0.0, vec2(0.0));
  vec2 id = floor(p / cell);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) for (int k = 0; k < 2; k++) {
    vec2 c = id + vec2(i, j);
    vec2 h = hash22(c * 1.37 + seed + float(k) * 19.7);
    vec2 h2 = hash22(c * 2.11 + seed * 3.0 + float(k) * 7.3);
    float a = h2.x * 6.2831;
    vec2 q = p - (c + h) * cell;
    q = vec2(cos(a) * q.x + sin(a) * q.y, -sin(a) * q.x + cos(a) * q.y);
    float l = len * (0.45 + 0.55 * h2.y);
    float bend = (h.x - 0.5) * 1.1;
    q.y += bend * q.x * q.x / l;
    float w = width * (0.6 + 0.8 * h.y);
    float body = exp(-q.y * q.y / (w * w)) * smoothstep(l * 0.5, l * 0.28, abs(q.x)) * (0.35 + 0.65 * h2.y);
    float at = a - 2.0 * bend * q.x / l;
    acc.ink = max(acc.ink, body);
    acc.dir += vec2(cos(2.0 * at), sin(2.0 * at)) * body;
  }
  return acc;
}

float ringLine(float d, float r, float w) { return smoothstep(w, 0.0, abs(d - r)); }

/** Interlaced coin lattice with medallions: a classic gilt watermark. */
float watermark(vec2 p) {
  const float S = 46.0;
  float m = 0.0;
  vec2 g = mod(p, S) - S * 0.5;
  m = max(m, ringLine(length(g), S * 0.5, 0.9));
  vec2 g2 = mod(p + S * 0.5, S) - S * 0.5;
  m = max(m, ringLine(length(g2), S * 0.5, 0.9));
  vec2 big = vec2(S * 8.0, S * 8.0);
  vec2 c = mod(p + big * 0.25, big) - big * 0.5;
  float d = length(c), a = atan(c.y, c.x);
  float medal = smoothstep(93.0, 92.0, d);
  float petals = 58.0 + 16.0 * abs(sin(a * 4.0));
  float inner = max(ringLine(d, 90.0, 1.4), ringLine(d, 83.0, 0.9));
  inner = max(inner, ringLine(d, petals, 1.3));
  inner = max(inner, ringLine(d, petals * 0.66, 1.0));
  inner = max(inner, ringLine(d, 15.0, 1.2));
  inner = max(inner, smoothstep(0.10, 0.0, abs(sin(a * 4.0))) * step(17.0, d) * step(d, 38.0) * 0.8);
  return mix(m, inner, medal);
}

void main() {
  vec2 p = vUv * uSize;
  Fib fine = fibres(p, 9.0, 20.0, 0.55, 3.0);
  Fib mid = fibres(p + 31.0, 24.0, 58.0, 0.8, 11.0);
  Fib big = fibres(p + 77.0, 70.0, 165.0, 1.1, 29.0);
  float cloud = fbm(p / 150.0);
  float mottled = fbm(p / 26.0 + 9.0);
  float grain = fbm(p / 1.9);
  float fibre = max(fine.ink * 0.55, max(mid.ink * 0.8, big.ink));

  // Off the fibres the pulp still has a slowly turning grain direction.
  float ga = (fbm(p / 60.0 + 40.0) - 0.5) * 9.0;
  vec2 dir = fine.dir * 0.7 + mid.dir + big.dir + vec2(cos(ga), sin(ga)) * 0.22;
  dir /= max(length(dir), 1.0);

  float height = clamp(0.5 + (grain - 0.5) * 1.35 + fibre * 0.16, 0.0, 1.0);
  float cond = clamp(0.16 + 0.62 * fibre + 0.55 * (mottled - 0.35) + 0.22 * (grain - 0.5), 0.03, 1.0);

  vec3 col;
  float gold = 0.0;
  if (uKind == 0) {
    col = vec3(0.957, 0.937, 0.890);
    col *= 1.0 + (cloud - 0.5) * 0.055 + (mottled - 0.5) * 0.03;
    col += vec3(1.0, 0.98, 0.93) * (big.ink * 0.034 + mid.ink * 0.022 - 0.012);
    float bark = step(0.985, hash12(floor((p + 77.0) / 70.0))) * big.ink;
    col -= vec3(0.10, 0.13, 0.16) * bark;
    col *= 1.0 + (grain - 0.5) * 0.05;
  } else if (uKind == 1) {
    col = vec3(0.905, 0.842, 0.672);
    col *= 1.0 + (cloud - 0.5) * 0.09 + (mottled - 0.5) * 0.04;
    // Screen marks left by the bamboo mould.
    col *= 1.0 - 0.018 * smoothstep(0.55, 1.0, sin(p.y * 2.9 + vnoise(p / 40.0)) * 0.5 + 0.5);
    col *= 1.0 - 0.022 * smoothstep(1.2, 0.0, abs(mod(p.x + 2.0 * vnoise(p / 50.0), 74.0) - 37.0));
    col -= vec3(0.13, 0.15, 0.15) * mid.ink * 0.42 * step(0.55, hash12(floor((p + 31.0) / 24.0)));
    col *= 1.0 + (grain - 0.5) * 0.07;
    cond = mix(cond, 0.3, 0.5);
  } else {
    col = vec3(0.700, 0.098, 0.062);
    col *= 1.0 + (cloud - 0.5) * 0.20 + (mottled - 0.5) * 0.10;
    col += vec3(0.10, 0.03, 0.015) * (big.ink * 0.35 + mid.ink * 0.25);
    col *= 1.0 + (grain - 0.5) * 0.13;
    col = mix(col, vec3(0.80, 0.44, 0.17), watermark(p) * 0.17 * (0.65 + 0.7 * mottled));
    // Gold leaf: torn polygonal flecks, sparse and clustered.
    for (int k = 0; k < 2; k++) {
      float s = k == 0 ? 34.0 : 13.0;
      vec2 cell = floor(p / s);
      vec2 h = hash22(cell + float(k) * 91.0), h2 = hash22(cell * 1.7 + 5.0);
      vec2 q = p - (cell + 0.25 + 0.5 * h) * s;
      float a = h2.x * 6.28;
      q = vec2(cos(a) * q.x + sin(a) * q.y, -sin(a) * q.x + cos(a) * q.y);
      q += (vec2(vnoise(p * 0.55), vnoise(p * 0.55 + 40.0)) - 0.5) * 2.2;
      float size = (k == 0 ? 3.6 : 1.25) * (0.35 + h2.y);
      float d = max(abs(q.x) * 0.8 + abs(q.y) * 0.45, abs(q.y)) - size;
      float on = step(k == 0 ? 0.60 : 0.72, hash12(cell * 3.1 + 7.0) * (0.55 + cloud));
      gold = max(gold, smoothstep(0.5, -0.4, d) * on);
    }
    cond = mix(cond, 0.32, 0.35) * (1.0 - 0.75 * gold);
  }
  oAlbedo = vec4(col, gold);
  oProps = vec4(height, cond, dir * 0.5 + 0.5);
}`;

export const STAMP_VS = `
layout(location = 0) in vec4 aPos;   // x, y, belly radius, arc length
layout(location = 1) in vec4 aDir;   // tip offset xy, travel direction xy
layout(location = 2) in vec4 aInk;   // dryness, pigment, water, seed
uniform vec2 uSize;
out vec2 vQ;
flat out vec4 vPos, vDir, vInk;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  float ext = aPos.z + length(aDir.xy) + 2.5;
  vQ = corner * ext;
  vPos = aPos; vDir = aDir; vInk = aInk;
  gl_Position = vec4((aPos.xy + vQ) / uSize * 2.0 - 1.0, 0.0, 1.0);
}`;

/** One tear-drop brush footprint. Blended with MAX, so a stroke is the union of its footprints. */
export const STAMP_FS = `${NOISE}
in vec2 vQ;
flat in vec4 vPos, vDir, vInk;
out vec4 o;
uniform sampler2D uProps;
uniform vec2 uSize;

float sdDrop(vec2 p, vec2 b, float r1, float r2) {
  float L = length(b);
  if (L <= r1 - r2 + 1e-4) return length(p) - r1;
  vec2 e = b / L;
  p = vec2(abs(e.x * p.y - e.y * p.x), dot(p, e));
  float bb = (r1 - r2) / L, a = sqrt(1.0 - bb * bb);
  float k = dot(p, vec2(-bb, a));
  if (k < 0.0) return length(p) - r1;
  if (k > a * L) return length(p - vec2(0.0, L)) - r2;
  return dot(p, vec2(a, bb)) - r1;
}

void main() {
  vec2 p = vPos.xy + vQ;
  float r = vPos.z, dry = vInk.x;
  vec4 props = texture(uProps, p / uSize);
  float grain = props.r - 0.5;

  float d = sdDrop(vQ, vDir.xy, r, max(r * 0.10, 0.25));
  d += grain * (0.9 + dry * 2.6);
  float shape = smoothstep(0.65, -0.65, d);
  if (shape <= 0.0) discard;

  // Bristle streaks live in stroke space (across, along), so overlapping footprints agree.
  vec2 dir = vDir.zw;
  float across = dir.x * vQ.y - dir.y * vQ.x;
  float along = vPos.w + dot(vQ, dir);
  float u = across / max(r, 1.0);
  float count = clamp(r * 0.62, 4.0, 20.0);
  float seed = vInk.w * 91.0;
  float streak = 0.62 * vnoise(vec2(u * count + seed, along / (r * 3.2 + 14.0) + seed))
               + 0.38 * vnoise(vec2(u * count * 2.7 + seed * 2.0, along / (r * 1.5 + 7.0)));
  float hold = streak + grain * 0.75 - 0.20 * u * u * dry;
  float cut = mix(-0.55, 0.80, dry);
  float ink = smoothstep(cut - 0.03, cut + mix(0.35, 0.09, dry), hold);

  float pig = vInk.y * ink * (1.0 - 0.32 * dry);
  // A thin wash keeps more pigment down the spine of the brush.
  pig *= mix(1.18 - 0.5 * u * u, 1.0, smoothstep(0.25, 0.9, vInk.y));
  float water = vInk.z * ink * (0.8 + 0.4 * props.g);
  float a = shape * step(0.004, ink);
  o = vec4(pig * a, water * a, 0.0, 0.0);
}`;

/**
 * One capillary step. Fluxes are antisymmetric between texel pairs, so ink is conserved while it
 * spreads; the wetting threshold is what turns plain diffusion into feathered fingers along fibres.
 */
export const BLEED_FS = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uInk, uProps;
uniform vec2 uTexel;
uniform float uStride, uRate, uGate, uMobility, uDt, uDry;

vec4 C, P;
float dW = 0.0, dP = 0.0;

void nb(vec2 e, float weight) {
  vec2 q = vUv + e * uTexel * uStride;
  if (any(lessThan(q, vec2(0.0))) || any(greaterThan(q, vec2(1.0)))) return;
  vec4 n = texture(uInk, q), pn = texture(uProps, q);
  float hi = max(C.g, n.g);
  if (hi < 0.01) return;
  float k = 0.5 * (P.g + pn.g);
  vec2 d = normalize(e);
  float along = dot(P.ba + pn.ba - 1.0, vec2(d.x * d.x - d.y * d.y, 2.0 * d.x * d.y));
  float gate = uGate * (1.3 - k);
  float f = (n.g - C.g) * k * max(1.0 + 0.95 * along, 0.0) * smoothstep(gate, gate + 0.2, hi) * uRate * weight;
  dW += f;
  float conc = f > 0.0 ? n.r / max(n.g, 0.02) : C.r / max(C.g, 0.02);
  dP += f * min(conc, 4.0) * uMobility;
}

void main() {
  C = texture(uInk, vUv);
  P = texture(uProps, vUv);
  nb(vec2(1, 0), 1.0); nb(vec2(-1, 0), 1.0); nb(vec2(0, 1), 1.0); nb(vec2(0, -1), 1.0);
  nb(vec2(1, 1), 0.5); nb(vec2(-1, 1), 0.5); nb(vec2(1, -1), 0.5); nb(vec2(-1, -1), 0.5);
  float w = C.g + dW, p = max(C.r + dP, 0.0);

  // Evaporation and absorption: a full stroke loses its sheen in roughly 3-6 s.
  w = max(w - (0.12 * w + 0.16) * uDry * uDt, 0.0);
  float fix = min(p, p * (0.5 + 2.6 * (1.0 - smoothstep(0.0, 0.3, w))) * uDry * uDt + 0.0004 * step(w, 0.0));
  o = vec4(p - fix, w, C.b + fix, 0.0);
}`;

/** Final look of the sheet: dry carbon, wet gloss, gold, snow caps. Rendered through RECT_VS. */
export const PAPER_VIEW_FS = `${NOISE}
in vec2 vUv;
in vec2 vPx;
out vec4 o;
uniform sampler2D uInk, uAlbedo, uProps, uSnow;
uniform vec2 uSize, uInkTexel, uLight;
uniform float uSnowOn, uDusk;

float water(vec2 uv) { return texture(uInk, uv).g; }

/** Signed snow thickness in paper pixels; > 0 means covered. */
float snowAt(vec2 uv, vec2 p) {
  vec2 s = texture(uSnow, uv).xy;
  float n = vnoise(p * 0.75) - 0.5;
  float cap = s.x + n * 1.3 * smoothstep(0.0, 1.0, s.x);
  float dust = (s.y * 1.35 - vnoise(p * 0.62 + 11.0) - 0.12) * 5.0;
  return max(cap, dust);
}

void main() {
  vec2 p = vUv * uSize;
  vec4 paper = texture(uAlbedo, vUv);
  vec4 props = texture(uProps, vUv);
  vec4 ink = texture(uInk, vUv);

  float grain = props.r - 0.5;
  float w = ink.g;
  float film = smoothstep(0.04, 0.55, w);
  float pig = ink.r + ink.b;

  // Ink pools in the valleys of the paper once it has dried.
  float density = pig * (1.0 + 0.10 * film) * (1.0 - grain * 0.42 * (1.0 - film) * exp(-pig * 0.6));
  vec3 T = exp(-density * 3.5 * vec3(1.03, 1.0, 0.95));
  float cover = 1.0 - T.g;

  vec3 col = paper.rgb;
  // Gold catches the light as the pointer moves.
  if (paper.a > 0.01) {
    float tw = hash12(floor(p / 7.0));
    float glint = pow(0.5 + 0.5 * sin(tw * 40.0 + dot(uLight, vec2(5.0, 7.0)) * (1.0 + tw)), 6.0);
    vec3 gold = mix(vec3(0.66, 0.40, 0.13), vec3(1.0, 0.86, 0.48), 0.25 + 0.75 * glint);
    col = mix(col, gold, paper.a * 0.92);
  }
  col *= 1.0 - 0.10 * smoothstep(0.0, 0.35, w);
  vec3 carbon = mix(vec3(0.062, 0.058, 0.055) * (1.0 + grain * 0.9), vec3(0.012, 0.013, 0.017), film);
  col = col * T + carbon * cover;

  if (film > 0.0) {
    vec2 e = uInkTexel * 1.5;
    vec2 g = vec2(water(vUv + vec2(e.x, 0)) - water(vUv - vec2(e.x, 0)),
                  water(vUv + vec2(0, e.y)) - water(vUv - vec2(0, e.y)));
    vec2 wob = vec2(vnoise(p * 0.10), vnoise(p * 0.10 + 31.0)) - 0.5;
    vec3 n = normalize(vec3(-g * 1.5 + wob * 0.34, 1.0));
    vec3 l = normalize(vec3(-0.42 + uLight.x * 0.12, -0.55 + uLight.y * 0.12, 0.72));
    vec3 h = normalize(l + vec3(0, 0, 1));
    float spec = pow(max(dot(n, h), 0.0), 90.0);
    float sheen = pow(max(dot(n, h), 0.0), 9.0);
    float wetInk = film * smoothstep(0.08, 0.5, cover);
    col += wetInk * (spec * 0.62 * vec3(1.0, 0.97, 0.90) + sheen * 0.105 * vec3(0.80, 0.88, 1.0));
  }

  col *= mix(vec3(1.0), vec3(0.76, 0.81, 0.89), uDusk);

  if (uSnowOn > 0.0) {
    float s = snowAt(vUv, p);
    vec2 up = vec2(-1.6, -2.6);
    float shade = smoothstep(-0.2, 1.4, snowAt(vUv + up / uSize, p + up));
    shade = max(shade, 0.6 * smoothstep(-0.2, 2.5, snowAt(vUv + up * 2.0 / uSize, p + up * 2.0)));
    float cov = smoothstep(0.0, 0.85, s);
    col = mix(col, col * vec3(0.45, 0.50, 0.62), shade * 0.72 * uSnowOn * (1.0 - cov));
    if (cov > 0.0) {
      vec2 e = vec2(1.0) / uSize;
      float sx = texture(uSnow, vUv + vec2(e.x, 0)).x - texture(uSnow, vUv - vec2(e.x, 0)).x;
      float sy = texture(uSnow, vUv + vec2(0, e.y)).x - texture(uSnow, vUv - vec2(0, e.y)).x;
      // Light rakes in from the upper left; undersides turn blue.
      float lit = clamp(0.78 + 0.075 * sx + 0.10 * sy + 0.10 * (vnoise(p * 1.7) - 0.5), 0.0, 1.0);
      vec3 snow = mix(vec3(0.66, 0.75, 0.88), vec3(0.985, 0.992, 1.0), lit);
      col = mix(col, snow, cov * uSnowOn);
    }
  }
  o = vec4(col, 1.0);
}`;

/** Packs settled pigment into RGBA8 so an artwork can be read back and stored compactly. */
export const PACK_FS = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uInk;
void main() {
  vec4 k = texture(uInk, vUv);
  float v = clamp((k.r + k.b) / 8.0, 0.0, 1.0) * 65535.0;
  float hi = floor(v / 256.0);
  o = vec4(hi / 255.0, floor(v - hi * 256.0) / 255.0, 0.0, 1.0);
}`;

export const UNPACK_FS = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uPacked;
void main() {
  // Exact texels: interpolating packed bytes would corrupt the value.
  vec2 b = floor(texelFetch(uPacked, ivec2(vUv * vec2(textureSize(uPacked, 0))), 0).rg * 255.0 + 0.5);
  o = vec4(0.0, 0.0, (b.x * 256.0 + b.y) / 65535.0 * 8.0, 0.0);
}`;
