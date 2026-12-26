import { NOISE } from './common.glsl';

/**
 * Snow field (RGBA16F, one texel per paper unit), rebuilt from its neighbours every step:
 *   ink cells:  r = settled mass 0..1, g = ink thickness below (px), b = depth under the top edge (>= 1), a = dust
 *   bare cells: g = remaining snow height above this cell (px), b = 0
 */
export const SNOW_STEP_FS = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uField, uInk;
uniform vec2 uTexel;
uniform float uCap, uMelt;

float lift(vec4 c) { return c.b > 0.0 ? c.r * min(uCap, 1.5 + 0.55 * c.g) : c.g; }

void main() {
  vec2 x = vec2(uTexel.x, 0), y = vec2(0, uTexel.y);
  vec4 c = texture(uField, vUv);
  vec4 u = texture(uField, vUv - y), d = texture(uField, vUv + y);
  vec4 dl = texture(uField, vUv + y - x), dr = texture(uField, vUv + y + x);
  vec4 k = texture(uInk, vUv);
  if (k.r + k.b > 0.16) {
    float depth = u.b > 0.0 ? min(u.b + 1.0, 60.0) : 1.0;
    float thick = d.b > 0.0 ? min(d.g + 1.0, 40.0) : 1.0;
    // Mass slumps sideways along the edge, so caps end up smooth and continuous.
    vec4 l = texture(uField, vUv - x), r = texture(uField, vUv + x);
    vec4 ul = texture(uField, vUv - y - x), ur = texture(uField, vUv - y + x);
    float s = 0.0, n = 1e-4;
    if (l.b > 0.0) { s += l.r; n += 1.0; }
    if (r.b > 0.0) { s += r.r; n += 1.0; }
    if (dl.b > 0.0) { s += dl.r; n += 1.0; }
    if (dr.b > 0.0) { s += dr.r; n += 1.0; }
    if (ul.b > 0.0) { s += ul.r; n += 1.0; }
    if (ur.b > 0.0) { s += ur.r; n += 1.0; }
    float m = c.b > 0.0 ? c.r : 0.0;
    if (depth < 4.5) m = max(m, 0.0) + 0.05 * (s / n - m) * step(0.5, n);
    else m *= 0.97;
    float dust = c.b > 0.0 ? c.a : 0.0;
    o = vec4(clamp(m - uMelt, 0.0, 1.0), thick, depth, clamp(dust - uMelt * 1.5, 0.0, 0.62));
  } else {
    float h = 0.5 * lift(d) + 0.25 * lift(dl) + 0.25 * lift(dr) - 1.0;
    o = vec4(0.0, max(h, 0.0), 0.0, 0.0);
  }
}`;

/** Collapses the field into what the paper shader needs: signed snow thickness + dust. */
export const SNOW_SURFACE_FS = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uField;
void main() {
  vec4 c = texture(uField, vUv);
  float s = c.b > 0.0 ? c.r * min(5.0, 1.0 + 0.28 * c.g) - (c.b - 1.0) : (c.g > 0.0 ? c.g : -1.0);
  o = vec4(max(s, -2.0), c.a, 0.0, 1.0);
}`;

export const FLAKE_FEEDBACK = ['vA', 'vB'];

/**
 * Flake state, advanced with transform feedback:
 *   A = x, y (paper units), depth 0..1, seed;  B = state, life, vx, unused
 *   state: 0 falling, 1 just landed on ink (deposits this frame), 2 melting on paper, 3 parked
 */
export const FLAKE_STEP_VS = `${NOISE}
layout(location = 0) in vec4 aA;
layout(location = 1) in vec4 aB;
out vec4 vA;
out vec4 vB;
uniform sampler2D uField, uSurface, uInk;
uniform vec2 uSize;
uniform vec4 uBounds;
uniform float uTime, uDt, uSpawn;

void main() {
  vec4 a = aA, b = aB;
  vec2 rnd = hash22(vec2(a.w * 913.7 + floor(uTime * 60.0) * 0.73, a.w * 217.3 + uTime));
  if (b.x == 3.0) {
    // rnd.x picks the column below, so it cannot also decide the moment.
    if (uSpawn > 0.5 && rnd.y < 0.02) b.x = 1.0;
  }
  if (b.x == 1.0) {
    // Respawn above the frame.
    a.xy = vec2(mix(uBounds.x, uBounds.z, rnd.x), uBounds.y - 40.0 * rnd.y);
    b = vec4(uSpawn > 0.5 ? 0.0 : 3.0, 1.0, 0.0, 0.0);
  } else if (b.x == 2.0) {
    b.y -= uDt / 1.5;
    if (b.y <= 0.0) b.x = 1.0;
    // State 1 also deposits, so a melted flake must leave the sheet first.
    if (b.x == 1.0) a.y = uBounds.y - 1000.0;
  } else if (b.x == 0.0) {
    float near = a.z;
    float gust = 16.0 * sin(uTime * 0.23 + a.y * 0.0021) + 12.0 * sin(uTime * 0.61 + a.x * 0.004 + 1.7);
    float sway = sin(uTime * (0.9 + a.w * 1.3) + a.w * 60.0) * (9.0 + 9.0 * a.w);
    b.z += ((gust + sway) * (0.5 + 0.8 * near) - b.z) * uDt * 2.0;
    a.x += b.z * uDt;
    a.y += (38.0 + 62.0 * near + 14.0 * a.w) * uDt;
    if (a.y > uBounds.w + 12.0) { a.y = uBounds.y - 1000.0; b.x = 1.0; }
    if (a.x > uBounds.z) a.x -= uBounds.z - uBounds.x;
    if (a.x < uBounds.x) a.x += uBounds.z - uBounds.x;

    vec2 uv = a.xy / uSize;
    bool onSheet = all(greaterThan(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)));
    // The nearest flakes stay in front of the sheet, purely for depth.
    if (b.x == 0.0 && near < 0.82 && onSheet) {
      vec4 f = textureLod(uField, uv, 0.0);
      float snow = textureLod(uSurface, uv, 0.0).x;
      vec4 k = textureLod(uInk, uv, 0.0);
      bool ink = k.r + k.b > 0.16;
      if ((ink && f.b > 0.0 && f.b < 4.0) || (!ink && snow > 0.4)) {
        if (rnd.x < 0.8) { b.x = 1.0; }
      } else if (ink) {
        if (rnd.y < 0.004) b.x = 1.0;
      } else if (rnd.y < 0.0022) {
        b.xy = vec2(2.0, 1.0);
      }
    }
  }
  vA = a;
  vB = b;
  gl_Position = vec4(0.0);
}`;

export const NULL_FS = `
out vec4 o;
void main() { o = vec4(0.0); }`;

/** Splats landed flakes into the field; runs before the flakes respawn. */
export const DEPOSIT_VS = `
layout(location = 0) in vec4 aA;
layout(location = 1) in vec4 aB;
uniform vec2 uSize;
uniform float uCap;
flat out float vHalf;
flat out float vDust;
uniform sampler2D uField;
void main() {
  bool hit = aB.x == 1.0 && aA.y > 0.0;
  vHalf = uCap + 7.0;
  float depth = textureLod(uField, aA.xy / uSize, 0.0).b;
  vDust = step(4.0, depth);
  gl_PointSize = vHalf * 2.0;
  gl_Position = hit ? vec4(aA.xy / uSize * 2.0 - 1.0, 0.0, 1.0) : vec4(9.0, 9.0, 0.0, 1.0);
}`;

export const DEPOSIT_FS = `
flat in float vHalf;
flat in float vDust;
uniform sampler2D uField;
uniform float uGain;
out vec4 o;
void main() {
  // gl_PointCoord counts from the window's top edge, which is the bottom row of our y-down targets.
  vec2 q = vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y) * 2.0 - 1.0;
  q *= vHalf;
  float side = exp(-q.x * q.x / 22.0);
  float cap = side * smoothstep(-5.0, -3.0, q.y);
  float dust = exp(-dot(q, q) / 3.2);
  o = mix(vec4(cap * uGain, 0.0, 0.0, 0.0), vec4(0.0, 0.0, 0.0, dust * 0.5), vDust);
}`;

export const FLAKE_VS = `
layout(location = 0) in vec4 aA;
layout(location = 1) in vec4 aB;
uniform vec4 uPaperRect;
uniform vec2 uSize, uRes;
uniform float uPx, uFade;
flat out float vAlpha;
flat out float vSoft;
void main() {
  vec2 px = uPaperRect.xy + aA.xy / uSize * uPaperRect.zw;
  bool shown = aB.x == 0.0 || aB.x == 2.0;
  float life = aB.x == 2.0 ? aB.y : 1.0;
  float near = aA.z;
  float size = mix(2.0, 5.6, near * near) + step(0.82, near) * 4.0;
  gl_PointSize = (size * (0.55 + 0.45 * life) + 2.0) * uPx;
  vSoft = near;
  vAlpha = uFade * life * mix(0.62, 0.92, near) * (near > 0.82 ? 0.55 : 1.0);
  vec2 c = px / uRes * 2.0 - 1.0;
  gl_Position = shown ? vec4(c.x, -c.y, 0.0, 1.0) : vec4(9.0, 9.0, 0.0, 1.0);
}`;

export const FLAKE_FS = `
flat in float vAlpha;
flat in float vSoft;
out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = length(q);
  float core = smoothstep(0.80, vSoft > 0.82 ? 0.0 : 0.32, r);
  // A hint of shadow on the lower right keeps white flakes readable on white paper.
  float shade = smoothstep(1.0, 0.45, length(q - vec2(0.16, 0.2))) * 0.26 * (1.0 - core);
  float a = max(core, shade) * vAlpha;
  o = vec4(mix(vec3(0.32, 0.38, 0.5), vec3(1.0), core) * a, a);
}`;
