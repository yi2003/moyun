import { NOISE, STONE_SDF } from './common.glsl';

/** Side length, in stone units, of the square fluid domain centred on the stone. */
export const DOMAIN = 252;

const IO = `
in vec2 vUv;
out vec4 o;
uniform vec2 uTexel;
`;

/** x = fluid fraction (1 inside the well, 0 in stone). */
export const MASK_FS = `${STONE_SDF}
in vec2 vUv;
out vec4 o;
void main() {
  float d = sdBasin((vUv - 0.5) * ${DOMAIN}.0);
  o = vec4(smoothstep(1.0, -1.5, d), 0.0, 0.0, 1.0);
}`;

export const ADVECT_FS = `${IO}
uniform sampler2D uVel, uSrc, uMask;
uniform float uDt, uDamp;
void main() {
  vec2 back = vUv - uDt * texture(uVel, vUv).xy * uTexel;
  o = texture(uSrc, back) * uDamp * texture(uMask, vUv).x;
}`;

/** Dye keeps a faint preference for a marbled rest state, so the ink never looks dead. */
export const ADVECT_DYE_FS = `${IO}${NOISE}
uniform sampler2D uVel, uSrc;
uniform float uDt, uRelax;
void main() {
  vec2 back = vUv - uDt * texture(uVel, vUv).xy * uTexel;
  float c = texture(uSrc, back).x;
  float rest = 0.80 + 0.14 * fbm(vUv * 5.0);
  o = vec4(clamp(mix(c, rest, uRelax), 0.0, 1.3), 0.0, 0.0, 1.0);
}`;

export const DYE_INIT_FS = `${IO}${NOISE}
void main() {
  vec2 p = vUv * 4.0;
  vec2 q = vec2(fbm(p), fbm(p + 5.2));
  float f = fbm(p + 3.0 * q);
  o = vec4(0.62 + 0.55 * f, 0.0, 0.0, 1.0);
}`;

/** Gaussian splat along the segment the cursor travelled this step. */
export const SPLAT_FS = `${IO}
uniform sampler2D uSrc;
uniform vec4 uSeg;
uniform vec3 uValue;
uniform float uRadius;
void main() {
  vec2 a = uSeg.xy, ba = uSeg.zw - uSeg.xy, pa = vUv - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  vec2 q = pa - ba * h;
  o = texture(uSrc, vUv) + vec4(uValue * exp(-dot(q, q) / uRadius), 0.0);
}`;

export const CURL_FS = `${IO}
uniform sampler2D uVel;
void main() {
  float l = texture(uVel, vUv - vec2(uTexel.x, 0)).y;
  float r = texture(uVel, vUv + vec2(uTexel.x, 0)).y;
  float t = texture(uVel, vUv - vec2(0, uTexel.y)).x;
  float b = texture(uVel, vUv + vec2(0, uTexel.y)).x;
  o = vec4(0.5 * (r - l - b + t), 0.0, 0.0, 1.0);
}`;

export const VORTICITY_FS = `${IO}
uniform sampler2D uVel, uCurl;
uniform float uStrength, uDt;
void main() {
  float l = abs(texture(uCurl, vUv - vec2(uTexel.x, 0)).x);
  float r = abs(texture(uCurl, vUv + vec2(uTexel.x, 0)).x);
  float t = abs(texture(uCurl, vUv - vec2(0, uTexel.y)).x);
  float b = abs(texture(uCurl, vUv + vec2(0, uTexel.y)).x);
  float c = texture(uCurl, vUv).x;
  vec2 g = 0.5 * vec2(r - l, b - t);
  vec2 n = g / (length(g) + 1e-3);
  vec2 f = uStrength * c * vec2(n.y, -n.x);
  o = vec4(clamp(texture(uVel, vUv).xy + f * uDt, -900.0, 900.0), 0.0, 1.0);
}`;

/** Neighbours inside the stone reflect the velocity, so nothing flows through the wall. */
export const DIVERGENCE_FS = `${IO}
uniform sampler2D uVel, uMask;
void main() {
  vec2 c = texture(uVel, vUv).xy;
  vec2 dx = vec2(uTexel.x, 0), dy = vec2(0, uTexel.y);
  float l = mix(-c.x, texture(uVel, vUv - dx).x, step(0.5, texture(uMask, vUv - dx).x));
  float r = mix(-c.x, texture(uVel, vUv + dx).x, step(0.5, texture(uMask, vUv + dx).x));
  float t = mix(-c.y, texture(uVel, vUv - dy).y, step(0.5, texture(uMask, vUv - dy).x));
  float b = mix(-c.y, texture(uVel, vUv + dy).y, step(0.5, texture(uMask, vUv + dy).x));
  o = vec4(0.5 * (r - l + b - t) * step(0.5, texture(uMask, vUv).x), 0.0, 0.0, 1.0);
}`;

const NEUMANN = `
uniform sampler2D uMask;
float at(sampler2D s, vec2 uv, float c) {
  return mix(c, texture(s, uv).x, step(0.5, texture(uMask, uv).x));
}`;

export const PRESSURE_FS = `${IO}${NEUMANN}
uniform sampler2D uPrs, uDiv;
void main() {
  float c = texture(uPrs, vUv).x;
  float s = at(uPrs, vUv - vec2(uTexel.x, 0), c) + at(uPrs, vUv + vec2(uTexel.x, 0), c)
          + at(uPrs, vUv - vec2(0, uTexel.y), c) + at(uPrs, vUv + vec2(0, uTexel.y), c);
  o = vec4((s - texture(uDiv, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`;

export const GRADIENT_FS = `${IO}${NEUMANN}
uniform sampler2D uPrs, uVel;
void main() {
  float c = texture(uPrs, vUv).x;
  vec2 g = 0.5 * vec2(
    at(uPrs, vUv + vec2(uTexel.x, 0), c) - at(uPrs, vUv - vec2(uTexel.x, 0), c),
    at(uPrs, vUv + vec2(0, uTexel.y), c) - at(uPrs, vUv - vec2(0, uTexel.y), c));
  o = vec4((texture(uVel, vUv).xy - g) * texture(uMask, vUv).x, 0.0, 1.0);
}`;

/** Shallow surface ripples riding on the flow: x = height, y = vertical velocity. */
export const WAVE_FS = `${IO}${NEUMANN}
uniform sampler2D uWave;
void main() {
  vec2 c = texture(uWave, vUv).xy;
  float s = at(uWave, vUv - vec2(uTexel.x, 0), c.x) + at(uWave, vUv + vec2(uTexel.x, 0), c.x)
          + at(uWave, vUv - vec2(0, uTexel.y), c.x) + at(uWave, vUv + vec2(0, uTexel.y), c.x);
  float v = (c.y + 0.24 * (s - 4.0 * c.x)) * 0.984;
  float h = (c.x + v) * 0.998;
  o = vec4(vec2(h, v) * texture(uMask, vUv).x, 0.0, 1.0);
}`;
