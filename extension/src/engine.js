/**
 * The download pipeline.
 *
 *   scan ──► file queue ──► N download lanes ──► disk (streamed)
 *        └─► prompt queue ─► detail lookups ───► .txt next to each file
 *
 * The three stages run at the same time: files start saving while the
 * library is still being read. Anything already on disk is skipped, so a run
 * can be stopped, resumed, or repeated later to pick up only new work.
 *
 * Long-run safety: every wait is background-safe, stalled transfers are cut
 * off and retried, the number of lanes drops when errors appear, and
 * anything that needs the person (signed out, offline, drive full, folder
 * access lost) pauses the run instead of failing thousands of files.
 */
import { Channel, PauseError, StopError, sleep } from './util.js';
import { extFromType, extFromUrl, extractPrompt, kindOf, nameFor, outline } from './naming.js';

// pageDelay: wait between library pages. restEvery/restMs: a break after
// every so many files. Careful mode is the lightest load on Higgsfield.
const SPEEDS = {
  careful: { start: 2, max: 2, promptLanes: 1, pageDelay: 1500, restEvery: 400, restMs: 120000 },
  gentle: { start: 3, max: 4, promptLanes: 2, pageDelay: 800 },
  normal: { start: 8, max: 12, promptLanes: 4, pageDelay: 300 },
  fast: { start: 16, max: 24, promptLanes: 6, pageDelay: 0 },
};
const PROMPT_BATCH = 12;
const THROTTLE_MSG = 'Higgsfield asked us to slow down, so the run paused as you chose. '
  + 'Wait a while (an hour is safest), switch Speed to Careful if it is not already, then press Resume.';
const FILE_TRIES = 4;
const PROMPT_TRIES = 4;
const STALL_MS = 60000; // no bytes for this long = stuck transfer
const cleanExt = (e) => (/^[a-z0-9]{2,5}$/i.test(e || '') ? (e.toLowerCase() === 'jpeg' ? 'jpg' : e.toLowerCase()) : null);
const GONE = new Set([403, 404, 410]); // the CDN answers 403 for a file that no longer exists

export class Engine {
  constructor({ hf, library, options, log }) {
    this.hf = hf;
    this.library = library;
    this.opt = options;
    this.log = log;
    this.speed = SPEEDS[options.speed] ?? SPEEDS.normal;
    this.capReached = false;
    this.reserved = 0; // lanes holding a place against the per-run limit
    this.restUntil = 0;
    hf.stopOnThrottle = !!options.stopOnThrottle;

    this.abort = new AbortController();
    this.fileQ = new Channel(Infinity);
    this.promptQ = new Channel(Infinity);
    this.live = new Set(); // transfers in progress, for the stall watchdog
    this.limit = this.speed.start;
    this.active = 0;
    this.slotWaiters = [];
    this.streak = 0;
    this.badRun = 0; // consecutive files that failed for a temporary reason
    this.goneRun = 0; // consecutive files the server says no longer exist
    this._paused = null;

    this.failures = []; // { item, stem, reason }
    this.promptFailures = []; // { item, stem, reason }
    this.previews = []; // stems saved from the smaller preview copy
    this.noPrompt = []; // stems whose details contain no prompt
    this.sampleOutline = null;
    this.soulsWithheld = 0;

    this.s = {
      phase: 'idle', pauseReason: '', pauseCode: '', note: '',
      pagesRead: 0, listed: 0, total: null, scanDone: false, found: 0, uploads: 0, souls: 0,
      saved: 0, skipped: 0, failed: 0, bytes: 0, previews: 0, active: 0, lanes: this.limit,
      promptWanted: 0, promptsSaved: 0, promptsSkipped: 0, promptsNone: 0, promptsFailed: 0,
      startedAt: 0, endedAt: 0,
    };
    hf.onWait = (text) => { this.s.note = text; };
  }

  // ── Pause / resume / stop ────────────────────────────────────────────────

  pause(reason, code = 'user') {
    if (this._paused || this.abort.signal.aborted) return;
    let release;
    const promise = new Promise((r) => { release = r; });
    this._paused = { promise, release };
    Object.assign(this.s, { phase: 'paused', pauseReason: reason, pauseCode: code });
    this.log(code === 'user' ? 'Paused.' : `Paused: ${reason}`, code === 'user' ? 'info' : 'warn');
    if (code === 'offline') {
      addEventListener('online', () => {
        if (this.s.pauseCode === 'offline') { this.log('Back online.', 'ok'); this.resume(); }
      }, { once: true });
    }
  }

  resume() {
    if (!this._paused) return;
    const { release } = this._paused;
    this._paused = null;
    this.badRun = 0;
    this.goneRun = 0;
    this.restUntil = 0;
    Object.assign(this.s, { phase: 'running', pauseReason: '', pauseCode: '', note: '' });
    this.log('Resumed.', 'info');
    release();
  }

  stop() {
    if (this.abort.signal.aborted) return;
    this.s.phase = 'stopping';
    this.abort.abort();
    this._paused?.release();
    this._paused = null;
    this.fileQ.close();
    this.promptQ.close();
    this._wakeSlots();
  }

  async _gate() {
    while (this._paused) await this._paused.promise;
    if (this.abort.signal.aborted) throw new StopError();
  }

  /** Run fn; if it needs the person, pause, wait for Resume, and run it again. */
  async _guard(fn) {
    for (;;) {
      await this._gate();
      try { return await fn(); }
      catch (e) {
        if (this.abort.signal.aborted) throw new StopError();
        if (!(e instanceof PauseError)) throw e;
        this.pause(e.message, e.code);
      }
    }
  }

  // ── Run ──────────────────────────────────────────────────────────────────

  /**
   * @param seed optional { files: [item], prompts: [item] } to process
   *             instead of scanning the library (used by "Retry failed").
   */
  async run(seed = null) {
    const held = await navigator.locks.request('zgenmedia-run', { ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      // Holding a lock also tells the browser not to freeze this tab.
      await this._run(seed);
      return true;
    });
    if (!held) throw new Error('Another downloader tab is already running. Use that tab, or close it first.');
  }

  async _run(seed) {
    const s = this.s;
    s.phase = 'running';
    s.startedAt = Date.now();
    try { chrome.power?.requestKeepAwake('system'); } catch { /* not available */ }
    this._watchdog();

    try {
      const source = seed ? this._seed(seed) : this._scan();
      const lanes = Array.from({ length: this.speed.max }, () => this._fileLane());
      const stages = [source, ...lanes];
      if (this.opt.prompts) stages.push(this._promptLoop());
      const results = await Promise.allSettled(stages);
      const crash = results.find((r) => r.status === 'rejected' && !(r.reason instanceof StopError));
      if (crash) {
        this.log(`Unexpected error: ${crash.reason?.message || crash.reason}`, 'err');
        s.note = String(crash.reason?.message || crash.reason);
        s.phase = 'error';
      } else {
        s.phase = this.abort.signal.aborted ? 'stopped' : 'done';
      }
    } finally {
      this.abort.abort(); // ends the watchdog and any stragglers
      s.endedAt = Date.now();
      s.active = 0;
      try { chrome.power?.releaseKeepAwake(); } catch { /* not available */ }
      try { await this.library.writeReport(this.report()); } catch { /* folder unavailable */ }
    }
  }

  // ── Stage 1: read the library ────────────────────────────────────────────

  async _scan() {
    const s = this.s;
    const seen = new Set();
    let cursor = null;
    this.hf.count().then((n) => { if (n != null && !s.scanDone) s.total = n; });

    try {
      for (;;) {
        const page = await this._guard(async () => {
          try { return await this.hf.listPage(cursor, this.abort.signal); }
          catch (e) {
            if (e instanceof PauseError || e instanceof StopError) throw e;
            // Retries are exhausted. Keep our place and let the person decide.
            throw new PauseError('scan', `${e.message} Press Resume to try again from the same place.`);
          }
        });
        s.pagesRead++;
        s.note = '';
        // A first page full of items with no file address means Higgsfield
        // changed its library format: stop before doing anything with it.
        if (s.pagesRead === 1 && page.items.length >= 5 && !page.items.some((i) => i?.raw_url || i?.min_url)) {
          throw new Error('Higgsfield seems to have changed how its library works, so nothing was downloaded. '
            + 'Check the zGenMedia website for an updated version of this extension.');
        }
        for (const item of page.items) {
          if (!item?.id || seen.has(item.id)) continue;
          seen.add(item.id);
          s.listed++;
          if (this.opt.favouritesOnly && !item.is_favourite) continue;
          const kind = kindOf(extFromUrl(item.raw_url || item.min_url || ''));
          if (kind === 'image' && !this.opt.images) continue;
          if ((kind === 'video' || kind === 'audio') && !this.opt.videos) continue;
          await this._offer(item, this.opt.prompts);
        }
        if (!page.items.length || page.cursor == null || page.cursor === cursor) break;
        cursor = page.cursor;
        if (this.speed.pageDelay) await sleep(this.speed.pageDelay, this.abort.signal);
      }
      this.log(`Library read: ${s.listed.toLocaleString()} items on ${s.pagesRead} pages, ${s.found.toLocaleString()} match your options.`, 'ok');

      if (this.opt.favouritesOnly && (this.opt.uploads || this.opt.souls)) {
        this.log('Favourites only is on, so uploads and Soul IDs are left out of this run.', 'info');
      } else {
        if (this.opt.uploads) await this._scanUploads();
        if (this.opt.souls) await this._scanSouls();
      }
    } finally {
      s.scanDone = true;
      this.fileQ.close();
      this.promptQ.close();
    }
  }

  /** A page from an optional source. A source Higgsfield does not offer is skipped, not fatal. */
  async _page(what, fetchPage) {
    return this._guard(async () => {
      try { return await fetchPage(); }
      catch (e) {
        if (e instanceof PauseError || e instanceof StopError) throw e;
        if (/HTTP (404|405|410|422)/.test(e.message)) {
          this.log(`${what} could not be read (${e.message}) and was skipped. Everything else continues.`, 'warn');
          return null;
        }
        throw new PauseError('scan', `${e.message} Press Resume to try again from the same place.`);
      }
    });
  }

  /** Files the person uploaded to Higgsfield: images, then video, then audio. */
  async _scanUploads() {
    const s = this.s;
    const types = [];
    if (this.opt.images) types.push(['media', 'Uploaded images']);
    if (this.opt.videos) types.push(['video', 'Uploaded videos'], ['audio', 'Uploaded audio']);
    for (const [type, label] of types) {
      const seen = new Set();
      let cursor = null, count = 0;
      for (;;) {
        const page = await this._page(label, () => this.hf.uploadsPage(type, cursor, this.abort.signal));
        if (!page) break;
        s.pagesRead++;
        for (const u of page.items) {
          if (!u?.id || seen.has(u.id) || !(u.url || u.download_url)) continue;
          seen.add(u.id);
          count++; s.uploads++; s.listed++;
          const base = String(u.filename || '').replace(/\.[a-z0-9]{2,5}$/i, '');
          await this._offer({
            id: u.id, created_at: u.created_at, group: 'Uploads', ext: u.extension,
            // The plain address is tried first; the signed download address is the backup.
            raw_url: u.url || u.download_url, alt_url: u.url ? u.download_url : null, min_url: null,
            job_set_type: base ? `upload-${base}` : 'upload', is_favourite: false,
          }, false);
        }
        if (!page.items.length || page.cursor == null || page.cursor === cursor) break;
        cursor = page.cursor;
      }
      if (count) this.log(`${label}: ${count.toLocaleString()} found.`, 'ok');
    }
  }

  /**
   * Soul IDs. Higgsfield reports how many photos each Soul was trained on but
   * does not return the photos themselves, so what can be saved is the cover
   * image of each Soul and a list of them. If a future version of the API does
   * include the photos, they are saved too.
   */
  async _scanSouls() {
    const s = this.s;
    const rows = [];
    const seen = new Set();
    let cursor = null, withheld = 0;
    for (;;) {
      const page = await this._page('Soul IDs', () => this.hf.soulsPage(cursor, this.abort.signal));
      if (!page) break;
      s.pagesRead++;
      for (const soul of page.items) {
        if (!soul?.id || seen.has(soul.id)) continue;
        seen.add(soul.id);
        s.souls++;
        const label = String(soul.name || 'soul');
        const when = soul.created_at ? new Date((soul.created_at > 1e12 ? soul.created_at : soul.created_at * 1000)).toISOString().slice(0, 10) : 'unknown date';
        rows.push(`${label}  |  ${soul.type || 'soul'}  |  ${soul.total_images ?? '?'} training photos  |  created ${when}  |  ${soul.status || ''}  |  id ${soul.id}`);
        if (soul.total_images && !soul.images.length) withheld++;
        const common = { created_at: soul.created_at, group: 'Soul IDs', monthly: false, min_url: null, is_favourite: false };
        if (soul.thumbnail_url) {
          s.listed++;
          await this._offer({ ...common, id: soul.id, raw_url: soul.thumbnail_url, job_set_type: `soul-${label}-cover` }, false);
        }
        for (let i = 0; i < soul.images.length; i++) {
          s.listed++;
          await this._offer({ ...common, id: `${String(i).padStart(3, '0')}${soul.id}`, raw_url: soul.images[i], job_set_type: `soul-${label}-photo` }, false);
        }
      }
      if (!page.items.length || page.cursor == null || page.cursor === cursor) break;
      cursor = page.cursor;
    }
    if (!rows.length) return;
    this.soulsWithheld = withheld;
    const note = withheld
      ? ['', `Higgsfield does not return the training photos for ${withheld} of these Soul IDs, only how many there were.`,
         'The photos you uploaded yourself are in the Uploads folder if you ticked "Your uploads".']
      : [];
    try {
      const dir = await this._guard(() => this.library.dirFor('', 'Soul IDs', false));
      await this._guard(() => this.library.writeText(dir, 'Soul IDs.txt', ['Soul IDs on this Higgsfield account', '', ...rows, ...note].join('\r\n') + '\r\n'));
    } catch (e) { if (e instanceof StopError) throw e; this.log(`Could not write the Soul ID list: ${e.message}`, 'warn'); }
    this.log(`Soul IDs: ${rows.length} found${withheld ? `; Higgsfield does not return the training photos for ${withheld}, so their covers and a list were saved` : ''}.`, withheld ? 'warn' : 'ok');
  }

  async _seed({ files = [], prompts = [] }) {
    try {
      for (const item of files) await this._offer(item, false);
      for (const item of prompts) await this._offer(item, true, true);
    } finally {
      this.s.scanDone = true;
      this.fileQ.close();
      this.promptQ.close();
    }
  }

  /** Queue an item for download and/or prompt lookup unless already on disk. */
  async _offer(item, wantPrompt, promptOnly = false) {
    const s = this.s;
    const { stem, month } = nameFor(item);
    const dir = await this._guard(() => this.library.dirFor(month, item.group ?? null, item.monthly !== false));
    const task = { item, stem, dir, promptTries: 0 };
    if (!promptOnly) {
      s.found++;
      if (!item.raw_url && !item.min_url) {
        this._fileFailed(task, 'Higgsfield lists no file address for this item');
      } else if (dir.media.has(stem) || dir.media.has(`${stem}_preview`)) {
        s.skipped++;
      } else {
        await this.fileQ.push(task);
      }
    }
    if (wantPrompt) {
      s.promptWanted++;
      if (dir.text.has(stem)) s.promptsSkipped++;
      else await this.promptQ.push(task);
    }
  }

  // ── Stage 2: download files ──────────────────────────────────────────────

  _wakeSlots() { for (const r of this.slotWaiters.splice(0)) r(); }

  async _fileLane() {
    for (;;) {
      await this._gate();
      while (this.restUntil > Date.now()) {
        await sleep(Math.min(5000, this.restUntil - Date.now()), this.abort.signal);
        await this._gate();
      }
      while (this.active >= this.limit) {
        await new Promise((r) => this.slotWaiters.push(r));
        if (this.abort.signal.aborted) throw new StopError();
      }
      // A per-run file limit: count files saved plus files being fetched, so
      // parallel lanes cannot overshoot it.
      if (this.opt.sessionCap) {
        while (this.s.saved + this.reserved >= this.opt.sessionCap) {
          if (this.reserved === 0) { this._hitCap(); throw new StopError(); }
          await new Promise((r) => this.slotWaiters.push(r));
          if (this.abort.signal.aborted) throw new StopError();
        }
      }
      this.reserved++;
      this.active++; // claim a slot before waiting on the queue
      let task = null;
      try {
        task = await this.fileQ.take();
        if (!task) return;
        this.s.active++;
        await this._guard(() => this._download(task));
      } catch (e) {
        if (e instanceof StopError) throw e;
        this._fileFailed(task, e?.message || String(e));
      } finally {
        if (task) this.s.active--;
        this.active--;
        this.reserved--;
        this._wakeSlots();
      }
    }
  }

  _hitCap() {
    if (this.capReached) return;
    this.capReached = true;
    this.log(`Reached this run's limit of ${this.opt.sessionCap.toLocaleString()} files. Start again later to continue.`, 'ok');
    this.stop();
  }

  async _download(task) {
    const { item, stem, dir } = task;
    const sources = [{ url: item.raw_url, suffix: '' }];
    if (item.alt_url && item.alt_url !== item.raw_url) sources.push({ url: item.alt_url, suffix: '' });
    if (item.min_url && item.min_url !== item.raw_url) sources.push({ url: item.min_url, suffix: '_preview' });

    let reason = 'no file address', gone = false;
    for (const src of sources) {
      if (!src.url) continue;
      const r = await this._fetchToDisk(src.url, dir, stem + src.suffix, item.ext);
      if (r.ok) {
        dir.media.add(stem + src.suffix);
        this.s.saved++;
        this.badRun = 0;
        this.goneRun = 0;
        if (src.suffix) {
          this.s.previews++;
          this.previews.push(stem);
          this.log(`${stem}: original is gone from Higgsfield, saved the preview copy instead.`, 'warn');
        }
        if (++this.streak >= 60 && this.limit < this.speed.max) {
          this.limit++; this.streak = 0; this.s.lanes = this.limit; this._wakeSlots();
        }
        if (this.s.saved % 500 === 0) this.log(`${this.s.saved.toLocaleString()} files saved so far.`, 'ok');
        if (this.opt.sessionCap && this.s.saved >= this.opt.sessionCap) {
          this._hitCap();
        } else if (this.speed.restEvery && this.s.saved % this.speed.restEvery === 0) {
          this.restUntil = Date.now() + this.speed.restMs;
          this.s.note = `Careful mode: taking a ${Math.round(this.speed.restMs / 60000)}-minute break after ${this.s.saved.toLocaleString()} files.`;
          setTimeout(() => { if (this.s.note.startsWith('Careful mode')) this.s.note = ''; }, this.speed.restMs);
        }
        return;
      }
      reason = r.reason;
      gone = r.gone;
      if (!r.gone) break; // a temporary failure: do not settle for the preview
    }
    this._fileFailed(task, reason, gone);
  }

  _fileFailed(task, reason, gone = false) {
    this.s.failed++;
    this.failures.push({ item: task.item, stem: task.stem, reason });
    this.log(`Could not save ${task.stem}: ${reason}`, 'err');
    // Stop burning through the library when something is systematically wrong.
    if (gone) {
      if (++this.goneRun >= 100) {
        this.pause('Higgsfield\'s file server has refused 100 files in a row. If your library opens normally in the Higgsfield tab, those files have probably been deleted there: press Resume to carry on.', 'failing');
      }
    } else if (++this.badRun >= 25) {
      this.pause(`${this.badRun} downloads in a row have failed (latest: ${reason}). Check your connection and that Higgsfield opens normally, then press Resume.`, 'failing');
    }
  }

  /** Fewer lanes after trouble; they creep back up after a clean stretch. */
  _trouble() {
    this.streak = 0;
    this.limit = Math.max(2, Math.ceil(this.limit / 2));
    this.s.lanes = this.limit;
  }

  /** → { ok: true } | { ok: false, gone: boolean, reason } */
  async _fetchToDisk(url, dir, stem, knownExt = null) {
    let delay = 1500;
    for (let attempt = 1; ; attempt++) {
      await this._gate();
      const ctl = new AbortController();
      const onStop = () => ctl.abort();
      this.abort.signal.addEventListener('abort', onStop, { once: true });
      const rec = { ctl, last: performance.now(), stalled: false };
      this.live.add(rec);
      let reason;
      try {
        const resp = await fetch(url, { signal: ctl.signal, credentials: 'omit', cache: 'no-store' });
        if (GONE.has(resp.status)) {
          resp.body?.cancel().catch(() => {});
          return { ok: false, gone: true, reason: `the file is no longer on Higgsfield's servers (HTTP ${resp.status})` };
        }
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        if (!resp.body) throw new Error('empty response');
        const ext = extFromUrl(url) ?? cleanExt(knownExt) ?? extFromType(resp.headers.get('content-type')) ?? 'bin';
        const name = `${stem}.${ext}`;
        const expected = resp.headers.get('content-encoding') ? 0 : Number(resp.headers.get('content-length')) || 0;
        const bytes = await this.library.writeStream(dir, name, resp.body, ctl.signal, (n) => {
          this.s.bytes += n; rec.last = performance.now();
        });
        if (bytes === 0 || (expected && bytes !== expected)) {
          await dir.handle.removeEntry(name).catch(() => {});
          throw new Error(bytes === 0 ? 'the file arrived empty' : 'the file arrived incomplete');
        }
        return { ok: true };
      } catch (e) {
        if (this.abort.signal.aborted) throw new StopError();
        if (e instanceof PauseError) throw e;
        if (!navigator.onLine) {
          throw new PauseError('offline', 'You are offline. The download continues by itself when the connection is back.');
        }
        reason = rec.stalled ? 'the transfer stalled'
          : e?.name === 'TypeError' ? 'could not connect to the file server'
          : e?.message || String(e);
        this._trouble();
      } finally {
        this.live.delete(rec);
        this.abort.signal.removeEventListener('abort', onStop);
      }
      if (attempt >= FILE_TRIES) return { ok: false, gone: false, reason: `${reason} (after ${FILE_TRIES} tries)` };
      await sleep(delay, this.abort.signal);
      delay *= 2;
    }
  }

  /** Cut off transfers that have stopped receiving data so they get retried. */
  async _watchdog() {
    try {
      for (;;) {
        await sleep(5000, this.abort.signal);
        if (this._paused) { for (const rec of this.live) rec.last = performance.now(); continue; }
        const now = performance.now();
        for (const rec of this.live) {
          if (now - rec.last > STALL_MS) { rec.stalled = true; rec.ctl.abort(); }
        }
      }
    } catch { /* run ended */ }
  }

  // ── Stage 3: prompts ─────────────────────────────────────────────────────

  async _promptLoop() {
    const s = this.s;
    let backoff = 0, answered = 0, warned = false, deadBatches = 0;
    for (;;) {
      await this._gate();
      const first = await this.promptQ.take();
      if (!first) return;
      const batch = [first];
      while (batch.length < PROMPT_BATCH && this.promptQ.size) batch.push(await this.promptQ.take());

      let results;
      try {
        results = await this._guard(() => this.hf.details(batch.map((t) => t.item.id), this.speed.promptLanes, this.abort.signal));
      } catch (e) {
        if (e instanceof StopError) throw e;
        results = batch.map(() => ({ status: 0, error: e?.message || String(e) }));
      }

      // Nothing got through at all: this is the connection, not these items.
      // Put the batch back untouched instead of spending its retries.
      if (results.every((r) => (r?.status ?? 0) === 0)) {
        for (const task of batch.reverse()) this.promptQ.unshift(task);
        if (!navigator.onLine) {
          this.pause('You are offline. The download continues by itself when the connection is back.', 'offline');
          continue;
        }
        if (++deadBatches >= 6) {
          deadBatches = 0;
          this.pause(`Prompt lookups cannot reach Higgsfield (${results[0]?.error || 'network error'}). Check that the Higgsfield tab still loads, then press Resume.`, 'failing');
          continue;
        }
        backoff = Math.min(backoff ? backoff * 2 : 3000, 60000);
        s.note = `Prompt lookups cannot reach Higgsfield. Trying again in ${Math.round(backoff / 1000)} s`;
        await sleep(backoff, this.abort.signal);
        s.note = '';
        continue;
      }
      deadBatches = 0;

      // Higgsfield asked us to slow down and the person chose to stop when that happens.
      if (this.opt.stopOnThrottle && results.some((r) => r?.status === 429)) {
        for (const task of batch.reverse()) this.promptQ.unshift(task);
        this.pause(THROTTLE_MSG, 'throttled');
        continue;
      }

      let slowDown = false;
      const again = [];
      for (let i = 0; i < batch.length; i++) {
        const task = batch[i], r = results[i] ?? { status: 0, error: 'no answer' };
        if (r.status === 200) {
          answered++;
          const prompt = extractPrompt(r.body);
          if (prompt) {
            await this._guard(() => this.library.writeText(task.dir, `${task.stem}.txt`, prompt));
            task.dir.text.add(task.stem);
            s.promptsSaved++;
          } else {
            s.promptsNone++;
            this.noPrompt.push(task.stem);
            this.sampleOutline ??= outline(r.body);
          }
        } else if (r.status === 404) {
          s.promptsNone++;
          this.noPrompt.push(`${task.stem} (Higgsfield has no details for it)`);
        } else {
          const temporary = r.status === 0 || r.status === 401 || r.status === 408 || r.status === 425 || r.status === 429 || r.status >= 500;
          const reason = r.status === 0 ? r.error || 'network error' : `HTTP ${r.status}`;
          if (temporary) slowDown = true;
          if (temporary && ++task.promptTries < PROMPT_TRIES) again.push(task);
          else {
            s.promptsFailed++;
            this.promptFailures.push({ item: task.item, stem: task.stem, reason });
            this.log(`Could not get the prompt for ${task.stem}: ${reason}`, 'err');
          }
        }
      }
      for (const task of again.reverse()) this.promptQ.unshift(task);

      if (!warned && answered >= 15 && s.promptsSaved === 0) {
        warned = true;
        this.log('Higgsfield returned details for these items but no prompt text was found in them. Layout of one answer (field names only): '
          + JSON.stringify(this.sampleOutline), 'warn');
      }
      if (slowDown) {
        backoff = Math.min(backoff ? backoff * 2 : 3000, 60000);
        s.note = `Prompt lookups are being slowed by Higgsfield. Waiting ${Math.round(backoff / 1000)} s`;
        await sleep(backoff, this.abort.signal);
        s.note = '';
      } else backoff = 0;
    }
  }

  // ── Report ───────────────────────────────────────────────────────────────

  report() {
    const s = this.s, n = (v) => v.toLocaleString();
    const lines = [
      'Higgsfield Bulk Downloader by zGenMedia: run report',
      `Finished: ${new Date(s.endedAt || Date.now()).toLocaleString()}  (${s.phase})`,
      `Folder:   ${this.library.describe()}`,
      '',
      `Items in library read:  ${n(s.listed)}${s.scanDone ? '' : '  (reading was not finished)'}`,
      `Matching your options:  ${n(s.found)}`,
      `  of which uploads:     ${n(s.uploads)}`,
      `Soul IDs listed:        ${n(s.souls)}`,
      `Files saved this run:   ${n(s.saved)}`,
      `Already on disk:        ${n(s.skipped)}`,
      `Files that failed:      ${n(s.failed)}`,
    ];
    if (this.opt.prompts) {
      lines.push(
        `Prompts saved this run: ${n(s.promptsSaved)}`,
        `Prompts already saved:  ${n(s.promptsSkipped)}`,
        `Items with no prompt:   ${n(s.promptsNone)}`,
        `Prompt lookups failed:  ${n(s.promptsFailed)}`,
      );
    }
    if (this.soulsWithheld) {
      lines.push('', `NOTE: Higgsfield does not return the training photos for ${this.soulsWithheld} Soul ID(s), only the count.`,
        'Each Soul\'s cover image and a list are in the "Soul IDs" folder. Photos you uploaded are in "Uploads".');
    }
    const section = (title, rows) => { if (rows.length) lines.push('', title, ...rows); };
    section('FILES THAT FAILED (run the downloader again to retry; saved files are skipped):',
      this.failures.map((f) => `  ${f.stem}\n      why: ${f.reason}\n      address: ${f.item.raw_url || f.item.min_url || '(none)'}`));
    section('SAVED FROM THE PREVIEW COPY (the full-quality original is no longer on Higgsfield):',
      this.previews.map((stem) => `  ${stem}_preview`));
    section('PROMPT LOOKUPS THAT FAILED:',
      this.promptFailures.map((f) => `  ${f.stem}: ${f.reason}`));
    section('ITEMS WITH NO PROMPT (uploads, upscales and some tools have none):',
      this.noPrompt.slice(0, 2000).map((stem) => `  ${stem}`));
    if (this.noPrompt.length > 2000) lines.push(`  …and ${n(this.noPrompt.length - 2000)} more`);
    if (this.sampleOutline && s.promptsSaved === 0 && s.promptsNone > 0) {
      lines.push('', 'No prompts were found at all. Field names of one detail answer, for troubleshooting:',
        JSON.stringify(this.sampleOutline, null, 1));
    }
    return lines.join('\r\n') + '\r\n';
  }
}
