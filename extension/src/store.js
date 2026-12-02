/**
 * Everything that touches the disk: the remembered folder, the index of
 * files already saved, and streaming writes.
 */
import { PauseError } from './util.js';

const DB = 'zgenmedia-downloader';
const LIBRARY_DIR = 'Higgsfield';
const JOURNAL_KEY = 'zgm-in-flight';
export const REPORT_NAME = '_zGenMedia-report.txt';

function idb() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function kv(mode, fn) {
  const db = await idb();
  try {
    return await new Promise((resolve, reject) => {
      const req = fn(db.transaction('kv', mode).objectStore('kv'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
}

/** The folder picked on an earlier visit, or null. */
export async function loadSavedFolder() {
  try { return (await kv('readonly', (s) => s.get('folder'))) ?? null; } catch { return null; }
}

export async function saveFolder(handle) {
  try { await kv('readwrite', (s) => s.put(handle, 'folder')); } catch { /* private mode: not kept */ }
}

/** True when we may write to the folder; asks the person if `ask` is set. */
export async function canWrite(handle, ask) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  if (!ask) return false;
  return (await handle.requestPermission(opts)) === 'granted';
}

/** Translate a file-system error into something the person can act on. */
function diskError(e) {
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') {
    return new PauseError('folder',
      'The browser withdrew access to the download folder. Press Resume and allow access again.');
  }
  if (e?.name === 'QuotaExceededError') {
    return new PauseError('disk',
      'The drive is full. Free up space (or stop and choose a folder on another drive), then press Resume.');
  }
  if (e?.name === 'NotFoundError') {
    return new PauseError('folder',
      'The download folder can no longer be found (was a drive unplugged or the folder moved?). Reconnect it, then press Resume.');
  }
  return e;
}

/**
 * The library on disk: <picked folder>/Higgsfield/<YYYY-MM>/<files>.
 * Keeps an in-memory index of what each month folder already holds, so a
 * re-run costs one directory listing per month instead of a request per file.
 */
export class Library {
  constructor(picked, { byMonth }) {
    this.picked = picked;
    this.byMonth = byMonth;
    this.root = null;
    this.dirs = new Map(); // key → Promise<{ key, handle, media:Set, text:Set }>
    this.inFlight = new Set(); // "key/name" of files being written right now
  }

  async open() {
    try {
      this.root = await this.picked.getDirectoryHandle(LIBRARY_DIR, { create: true });
    } catch (e) { throw diskError(e); }
    await this._cleanInterrupted();
  }

  describe() { return `${this.picked.name} › ${LIBRARY_DIR}${this.byMonth ? ' › (month)' : ''}`; }

  /**
   * If the browser was closed or crashed mid-write, the file being written
   * can be left empty. Their names were journaled; remove them so they are
   * downloaded again rather than mistaken for finished files.
   */
  async _cleanInterrupted() {
    let names = [];
    try { names = JSON.parse(localStorage.getItem(JOURNAL_KEY) || '[]'); } catch { /* ignore */ }
    for (const path of names) {
      const cut = path.lastIndexOf('/');
      const key = path.slice(0, cut), name = path.slice(cut + 1);
      try {
        let dir = this.root;
        if (key !== '.') for (const part of key.split('/')) dir = await dir.getDirectoryHandle(part);
        await dir.removeEntry(name);
      } catch { /* already gone */ }
    }
    this._journal();
  }

  _journal() {
    try { localStorage.setItem(JOURNAL_KEY, JSON.stringify([...this.inFlight])); } catch { /* ignore */ }
  }

  /**
   * Folder (and its index) for an item.
   * group: optional sub-folder such as 'Uploads'; monthly: false keeps a
   * group in one folder even when month folders are on.
   */
  dirFor(month, group = null, monthly = true) {
    const key = [group, this.byMonth && monthly ? month : null].filter(Boolean).join('/') || '.';
    if (!this.dirs.has(key)) this.dirs.set(key, this._load(key));
    return this.dirs.get(key);
  }

  async _load(key) {
    try {
      let handle = this.root;
      if (key !== '.') for (const part of key.split('/')) handle = await handle.getDirectoryHandle(part, { create: true });
      const media = new Set(), text = new Set();
      for await (const [name, entry] of handle.entries()) {
        if (entry.kind !== 'file' || name.endsWith('.crswap')) continue;
        const dot = name.lastIndexOf('.');
        if (dot <= 0) continue;
        const stem = name.slice(0, dot);
        (name.endsWith('.txt') ? text : media).add(stem);
      }
      return { key, handle, media, text };
    } catch (e) {
      this.dirs.delete(key); // let the next call try again
      throw diskError(e);
    }
  }

  /**
   * Stream a response body to a file. The data goes to a temporary file that
   * replaces the real name only when complete, so a failed download never
   * leaves a half-written file behind. → bytes written
   */
  async writeStream(dir, name, readable, signal, onBytes) {
    const path = `${dir.key}/${name}`;
    this.inFlight.add(path); this._journal();
    let writable = null;
    try {
      const file = await dir.handle.getFileHandle(name, { create: true });
      writable = await file.createWritable();
      let bytes = 0;
      const counter = new TransformStream({
        transform(chunk, ctl) { bytes += chunk.byteLength; onBytes?.(chunk.byteLength); ctl.enqueue(chunk); },
      });
      await readable.pipeThrough(counter).pipeTo(writable, { signal });
      return bytes;
    } catch (e) {
      try { await writable?.abort(); } catch { /* already closed */ }
      try { await dir.handle.removeEntry(name); } catch { /* nothing to remove */ }
      throw diskError(e);
    } finally {
      this.inFlight.delete(path); this._journal();
    }
  }

  async writeText(dir, name, text) {
    try {
      const file = await dir.handle.getFileHandle(name, { create: true });
      const writable = await file.createWritable();
      await writable.write(text);
      await writable.close();
    } catch (e) { throw diskError(e); }
  }

  async writeReport(text) {
    const file = await this.root.getFileHandle(REPORT_NAME, { create: true });
    const writable = await file.createWritable();
    await writable.write(text);
    await writable.close();
  }
}
