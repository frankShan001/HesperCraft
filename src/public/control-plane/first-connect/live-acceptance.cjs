'use strict';
// Explicit own-node browser check; never invokes connect, signing or install.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');
const qrcode = require('../web/qrcode-generator.js');

async function main() {
  const invitationFile = path.resolve(process.argv[2]);
  const output = path.dirname(invitationFile);
  const invitation = JSON.parse(fs.readFileSync(invitationFile, 'utf8'));
  if(process.argv.includes('--qr-only')) {
    const qr = qrcode(0,'M'); qr.addData(invitation.url); qr.make();
    const browser = await chromium.launch({executablePath:process.env.CENTER_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless:true});
    try {
      const page = await browser.newPage({viewport:{width:440,height:440}, deviceScaleFactor:2});
      await page.setContent('<html><body style="margin:0;background:white;display:grid;place-items:center;height:440px">'+qr.createSvgTag({cellSize:7,margin:28,scalable:true})+'</body></html>');
      await page.addStyleTag({content:'svg{width:420px;height:420px}'});
      await page.screenshot({path:path.join(output,'phone-setup-qr.png')});
      console.log('QR generated (private invitation; no URL logged)');
    } finally {await browser.close();}
    return;
  }
  const browser = await chromium.launch({executablePath:process.env.CENTER_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless:true});
  const errors=[],writes=[];
  try {
    const context=await browser.newContext({viewport:{width:390,height:844}});
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
    await page.goto(invitation.url);
    await page.waitForFunction(()=>!document.querySelector('#vpn-server').textContent.includes('等待'));
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(await page.locator('#install-button').isDisabled(),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const status=await context.request.get(new URL('/first-connect/api/status',invitation.url).href);
    const data=await status.json();
    assert.equal(status.status(),200);
    assert.equal(data.vpn.server,'120.46.159.29');
    assert.equal(typeof data.vpn.password,'string');
    const ca=await context.request.get(new URL('/first-connect/ca.cer',invitation.url).href);
    assert.equal(ca.status(),200);
    assert.match(await ca.text(),/BEGIN CERTIFICATE/);
    const foreign=await context.request.post(new URL('/first-connect/api/connect',invitation.url).href,{headers:{Origin:'https://invalid.example'},data:{port:5555}});
    assert.equal(foreign.status(),403);
    const invalid=await context.request.post(new URL('/first-connect/api/connect',invitation.url).href,{headers:{Origin:new URL(invitation.url).origin},data:{port:0}});
    assert.equal(invalid.status(),400);
    const unauth=await browser.newContext();
    const privateStatus=await unauth.request.get(new URL('/first-connect/api/status',invitation.url).href);
    assert.equal(privateStatus.status(),401);
    assert.deepEqual(writes,['/first-connect/api/session']);
    assert.deepEqual(errors,[]);
    // Hide private connection values before persisting the review image.
    await page.screenshot({path:path.join(output,'mobile-page-redacted.png'),fullPage:true,
      mask:[page.locator('#vpn-details')],maskColor:'#e8edf1'});
    const receipt={https:'system_trusted',mobileLayout:'passed',invitationSession:'passed',fragmentRemoved:true,
      privateStatusRejected:true,foreignOriginRejected:true,invalidPortRejected:true,caDownload:'passed',
      deviceActions:0,signingActions:0,installActions:0,pageErrors:errors.length,stage:data.stage};
    fs.writeFileSync(path.join(output,'live-browser-acceptance.json'),JSON.stringify(receipt,null,2));
    console.log(JSON.stringify(receipt));
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
