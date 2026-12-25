/** Thin WebGL2 layer: context creation, programs, ping-pong FBOs. */

export type GL = WebGL2RenderingContext;
export type UniformValue = number | boolean | readonly number[] | WebGLTexture;

export class UnsupportedError extends Error {}

export interface Formats {
  rgba16f: Format;
  rg16f: Format;
  r16f: Format;
  rgba8: Format;
}

export interface Format {
  internal: number;
  format: number;
  type: number;
  bytes: number;
}

export function createContext(canvas: HTMLCanvasElement): { gl: GL; formats: Formats } {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  if (!gl) throw new UnsupportedError('WebGL2 is not available');
  // Either extension makes the 16F formats renderable, which is all we need.
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
    throw new UnsupportedError('Half-float render targets are not available');
  }
  // Lets the driver compile in parallel; statuses are only queried on first use.
  gl.getExtension('KHR_parallel_shader_compile');

  const rgba16f = { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT, bytes: 8 };
  if (!renderable(gl, rgba16f)) throw new UnsupportedError('RGBA16F is not renderable');
  const pick = (f: Format) => (renderable(gl, f) ? f : rgba16f);
  return {
    gl,
    formats: {
      rgba16f,
      rg16f: pick({ internal: gl.RG16F, format: gl.RG, type: gl.HALF_FLOAT, bytes: 4 }),
      r16f: pick({ internal: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT, bytes: 2 }),
      rgba8: { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, bytes: 4 },
    },
  };
}

function renderable(gl: GL, f: Format): boolean {
  const target = createTarget(gl, 4, 4, f);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  target.dispose();
  while (gl.getError() !== gl.NO_ERROR) {
    /* drain errors raised by the probe */
  }
  return ok;
}

export interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  /** Every colour attachment, `tex` first. */
  texs: WebGLTexture[];
  w: number;
  h: number;
  dispose(): void;
}

export function createTexture(gl: GL, w: number, h: number, f: Format, filter: number, wrap: number): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.texStorage2D(gl.TEXTURE_2D, 1, f.internal, w, h);
  return tex;
}

/** Offscreen target. Row 0 is always the *top* of the image throughout the app. */
export function createTarget(gl: GL, w: number, h: number, ...formats: Format[]): Target {
  const texs = formats.map((f) => createTexture(gl, w, h, f, gl.LINEAR, gl.CLAMP_TO_EDGE));
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  texs.forEach((t, i) =>
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0),
  );
  if (texs.length > 1) gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  return {
    fbo,
    tex: texs[0],
    texs,
    w,
    h,
    dispose() {
      gl.deleteFramebuffer(fbo);
      texs.forEach((t) => gl.deleteTexture(t));
    },
  };
}

/** Ping-pong pair. */
export class PingPong {
  read: Target;
  write: Target;
  constructor(
    private gl: GL,
    readonly w: number,
    readonly h: number,
    format: Format,
  ) {
    this.read = createTarget(gl, w, h, format);
    this.write = createTarget(gl, w, h, format);
  }
  swap() {
    [this.read, this.write] = [this.write, this.read];
  }
  clear() {
    clearTarget(this.gl, this.read);
    clearTarget(this.gl, this.write);
  }
  dispose() {
    this.read.dispose();
    this.write.dispose();
  }
}

export function clearTarget(gl: GL, t: Target) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
  gl.disable(gl.SCISSOR_TEST);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
}

export interface PxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Copies a rectangle of texels between same-format targets. */
export function blit(gl: GL, src: Target, s: PxRect, dst: Target, dx: number, dy: number) {
  gl.disable(gl.SCISSOR_TEST);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst.fbo);
  gl.blitFramebuffer(
    s.x, s.y, s.x + s.w, s.y + s.h,
    dx, dy, dx + s.w, dy + s.h,
    gl.COLOR_BUFFER_BIT, gl.NEAREST,
  );
}

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

/** Full-screen triangle; vUv.y grows with the row index (downwards in our convention). */
const FULLSCREEN_VS = `
out vec2 vUv;
void main() {
  vUv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Axis-aligned quad given in pixels (y down). uFlip = 1 on screen, -1 into an FBO. */
export const RECT_VS = `
uniform vec4 uRect;
uniform vec2 uRes;
uniform float uFlip;
out vec2 vUv;
out vec2 vPx;
void main() {
  vUv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vPx = uRect.xy + vUv * uRect.zw;
  vec2 c = vPx / uRes * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y * uFlip, 0.0, 1.0);
}`;

export class Program {
  readonly handle: WebGLProgram;
  private uniforms: Map<string, { loc: WebGLUniformLocation; type: number }> | null = null;
  private shaders: WebGLShader[];

  constructor(
    private gl: GL,
    readonly name: string,
    fs: string,
    vs: string = FULLSCREEN_VS,
    feedback?: string[],
  ) {
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, HEADER + src);
      gl.compileShader(s);
      return s;
    };
    this.shaders = [compile(gl.VERTEX_SHADER, vs), compile(gl.FRAGMENT_SHADER, fs)];
    this.handle = gl.createProgram()!;
    this.shaders.forEach((s) => gl.attachShader(this.handle, s));
    if (feedback) gl.transformFeedbackVaryings(this.handle, feedback, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(this.handle);
  }

  private resolve() {
    const { gl, handle } = this;
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
      const logs = this.shaders.map((s) => gl.getShaderInfoLog(s)).filter(Boolean);
      throw new Error(`Shader "${this.name}" failed: ${logs.join('\n') || gl.getProgramInfoLog(handle)}`);
    }
    this.shaders.forEach((s) => gl.deleteShader(s));
    const map = new Map<string, { loc: WebGLUniformLocation; type: number }>();
    const n = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS) ?? 0;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(handle, i)!;
      const loc = gl.getUniformLocation(handle, info.name);
      if (loc) map.set(info.name.replace(/\[0\]$/, ''), { loc, type: info.type });
    }
    this.uniforms = map;
    return map;
  }

  /** Binds the program and its uniforms; textures get units in declaration order. */
  use(values: Record<string, UniformValue>): this {
    const { gl } = this;
    const uniforms = this.uniforms ?? this.resolve();
    gl.useProgram(this.handle);
    let unit = 0;
    for (const key in values) {
      const u = uniforms.get(key);
      if (!u) continue;
      const v = values[key];
      switch (u.type) {
        case gl.SAMPLER_2D:
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, v as WebGLTexture);
          gl.uniform1i(u.loc, unit++);
          break;
        case gl.FLOAT:
          if (typeof v === 'object') gl.uniform1fv(u.loc, v as number[]);
          else gl.uniform1f(u.loc, Number(v));
          break;
        case gl.INT:
        case gl.BOOL:
          gl.uniform1i(u.loc, Number(v));
          break;
        case gl.FLOAT_VEC2:
          gl.uniform2fv(u.loc, v as number[]);
          break;
        case gl.FLOAT_VEC3:
          gl.uniform3fv(u.loc, v as number[]);
          break;
        case gl.FLOAT_VEC4:
          gl.uniform4fv(u.loc, v as number[]);
          break;
      }
    }
    return this;
  }
}

/** Draws the full-screen triangle into `target` (null = canvas). */
export function drawTo(gl: GL, target: Target | null, vw = target?.w ?? 0, vh = target?.h ?? 0) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null);
  gl.viewport(0, 0, vw, vh);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

export function drawRect(gl: GL) {
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
