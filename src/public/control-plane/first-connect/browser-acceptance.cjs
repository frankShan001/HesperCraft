'use strict';
// Independent mocked browser acceptance; does not contact a real node or device.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

(async () => {
  let stage = 'vpn_waiting', installs = 0, sessionBody, connectBody, phase = null, installMode = 'normal';
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = (value, code = 200) => { res.writeHead(code, {'Content-Type':'application/json'}); res.end(JSON.stringify(value)); };
    if (url.pathname.startsWith('/first-connect/api/')) {
      let body = ''; req.on('data', chunk => body += chunk); req.on('end', () => {
        if (url.pathname.endsWith('/session')) { sessionBody = JSON.parse(body); res.setHeader('Set-Cookie', 'bootstrap=test; HttpOnly; SameSite=Strict; Path=/'); return json({}); }
        if (!req.headers.cookie?.includes('bootstrap=test')) return json({code:'SESSION_EXPIRED',message:'会话失效',nextStep:'重新扫码'}, 401);
        if (url.pathname.endsWith('/connect')) { connectBody = JSON.parse(body); stage = 'authorization_waiting'; return json({}); }
        if (url.pathname.endsWith('/install')) {
          installs++;
          if (installMode === 'timeout') return setTimeout(() => json({}), 1000);
          if (installs === 1) return setTimeout(() => json({error:{code:'TEST_INSTALL',message:'安装检查失败',nextStep:'检查连接'}}, 409), 300);
          setTimeout(() => { stage = 'installing'; phase = 'transferring'; }, 500); return json({});
        }
        return json({stage, delivery:{phase}, vpn:{server:'vpn.example', type:'IKEv2', username:'user', password:'secret', ipsecId:'vpn.example', caUrl:'/first-connect/ca.cer'}, error:{code:'TEST',message:'测试错误',nextStep:'重新连接'}});
      }); return;
    }
    const name = url.pathname === '/first-connect/' ? 'index.html' : path.basename(url.pathname);
    if (!['index.html','app.js','styles.css'].includes(name)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, {'Content-Type': name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html'}); fs.createReadStream(path.join(__dirname,name)).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({executablePath:process.env.CENTER_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless:true});
    const page = await browser.newPage({viewport:{width:375,height:812}, deviceScaleFactor:1});
    await page.addInitScript(() => Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copiedForTest=value;}}}));
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/first-connect/#token=one-time-secret`);
    await page.getByText('等待手机连接 VPN', {exact:false}).waitFor();
    assert.deepEqual(sessionBody, {token:'one-time-secret'});
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    assert.equal(await page.locator('#vpn-password').textContent(), 'secret');
    await page.locator('#copy-password').click();
    assert.equal(await page.evaluate(()=>window.copiedForTest),'secret');
    await page.getByText('VPN 密码已复制', {exact:false}).waitFor();
    assert.equal(await page.locator('#install-button').isDisabled(), true);
    await page.locator('#port').fill('5555'); await page.locator('#connect-button').click();
    await page.getByText('等待手机授权', {exact:false}).waitFor();
    assert.deepEqual(connectBody, {port:5555}); assert.equal(installs, 0);
    stage = 'signing_waiting'; await page.getByText('正在准备签名并构建', {exact:false}).waitFor({timeout:5000});
    assert.equal(await page.locator('#install-button').isDisabled(), true);
    stage = 'install_ready'; await page.getByText('签名已准备', {exact:false}).waitFor({timeout:5000});
    assert.equal(installs, 0); await page.locator('#install-button').click();
    await page.getByText('安装请求已发送', {exact:false}).waitFor();
    assert.equal(await page.locator('#install-button').isDisabled(), true);
    await page.getByText('TEST_INSTALL', {exact:false}).waitFor();
    await page.waitForTimeout(2500);
    assert.match(await page.locator('#notice').textContent(), /TEST_INSTALL.*安装检查失败.*检查连接/);
    assert.equal(installs, 1);
    await page.locator('#install-button').click();
    await page.getByText('正在等待工作室更新安装进度', {exact:false}).waitFor();
    assert.equal(await page.locator('#install-button').isDisabled(), true);
    await page.getByText('正在向手机传输快递员', {exact:false}).waitFor(); assert.equal(installs, 2);
    stage = 'verified'; await page.getByText('安装成功', {exact:false}).waitFor({timeout:5000});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    stage = 'install_ready'; installMode = 'timeout';
    const timeoutPage = await browser.newPage();
    await timeoutPage.addInitScript(() => {
      const original = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => original(fn, ms === 15000 ? 100 : ms, ...args);
    });
    await timeoutPage.goto(`http://127.0.0.1:${server.address().port}/first-connect/#token=timeout-test`);
    await timeoutPage.getByText('签名已准备', {exact:false}).waitFor();
    await timeoutPage.locator('#install-button').click();
    await timeoutPage.getByText('安装请求结果暂不确定', {exact:false}).waitFor();
    await timeoutPage.waitForTimeout(2500);
    assert.equal(installs, 3);
    assert.equal(await timeoutPage.locator('#install-button').isDisabled(), true);
    assert.match(await timeoutPage.locator('#notice').textContent(), /请勿重复安装/);
    await timeoutPage.close();
    const offlinePage = await browser.newPage(); let installAttempts = 0;
    await offlinePage.route('**/first-connect/api/install', route => { installAttempts++; return route.abort('internetdisconnected'); });
    await offlinePage.goto(`http://127.0.0.1:${server.address().port}/first-connect/#token=offline-test`);
    await offlinePage.getByText('签名已准备', {exact:false}).waitFor();
    await offlinePage.locator('#install-button').click();
    await offlinePage.getByText('安装请求结果暂不确定', {exact:false}).waitFor();
    await offlinePage.waitForTimeout(2500);
    assert.equal(installAttempts, 1);
    assert.equal(await offlinePage.locator('#install-button').isDisabled(), true);
    await offlinePage.close();
    for (const viewport of [{width:320,height:700}, {width:700,height:320}]) {
      await page.setViewportSize(viewport);
      await page.evaluate(() => { const notice = document.querySelector('#notice'); notice.textContent = '长错误信息和恢复步骤。'.repeat(80); notice.classList.add('error'); });
      const longNotice = await page.locator('#notice').evaluate(el => ({height:el.clientHeight, content:el.scrollHeight}));
      assert.ok(longNotice.height <= Math.min(viewport.height * 0.3, 160) + 1);
      assert.ok(longNotice.content > longNotice.height);
      assert.ok(await page.locator('#notice').evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop > 0; }));
      for (const position of [0, 0.5, 1]) {
        await page.evaluate(position => scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * position), position);
        const box = await page.locator('#notice').boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, `notice outside viewport at ${position}`);
      }
      await page.locator('#port').evaluate(el => { el.scrollIntoView({block:'start'}); el.focus({preventScroll:true}); });
      const noticeBox = await page.locator('#notice').boundingBox();
      const inputBox = await page.locator('#port').boundingBox();
      assert.ok(inputBox.y >= noticeBox.y + noticeBox.height, 'focused input is obscured');
      await page.locator('#port').fill('5556');
      assert.equal(await page.locator('#port').inputValue(), '5556');
      await page.locator('#copy-password').scrollIntoViewIfNeeded();
      await page.locator('#copy-password').click();
      assert.equal(await page.evaluate(() => window.copiedForTest), 'secret');
    }
    console.log('first-connect browser acceptance: passed (mock server, no device)');
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(err => { console.error(err); process.exitCode = 1; });
