/**
 * Higgsfield Bulk Downloader by zGenMedia: the downloader tab.
 * Wires the page to the pipeline in src/engine.js.
 */
import { Engine } from './src/engine.js';
import { Higgsfield } from './src/higgsfield.js';
import { Library, canWrite, loadSavedFolder, saveFolder, REPORT_NAME } from './src/store.js';
import { formatBytes, formatDuration } from './src/util.js';

const $ = (id) => document.getElementById(id);
const OPTIONS_KEY = 'zgm-options';
const LOG_MAX = 400; // the log is trimmed so a long run cannot bloat the page

let folder = null;      // FileSystemDirectoryHandle the person picked
let engine = null;
let library = null;
let connected = false;
let samples = [];       // [time, filesDone, bytes] for rate and time left
let ticker = null;

const hf = new Higgsfield(log);

// ── Log ────────────────────────────────────────────────────────────────────

function log(message, level = 'info') {
  const box = $('log');
  const line = document.createElement('div');
  line.className = level;
  line.textContent = `${new Date().toLocaleTimeString([], { hour12: false })}  ${message}`;
  box.append(line);
  while (box.childElementCount > LOG_MAX) box.firstElementChild.remove();
  box.scrollTop = box.scrollHeight;
  if (level === 'err' || level === 'warn') $('log-card').open = true;
}

// ── Setup ──────────────────────────────────────────────────────────────────

function setAccount(state, text) {
  const pill = $('account-pill');
  pill.className = `pill ${state === 'ok' ? 'ok' : state === 'bad' ? 'bad' : ''}`;
  pill.textContent = state === 'ok' ? 'Signed in' : state === 'bad' ? 'Not ready' : 'Checking';
  $('account-text').textContent = text;
  $('btn-open-hf').hidden = state !== 'bad';
  $('btn-recheck').hidden = state !== 'bad';
}

let openedOne = false;

async function checkAccount() {
  setAccount('checking', 'Looking for your Higgsfield tab…');
  let result;
  try {
    result = await hf.connect();
    if (!result.ok && result.code === 'no-tab' && !result.detail && !openedOne) {
      // No Higgsfield tab anywhere: open one in the background and look again.
      openedOne = true;
      setAccount('checking', 'Opening Higgsfield in a new tab…');
      const tab = await Higgsfield.openTab(false);
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if ((await chrome.tabs.get(tab.id)).status === 'complete') break;
      }
      result = await hf.connect();
    }
  } catch (e) { result = { ok: false, code: 'error', detail: e.message }; }

  connected = result.ok;
  if (result.ok) {
    setAccount('ok', 'Found your signed-in Higgsfield tab. Leave it open while downloading.');
  } else if (result.code === 'signed-out') {
    setAccount('bad', 'Higgsfield is open in this browser but not signed in there. Sign in on that tab, then press Check again. '
      + 'If you are signed in inside a private (InPrivate / Incognito) window, turn on “Allow in InPrivate” for this extension on the extensions page, or sign in in a normal window.');
  } else if (result.code === 'not-loaded') {
    setAccount('bad', 'The Higgsfield tab has not finished loading. Wait until your library shows there, then press Check again.');
  } else if (result.code === 'error') {
    setAccount('bad', /did not answer/.test(result.detail)
      ? 'The Higgsfield tab is open but asleep and did not wake up. Click the Higgsfield tab once, wait for your library to show, then come back here and press Check again.'
      : `The Higgsfield tab is open but the extension could not read it (${result.detail}). On the extensions page, open this extension\'s Details and set “Site access” to “On all sites”, reload the Higgsfield tab, then press Check again.`);
  } else {
    setAccount('bad', result.detail || 'No Higgsfield tab is open in this browser. Press Open Higgsfield, sign in, then press Check again.');
  }
  if (!result.ok) log(`Account check: ${result.code}${result.detail ? ' (' + result.detail + ')' : ''}, Higgsfield tabs seen: ${result.tabs ?? 0}`, 'warn');
  return connected;
}

function showFolder() {
  if (!folder) return;
  $('folder-text').textContent = `${folder.name} › Higgsfield${$('opt-months').checked ? ' › month folders' : ''}`;
  $('btn-folder').textContent = 'Change folder';
}

async function chooseFolder() {
  try {
    folder = await showDirectoryPicker({ id: 'zgenmedia-higgsfield', mode: 'readwrite' });
    await saveFolder(folder);
    showFolder();
    setupError('');
  } catch (e) {
    if (e.name !== 'AbortError') setupError(`That folder cannot be used (${e.message}). Pick a different one; system folders are not allowed.`);
  }
}

function setupError(text) {
  $('setup-error').textContent = text;
  $('setup-error').hidden = !text;
}

function readOptions() {
  return {
    images: $('opt-images').checked,
    videos: $('opt-videos').checked,
    prompts: $('opt-prompts').checked,
    uploads: $('opt-uploads').checked,
    souls: $('opt-souls').checked,
    favouritesOnly: $('opt-favs').checked,
    byMonth: $('opt-months').checked,
    speed: $('opt-speed').value,
  };
}

function restoreOptions() {
  let o;
  try { o = JSON.parse(localStorage.getItem(OPTIONS_KEY)); } catch { /* first run */ }
  if (!o) return;
  $('opt-images').checked = o.images ?? true;
  $('opt-videos').checked = o.videos ?? true;
  $('opt-prompts').checked = o.prompts ?? true;
  $('opt-uploads').checked = o.uploads ?? true;
  $('opt-souls').checked = o.souls ?? true;
  $('opt-favs').checked = o.favouritesOnly ?? false;
  $('opt-months').checked = o.byMonth ?? true;
  if (['gentle', 'normal', 'fast'].includes(o.speed)) $('opt-speed').value = o.speed;
}

// ── Run ────────────────────────────────────────────────────────────────────

let starting = false;

async function start(seed = null) {
  if (starting || (engine && ['running', 'paused', 'stopping'].includes(engine.s.phase))) return;
  starting = true;
  try { await begin(seed); } finally { starting = false; }
}

async function begin(seed) {
  setupError('');
  $('summary').hidden = true;
  const options = readOptions();
  if (!options.images && !options.videos) return setupError('Tick Images, Videos and audio, or both.');
  if (!folder) return setupError('Choose a folder to save to first (step 2).');
  try {
    // Must run straight from the click so the browser may ask for access.
    if (!(await canWrite(folder, true))) return setupError('The browser was not allowed to write to that folder. Choose it again and allow access.');
  } catch (e) {
    return setupError(`The saved folder is no longer available (${e.message}). Choose a folder again.`);
  }
  if (!connected && !(await checkAccount())) return setupError('Open Higgsfield and sign in first (step 1).');

  try { localStorage.setItem(OPTIONS_KEY, JSON.stringify(options)); } catch { /* not kept */ }

  library = new Library(folder, { byMonth: options.byMonth });
  try { await library.open(); }
  catch (e) { return setupError(e.message); }

  engine = new Engine({ hf, library, options, log });
  samples = [];
  $('setup').hidden = true;
  $('progress').hidden = false;
  $('summary').hidden = true;
  document.querySelectorAll('.prompt-stat').forEach((el) => { el.hidden = !options.prompts; });
  log(seed ? `Retrying ${seed.files.length} files and ${seed.prompts.length} prompts.`
    : `Started. Saving to ${library.describe()}. Speed: ${options.speed}.`);
  ticker = setInterval(render, 500);
  render();
  starting = false; // the run itself is tracked by engine.s.phase from here

  try { await engine.run(seed); }
  catch (e) { engine.s.phase = 'error'; engine.s.note = e.message; log(e.message, 'err'); }
  clearInterval(ticker);
  render();
  finish();
}

function finish() {
  const s = engine.s;
  const n = (v) => v.toLocaleString();
  const took = formatDuration((s.endedAt - s.startedAt) / 1000);
  const parts = [`${n(s.saved)} files saved`, `${n(s.skipped)} already in the folder`];
  if (s.failed) parts.push(`${n(s.failed)} failed`);
  if (engine.opt.prompts) parts.push(`${n(s.promptsSaved)} prompts saved`);
  const box = $('summary');
  box.hidden = false;
  if (s.phase === 'error') {
    box.className = 'notice notice-err';
    box.textContent = `Stopped by an error: ${s.note} What was saved is safe; start again to continue where it left off.`;
  } else {
    box.className = `notice ${s.failed || s.promptsFailed ? 'notice-warn' : 'notice-ok'}`;
    box.textContent = `${s.phase === 'done' ? 'Finished' : 'Stopped'} in ${took || 'under a second'}: ${parts.join(', ')}. `
      + `Details are in ${REPORT_NAME} inside the Higgsfield folder.`;
  }
  log(box.textContent, s.phase === 'error' ? 'err' : 'ok');
}

function retryFailed() {
  const seed = {
    files: engine.failures.map((f) => f.item),
    prompts: engine.promptFailures.map((f) => f.item),
  };
  start(seed);
}

async function resume() {
  const code = engine.s.pauseCode;
  try {
    if (code === 'folder' && !(await canWrite(folder, true))) return;
    if ((code === 'no-tab' || code === 'signed-out') && !(await hf.connect()).ok) {
      engine.s.pauseReason = 'Still no signed-in Higgsfield tab. Open higgsfield.ai, sign in, then press Resume.';
      return render();
    }
  } catch (e) { log(`Could not resume yet: ${e.message}`, 'warn'); return; }
  engine.resume();
  render();
}

// ── Display ────────────────────────────────────────────────────────────────

function render() {
  if (!engine) return;
  const s = engine.s;
  const n = (v) => v.toLocaleString();
  const running = s.phase === 'running', paused = s.phase === 'paused';
  const ended = ['done', 'stopped', 'error'].includes(s.phase);
  const done = s.saved + s.skipped + s.failed;

  // Rate over the last ~12 seconds.
  const now = Date.now();
  samples.push([now, done, s.bytes]);
  while (samples.length > 2 && now - samples[0][0] > 12000) samples.shift();
  const [t0, d0, b0] = samples[0];
  const dt = (now - t0) / 1000;
  const perSec = dt > 1 ? (done - d0) / dt : 0;
  const bytesPerSec = dt > 1 ? (s.bytes - b0) / dt : 0;

  let headline;
  if (s.phase === 'done') headline = 'Finished';
  else if (s.phase === 'stopped') headline = 'Stopped';
  else if (s.phase === 'error') headline = 'Stopped by an error';
  else if (s.phase === 'stopping') headline = 'Stopping…';
  else if (paused) headline = 'Paused';
  else if (!s.scanDone) headline = `Reading your library (page ${s.pagesRead + 1}) and downloading`;
  else headline = 'Downloading';
  $('headline').textContent = headline;

  const bar = $('bar');
  const known = s.scanDone ? s.found : null;
  const pct = known ? Math.min(100, (done / known) * 100) : 0;
  bar.classList.toggle('busy', !s.scanDone && running);
  $('bar-fill').style.width = `${ended && s.phase === 'done' ? 100 : pct}%`;
  bar.setAttribute('aria-valuenow', String(Math.round(pct)));

  let barText;
  if (known != null) barText = `${n(done)} of ${n(known)} files`;
  else barText = `${n(done)} files done, ${n(s.found)} found so far${s.total ? ` of about ${n(s.total)} in your library` : ''}`;
  if (engine.opt.prompts) {
    const pDone = s.promptsSaved + s.promptsSkipped + s.promptsNone + s.promptsFailed;
    barText += ` · prompts ${n(pDone)} of ${n(s.promptWanted)}${s.scanDone ? '' : '+'}`;
  }
  $('bar-text').textContent = barText;

  let rate = '';
  if (running && perSec > 0) {
    rate = `${perSec.toFixed(1)} files/s · ${formatBytes(bytesPerSec)}/s`;
    if (known != null && known > done) rate += ` · about ${formatDuration((known - done) / perSec)} left`;
  }
  $('rate').textContent = rate;

  $('pause-box').hidden = !paused || s.pauseCode === 'user';
  $('pause-box').textContent = s.pauseReason;
  $('note').hidden = !s.note || !running;
  $('note').textContent = s.note;

  $('st-saved').textContent = n(s.saved);
  $('st-skipped').textContent = n(s.skipped);
  $('st-failed').textContent = n(s.failed + s.promptsFailed);
  $('st-failed').classList.toggle('some', s.failed + s.promptsFailed > 0);
  $('st-bytes').textContent = formatBytes(s.bytes);
  $('st-prompts').textContent = n(s.promptsSaved + s.promptsSkipped);
  $('st-noprompt').textContent = n(s.promptsNone);

  $('btn-pause').hidden = !running;
  $('btn-resume').hidden = !paused;
  $('btn-pause-hf').hidden = !(paused && (s.pauseCode === 'no-tab' || s.pauseCode === 'signed-out'));
  $('btn-stop').hidden = ended || s.phase === 'stopping';
  $('btn-retry').hidden = !(ended && engine.failures.length + engine.promptFailures.length > 0);
  $('btn-back').hidden = !ended;
  $('keep-open').hidden = ended;

  document.title = ended ? `${headline} · zGenMedia`
    : known ? `${Math.floor(pct)}% saved | Higgsfield Bulk Downloader` : `${n(done)} saved | Higgsfield Bulk Downloader`;
}

// ── Wiring ─────────────────────────────────────────────────────────────────

$('btn-folder').addEventListener('click', chooseFolder);
$('btn-start').addEventListener('click', () => start());
$('btn-recheck').addEventListener('click', checkAccount);
$('btn-open-hf').addEventListener('click', () => Higgsfield.openTab());
$('btn-pause-hf').addEventListener('click', () => Higgsfield.openTab());
$('btn-pause').addEventListener('click', () => { engine.pause('', 'user'); render(); });
$('btn-resume').addEventListener('click', resume);
$('btn-stop').addEventListener('click', () => { engine.stop(); render(); });
$('btn-retry').addEventListener('click', retryFailed);
$('btn-back').addEventListener('click', () => {
  $('progress').hidden = true;
  $('summary').hidden = true;
  $('setup').hidden = false;
  document.title = 'Higgsfield Bulk Downloader by zGenMedia';
  checkAccount();
});
$('opt-months').addEventListener('change', showFolder);

// Coming back from signing in on the Higgsfield tab: look again.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !connected && !$('setup').hidden) checkAccount();
});

addEventListener('beforeunload', (e) => {
  if (engine && ['running', 'paused', 'stopping'].includes(engine.s.phase)) e.preventDefault();
});

(async function init() {
  $('version').textContent = `v${chrome.runtime.getManifest().version} · zGenMedia`;
  restoreOptions();
  if (!('showDirectoryPicker' in window)) {
    setupError('This browser cannot save straight to a folder. Use current Microsoft Edge or Google Chrome on a computer.');
    $('btn-start').disabled = true;
    $('btn-folder').disabled = true;
  }
  folder = await loadSavedFolder();
  showFolder();
  await checkAccount();
})();
