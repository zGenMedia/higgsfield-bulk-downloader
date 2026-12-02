/** Small shared helpers: background-safe sleep, pause errors, async queue. */

let worker = null;
let seq = 0;
const waiting = new Map();

function timerWorker() {
  if (!worker) {
    worker = new Worker(chrome.runtime.getURL('src/timer-worker.js'));
    worker.onmessage = (e) => {
      const done = waiting.get(e.data);
      if (done) { waiting.delete(e.data); done(); }
    };
  }
  return worker;
}

/** Sleep that is not slowed down when the tab is hidden. Rejects if aborted. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new StopError());
    const id = ++seq;
    const onAbort = () => { waiting.delete(id); reject(new StopError()); };
    waiting.set(id, () => { signal?.removeEventListener('abort', onAbort); resolve(); });
    signal?.addEventListener('abort', onAbort, { once: true });
    timerWorker().postMessage({ id, ms });
  });
}

/** The run cannot continue until the person does something (sign in, etc.). */
export class PauseError extends Error {
  constructor(code, message) { super(message); this.name = 'PauseError'; this.code = code; }
}

/** The person pressed Stop. */
export class StopError extends Error {
  constructor() { super('Stopped'); this.name = 'StopError'; }
}

/** Reject with `message` if `promise` has not settled within `ms`. */
export function withTimeout(promise, ms, message) {
  let t;
  const timer = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(message)), ms); });
  return Promise.race([promise, timer]).finally(() => clearTimeout(t));
}

/**
 * Async queue with a size cap. push() waits while the queue is full, which
 * keeps the scan from racing far ahead of the downloads and holding the whole
 * library in memory.
 */
export class Channel {
  constructor(cap = 1000) {
    this.cap = cap; this.items = []; this.closed = false;
    this.takers = []; this.pushers = [];
  }
  get size() { return this.items.length; }
  async push(item) {
    while (this.items.length >= this.cap && !this.closed) {
      await new Promise((r) => this.pushers.push(r));
    }
    if (this.closed) return;
    this.items.push(item);
    this.takers.shift()?.();
  }
  /** Put an item back at the front (used for retries); never waits. */
  unshift(item) { this.items.unshift(item); this.takers.shift()?.(); }
  /** Next item, or null once the queue is closed and empty. */
  async take() {
    while (!this.items.length) {
      if (this.closed) return null;
      await new Promise((r) => this.takers.push(r));
    }
    const item = this.items.shift();
    this.pushers.shift()?.();
    return item;
  }
  close() {
    this.closed = true;
    for (const r of this.takers.splice(0)) r();
    for (const r of this.pushers.splice(0)) r();
  }
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatDuration(seconds) {
  if (!isFinite(seconds) || seconds < 0) return '';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${s} s`;
}
