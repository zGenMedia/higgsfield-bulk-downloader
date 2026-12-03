/**
 * Talks to the Higgsfield API through an open, signed-in higgsfield.ai tab.
 *
 * Every request is one short script call into that tab: the page's own Clerk
 * session supplies a fresh token, the page does the fetch, and the result
 * comes straight back. Nothing long-running lives in the Higgsfield tab, so
 * there is no state there to freeze, and reloading or replacing that tab
 * mid-run is harmless.
 */
import { PauseError, StopError, sleep, withTimeout } from './util.js';

const HF_TABS = ['https://higgsfield.ai/*', 'https://*.higgsfield.ai/*'];
const START_URL = 'https://higgsfield.ai/asset/all';
const PAGE_SIZE = 100;

/**
 * Runs inside the Higgsfield page (MAIN world). Must be self-contained:
 * it is serialised and cannot see anything else in this file.
 */
async function inPage(req) {
  // Higgsfield serves the same API from two addresses. The first is the one
  // this tool has always used; the second is tried if the first is unreachable.
  const BASES = ['https://fnf.higgsfield.ai', 'https://fnf-api-gw.higgsfield.ai/fnf'];
  const clerk = window.Clerk;
  if (!clerk) return { ok: false, code: 'no-clerk' };
  if (!clerk.session) return { ok: false, code: 'signed-out' };
  if (req.kind === 'probe') {
    // Hold a lock for as long as this page lives. Browsers do not freeze or
    // "sleep" a background tab that is holding one, and the downloader needs
    // this tab to keep answering for the whole run.
    if (!window.__zgmKeepAwake && navigator.locks) {
      window.__zgmKeepAwake = true;
      navigator.locks.request('zgenmedia-keep-awake', { mode: 'shared' }, () => new Promise(() => {})).catch(() => {});
    }
    return { ok: true, userId: clerk.user?.id ?? null };
  }

  const getToken = async (fresh) => {
    try {
      return await Promise.race([
        clerk.session.getToken(fresh ? { skipCache: true } : undefined),
        new Promise((_, rej) => setTimeout(() => rej(new Error('token timeout')), 12000)),
      ]);
    } catch { return null; }
  };

  const call = async (path) => {
    const first = window.__zgmBase || 0;
    let r = await callBase(BASES[first], path);
    if (r.status === 0 && r.error !== 'no-token' && navigator.onLine) {
      const other = first ? 0 : 1;
      const r2 = await callBase(BASES[other], path);
      if (r2.status === 200) { window.__zgmBase = other; return r2; }
      if (r2.status !== 0) r = r2;
    }
    return r;
  };

  const callBase = async (base, path) => {
    let token = await getToken(false);
    if (!token) return { status: 0, error: 'no-token' };
    for (let attempt = 0; attempt < 2; attempt++) {
      let resp;
      try {
        resp = await fetch(base + path, {
          headers: { authorization: `Bearer ${token}` },
          credentials: 'include',
          signal: AbortSignal.timeout(25000),
        });
      } catch (e) {
        return { status: 0, error: String(e?.message || e) };
      }
      if (resp.status === 401 && attempt === 0) {
        token = await getToken(true); // token may have just expired: refresh once
        if (!token) return { status: 401 };
        continue;
      }
      if (!resp.ok) return { status: resp.status };
      try { return { status: 200, body: await resp.json() }; }
      catch { return { status: 0, error: 'bad-json' }; }
    }
    return { status: 401 };
  };

  if (req.kind === 'list') {
    const q = new URLSearchParams({ size: String(req.size), category: 'all' });
    if (req.cursor != null) q.set('cursor', String(req.cursor));
    const r = await call(`/assets?${q}`);
    if (r.status !== 200) return { ok: true, result: r };
    if (!Array.isArray(r.body?.items)) return { ok: true, result: { status: 'changed' } };
    const items = r.body.items;
    return {
      ok: true,
      result: {
        status: 200,
        cursor: r.body?.cursor ?? null,
        // Only the fields the downloader uses cross back to the extension.
        items: items.map((i) => ({
          id: i.id, created_at: i.created_at, raw_url: i.raw_url, min_url: i.min_url,
          job_set_type: i.job_set_type, is_favourite: !!i.is_favourite,
        })),
      },
    };
  }

  if (req.kind === 'count') return { ok: true, result: await call('/assets/count') };

  // Files the person uploaded: req.type is 'media' (images), 'video' or 'audio'.
  if (req.kind === 'uploads') {
    const q = new URLSearchParams({ size: String(req.size) });
    if (req.cursor != null) q.set('cursor', String(req.cursor));
    const r = await call(`/${req.type}?${q}`);
    if (r.status !== 200) return { ok: true, result: r };
    const items = Array.isArray(r.body?.items) ? r.body.items : [];
    return {
      ok: true,
      result: {
        status: 200,
        cursor: r.body?.has_more === false ? null : r.body?.cursor ?? null,
        items: items.map((i) => ({
          id: i.id, created_at: i.created_at ?? i.uploaded_at, url: i.url, download_url: i.download_url,
          filename: i.filename ?? i.name ?? null, extension: i.extension ?? null,
        })),
      },
    };
  }

  // Soul IDs (trained characters).
  if (req.kind === 'souls') {
    const q = new URLSearchParams({ size: String(req.size) });
    if (req.cursor != null) q.set('cursor', String(req.cursor));
    const r = await call(`/custom-references/v2?${q}`);
    if (r.status !== 200) return { ok: true, result: r };
    const items = Array.isArray(r.body?.items) ? r.body.items : [];
    return {
      ok: true,
      result: {
        status: 200,
        cursor: r.body?.has_more === false ? null : r.body?.cursor ?? null,
        items: items.map((i) => ({
          id: i.id, name: i.name, type: i.type, status: i.status, created_at: i.created_at,
          thumbnail_url: i.thumbnail_url, total_images: i.total_images ?? null,
          images: Array.isArray(i.images) ? i.images.map((m) => (typeof m === 'string' ? m : m?.download_url || m?.url || m?.raw_url)).filter(Boolean) : [],
        })),
      },
    };
  }

  if (req.kind === 'details') {
    const results = new Array(req.ids.length);
    let next = 0;
    const lane = async () => {
      while (next < req.ids.length) {
        const i = next++;
        results[i] = await call(`/assets/${encodeURIComponent(req.ids[i])}/detail`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(req.lanes || 4, req.ids.length) }, lane));
    return { ok: true, results };
  }

  return { ok: false, code: 'bad-request' };
}

export class Higgsfield {
  constructor(log = () => {}) {
    this.tabId = null;
    this.userId = null;
    this._noToken = 0;
    this.stopOnThrottle = false;
    this.log = log;
    /** Called with a short status while a request is waiting to retry. */
    this.onWait = () => {};
  }

  async _exec(tabId, req, timeoutMs) {
    const run = chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', func: inPage, args: [req],
      injectImmediately: true, // do not wait for a slow page to finish loading
    });
    const [res] = await withTimeout(run, timeoutMs, 'The Higgsfield tab did not answer.');
    return res?.result ?? { ok: false, code: 'no-result' };
  }

  /**
   * Find a higgsfield.ai tab that is signed in (any window, private included).
   * → { ok: true } or { ok: false, code: 'no-tab' | 'signed-out' }
   */
  async connect() {
    const all = await chrome.tabs.query({ url: HF_TABS });
    const tabs = all.filter((t) => !t.discarded);
    this.tabId = null;
    if (!tabs.length) {
      return { ok: false, code: 'no-tab', detail: all.length ? 'The Higgsfield tab was unloaded by the browser to save memory. Click it once to reload it.' : '' };
    }
    // Most recently used first.
    tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));

    // What we saw, worst to best: error < not-loaded < signed-out.
    let seen = { code: 'no-tab', detail: '' };
    const rank = { 'no-tab': 0, error: 1, 'not-loaded': 2, 'signed-out': 3 };
    const note = (code, detail) => { if (rank[code] >= rank[seen.code]) seen = { code, detail }; };

    for (const tab of tabs) {
      let woken = false;
      // The page may still be loading its sign-in state: give it a few seconds.
      for (let tries = 0; tries < 10; tries++) {
        let r;
        try { r = await this._exec(tab.id, { kind: 'probe' }, 6000); }
        catch (e) {
          // No answer usually means the browser put this background tab to
          // sleep (Edge does this). Reloading wakes it; then ask once more.
          if (!woken) { woken = true; await this._wake(tab.id); continue; }
          note('error', e?.message || String(e));
          break;
        }
        if (r.ok) {
          this.tabId = tab.id;
          this.userId = r.userId;
          // Ask the browser not to unload this tab to save memory mid-run.
          chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
          return { ok: true };
        }
        note(r.code === 'signed-out' ? 'signed-out' : 'not-loaded', r.code);
        if (r.code === 'signed-out' && tries >= 3) break; // settled: really signed out
        await sleep(700);
      }
    }
    return { ok: false, ...seen, tabs: tabs.length };
  }

  static openTab(active = true) { return chrome.tabs.create({ url: START_URL, active }); }

  /** A tab that exists but will not answer is asleep or stuck: reload it. */
  async _wake(tabId) {
    try {
      await chrome.tabs.get(tabId); // throws if the tab is gone
      await chrome.tabs.reload(tabId);
      for (let i = 0; i < 40; i++) {
        await sleep(500);
        if ((await chrome.tabs.get(tabId)).status === 'complete') break;
      }
      this.log('Reloaded the Higgsfield tab to wake it up.', 'info');
    } catch { /* closed: connect() will look for another */ }
  }

  /** One round trip to the page, re-finding the tab if it went away. */
  async _send(req, timeoutMs) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.tabId == null) {
        const c = await this.connect();
        if (!c.ok) throw pauseFor(c.code);
      }
      try {
        const r = await this._exec(this.tabId, req, timeoutMs);
        if (r.ok) return r;
        if (r.code === 'signed-out' || r.code === 'no-clerk') {
          // Possibly mid-reload: look again before deciding.
          const c = await this.connect();
          if (!c.ok) throw pauseFor(c.code);
          continue;
        }
        throw new Error(`Unexpected reply from the page (${r.code}).`);
      } catch (e) {
        if (e instanceof PauseError) throw e;
        // Tab closed, navigated away, crashed or stopped answering.
        this.log(`Higgsfield tab problem (${e.message}). Looking for it again.`, 'warn');
        if (attempt === 0) await this._wake(this.tabId);
        this.tabId = null;
      }
    }
    throw pauseFor('no-tab');
  }

  /**
   * A request with retries. Network trouble, rate limits and server errors
   * back off and try again; anything that needs the person raises PauseError.
   */
  async _request(req, signal, what) {
    let delay = 2000;
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw new StopError();
      const { result } = await this._send(req, 60000);
      const s = result.status;
      if (s === 200) return result;
      if (s === 401) throw pauseFor('signed-out');
      if (s === 403) throw pauseFor('blocked');
      if (s === 429 && this.stopOnThrottle) throw pauseFor('throttled');
      if (s === 'changed') throw pauseFor('changed');
      const retryable = s === 0 || s === 408 || s === 425 || s === 429 || s >= 500;
      if (!retryable || attempt >= 7) {
        throw new Error(`${what} failed (${s === 0 ? result.error || 'network error' : 'HTTP ' + s}).`);
      }
      if (s === 0 && result.error === 'no-token' && attempt === 2) {
        // The page cannot produce a sign-in token: its session is stuck.
        await this._wake(this.tabId);
        this.tabId = null;
      }
      if (s === 0 && !navigator.onLine) {
        throw new PauseError('offline', 'You are offline. The download continues by itself when the connection is back.');
      }
      const why = s === 429 ? 'Higgsfield asked us to slow down' : s === 0 ? 'connection problem' : `server error ${s}`;
      this.onWait(`${why}. Trying again in ${Math.round(delay / 1000)} s`);
      this.log(`${what}: ${why}, retry ${attempt} in ${Math.round(delay / 1000)} s`, 'warn');
      await sleep(delay, signal);
      delay = Math.min(delay * 2, 60000);
    }
  }

  /** One page of the library, newest first. → { items, cursor } */
  async listPage(cursor, signal) {
    const r = await this._request({ kind: 'list', cursor, size: PAGE_SIZE }, signal, 'Reading the library');
    return { items: r.items, cursor: r.cursor };
  }

  /** One page of uploaded files. type: 'media' | 'video' | 'audio'. */
  async uploadsPage(type, cursor, signal) {
    const r = await this._request({ kind: 'uploads', type, cursor, size: PAGE_SIZE }, signal, 'Reading your uploads');
    return { items: r.items, cursor: r.cursor };
  }

  /** One page of Soul IDs. */
  async soulsPage(cursor, signal) {
    const r = await this._request({ kind: 'souls', cursor, size: PAGE_SIZE }, signal, 'Reading your Soul IDs');
    return { items: r.items, cursor: r.cursor };
  }

  /** Total number of assets if the API reports one, else null. Never throws. */
  async count() {
    try {
      const { result } = await this._send({ kind: 'count' }, 30000);
      if (result.status !== 200) return null;
      const b = result.body;
      const n = typeof b === 'number' ? b : b?.count ?? b?.total ?? b?.all ?? null;
      return Number.isFinite(n) && n >= 0 ? n : null;
    } catch { return null; }
  }

  /**
   * Detail records for several assets in one round trip.
   * → array aligned with ids: { status, body? } (status 0 = network error).
   * Per-asset failures are returned, not thrown, so the caller can retry
   * just those. Sign-out and blocks still raise PauseError.
   */
  async details(ids, lanes, signal) {
    if (signal?.aborted) throw new StopError();
    const { results } = await this._send({ kind: 'details', ids, lanes }, 120000);
    if (results.every((r) => r.status === 0 && r.error === 'no-token') && ++this._noToken >= 2) {
      this._noToken = 0;
      await this._wake(this.tabId);
      this.tabId = null;
    } else if (results.some((r) => r.status === 200)) this._noToken = 0;
    if (results.every((r) => r.status === 401)) throw pauseFor('signed-out');
    if (results.every((r) => r.status === 403)) throw pauseFor('blocked');
    return results;
  }
}

function pauseFor(code) {
  switch (code) {
    case 'signed-out':
      return new PauseError('signed-out',
        'You are signed out of Higgsfield. Sign in again in the Higgsfield tab, then press Resume.');
    case 'blocked':
      return new PauseError('blocked',
        'Higgsfield is refusing requests right now (HTTP 403). Open the Higgsfield tab and make sure your library loads normally there. '
        + 'If it does, wait at least an hour, switch Speed to Careful, then press Resume. If it keeps happening, check the zGenMedia website for news before running again.');
    case 'throttled':
      return new PauseError('throttled',
        'Higgsfield asked us to slow down, so the run paused as you chose. Wait a while (an hour is safest), switch Speed to Careful if it is not already, then press Resume.');
    case 'changed':
      return new PauseError('changed',
        'Higgsfield seems to have changed how its library works, so the run stopped before doing anything unexpected. Check the zGenMedia website for an updated version of this extension.');
    default:
      return new PauseError('no-tab',
        'No signed-in Higgsfield tab was found. Open higgsfield.ai, sign in, then press Resume.');
  }
}
