import type { Rect } from './layout';

export type VideoFormat = 'webm' | 'mp4';

const CANDIDATES: Record<VideoFormat, string[]> = {
  webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
  mp4: ['video/mp4;codecs=avc1.64002a', 'video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/mp4'],
};

const AUDIO: Record<VideoFormat, string[]> = { webm: ['opus'], mp4: ['mp4a.40.2', 'opus'] };

export function videoMime(format: VideoFormat, sound = false): string | null {
  if (typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) return null;
  const types = CANDIDATES[format].flatMap((m) =>
    sound && m.includes('codecs=') ? AUDIO[format].map((a) => `${m},${a}`) : [m],
  );
  return types.find((m) => MediaRecorder.isTypeSupported(m)) ?? null;
}

/** Format for recording live writing: MP4 plays and seeks in more places, WebM is the fallback. */
export function liveFormat(): VideoFormat | null {
  return (['mp4', 'webm'] as const).find((f) => videoMime(f, true)) ?? null;
}

export function fileName(ext: string) {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `moyun-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

export function encodeImage(image: ImageData, type: string, quality?: number): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = image.width;
  c.height = image.height;
  c.getContext('2d')!.putImageData(image, 0, 0);
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Image encoding failed'))), type, quality),
  );
}

/** X turns away anything wider than 2.39:1, so wide pictures get more desk above and below. */
const WIDEST = 2.2;
const FALLBACK = 16 / 9;
/** 1920 on the long edge is plenty for sharing, and full HD is what H.264 level 4 can hold. */
const LONG_EDGE = 1920;
const PIXELS = 1920 * 1080;

/** Records an area of the live canvas: the sheet during a replay, the whole desk while the user writes. */
export class SheetRecorder {
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private recorder: MediaRecorder;
  private chunks: Blob[] = [];
  /** The finished video, once the recorder stops for whatever reason. */
  readonly done: Promise<Blob>;
  /** Shape of the picture; `capture` expects a rectangle that matches. */
  readonly aspect: number;

  constructor(
    readonly format: VideoFormat,
    mime: string,
    width: number,
    height: number,
    sound?: MediaStreamTrack | null,
  ) {
    this.aspect = width / height;
    if (this.aspect > WIDEST) {
      this.aspect = FALLBACK;
      height = width / FALLBACK;
    }
    const k = Math.min(1, LONG_EDGE / Math.max(width, height), Math.sqrt(PIXELS / (width * height)));
    // Encoders want even dimensions.
    const h = Math.round((height * k) / 2) * 2;
    this.canvas.height = h;
    this.canvas.width = Math.min(Math.round((width * k) / 2), Math.floor((h * WIDEST) / 2)) * 2;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    const stream = this.canvas.captureStream(60);
    if (sound) stream.addTrack(sound);
    this.recorder = new MediaRecorder(stream, {
      mimeType: mime,
      videoBitsPerSecond: 12_000_000,
    });
    this.done = new Promise((resolve, reject) => {
      this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
      this.recorder.onstop = () => resolve(new Blob(this.chunks, { type: mime.split(';')[0] }));
      this.recorder.onerror = () => reject(new Error('Recording failed'));
    });
  }

  /** Call right after rendering, in the same task, while the WebGL buffer is still valid. `rect` is relative to the canvas. */
  capture(source: HTMLCanvasElement, rect: Rect, ratio: number) {
    this.ctx.drawImage(
      source,
      rect.x * ratio, rect.y * ratio, rect.w * ratio, rect.h * ratio,
      0, 0, this.canvas.width, this.canvas.height,
    );
    if (this.recorder.state === 'inactive') this.recorder.start(1000);
  }

  /** Leaves a hidden tab's dead time out of the video. */
  setPaused(paused: boolean) {
    if (paused && this.recorder.state === 'recording') this.recorder.pause();
    else if (!paused && this.recorder.state === 'paused') this.recorder.resume();
  }

  finish(): Promise<Blob> {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    return this.done;
  }

  cancel() {
    this.recorder.ondataavailable = null;
    this.recorder.onstop = null;
    if (this.recorder.state !== 'inactive') this.recorder.stop();
  }
}
