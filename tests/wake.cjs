// A Higgsfield tab that stops answering must be reloaded and the run must go on.
const { chromium } = require('playwright'); const fs=require('fs'),os=require('os'),path=require('path');
(async()=>{
  const EXT=process.argv[2];
  const ctx=await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(),'zgm-wake-')),{channel:'chromium',headless:true,args:[`--disable-extensions-except=${EXT}`,`--load-extension=${EXT}`]});
  const cors={'access-control-allow-origin':'https://higgsfield.ai','access-control-allow-credentials':'true','content-type':'application/json'};
  const items=Array.from({length:60},(_,i)=>({id:`${(0x30000000+i).toString(16)}-x`,created_at:1782000000-i*100,raw_url:`https://a.cloudfront.net/hf_${i}.png`,min_url:null,job_set_type:'m',is_favourite:false}));
  await ctx.route('https://fnf.higgsfield.ai/**',r=>{const u=new URL(r.request().url());
    if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers:{...cors,'access-control-allow-headers':'authorization'}});
    if(u.pathname==='/assets')return r.fulfill({status:200,headers:cors,body:JSON.stringify(u.searchParams.get('cursor')?{items:[],cursor:null}:{items,cursor:1})});
    if(u.pathname.endsWith('/detail'))return r.fulfill({status:200,headers:cors,body:JSON.stringify({prompt:'p'})});
    return r.fulfill({status:404,headers:cors,body:'{}'});});
  await ctx.route('https://*.cloudfront.net/**',async r=>{await new Promise(x=>setTimeout(x,150));r.fulfill({status:200,headers:{'content-type':'image/png'},body:Buffer.alloc(500,1)})});
  // First load: Clerk whose getToken never settles AND a page that blocks → "tab does not answer".
  let loads=0;
  await ctx.route('https://higgsfield.ai/**',r=>{loads++;r.fulfill({status:200,contentType:'text/html',body:`<title>m</title><script>let n=0;window.Clerk={user:{id:'u'},session:{getToken:()=>${loads===1?"(window.__probeOnce?new Promise(()=>{}):(window.__probeOnce=1,Promise.resolve('tok-0')))":"Promise.resolve('tok-'+(++n))"}}};window.__probeOnce=1;</script>`})});
  await ctx.addInitScript({content:`if(location.protocol==='chrome-extension:')window.showDirectoryPicker=async()=>(await navigator.storage.getDirectory()).getDirectoryHandle('W',{create:true});`});
  const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const hf=await ctx.newPage();await hf.goto('https://higgsfield.ai/asset/all');
  const locked=await hf.evaluate(async()=>{await new Promise(r=>setTimeout(r,10));return true});
  const page=await ctx.newPage();await page.goto(`chrome-extension://${new URL(sw.url()).host}/downloader.html`);
  await page.waitForFunction(()=>document.getElementById('account-pill').textContent==='Signed in');
  const held=await hf.evaluate(async()=>(await navigator.locks.query()).held.some(l=>l.name==='zgenmedia-keep-awake'));
  console.log(held?'  ok   Higgsfield tab holds the keep-awake lock':' FAIL  keep-awake lock missing');
  await page.click('#btn-folder');await page.click('#btn-start');
  const t=Date.now();
  await page.waitForFunction(()=>!document.getElementById('summary').hidden,null,{timeout:200000});
  const sum=await page.textContent('#summary');const log=await page.textContent('#log');
  const ok=/60 files saved/.test(sum)&&/60 prompts saved/.test(sum)&&/Reloaded the Higgsfield tab/.test(log)&&loads>=2;
  console.log(`${ok?'  ok  ':' FAIL '} stuck Higgsfield tab was reloaded and the run completed  [${((Date.now()-t)/1000).toFixed(0)} s, page loads ${loads}] ${sum}`);
  await ctx.close();process.exit(ok&&held?0:1);
})().catch(e=>{console.error('CRASH',e);process.exit(2)});
