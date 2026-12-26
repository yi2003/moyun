import { NOISE } from './common.glsl';

/**
 * The brush in the writer's hand, seen at a slant. Rendered through RECT_VS with premultiplied
 * alpha. Works in CSS pixels around the brush's own axis: u runs up from the tip, v across it.
 */
export const BRUSH_FS = `${NOISE}
in vec2 vPx;
out vec4 o;
/** The spot being pointed at, and the tuft's tip floating above it. */
uniform vec2 uGround, uTip;
uniform vec2 uAxis, uShadowAxis;
/** How far the hairs trail behind the brush. */
uniform vec2 uDrag;
/** Length and half-width of the tuft, half-width where it is bound, half-width of the shaft. */
uniform vec4 uTuft;
/** Lengths of the ferrule and of the whole brush. */
uniform vec2 uHandle;
/** Load, dilution, pressure, contact with a surface. */
uniform vec4 uState;
/** Length of tuft under the liquid, and how well the liquid hides it. */
uniform vec2 uSink;
uniform float uRatio, uHeight, uAlpha, uDusk;

float halfWidth(float u) {
  float t = u / uTuft.x;
  if (t < 1.0) {
    float belly = mix(0.56, 0.44, uState.z);
    float point = pow(sin(clamp(t / belly, 0.0, 1.0) * 1.5708), mix(1.25, 0.7, uState.z));
    return uTuft.y * mix(point, uTuft.z / uTuft.y, smoothstep(belly, 1.0, t));
  }
  float f = (u - uTuft.x) / uHandle.x;
  if (f < 1.0) return mix(uTuft.z * 1.1, uTuft.w * 1.12, smoothstep(0.35, 1.0, f));
  float s = clamp((u - uTuft.x - uHandle.x) / (uHandle.y - uTuft.x - uHandle.x), 0.0, 1.0);
  return uTuft.w * mix(1.0, 0.84, s);
}

/** Bends the axis so that the tip lags by uDrag while the bound end stays put. */
vec2 unbend(vec2 p, vec2 a, vec2 n) {
  vec2 q = vec2(dot(p, a), dot(p, n)), d = vec2(dot(uDrag, a), dot(uDrag, n));
  float u = q.x;
  for (int i = 0; i < 4; i++) {
    float k = 1.0 - clamp(u / uTuft.x, 0.0, 1.0);
    u = q.x - d.x * k * k;
  }
  float k = 1.0 - clamp(u / uTuft.x, 0.0, 1.0);
  return vec2(u, q.y - d.y * k * k);
}

void main() {
  vec2 p = vPx / uRatio;
  vec2 n = vec2(-uAxis.y, uAxis.x);
  float load = uState.x, dilute = uState.y, press = uState.z, contact = uState.w;

  // Shadow: the shaft rises off the desk, so its shadow swings away, softens and thins out.
  vec2 s = unbend(p - uGround - vec2(0.42, 0.5) * uHeight, uShadowAxis, vec2(-uShadowAxis.y, uShadowAxis.x));
  float blur = 1.6 + uHeight * 0.32 + max(s.x, 0.0) * 0.085;
  float shadow = smoothstep(blur, -blur, abs(s.y) - halfWidth(max(s.x, 0.0)) * 0.94) * smoothstep(-blur, blur, s.x);
  shadow *= 0.40 * exp(-max(s.x, 0.0) / 95.0) * smoothstep(250.0, 170.0, s.x) * (1.0 - 0.35 * smoothstep(0.0, 18.0, uHeight));
  vec2 c = (p - uGround - uDrag * 0.4) / (uTuft.y * 1.15 + 2.0);
  shadow = max(shadow, 0.42 * contact * exp(-dot(c, c) * 1.3));
  shadow *= 1.0 - min(uSink.x, 1.0);

  // Brush.
  vec2 q = unbend(p - uTip, uAxis, n);
  float above = q.x;
  q.x += uSink.x;
  float u = q.x, tuftT = u / uTuft.x;
  float w = halfWidth(max(u, 0.0));
  float strand = vnoise(vec2(q.y / uTuft.y * 13.0 + 40.0, u * 0.035));
  float fine = vnoise(vec2(q.y * 2.6 + 90.0, u * 0.06));
  float thirst = 1.0 - smoothstep(0.02, 0.5, load);
  // A thirsty tuft splits into separate points.
  if (tuftT < 1.0) w *= 1.0 - (0.10 + 0.34 * thirst + 0.16 * press) * strand * smoothstep(0.55, 0.05, tuftT);
  float edge = min(w - abs(q.y), u);
  float aa = clamp(fwidth(edge), 0.6 / uRatio, 2.0 / uRatio) * 0.75;
  float body = smoothstep(-aa, aa, edge) * smoothstep(-aa, aa, uHandle.y - u);

  float x = clamp(q.y / max(w, 0.05), -1.0, 1.0);
  float z = sqrt(max(1.0 - x * x, 0.0));
  vec3 N = vec3(n * x, z);
  vec3 L = normalize(vec3(-0.50, -0.62, 0.72));
  vec3 H = normalize(L + vec3(0, 0, 1));
  float diff = max(dot(N, L), 0.0), hi = max(dot(N, H), 0.0);

  vec3 col;
  float shaftU = u - uTuft.x - uHandle.x;
  if (tuftT < 1.0) {
    vec3 hair = mix(vec3(0.60, 0.47, 0.31), vec3(0.90, 0.80, 0.62), 0.6 * strand + 0.4 * fine);
    vec3 ink = mix(vec3(0.014, 0.013, 0.017), vec3(0.38, 0.38, 0.41), pow(dilute, 1.25));
    // Spent hairs keep a grey stain; a full tuft is one smooth, wet body.
    vec3 stained = mix(ink, hair * mix(vec3(0.42), vec3(0.72), dilute), 0.62 * thirst * smoothstep(0.25, 0.75, 0.5 * strand + 0.5 * fine));
    float reach = 0.58 + 0.36 * load;
    float wet = smoothstep(reach + 0.10, reach - 0.10, tuftT + (strand - 0.5) * 0.22);
    vec3 base = mix(hair, stained, wet);
    col = base * (0.34 + 0.86 * diff);
    float gloss = wet * smoothstep(0.08, 0.95, load);
    float sheen = smoothstep(0.04, 0.2, tuftT) * smoothstep(1.0, 0.7, tuftT);
    col += vec3(1.0, 0.97, 0.90) * pow(hi, 46.0) * gloss * sheen * 0.85;
    col += vec3(0.42, 0.50, 0.62) * smoothstep(0.55, 0.95, x) * smoothstep(1.0, 0.95, x) * gloss * 0.22;
    col += vec3(0.5, 0.45, 0.36) * pow(hi, 10.0) * (1.0 - gloss) * 0.10 * fine;
    col *= mix(1.0, 0.45, smoothstep(0.88, 1.0, tuftT));
  } else if (shaftU < 0.0) {
    // Buffalo horn, with a thin bone ring where the shaft goes in.
    float f = (u - uTuft.x) / uHandle.x;
    vec3 horn = mix(vec3(0.030, 0.024, 0.022), vec3(0.105, 0.080, 0.066), vnoise(vec2(q.y * 0.9, u * 0.12)));
    float ring = smoothstep(0.80, 0.84, f) * smoothstep(0.97, 0.93, f);
    col = mix(horn, vec3(0.78, 0.70, 0.55), ring) * (0.30 + 0.95 * diff);
    col += vec3(1.0, 0.95, 0.86) * pow(hi, 34.0) * 0.42;
  } else {
    float grain = vnoise(vec2(q.y * 3.4 + 7.0, u * 0.022)) * 0.6 + vnoise(vec2(q.y * 1.3, u * 0.07)) * 0.4;
    vec3 bamboo = mix(vec3(0.43, 0.24, 0.10), vec3(0.76, 0.52, 0.28), grain);
    float shaftL = uHandle.y - uTuft.x - uHandle.x;
    float node = abs(shaftU - shaftL * 0.46);
    bamboo *= 1.0 - 0.55 * exp(-node * node * 0.9);
    bamboo += 0.10 * exp(-pow(shaftU - shaftL * 0.46 - 2.6, 2.0) * 0.5);
    col = bamboo * (0.26 + 0.98 * diff) + vec3(1.0, 0.93, 0.80) * pow(hi, 30.0) * 0.30;
    // Dark end cap.
    float cap = smoothstep(uHandle.y - 9.0, uHandle.y - 8.0, u);
    col = mix(col, vec3(0.055, 0.032, 0.024) * (0.4 + diff) + pow(hi, 30.0) * 0.35, cap);
  }
  col *= mix(0.62, 1.0, smoothstep(0.0, 0.45, z));

  // Where it dips into liquid, the surface climbs a little around the hairs.
  if (uSink.x > 0.0) {
    float line = above + 0.30 * w * z;
    body *= 1.0 - uSink.y * smoothstep(0.7, -0.7, line);
    col += vec3(0.42, 0.45, 0.50) * exp(-line * line * 0.9) * min(uSink.x, 1.0) * 0.5;
  }

  // Hanging loop of red cord.
  float loop = abs(length((p - uTip - uAxis * (uHandle.y - uSink.x + 5.0)) * vec2(1.0, 0.9)) - 5.0) - 0.7;
  float cord = smoothstep(0.7, -0.4, loop) * (1.0 - body);
  col = mix(col, vec3(0.50, 0.075, 0.05), cord / max(cord + body, 1e-3));
  body = max(body, cord);

  col *= mix(vec3(1.0), vec3(0.74, 0.80, 0.90), uDusk);
  o = vec4(col * body, body + shadow * (1.0 - body)) * uAlpha;
}`;
