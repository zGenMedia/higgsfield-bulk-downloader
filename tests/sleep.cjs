// A Higgsfield tab that does not answer the first check (asleep) must be woken by a reload.
const { chromium } = require('playwright'); const fs=require('fs'),os=require('os'),path=require('path');
(async()=>{const EXT=process.argv[2];
const ctx=await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(),'zgm-s-')),{channel:'chromium',headless:true,args:[`--disable-extensions-except=${EXT}`,`--load-extension=${EXT}`]});
let loads=0;
// First load: reading window.Clerk blocks the page for 20 s, so the check gets no answer. After a reload it is normal.
await ctx.route('https://higgsfield.ai/**',r=>{loads++;r.fulfill({status:200,contentType:'text/html',body:loads===1
 ?`<title>m</title><script>Object.defineProperty(window,'Clerk',{get(){const t=Date.now();while(Date.now()-t<20000){}return undefined}})</script>`
 :`<title>m</title><script>window.Clerk={user:{id:'u'},session:{getToken:async()=>'tok-1'}}</script>`})});
const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
const hf=await ctx.newPage();await hf.goto('https://higgsfield.ai/asset/all');
const page=await ctx.newPage();const t=Date.now();await page.goto(`chrome-extension://${new URL(sw.url()).host}/downloader.html`);
await page.waitForFunction(()=>document.getElementById('account-pill').textContent!=='Checking',null,{timeout:90000});
const pill=await page.textContent('#account-pill');
console.log(`${pill==='Signed in'&&loads>=2?'  ok  ':' FAIL '} unresponsive Higgsfield tab is reloaded and then found  [${pill}, ${((Date.now()-t)/1000).toFixed(0)} s, page loads ${loads}] ${await page.textContent('#log')}`);
await ctx.close();process.exit(pill==='Signed in'?0:1)})().catch(e=>{console.error('CRASH',e);process.exit(2)});
