import type { Project } from "./project";

/** The one creation in progress, kept in IndexedDB so a refresh or a dropped connection loses nothing. */
export interface Session {
  audio?: Blob;
  audioName?: string;
  cover?: Blob | null;
  coverCrop?: { x: number; y: number; w: number; h: number } | null;
  project?: Project;
  step?: string;
  playhead?: number;
}

const DB = "prisma-visualizer";
const STORE = "session";
const KEY = "current";

let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return db;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function loadSession(): Promise<Session | null> {
  try {
    const tx = (await open()).transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(KEY);
    await done(tx);
    return (req.result as Session | undefined) ?? null;
  } catch {
    return null;
  }
}

/** Merges patch into the stored creation, in one transaction. */
export async function saveSession(patch: Session): Promise<boolean> {
  try {
    const tx = (await open()).transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const req = store.get(KEY);
    req.onsuccess = () => store.put({ ...(req.result as Session | undefined), ...patch }, KEY);
    await done(tx);
    return true;
  } catch {
    return false;
  }
}

export async function clearSession(): Promise<void> {
  try {
    const tx = (await open()).transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(KEY);
    await done(tx);
  } catch {
    // Nothing stored, or storage unavailable: either way there is nothing to clear.
  }
}

/** Asks the browser not to evict our storage when the disk runs low. */
export function keepStorage(): void {
  void navigator.storage?.persist?.().catch(() => {});
}
