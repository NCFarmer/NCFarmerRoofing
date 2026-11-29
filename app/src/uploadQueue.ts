/*
 * Every photo goes through this queue, online or not. Items (the image blob plus
 * its stamps) are written to IndexedDB first, so nothing is lost if the signal
 * drops or the app is closed; then they are sent one by one. Each item has a
 * clientId so a retry after a half-finished upload is never stored twice.
 */
import type { Album } from '../../shared/constants';

export interface QueueItem {
  id: string; // clientId
  jobId: number;
  jobLabel: string;
  album: Album;
  source: 'camera' | 'roll';
  blob: Blob;
  fileName: string;
  mimeType: string;
  takenAt: string; // camera: capture time; roll: file lastModified (used only when the photo has no EXIF date)
  lat: number | null;
  lng: number | null;
  tzOffset: number;
  timeZone: string;
  takenByUserId: number;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  failed: boolean; // the server rejected it (e.g. not an image); won't retry on its own
}

export interface QueueState {
  items: Omit<QueueItem, 'blob'>[];
  uploading: boolean;
}

const DB_NAME = 'crm-uploads';
const STORE = 'queue';
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const req = fn(store);
    let result: T | undefined;
    if (req) req.onsuccess = () => (result = req.result);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function allItems(): Promise<QueueItem[]> {
  const items = (await tx<QueueItem[]>('readonly', (s) => s.getAll() as IDBRequest<QueueItem[]>)) ?? [];
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function getItem(id: string) {
  return tx<QueueItem>('readonly', (s) => s.get(id) as IDBRequest<QueueItem>);
}

const put = (item: QueueItem) => tx('readwrite', (s) => void s.put(item));
const remove = (id: string) => tx('readwrite', (s) => void s.delete(id));

type Listener = (s: QueueState) => void;
type UploadedListener = (jobId: number) => void;
const listeners = new Set<Listener>();
const uploadedListeners = new Set<UploadedListener>();
let state: QueueState = { items: [], uploading: false };

async function emit(uploading = state.uploading) {
  const items = (await allItems()).map(({ blob: _blob, ...rest }) => rest);
  state = { items, uploading };
  listeners.forEach((l) => l(state));
}

export function subscribe(l: Listener) {
  listeners.add(l);
  l(state);
  return () => void listeners.delete(l);
}

export function onUploaded(l: UploadedListener) {
  uploadedListeners.add(l);
  return () => void uploadedListeners.delete(l);
}

export async function enqueue(items: Omit<QueueItem, 'id' | 'createdAt' | 'attempts' | 'lastError' | 'failed'>[]) {
  for (const item of items) {
    await put({ ...item, id: crypto.randomUUID(), createdAt: new Date().toISOString(), attempts: 0, lastError: null, failed: false });
  }
  await emit();
  void flush();
}

export async function discard(id: string) {
  await remove(id);
  await emit();
}

let flushing: Promise<void> | null = null;

/** Sends every waiting item. `includeFailed` also retries items the server rejected before. */
export function flush(includeFailed = false): Promise<void> {
  flushing ??= (async () => {
    try {
      if (!navigator.onLine) {
        await emit(false);
        return;
      }
      await emit(true);
      for (const item of await allItems()) {
        if (item.failed && !includeFailed) continue;
        const form = new FormData();
        form.append('album', item.album);
        form.append('source', item.source);
        form.append('clientId', item.id);
        form.append('takenAt', item.takenAt);
        form.append('tzOffset', String(item.tzOffset));
        if (item.timeZone) form.append('timeZone', item.timeZone);
        form.append('takenByUserId', String(item.takenByUserId));
        if (item.lat !== null && item.lng !== null) {
          form.append('lat', String(item.lat));
          form.append('lng', String(item.lng));
        }
        form.append('file', new File([item.blob], item.fileName, { type: item.mimeType }));
        let res: Response;
        try {
          res = await fetch(`/api/jobs/${item.jobId}/photos`, { method: 'POST', body: form, credentials: 'same-origin' });
        } catch {
          // No connection: stop and wait for the next "online" event or Retry now.
          await put({ ...item, attempts: item.attempts + 1, lastError: 'Waiting for a connection' });
          break;
        }
        if (res.ok) {
          await remove(item.id);
          uploadedListeners.forEach((l) => l(item.jobId));
        } else {
          let message = `Upload failed (${res.status})`;
          try {
            message = (await res.json()).message ?? message;
          } catch {
            /* not JSON */
          }
          const permanent = res.status >= 400 && res.status < 500 && ![401, 408, 429].includes(res.status);
          await put({ ...item, attempts: item.attempts + 1, lastError: message, failed: permanent });
          if (!permanent) break;
        }
        await emit(true);
      }
    } finally {
      flushing = null;
      await emit(false);
    }
  })();
  return flushing;
}

let started = false;
export function startQueue() {
  if (started) return;
  started = true;
  window.addEventListener('online', () => void flush());
  window.addEventListener('offline', () => void emit(false));
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void flush());
  setInterval(() => {
    if (state.items.some((i) => !i.failed)) void flush();
  }, 20_000);
  void flush();
}
