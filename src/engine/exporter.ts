import type { Rect } from './layout';

export type VideoFormat = 'webm' | 'mp4';

const CANDIDATES: Record<VideoFormat, string[]> = {
  webm: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
  mp4: ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/mp4'],
};

export function videoMime(format: VideoFormat): string | null {
  if (typeof MediaRecorder === 'undefined' || !('captureStream' in HTMLCanvasElement.prototype)) return null;
  return CANDIDATES[format].find((m) => MediaRecorder.isTypeSupported(m)) ?? null;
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

/** Records the sheet's area of the live canvas while a replay runs. */
export class SheetRecorder {
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private recorder: MediaRecorder;
  private chunks: Blob[] = [];
  private done: Promise<Blob>;

  constructor(
    readonly format: VideoFormat,
    mime: string,
    width: number,
    height: number,
  ) {
    // Encoders want even dimensions; 1920 on the long edge is plenty for sharing.
    const k = Math.min(1, 1920 / Math.max(width, height));
    this.canvas.width = Math.round((width * k) / 2) * 2;
    this.canvas.height = Math.round((height * k) / 2) * 2;
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.recorder = new MediaRecorder(this.canvas.captureStream(60), {
      mimeType: mime,
      videoBitsPerSecond: 12_000_000,
    });
    this.done = new Promise((resolve, reject) => {
      this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
      this.recorder.onstop = () => resolve(new Blob(this.chunks, { type: mime.split(';')[0] }));
      this.recorder.onerror = () => reject(new Error('Recording failed'));
    });
  }

  /** Call right after rendering, in the same task, while the WebGL buffer is still valid. */
  capture(source: HTMLCanvasElement, rect: Rect, ratio: number) {
    this.ctx.drawImage(
      source,
      rect.x * ratio, rect.y * ratio, rect.w * ratio, rect.h * ratio,
      0, 0, this.canvas.width, this.canvas.height,
    );
    if (this.recorder.state === 'inactive') this.recorder.start(1000);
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
