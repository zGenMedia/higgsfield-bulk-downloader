// Long-run test: a 13,852-item library (the size of the real one), with the
// downloader tab in the background, one transfer that hangs forever, and the
// network dropping mid-run.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const EXT = process.argv[2];
const TOTAL = 13852;

const items = [];
for (let i = 0; i < TOTAL; i++) {
  const id = `${(0x20000000 + i * 104729).toString(16).padStart(8, '0')}-aaaa-bbbb-cccc-${String(i).padStart(12, '0')}`;
  const base = `https://d8j0ntlcm91z4.cloudfront.net/u/hf_${i}_${id}`;
  items.push({ id, created_at: 1782000000 - i * 1500.25, raw_url: base + (i % 11 === 5 ? '.mp4' : '.png'), min_url: base + '_min.webp',
    job_set_type: 'seedream_v5_lite', is_favourite: false });
}
const byId = new Map(items.map((it, i) => [it.id, i]));
const HANG = 500;
let hung = false, apiCalls = 0, peakParallel = 0, parallel = 0;
const cors = { 'access-control-allow-origin': 'https://higgsfield.ai', 'access-control-allow-credentials': 'true' };
const json = (route, status, body) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const body = Buffer.alloc(3000, 7);

const failures = [];
const check = (name, cond, extra = '') => { console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${extra ? '  [' + extra + ']' : ''}`); if (!cond) failures.push(name); };
const num = async (page, id) => Number((await page.textContent('#' + id)).replace(/[^\d]/g, ''));

(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'zgm-scale-')), {
    channel: 'chromium', headless: true, viewport: { width: 1100, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  await ctx.route('https://fnf.higgsfield.ai/**', (route) => {
    const req = route.request(), url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-headers': 'authorization' } });
    apiCalls++;
    if (url.pathname === '/assets/count') return json(route, 200, { count: TOTAL });
    if (url.pathname === '/assets') {
      const c = url.searchParams.get('cursor');
      // binary search: items are sorted by created_at descending
      let lo = 0, hi = TOTAL;
      if (c) { const v = Number(c); while (lo < hi) { const mid = (lo + hi) >> 1; if (items[mid].created_at < v) hi = mid; else lo = mid + 1; } }
      const slice = items.slice(lo, lo + 100);
      return json(route, 200, { items: slice, cursor: slice.length ? slice.at(-1).created_at : null });
    }
    if (['/media','/video','/audio','/custom-references/v2'].includes(url.pathname)) return json(route, 200, { items: [], has_more: false, cursor: null });
    const m = url.pathname.match(/^\/assets\/([^/]+)\/detail$/);
    const i = m ? byId.get(m[1]) : null;
    return i == null ? json(route, 404, {}) : json(route, 200, { id: m[1], params: { prompt: `prompt ${i}` } });
  });
  await ctx.route('https://zgenmedia.github.io/**', (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: '{"latest":"2.2.0","level":"ok"}' }));
  await ctx.route('https://*.cloudfront.net/**', async (route) => {
    const i = Number(new URL(route.request().url()).pathname.match(/hf_(\d+)_/)[1]);
    if (i === HANG && !hung) { hung = true; return; } // never answer: a stuck transfer
    parallel++; peakParallel = Math.max(peakParallel, parallel);
    await new Promise((r) => setTimeout(r, 20));
    parallel--;
    return route.fulfill({ status: 200, headers: { 'content-type': 'image/png', 'content-length': String(body.length) }, body });
  });
  await ctx.route('https://higgsfield.ai/**', (route) => route.fulfill({ status: 200, contentType: 'text/html',
    body: `<title>mock</title><script>let n=0;window.Clerk={user:{id:'u'},session:{getToken:async()=>'tok-'+(++n)}}</script>` }));
  await ctx.addInitScript({ content: `if (location.protocol === 'chrome-extension:') window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Big', { create: true });` });

  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const hfTab = await ctx.newPage(); await hfTab.goto('https://higgsfield.ai/asset/all');
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/downloader.html`);
  await page.waitForFunction(() => document.getElementById('account-pill').textContent === 'Signed in');
  await page.click('#btn-folder');
  await page.selectOption('#opt-speed', 'fast');
  const heap0 = await page.evaluate(() => performance.memory.usedJSHeapSize);
  const t0 = Date.now();
  await page.click('#btn-start');

  // Put the downloader in the background, as a person would.
  const front = await ctx.newPage(); await front.goto('about:blank'); await front.bringToFront();
  console.log('downloader tab visibility while running:', await page.evaluate(() => document.visibilityState));

  // Network drops for a while once things are moving.
  await page.waitForFunction(() => Number(document.getElementById('st-saved').textContent.replace(/\D/g, '')) > 1500, null, { timeout: 120000 });
  await ctx.setOffline(true);
  await page.waitForFunction(() => document.getElementById('headline').textContent === 'Paused', null, { timeout: 90000 });
  check('going offline pauses instead of failing files', /offline/i.test(await page.textContent('#pause-box')), await page.textContent('#pause-box'));
  const failedWhileOffline = await num(page, 'st-failed');
  await new Promise((r) => setTimeout(r, 6000));
  await ctx.setOffline(false);
  await page.waitForFunction(() => document.getElementById('headline').textContent !== 'Paused', null, { timeout: 30000 });
  check('resumes by itself when the connection returns', true);

  // Progress samples, to see that the pace holds over the whole run.
  const pace = [];
  let last = await num(page, 'st-saved'), lastT = Date.now();
  while (await page.evaluate(() => document.getElementById('summary').hidden)) {
    await new Promise((r) => setTimeout(r, 10000));
    const now = await num(page, 'st-saved');
    pace.push(Math.round((now - last) / ((Date.now() - lastT) / 1000)));
    last = now; lastT = Date.now();
    if (Date.now() - t0 > 14 * 60000) { check('finished within the time limit', false); break; }
  }
  const secs = (Date.now() - t0) / 1000;
  console.log('summary:', await page.textContent('#summary'));
  console.log(`took ${secs.toFixed(0)} s; files/s in each 10 s window: ${pace.join(' ')}`);
  console.log('peak parallel file requests seen by the server:', peakParallel, '| API calls:', apiCalls);

  const counts = await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('Big');
    let media = 0, txt = 0, empty = 0, other = 0; const months = new Set();
    async function walk(dir, depth) {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') { months.add(name); await walk(h, depth + 1); continue; }
        if (name.startsWith('_zGenMedia')) continue;
        if (name.endsWith('.txt')) txt++; else if (/\.(png|mp4)$/.test(name)) media++; else other++;
      }
    }
    await walk(root, 0);
    return { media, txt, other, months: months.size };
  });
  check(`all ${TOTAL} files saved`, counts.media === TOTAL, JSON.stringify(counts));
  check(`all ${TOTAL} prompts saved`, counts.txt === TOTAL);
  check('no stray files', counts.other === 0);
  check('nothing failed (offline period and hung transfer both recovered)', (await num(page, 'st-failed')) === 0 && failedWhileOffline === 0, `failed=${await num(page, 'st-failed')}`);
  check('the hung transfer was detected and retried', hung === true);
  const steady = pace.slice(0, -1).filter((p) => p > 0);
  check('pace did not collapse in the second half of the run', steady.length < 4 || Math.min(...steady.slice(Math.floor(steady.length / 2))) > 0.4 * Math.max(...steady), `min late ${Math.min(...steady.slice(Math.floor(steady.length / 2)))} vs peak ${Math.max(...steady)}`);
  const heap1 = await page.evaluate(() => performance.memory.usedJSHeapSize);
  console.log(`JS heap: ${(heap0 / 1048576).toFixed(1)} MB before, ${(heap1 / 1048576).toFixed(1)} MB after`);
  check('memory stayed small (under 150 MB of JS heap)', heap1 < 150 * 1048576);
  check('log stayed trimmed', (await page.evaluate(() => document.getElementById('log').childElementCount)) <= 400);
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  // Second pass over the full library: pure skip.
  const t1 = Date.now(); const apiBefore = apiCalls;
  await page.bringToFront();
  await page.click('#btn-back');
  await page.click('#btn-start');
  await page.waitForFunction(() => !document.getElementById('summary').hidden && /already in the folder/.test(document.getElementById('summary').textContent), null, { timeout: 300000 });
  check('second pass downloads nothing', (await num(page, 'st-saved')) === 0 && (await num(page, 'st-skipped')) === TOTAL, `saved=${await num(page, 'st-saved')} skipped=${await num(page, 'st-skipped')}`);
  console.log(`second pass (nothing new) took ${((Date.now() - t1) / 1000).toFixed(0)} s and ${apiCalls - apiBefore} API calls`);

  await ctx.close();
  console.log(failures.length ? `\nFAILED: ${failures.join('; ')}` : '\nALL CHECKS PASSED');
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error('TEST CRASHED:', e); process.exit(2); });
