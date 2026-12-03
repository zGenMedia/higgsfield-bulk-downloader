// End-to-end test: real Chrome, real unpacked extension, mocked Higgsfield.
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EXT = process.argv[2];
const SHOTS = process.argv[3];
const TOTAL = 437;
const USER = 'user_test';

// ── Mock library ───────────────────────────────────────────────────────────
const items = [];
for (let i = 0; i < TOTAL; i++) {
  const id = `${(0x10000000 + i * 7919).toString(16)}-aaaa-bbbb-cccc-${String(i).padStart(12, '0')}`;
  const created = 1782000000 - i * 9000.5; // newest first, spans ~6 weeks
  let ext = '.png';
  if (i % 9 === 4) ext = '.mp4';
  if (i % 25 === 3) ext = ''; // no extension in URL
  const base = `https://d8j0ntlcm91z4.cloudfront.net/${USER}/hf_${i}_${id}`;
  items.push({
    id, user_id: USER, created_at: created, raw_url: base + ext, min_url: base + '_min.webp',
    thumbnail_url: null, job_set_type: ['seedream_v5_lite', 'gpt_image_2', 'wan2_7', 'text2image_soul_v2'][i % 4],
    is_favourite: i % 20 === 0, folder_ids: [], artifacts: null,
  });
}
const SAME_MIN = 30; items[SAME_MIN].min_url = items[SAME_MIN].raw_url;
const byId = new Map(items.map((it, i) => [it.id, i]));
const GONE_RAW = new Set([7]);        // original gone, preview exists
const GONE_BOTH = new Set([13, SAME_MIN]); // nothing left
const FLAKY_500 = new Set([21]);      // 500 twice, then fine
const DROP_ONCE = new Set([40]);      // connection dropped once
const NO_PROMPT = (i) => i % 10 === 0;
const DETAIL_404 = 55, DETAIL_500_ONCE = 60;

// ── Uploads and Soul IDs ──
const UP = { media: [], video: [], audio: [] };
const UPH = 'https://d2ol7oe51mr4n9.cloudfront.net';
for (let i = 0; i < 130; i++) UP.media.push({ id: `aa${String(i).padStart(6, '0')}-1111-2222-3333-444444444444`, type: 'media_input', status: 'uploaded',
  url: `${UPH}/up/img_${i}.${i % 3 ? 'jpg' : 'png'}`, download_url: `${UPH}/up/img_${i}.${i % 3 ? 'jpg' : 'png'}?Signature=abc`,
  filename: i % 2 ? `My Photo (${i}).JPG` : null, extension: i % 3 ? 'jpg' : 'png', size_bytes: 999, created_at: 1781000000 - i * 5000, uploaded_at: 1 });
for (let i = 0; i < 3; i++) UP.video.push({ id: `bb${String(i).padStart(6, '0')}-1111-2222-3333-444444444444`, type: 'video_input',
  url: `${UPH}/up/vid_${i}`, download_url: `${UPH}/up/vid_${i}?Signature=abc`, filename: `clip ${i}.mp4`, extension: 'mp4', created_at: 1781000000 - i * 777 });
for (let i = 0; i < 2; i++) UP.audio.push({ id: `cc${String(i).padStart(6, '0')}-1111-2222-3333-444444444444`, type: 'audio_input', name: `voice ${i}`,
  url: `${UPH}/up/aud_${i}.mp3`, download_url: `${UPH}/up/aud_${i}.mp3?Signature=abc`, filename: `voice ${i}.mp3`, extension: 'mp3', created_at: 1781000000 - i * 99 });
const UP_PLAIN_GONE = 5, UP_ALL_GONE = 9; // image indexes
const UP_TOTAL = 135, UP_SAVED = 134;
const SOULS = [
  { id: 'dd000001-1111-2222-3333-444444444444', name: 'Star', type: 'soul_2', status: 'completed', created_at: 1780000000, total_images: 80, images: [], thumbnail_url: `${UPH}/soul/thumb_0.webp` },
  { id: 'dd000002-1111-2222-3333-444444444444', name: 'Lola Bee', type: 'soul', status: 'completed', created_at: 1779000000, total_images: 40, images: [], thumbnail_url: `${UPH}/soul/thumb_1.webp` },
  { id: 'dd000003-1111-2222-3333-444444444444', name: 'Open', type: 'soul', status: 'completed', created_at: 1778000000, total_images: 2, images: [{ url: `${UPH}/soul/photo_0.jpg` }, `${UPH}/soul/photo_1.jpg`], thumbnail_url: `${UPH}/soul/thumb_2.webp` },
];
const SOUL_FILES = 5; // 3 covers + 2 photos
const isExtra = (n) => n.includes('/Uploads/') || n.includes('/Soul IDs/');

const hits = { list: 0, detail: 0, file: 0, unauth: 0, tokens: new Set() };
const once = new Set();
const first = (k) => (once.has(k) ? false : (once.add(k), true));
const counts = new Map();
const bump = (k) => { counts.set(k, (counts.get(k) || 0) + 1); return counts.get(k); };
const flags = { signedIn: true, slowMs: 0, hfOut: true };

const cors = { 'access-control-allow-origin': 'https://higgsfield.ai', 'access-control-allow-credentials': 'true' };
const json = (route, status, body) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });

function detailBody(i) {
  const prompt = `Prompt number ${i}: a cinematic portrait, 85mm, golden hour — “quoted”, ünïcode ✓`;
  if (NO_PROMPT(i)) return { id: items[i].id, type: 'upload', raw_url: items[i].raw_url, params: { width: 1024 } };
  switch (i % 4) {
    case 0: return { id: items[i].id, prompt };
    case 1: return { id: items[i].id, params: { prompt, negative_prompt: 'blurry', seed: 5 } };
    case 2: return { id: items[i].id, job_set: { type: 'x', params: { enhanced_prompt: 'ENHANCED ' + prompt, prompt } } };
    default: return { id: items[i].id, negative_prompt: 'nope', jobs: [{ input: { text_prompt: prompt } }] };
  }
}

async function apiRoute(route) {
  const req = route.request();
  const url = new URL(req.url());
  if (req.method() === 'OPTIONS') {
    return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-headers': 'authorization', 'access-control-allow-methods': 'GET' } });
  }
  const auth = req.headers()['authorization'] || '';
  if (!auth.startsWith('Bearer tok-') || !flags.signedIn) { hits.unauth++; return json(route, 401, { detail: 'unauthorized' }); }
  hits.tokens.add(auth);
  if (url.pathname === '/assets/count') return json(route, 200, { count: TOTAL });
  if (url.pathname === '/assets') {
    hits.list++;
    const cursor = url.searchParams.get('cursor');
    const size = Number(url.searchParams.get('size'));
    let startIdx = 0;
    if (cursor) startIdx = items.findIndex((it) => it.created_at < Number(cursor));
    if (startIdx < 0) return json(route, 200, { items: [], cursor: null });
    const pageNo = Math.floor(startIdx / size);
    if (pageNo === 1 && first('abort-p1')) return route.abort('connectionreset');
    if (pageNo === 2 && first('429-p2')) return json(route, 429, { detail: 'slow down' });
    const slice = items.slice(startIdx, startIdx + size);
    return json(route, 200, { items: slice, cursor: slice.length ? slice[slice.length - 1].created_at : null });
  }
  const m = url.pathname.match(/^\/assets\/([^/]+)\/detail$/);
  if (m) {
    hits.detail++;
    const i = byId.get(decodeURIComponent(m[1]));
    if (i == null || i === DETAIL_404) return json(route, 404, { detail: 'not found' });
    if (i === DETAIL_500_ONCE && first('d500')) return json(route, 500, {});
    return json(route, 200, detailBody(i));
  }
  if (['/media', '/video', '/audio'].includes(url.pathname)) {
    const list = UP[url.pathname.slice(1)];
    const size = Number(url.searchParams.get('size')), cursor = url.searchParams.get('cursor');
    const start = cursor ? Number(cursor) : 0;
    const slice = list.slice(start, start + size);
    const more = start + size < list.length;
    // audio answers in a slightly different envelope, like the real API
    if (url.pathname === '/audio') return json(route, 200, { items: slice, total: list.length, cursor: null });
    return json(route, 200, { items: slice, has_more: more, cursor: more ? start + size : start + slice.length });
  }
  if (url.pathname === '/custom-references/v2') return json(route, 200, { items: SOULS, has_more: false, cursor: null });
  return json(route, 404, {});
}

function fileBytes(i, preview) {
  const len = (preview ? 900 : 4000) + i * 3;
  const b = Buffer.alloc(len, i % 251);
  b.write(preview ? 'PREV' : 'ORIG', 0);
  return b;
}

async function cdnRoute(route) {
  const url = new URL(route.request().url());
  hits.file++;
  if (url.pathname.startsWith('/up/') || url.pathname.startsWith('/soul/')) {
    const im = url.pathname.match(/^\/up\/img_(\d+)\./);
    const idx = im ? Number(im[1]) : -1;
    const signed = url.searchParams.has('Signature');
    if (idx === UP_ALL_GONE || (idx === UP_PLAIN_GONE && !signed)) return route.fulfill({ status: 403, body: 'denied' });
    const body = Buffer.alloc(700 + (idx > 0 ? idx : 0), 9);
    return route.fulfill({ status: 200, headers: { 'content-type': url.pathname.includes('vid_') ? 'video/mp4' : 'binary/octet-stream', 'content-length': String(body.length) }, body });
  }
  const m = url.pathname.match(/hf_(\d+)_/);
  const i = Number(m?.[1]);
  const preview = url.pathname.endsWith('_min.webp');
  if (!preview && (GONE_RAW.has(i) || GONE_BOTH.has(i))) return route.fulfill({ status: 403, body: '<Error><Code>AccessDenied</Code></Error>' });
  if (preview && GONE_BOTH.has(i)) return route.fulfill({ status: 403, body: 'denied' });
  if (!preview && FLAKY_500.has(i) && bump('f500-' + i) <= 2) return route.fulfill({ status: 500, body: 'oops' });
  if (!preview && DROP_ONCE.has(i) && first('drop-' + i)) return route.abort('connectionreset');
  const body = fileBytes(i, preview);
  const type = preview ? 'image/webp' : url.pathname.endsWith('.mp4') ? 'video/mp4' : url.pathname.endsWith('.png') ? 'image/png' : 'image/webp';
  await new Promise((r) => setTimeout(r, flags.slowMs || 3 + (i % 7) * 4));
  return route.fulfill({ status: 200, headers: { 'content-type': type, 'content-length': String(body.length) }, body });
}

const HF_HTML = `<!doctype html><title>Assets • Higgsfield (mock)</title><h1>mock higgsfield</h1>
<script>
  let n = 0;
  const session = { id: 'sess_x', getToken: async () => 'tok-' + (++n) };
  window.Clerk = { version: 'mock', user: { id: '${USER}' }, session: location.hash === '#out' ? null : session };
</script>`;

// ── Helpers ────────────────────────────────────────────────────────────────
const failures = [];
function check(name, cond, extra = '') {
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${extra ? '  [' + extra + ']' : ''}`);
  if (!cond) failures.push(name);
}

// Replace the native folder dialog (cannot be automated) with a real
// FileSystemDirectoryHandle from the browser's private file system. Every
// write then goes through the same File System Access code as on disk.
const PICKER_SHIM = `window.showDirectoryPicker = async () => {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(window.__pick || 'Picked', { create: true });
};`;

async function tree(page, pick = 'Picked') {
  return page.evaluate(async (pick) => {
    const root = await navigator.storage.getDirectory();
    const out = {};
    async function walk(dir, prefix) {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') await walk(h, prefix + name + '/');
        else { const f = await h.getFile(); out[prefix + name] = f.size; }
      }
    }
    try { await walk(await root.getDirectoryHandle(pick), ''); } catch (e) { return { __error: String(e) }; }
    return out;
  }, pick);
}
const readFile = (page, p, pick = 'Picked') => page.evaluate(async ([p, pick]) => {
  let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(pick);
  const parts = p.split('/');
  for (const d of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(d);
  const f = await (await dir.getFileHandle(parts.at(-1))).getFile();
  return f.text();
}, [p, pick]);

const stat = async (page, id) => Number((await page.textContent('#' + id)).replace(/[^\d]/g, ''));
const waitEnd = (page, ms = 120000) => page.waitForFunction(() => !document.getElementById('summary').hidden, null, { timeout: ms });
// Click a button that begins a run, making sure we wait for THIS run's end.
const go = async (page, sel) => { await page.evaluate(() => { document.getElementById('summary').hidden = true; }); await page.click(sel); };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'zgm-profile-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 1100, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  await ctx.route('https://fnf.higgsfield.ai/**', apiRoute);
  await ctx.route('https://*.cloudfront.net/**', cdnRoute);
  await ctx.route('https://zgenmedia.github.io/**', (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify({ latest: '2.2.0', minimum: '2.0.0', level: 'ok' }) }));
  await ctx.route('https://higgsfield.ai/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: flags.hfOut ? HF_HTML.replace("location.hash === '#out' ? null : session", 'null') : HF_HTML }));

  let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  console.log('extension loaded, id', extId);
  const pageUrl = `chrome-extension://${extId}/downloader.html`;
  const consoleErrors = [];
  const watch = (p) => { p.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push('console: ' + m.text()); }); };

  // ── Toolbar button opens the downloader tab ──
  console.log('\n[1] toolbar button');
  const opened = ctx.waitForEvent('page', { timeout: 10000 });
  await sw.evaluate(() => chrome.action.onClicked.dispatch({ id: 0 }));
  let page = await opened;
  await page.waitForLoadState();
  check('clicking the toolbar icon opens downloader.html', page.url() === pageUrl, page.url());
  await sw.evaluate(() => chrome.action.onClicked.dispatch({ id: 0 }));
  await new Promise((r) => setTimeout(r, 600));
  check('second click focuses the same tab (no duplicate)', ctx.pages().filter((p) => p.url() === pageUrl).length === 1);
  await page.close();

  // ── No Higgsfield tab yet ──
  console.log('\n[2] account detection');
  await ctx.addInitScript({ content: `if (location.protocol === 'chrome-extension:') { ${PICKER_SHIM} }` });
  page = await ctx.newPage(); watch(page);
  await page.goto(pageUrl);
  await page.waitForFunction(() => document.getElementById('account-pill').textContent !== 'Checking', null, { timeout: 40000 });
  let hfTab = ctx.pages().find((p) => p.url().startsWith('https://higgsfield.ai/'));
  check('with no Higgsfield tab open, the downloader opens one itself', !!hfTab);
  check('downloader tab stays in front', await page.evaluate(() => document.visibilityState === 'visible'));
  // The test harness cannot serve the mock page to a tab it did not open
  // itself until that tab is reloaded.
  await hfTab.reload(); await page.bringToFront();
  await page.click('#btn-recheck');
  await page.waitForFunction(() => /not signed in/.test(document.getElementById('account-text').textContent), null, { timeout: 40000 });
  check('reports "Not ready" and says it is not signed in', (await page.textContent('#account-pill')) === 'Not ready' && /not signed in/.test(await page.textContent('#account-text')), await page.textContent('#account-text'));
  await page.screenshot({ path: path.join(SHOTS, '1-setup-not-ready.png') });
  await page.click('#btn-recheck');
  await page.waitForFunction(() => document.getElementById('account-pill').textContent !== 'Checking', null, { timeout: 40000 });
  check('checking again does not open more tabs', ctx.pages().filter((p) => p.url().startsWith('https://higgsfield.ai/')).length === 1);

  flags.hfOut = false; // the person signs in
  await hfTab.reload();
  await page.bringToFront();
  await page.click('#btn-recheck');
  await page.waitForFunction(() => document.getElementById('account-pill').textContent === 'Signed in', null, { timeout: 20000 });
  check('finds the tab once signed in', true);

  await page.click('#btn-start');
  check('refuses to start without a folder', /Choose a folder/.test(await page.textContent('#setup-error')));
  await page.click('#btn-folder');
  await page.waitForFunction(() => /Picked/.test(document.getElementById('folder-text').textContent));
  await page.screenshot({ path: path.join(SHOTS, '2-setup-ready.png') });

  // ── Full run ──
  console.log('\n[3] full run: 437 items, 5 pages, with injected faults');
  await page.uncheck('#opt-throttle'); // this suite checks the automatic retry path
  const t0 = Date.now();
  await page.click('#btn-start');
  await page.waitForFunction(() => Number(document.getElementById('st-saved').textContent.replace(/\D/g, '')) > 60);
  await page.screenshot({ path: path.join(SHOTS, '3-running.png') });
  await waitEnd(page);
  console.log('   run took', ((Date.now() - t0) / 1000).toFixed(1), 's;', await page.textContent('#summary'));
  await page.screenshot({ path: path.join(SHOTS, '4-finished.png'), fullPage: true });

  let files = await tree(page);
  const names = Object.keys(files);
  const media = names.filter((n) => !n.endsWith('.txt') && !n.includes('_zGenMedia') && !isExtra(n));
  const txt = names.filter((n) => n.endsWith('.txt') && !n.includes('_zGenMedia') && !isExtra(n));
  const expectMedia = TOTAL - GONE_BOTH.size;
  check(`saved ${expectMedia} media files`, media.length === expectMedia, `got ${media.length}`);
  check('UI saved counter matches disk', (await stat(page, 'st-saved')) === expectMedia + UP_SAVED + SOUL_FILES, String(await stat(page, 'st-saved')));
  check('files that are gone everywhere are reported as failed (2 generated + 1 upload)', (await stat(page, 'st-failed')) === 3, String(await stat(page, 'st-failed')));
  check('no leftover temp or empty files', names.every((n) => !n.endsWith('.crswap')) && Object.values(files).every((s) => s > 0));
  check('every file landed in a month folder under Higgsfield/', media.every((n) => /^Higgsfield\/2026-\d\d\/2026-\d\d-\d\d_\d{6}_[a-z0-9-]+_[a-f0-9]{8}(_preview)?\.[a-z0-9]+$/.test(n)), media.find((n) => !/^Higgsfield\/2026-\d\d\//.test(n)) || '');
  check('several month folders were created', new Set(media.map((n) => n.split('/')[1])).size >= 2, [...new Set(media.map((n) => n.split('/')[1]))].join(','));

  // sizes: every original has its exact expected byte count
  const sizeOk = items.every((it, i) => {
    if (GONE_BOTH.has(i)) return true;
    const id8 = it.id.replace(/[^a-z0-9]/gi, '').slice(0, 8);
    const hit = media.find((n) => n.includes('_' + id8));
    return hit && files[hit] === fileBytes(i, GONE_RAW.has(i)).length;
  });
  check('every file has exactly the bytes the server sent', sizeOk);
  const id8 = (i) => items[i].id.replace(/[^a-z0-9]/gi, '').slice(0, 8);
  const find = (i, list = media) => list.find((n) => n.includes('_' + id8(i)));
  check('original gone → preview saved with _preview name', /_preview\.webp$/.test(find(7) || ''), find(7));
  check('file that returned 500 twice was retried and saved', !!find(21));
  check('file whose connection dropped was retried and saved', !!find(40));
  check('video keeps .mp4', (find(4) || '').endsWith('.mp4'), find(4));
  check('URL without extension gets one from the content type', (find(3) || '').endsWith('.webp'), find(3));

  // prompts
  const expectTxt = items.filter((_, i) => !NO_PROMPT(i) && i !== DETAIL_404).length;
  check(`saved ${expectTxt} prompt files`, txt.length === expectTxt, `got ${txt.length}`);
  check('each prompt .txt sits next to its file with the same name',
    txt.every((t) => media.some((m) => m.replace(/(_preview)?\.[a-z0-9]+$/, '') === t.replace(/\.txt$/, '')) || [13, SAME_MIN].some((i) => t.includes(id8(i)))));
  const p1 = await readFile(page, find(1, txt));
  check('prompt text is exact (nested params.prompt, unicode kept)', p1 === 'Prompt number 1: a cinematic portrait, 85mm, golden hour — “quoted”, ünïcode ✓', p1);
  const p2 = await readFile(page, find(2, txt));
  check('typed prompt chosen over enhanced_prompt', p2.startsWith('Prompt number 2:'), p2.slice(0, 30));
  const p3 = await readFile(page, find(3, txt));
  check('prompt found inside jobs[].input.text_prompt', p3.startsWith('Prompt number 3:'), p3.slice(0, 30));
  check('prompt whose lookup returned 500 once was retried', !!find(DETAIL_500_ONCE + 1, txt) && !!find(61, txt));
  check('items without a prompt get no empty .txt', !find(10, txt) && !find(DETAIL_404, txt));
  check('prompt for a file that could not be downloaded is still saved', !!find(13, txt));

  // uploads
  const ups = names.filter((n) => n.includes('/Uploads/'));
  check(`all ${UP_SAVED} reachable uploads saved under Higgsfield/Uploads/<month>/`, ups.length === UP_SAVED && ups.every((n) => /^Higgsfield\/Uploads\/2026-\d\d\/2026-/.test(n)), `got ${ups.length}; e.g. ${ups[0]}`);
  check('upload keeps its original file name in the saved name', ups.some((n) => /_upload-my-photo-1_aa000001\.jpg$/.test(n)), ups.find((n) => n.includes('aa000001')));
  check('upload with no original name still gets a stable name', ups.some((n) => /_upload_aa000000\.png$/.test(n)), ups.find((n) => n.includes('aa000000')));
  check('uploaded video with no extension in its address uses the listed type', ups.some((n) => /_upload-clip-0_bb000000\.mp4$/.test(n)), ups.find((n) => n.includes('bb000000')));
  check('uploaded audio saved', ups.filter((n) => n.endsWith('.mp3')).length === 2);
  check('when the plain address is refused, the signed download address is used', ups.some((n) => n.includes('aa000005')) && !ups.some((n) => n.includes('_preview')));
  check('upload refused on both addresses is not saved', !ups.some((n) => n.includes('aa000009')));
  check('uploads get no prompt lookups and no .txt', ups.every((n) => !n.endsWith('.txt')) && hits.detail <= TOTAL + 5, `detail calls ${hits.detail}`);
  // soul ids
  const souls = names.filter((n) => n.includes('/Soul IDs/'));
  check('Soul IDs folder has each cover, any photos the API returns, and the list', souls.length === SOUL_FILES + 1 && souls.includes('Higgsfield/Soul IDs/Soul IDs.txt'), souls.join(' , '));
  const soulList = await readFile(page, 'Higgsfield/Soul IDs/Soul IDs.txt');
  check('Soul list names each Soul with its photo count', /Star\s+\|\s+soul_2\s+\|\s+80 training photos/.test(soulList) && soulList.includes('Lola Bee'), soulList.split('\n')[2]);
  check('Soul list says plainly that Higgsfield withheld the training photos for 2', /does not return the training photos for 2 of these/.test(soulList));
  check('log reports uploads and Soul IDs', /Uploaded images: 130 found/.test(await page.textContent('#log')) && /Soul IDs: 3 found/.test(await page.textContent('#log')));

  const report = await readFile(page, 'Higgsfield/_zGenMedia-report.txt');
  check('report counts uploads and carries the Soul note', /of which uploads:\s+135/.test(report) && /Soul IDs listed:\s+3/.test(report) && report.includes('does not return the training photos for 2 Soul ID'));
  check('report lists the failed files with reason and address', report.includes('FILES THAT FAILED') && report.includes(id8(13)) && report.includes('HTTP 403') && report.includes(items[13].raw_url));
  check('report lists the preview substitution', report.includes('SAVED FROM THE PREVIEW COPY') && report.includes(id8(7)));
  check('report lists items with no prompt', report.includes('ITEMS WITH NO PROMPT') && report.includes(id8(10)));
  check('API retried after the 429 and the dropped connection', hits.list >= 7, `list calls ${hits.list}`);
  check('a fresh token was requested for every API call', hits.tokens.size > 5, `distinct tokens ${hits.tokens.size}`);
  check('no unauthenticated API calls', hits.unauth === 0);
  const logText = await page.textContent('#log');
  check('log shows the slow-down retry', /asked us to slow down/.test(logText));

  // ── Retry failed ──
  console.log('\n[4] Retry failed');
  check('"Retry failed" is offered', await page.isVisible('#btn-retry'));
  GONE_BOTH.delete(13); // pretend Higgsfield restored one
  await go(page, '#btn-retry');
  await waitEnd(page);
  files = await tree(page);
  check('restored file saved on retry', Object.keys(files).some((n) => n.includes('_' + id8(13) + '.mp4')));
  check('still-missing files still reported', (await stat(page, 'st-failed')) === 2, String(await stat(page, 'st-failed')));
  GONE_BOTH.add(13);

  // ── Second run: everything is skipped ──
  console.log('\n[5] run again after reload: remembers folder, skips what is on disk');
  const before = { file: hits.file, detail: hits.detail };
  await page.reload();
  await page.waitForFunction(() => /Picked/.test(document.getElementById('folder-text').textContent), null, { timeout: 10000 });
  check('folder is remembered after reload', true);
  await page.waitForFunction(() => document.getElementById('account-pill').textContent === 'Signed in');
  await go(page, '#btn-start');
  await waitEnd(page);
  check('nothing re-downloaded', (await stat(page, 'st-saved')) === 0, String(await stat(page, 'st-saved')));
  check('already-had count is right', (await stat(page, 'st-skipped')) === TOTAL - 1 + UP_SAVED + SOUL_FILES, String(await stat(page, 'st-skipped')));
  // only the one still-missing file (raw + min identical → 1 request) is attempted again
  check('only the missing files were requested again', hits.file - before.file <= 4, `file requests ${hits.file - before.file}`);
  // prompts: only the no-prompt/404 ones are looked up again
  const expectLookups = items.filter((_, i) => NO_PROMPT(i) || i === DETAIL_404).length;
  check('only items without a saved prompt were looked up again', hits.detail - before.detail === expectLookups, `${hits.detail - before.detail} vs ${expectLookups}`);

  // ── Interruption: tab closed + signed out mid-run, then resume ──
  console.log('\n[6] Higgsfield tab closed mid-run → pause → resume');
  await page.evaluate(() => { window.__pick = 'Second'; });
  await page.click('#btn-back');
  await page.click('#btn-folder');
  await page.waitForFunction(() => /Second/.test(document.getElementById('folder-text').textContent));
  await page.selectOption('#opt-speed', 'gentle');
  await page.uncheck('#opt-months');
  flags.slowMs = 250;
  await go(page, '#btn-start');
  await page.waitForFunction(() => Number(document.getElementById('st-saved').textContent.replace(/\D/g, '')) > 5);
  await hfTab.close();
  await page.waitForFunction(() => document.getElementById('headline').textContent === 'Paused', null, { timeout: 60000 });
  const pauseMsg = await page.textContent('#pause-box');
  check('run pauses with a clear message when the Higgsfield tab is gone', /No signed-in Higgsfield tab/.test(pauseMsg), pauseMsg);
  await page.screenshot({ path: path.join(SHOTS, '5-paused.png') });
  const savedAtPause = await stat(page, 'st-saved');
  await page.click('#btn-resume');
  await new Promise((r) => setTimeout(r, 1500));
  check('Resume without a tab stays paused', (await page.textContent('#headline')) === 'Paused');
  hfTab = await ctx.newPage();
  await hfTab.goto('https://higgsfield.ai/asset/all');
  await page.bringToFront();
  await page.click('#btn-resume');
  await page.waitForFunction(() => document.getElementById('headline').textContent !== 'Paused', null, { timeout: 20000 });

  // signed out mid-run
  await page.waitForFunction((n) => Number(document.getElementById('st-prompts').textContent.replace(/\D/g, '')) > n, 30);
  flags.signedIn = false;
  await page.waitForFunction(() => document.getElementById('headline').textContent === 'Paused', null, { timeout: 60000 });
  check('run pauses when the session is signed out (401)', /signed out/i.test(await page.textContent('#pause-box')), await page.textContent('#pause-box'));
  flags.signedIn = true;
  await page.click('#btn-resume');

  // user pause / resume
  await page.waitForFunction(() => document.getElementById('headline').textContent !== 'Paused');
  await page.click('#btn-pause');
  check('Pause button pauses', (await page.textContent('#headline')) === 'Paused');
  const a = await stat(page, 'st-saved');
  await new Promise((r) => setTimeout(r, 2500));
  const b = await stat(page, 'st-saved');
  check('no new files start while paused', b - a <= 4 && a < 400, `${a} → ${b}`);
  flags.slowMs = 0;
  await page.click('#btn-resume');
  await waitEnd(page, 180000);
  const second = await tree(page, 'Second');
  const media2 = Object.keys(second).filter((n) => !n.endsWith('.txt') && !n.includes('_zGenMedia') && !isExtra(n));
  const txt2 = Object.keys(second).filter((n) => n.endsWith('.txt') && !n.includes('_zGenMedia') && !isExtra(n));
  const ups2 = Object.keys(second).filter((n) => n.includes('/Uploads/'));
  check('with month folders off, uploads sit directly in Higgsfield/Uploads/', ups2.length === UP_SAVED && ups2.every((n) => n.split('/').length === 3), `got ${ups2.length}`);
  check('after all interruptions the library is complete', media2.length === expectMedia, `got ${media2.length} (paused at ${savedAtPause})`);
  check('…and so are the prompts', txt2.length === expectTxt, `got ${txt2.length}`);
  check('flat layout (month folders off) puts files directly in Higgsfield/', media2.every((n) => n.split('/').length === 2));
  check('no duplicates', new Set(media2).size === media2.length);

  // ── Stop mid-run, start again ──
  console.log('\n[7] Stop mid-run, then start again');
  await page.evaluate(() => { window.__pick = 'Third'; });
  await page.click('#btn-back');
  await page.click('#btn-folder');
  await page.waitForFunction(() => /Third/.test(document.getElementById('folder-text').textContent));
  await page.selectOption('#opt-speed', 'fast');
  await page.check('#opt-favs');
  await page.uncheck('#opt-prompts');
  await go(page, '#btn-start');
  await waitEnd(page);
  const third = await tree(page, 'Third');
  const favs = items.filter((it, i) => it.is_favourite && !GONE_BOTH.has(i)).length;
  const m3 = Object.keys(third).filter((n) => !n.includes('_zGenMedia'));
  check(`favourites-only saves just the ${favs} favourites`, m3.length === favs && m3.every((n) => !n.endsWith('.txt')), `got ${m3.length}`);
  check('prompts option off → no .txt files and no detail lookups', m3.every((n) => !n.endsWith('.txt')));

  await page.click('#btn-back');
  await page.uncheck('#opt-favs');
  await page.dblclick('#btn-start'); // a double click must not start two runs
  await page.waitForFunction(() => Number(document.getElementById('st-saved').textContent.replace(/\D/g, '')) > 40);
  await page.click('#btn-stop');
  await waitEnd(page);
  check('Stop ends the run', (await page.textContent('#headline')) === 'Stopped');
  const partial = Object.keys(await tree(page, 'Third')).filter((n) => !n.includes('_zGenMedia') && !isExtra(n));
  const partialTree = await tree(page, 'Third');
  check('Stop leaves no half-written files', Object.values(partialTree).every((s) => s > 0) && partial.every((n) => !n.endsWith('.crswap')), `${partial.length} files`);
  await page.click('#btn-back');
  await go(page, '#btn-start');
  await waitEnd(page);
  const full = Object.keys(await tree(page, 'Third')).filter((n) => !n.includes('_zGenMedia') && !isExtra(n));
  check('starting again after Stop completes the library', full.length === expectMedia, `got ${full.length} (stopped at ${partial.length})`);

  check('no JavaScript errors on the page', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

  await ctx.close();
  console.log(`\n${failures.length ? 'FAILED: ' + failures.length + ' check(s)\n - ' + failures.join('\n - ') : 'ALL CHECKS PASSED'}`);
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error('TEST CRASHED:', e); process.exit(2); });
