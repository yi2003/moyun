import type { PaperId, Stroke } from './types';

/** Saved artwork. `state` holds the settled ink, `strokes` everything needed to replay it. */
export interface Artwork {
  id: string;
  savedAt: number;
  w: number;
  h: number;
  paper: PaperId;
  strokes: Stroke[];
  state: { tw: number; th: number; data: Uint8Array<ArrayBuffer>; gzip: boolean };
  thumb: Blob;
}

export type ArtworkSummary = Pick<Artwork, 'id' | 'savedAt' | 'w' | 'h' | 'thumb'>;

const DB = 'moyun';
const STORE = 'artworks';

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((e) => {
    opening = null;
    throw e;
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = f(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
  });
}

export const putArtwork = (a: Artwork) => run('readwrite', (s) => s.put(a));
export const getArtwork = (id: string) => run<Artwork | undefined>('readonly', (s) => s.get(id));
export const deleteArtwork = (id: string) => run('readwrite', (s) => s.delete(id));

/** Newest first, without the heavy ink state. */
export async function listArtworks(): Promise<ArtworkSummary[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const out: ArtworkSummary[] = [];
    const req = db.transaction(STORE).objectStore(STORE).openCursor();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const c = req.result;
      if (!c) {
        resolve(out.sort((a, b) => b.savedAt - a.savedAt));
        return;
      }
      const { id, savedAt, w, h, thumb } = c.value as Artwork;
      out.push({ id, savedAt, w, h, thumb });
      c.continue();
    };
  });
}

async function pipe(data: Uint8Array<ArrayBuffer>, through: GenericTransformStream): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(through as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>);
  return new Uint8Array(await new Response(stream as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer());
}

export async function pack(data: Uint8Array<ArrayBuffer>): Promise<{ data: Uint8Array<ArrayBuffer>; gzip: boolean }> {
  if (typeof CompressionStream === 'undefined') return { data, gzip: false };
  return { data: await pipe(data, new CompressionStream('gzip')), gzip: true };
}

export function unpack(state: Artwork['state']): Promise<Uint8Array<ArrayBuffer>> {
  return state.gzip ? pipe(state.data, new DecompressionStream('gzip')) : Promise.resolve(state.data);
}
