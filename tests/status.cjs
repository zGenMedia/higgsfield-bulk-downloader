// Update notice, safety stop, Careful mode, per-run limit, pause-on-throttle
// and Higgsfield-changed detection. Real Chrome, mocked Higgsfield and status file.
const { chromium } = require('playwright');
const fs = require('fs'), os = require('os'), path = require('path');
const EXT = process.argv[2];
const N = 60;

const items = Array.from({ length: N }, (_, i) => ({
  id: `${(0x40000000 + i * 7).toString(16)}-aaaa-bbbb-cccc-${String(i).padStart(12, '0')}`,
  created_at: 1782000000 - i * 3600, raw_url: `https://d8j0ntlcm91z4.cloudfront.net/u/hf_${i}_x.png`, min_url: null,
  job_set_type: 'seedream_v4_5', is_favourite: false,
}));
const flags = { status: { latest: '2.2.0', level: 'ok' }, statusCode: 200, throttleOnce: false, changed: false, slowMs: 5 };
let listCalls = 0;
const cors = { 'access-control-allow-origin': 'https://higgsfield.ai', 'access-control-allow-credentials': 'true', 'content-type': 'application/json' };
const failures = [];
const check = (name, cond, extra = '') => { console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${extra ? '  [' + extra + ']' : ''}`); if (!cond) failures.push(name); };
const num = async (page, id) => Number((await page.textContent('#' + id)).replace(/[^\d]/g, ''));

(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'zgm-status-')), {
    channel: 'chromium', headless: true, viewport: { width: 1100, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  await ctx.route('https://zgenmedia.github.io/**', (r) => r.fulfill({ status: flags.statusCode, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: JSON.stringify(flags.status) }));
  await ctx.route('https://fnf.higgsfield.ai/**', (r) => {
    const req = r.request(), u = new URL(req.url());
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-headers': 'authorization' } });
    if (u.pathname === '/assets/count') return r.fulfill({ status: 200, headers: cors, body: JSON.stringify({ all: N }) });
    if (u.pathname === '/assets') {
      listCalls++;
      if (flags.throttleOnce) { flags.throttleOnce = false; return r.fulfill({ status: 429, headers: cors, body: '{}' }); }
      if (flags.changed) return r.fulfill({ status: 200, headers: cors, body: JSON.stringify({ data: { assets: items.slice(0, 10) } }) });
      return r.fulfill({ status: 200, headers: cors, body: JSON.stringify(u.searchParams.get('cursor') ? { items: [], cursor: null } : { items, cursor: 1 }) });
    }
    if (u.pathname.endsWith('/detail')) return r.fulfill({ status: 200, headers: cors, body: JSON.stringify({ params: { prompt: 'p' } }) });
    return r.fulfill({ status: 200, headers: cors, body: JSON.stringify({ items: [], has_more: false, cursor: null }) });
  });
  await ctx.route('https://*.cloudfront.net/**', async (r) => { await new Promise((x) => setTimeout(x, flags.slowMs)); r.fulfill({ status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.alloc(400, 1) }); });
  await ctx.route('https://higgsfield.ai/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: `<title>m</title><script>let n=0;window.Clerk={user:{id:'u'},session:{getToken:async()=>'tok-'+(++n)}}</script>` }));
  await ctx.addInitScript({ content: `if (location.protocol === 'chrome-extension:') window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(window.__pick || 'S', { create: true });` });

  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const hf = await ctx.newPage(); await hf.goto('https://higgsfield.ai/asset/all');
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const url = `chrome-extension://${new URL(sw.url()).host}/downloader.html`;
  const open = async () => { await page.goto(url); await page.waitForFunction(() => document.getElementById('account-pill').textContent === 'Signed in', null, { timeout: 30000 }); await page.waitForTimeout(600); };
  const banner = () => page.evaluate(() => ({ shown: !document.getElementById('status').hidden, cls: document.getElementById('status').className, title: document.getElementById('status-title').textContent, dl: !document.getElementById('status-download').hidden && document.getElementById('status-download').href, start: !document.getElementById('btn-start').disabled, over: !document.getElementById('status-override').hidden, ver: document.getElementById('version').textContent }));
  const badge = async () => { await page.waitForTimeout(800); return sw.evaluate(() => chrome.action.getBadgeText({})); };

  console.log('\n[1] up to date');
  await open();
  let b = await banner();
  check('no notice when up to date, Start enabled', !b.shown && b.start && /up to date/.test(b.ver), b.ver);
  check('toolbar badge empty when up to date', (await badge()) === '');

  console.log('\n[2] update available');
  flags.status = { latest: '2.3.0', level: 'ok', updated: '2026-12-03' };
  await open(); b = await banner();
  check('shows "Version 2.3.0 is available" with a download button', b.shown && /2\.3\.0 is available/.test(b.title) && /higgsfield-bulk-downloader\.zip$/.test(b.dl || ''), `${b.title} ${b.dl}`);
  check('an optional update does not block Start', b.start);
  check('update steps are offered', await page.isVisible('#status-how'));
  check('toolbar badge says NEW', (await badge()) === 'NEW');
  await page.screenshot({ path: path.join(process.argv[3] || os.tmpdir(), 'status-update.png') });

  console.log('\n[3] version too old');
  flags.status = { latest: '3.0.0', minimum: '3.0.0', level: 'ok', message: 'Higgsfield changed its file servers.' };
  await open(); b = await banner();
  check('below the minimum version: red notice and Start disabled', b.shown && /status-stop/.test(b.cls) && /Update needed/.test(b.title) && !b.start, `${b.cls} ${b.title} start=${b.start}`);
  check('no "run anyway" for an out-of-date version', !b.over);

  console.log('\n[4] stop advised');
  flags.status = { latest: '2.2.0', level: 'stop', message: 'Reports of accounts being flagged for bulk downloads. Hold off.' };
  await open(); b = await banner();
  check('stop: red notice with the message, Start disabled', b.shown && /status-stop/.test(b.cls) && !b.start && /flagged/.test(await page.textContent('#status-message')));
  check('stop: "run anyway" offered', b.over);
  await page.check('#opt-override'); b = await banner();
  check('ticking "run anyway" re-enables Start', b.start);
  await page.uncheck('#opt-override');
  check('toolbar badge shows "!"', (await badge()) === '!');
  await page.screenshot({ path: path.join(process.argv[3] || os.tmpdir(), 'status-stop.png') });

  console.log('\n[5] caution with Careful mode forced on');
  flags.status = { latest: '2.2.0', level: 'caution', careful: true, message: 'Higgsfield is rate limiting. Careful mode is on for everyone.' };
  await open(); b = await banner();
  const speed = await page.evaluate(() => ({ v: document.getElementById('opt-speed').value, d: document.getElementById('opt-speed').disabled, note: document.getElementById('careful-note').textContent }));
  check('caution: amber notice, Start still enabled', b.shown && /status-caution/.test(b.cls) && b.start);
  check('careful flag forces Speed to Careful and locks it', speed.v === 'careful' && speed.d && /switched on for everyone/.test(speed.note), JSON.stringify(speed));

  console.log('\n[6] status file unreachable');
  flags.statusCode = 503; flags.status = {};
  await open(); b = await banner();
  check('cannot check: no notice, Start enabled, footer says so', !b.shown && b.start && /could not check for updates/.test(b.ver), b.ver);
  flags.statusCode = 200;

  console.log('\n[7] Careful mode with a 25-file limit, then carry on');
  flags.status = { latest: '2.2.0', level: 'ok' };
  await open();
  await page.click('#btn-folder');
  await page.selectOption('#opt-speed', 'careful');
  await page.evaluate(() => document.getElementById('opt-cap').add(new Option('25 (test)', '25')));
  await page.selectOption('#opt-cap', '25');
  await page.uncheck('#opt-prompts');
  check('Careful mode explains itself', /two files at a time/.test(await page.textContent('#careful-note')));
  await page.click('#btn-start');
  await page.waitForFunction(() => !document.getElementById('summary').hidden, null, { timeout: 120000 });
  check('stops after the 25-file limit with a clear message', (await num(page, 'st-saved')) === 25 && /limit/.test(await page.textContent('#summary')), await page.textContent('#summary'));
  await page.click('#btn-back');
  await page.evaluate(() => { document.getElementById('summary').hidden = true; });
  await page.click('#btn-start');
  await page.waitForFunction(() => !document.getElementById('summary').hidden, null, { timeout: 120000 });
  check('next run skips the 25 and saves the next 25', (await num(page, 'st-skipped')) === 25 && (await num(page, 'st-saved')) === 25, `skipped ${await num(page, 'st-skipped')} saved ${await num(page, 'st-saved')}`);

  console.log('\n[8] pause when Higgsfield asks to slow down');
  await page.click('#btn-back');
  await page.evaluate(() => { window.__pick = 'T'; });
  await page.click('#btn-folder');
  await page.selectOption('#opt-speed', 'normal');
  await page.selectOption('#opt-cap', '0');
  check('"Pause if Higgsfield asks us to slow down" is on by default', await page.isChecked('#opt-throttle'));
  flags.throttleOnce = true; const before = listCalls;
  await page.evaluate(() => { document.getElementById('summary').hidden = true; });
  await page.click('#btn-start');
  await page.waitForFunction(() => document.getElementById('headline').textContent === 'Paused', null, { timeout: 30000 });
  check('a 429 pauses the run instead of retrying', /asked us to slow down/.test(await page.textContent('#pause-box')) && listCalls - before === 1, `calls ${listCalls - before}`);
  await page.click('#btn-resume');
  await page.waitForFunction(() => !document.getElementById('summary').hidden, null, { timeout: 120000 });
  check('Resume carries on and finishes', (await num(page, 'st-saved')) === N, String(await num(page, 'st-saved')));

  console.log('\n[9] zGenMedia posts "stop" during a run');
  await page.click('#btn-back');
  await page.evaluate(() => { window.__pick = 'U'; });
  await page.click('#btn-folder');
  flags.slowMs = 1500;
  await page.evaluate(() => { document.getElementById('summary').hidden = true; });
  await page.click('#btn-start');
  await page.waitForFunction(() => !document.getElementById('progress').hidden && document.getElementById('summary').hidden
    && document.getElementById('headline').textContent !== 'Finished' && Number(document.getElementById('st-saved').textContent.replace(/\D/g, '')) >= 3, null, { timeout: 30000 });
  flags.status = { latest: '2.2.0', level: 'stop', message: 'Stop for now.' };
  await page.evaluate(() => window.zgmCheckStatusNow());
  await page.waitForFunction(() => document.getElementById('headline').textContent === 'Paused', null, { timeout: 15000 });
  check('a mid-run "stop" pauses the run with the message', /advised everyone to stop/.test(await page.textContent('#pause-box')));
  await page.click('#btn-resume'); await page.waitForTimeout(500);
  check('Resume refuses while "stop" stands', (await page.textContent('#headline')) === 'Paused' && /still advises/.test(await page.textContent('#pause-box')));
  flags.status = { latest: '2.2.0', level: 'ok' }; flags.slowMs = 5;
  await page.click('#btn-resume');
  await page.waitForFunction(() => !document.getElementById('summary').hidden, null, { timeout: 120000 });
  check('once lifted, Resume finishes the run', (await num(page, 'st-saved')) === N);

  console.log('\n[10] Higgsfield changes its library format');
  await page.click('#btn-back');
  await page.evaluate(() => { window.__pick = 'V'; });
  await page.click('#btn-folder');
  flags.changed = true;
  await page.evaluate(() => { document.getElementById('summary').hidden = true; });
  await page.click('#btn-start');
  await page.waitForFunction(() => document.getElementById('headline').textContent === 'Paused', null, { timeout: 30000 });
  check('unexpected format: pauses with "check for an update", nothing saved', /changed how its library works/.test(await page.textContent('#pause-box')) && (await num(page, 'st-saved')) === 0, await page.textContent('#pause-box'));
  flags.changed = false;
  await page.click('#btn-stop');

  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  await ctx.close();
  console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join('\n - ')}` : '\nALL CHECKS PASSED');
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error('CRASH', e); process.exit(2); });
