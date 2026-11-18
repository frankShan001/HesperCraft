'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright-core');
const root=path.resolve(__dirname,'../../../../..');
const guide=JSON.parse(require('node:fs').readFileSync(path.join(__dirname,'user-guide.json'),'utf8'));
const expectedImages=guide.sections.reduce((count,section)=>count+(section.images||[]).length,0);
async function main(){
  const output=path.join(root,'local/generated/user-guide');
  const browser=await chromium.launch({executablePath:process.env.CENTER_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  const errors=[],requests=[];
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1100}});
    page.on('pageerror',e=>errors.push(e.name));
    await page.route(/^https?:/,route=>{requests.push(new URL(route.request().url()).origin);return route.abort();});
    await page.goto(pathToFileURL(path.join(output,'index.html')).href,{waitUntil:'load'});
    const count=await page.locator('img').count();assert.equal(count,expectedImages);
    // Trigger lazy image loads before checking dimensions and offline completeness.
    await page.locator('img').evaluateAll(items=>items.forEach(x=>x.loading='eager'));
    await page.waitForFunction(()=>[...document.images].every(x=>x.complete&&x.naturalWidth>0));
    assert.equal(await page.locator('nav a').count(),guide.sections.length);
    assert.equal(await page.locator('figure figcaption').count(),expectedImages);
    for(const href of await page.locator('nav a').evaluateAll(xs=>xs.map(x=>x.getAttribute('href'))))assert.equal(await page.locator(href).count(),1);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:path.join(output,'guide-desktop.png')});
    await page.locator('#create').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,'guide-create.png')});
    await page.emulateMedia({media:'print'});
    assert.equal(await page.locator('nav').isVisible(),false);
    assert.equal(await page.locator('#create').isVisible(),true);
    await page.emulateMedia({media:'screen'});
    await page.setViewportSize({width:390,height:844});await page.evaluate(()=>scrollTo(0,0));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:path.join(output,'guide-mobile.png')});
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
    const receipt={ok:true,images:count,steps:guide.sections.length,offlineImagesComplete:true,externalNetworkRequests:requests.length,
      desktopNoOverflow:true,mobileNoOverflow:true,printContentVisible:true,pageErrors:errors};
    await fs.writeFile(path.join(output,'verification.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt));
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e.name,e.message);process.exitCode=1;});
