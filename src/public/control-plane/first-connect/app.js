'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const notice = $('notice');
  const install = $('install-button');
  const connect = $('connect-button');
  const messages = {
    vpn_waiting: '等待手机连接 VPN。完成后继续设置无线调试。',
    vpn_connected: '手机已连接 VPN。请填写无线调试端口并点击连接。',
    device_waiting: '等待手机连接。请填写无线调试端口并点击连接。',
    authorization_waiting: '等待手机授权。请查看手机上的调试授权提示。',
    device_connected: '手机已连接。正在检查签名准备情况。',
    signing_waiting: '正在准备签名并构建快递员。首次准备可能需要几分钟，请保持 VPN 和无线调试开启。',
    install_ready: '手机已连接，签名已准备。确认后可以安装快递员。',
    installing: '正在安装并核对手机上的版本，请保持连接。',
    verified: '安装成功：工作室已核对手机上的安装结果。',
    error: '连接遇到问题，请按提示操作后重试。'
  };
  const phases = {
    checking_device: '正在检查手机连接，请保持无线调试开启。',
    checking_apps: '正在检查手机上的应用。',
    transferring: '正在向手机传输快递员，请保持连接。',
    checking_transfer: '正在核对传输文件。',
    installing: '正在安装快递员，请保持连接。',
    verifying: '正在核对手机上的安装版本。',
    verified: messages.verified
  };
  let timer, delay = 2000, stage = '', busy = false, sessionReady = false, actionError = null, installUncertain = false, installPending = false, generation = 0;
  function show(message, isError = false) { notice.textContent = message; notice.classList.toggle('error', isError); }
  function errorText(error) { return [error?.code, error?.message, error?.nextStep].filter(x => typeof x === 'string' && x).join(' · ') || '暂时无法连接工作室，请检查网络后重试。'; }
  async function api(path, data) {
    const options = { credentials: 'same-origin', cache: 'no-store', headers: { 'Accept': 'application/json' } };
    if (data) { options.method = 'POST'; options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(data); }
    const controller = new AbortController();
    options.signal = controller.signal;
    const timeout = setTimeout(() => controller.abort(), 15000);
    let response, result;
    try {
      response = await fetch('/first-connect/api/' + path, options);
      try { result = await response.json(); } catch (err) { if (err.name === 'AbortError') throw err; throw new Error('工作室返回了无法识别的响应，请重新扫码。'); }
    } catch (err) {
      if (err.name === 'AbortError') { const timeoutError = new Error('工作室响应超时，请检查网络并等待状态更新。'); timeoutError.timeout = true; throw timeoutError; }
      throw err;
    } finally { clearTimeout(timeout); }
    if (!response.ok) { const err = new Error(errorText(result.error || result)); err.status = response.status; throw err; }
    return result;
  }
  function render(data) {
    stage = data.stage;
    if (actionError && stage !== actionError.stage) { actionError = null; installUncertain = false; }
    if (stage !== 'install_ready') installPending = false;
    if (actionError) show(actionError.message, true);
    else if (installPending) show('安装请求已发送，正在等待工作室更新安装进度，请保持页面打开。');
    else show(stage === 'error' ? errorText(data.delivery?.error || data.error) : ((stage === 'installing' && phases[data.delivery?.phase]) || messages[stage] || '正在检查连接状态…'), stage === 'error');
    const vpn = data.vpn || {};
    for (const [id, key] of [['vpn-server','server'],['vpn-type','type'],['vpn-username','username'],['vpn-password','password'],['vpn-id','ipsecId']]) {
      $(id).textContent = typeof vpn[key] === 'string' && vpn[key] ? vpn[key] : '等待工作室提供';
    }
    $('copy-username').disabled = !vpn.username;
    $('copy-password').disabled = !vpn.password;
    // Only a same-origin CA path is accepted; status must not turn this link into an external destination.
    if (typeof vpn.caUrl === 'string') { try { const url = new URL(vpn.caUrl, location.href); if (url.origin === location.origin && url.pathname === '/first-connect/ca.cer') $('ca-link').href = url.pathname; } catch {} }
    install.disabled = busy || installUncertain || installPending || stage !== 'install_ready';
    connect.disabled = busy || ['installing','verified'].includes(stage);
    $('install-help').textContent = stage === 'signing_waiting' ? '工作室正在继续准备，无需重新输入需求或重复连接。准备完成后，下方安装按钮会亮起。' : '连接并授权后，工作室会检查签名准备情况。仅在准备就绪后，由你主动开始安装。';
  }
  function schedule() { clearTimeout(timer); if (sessionReady && !document.hidden) timer = setTimeout(poll, delay); }
  async function poll() {
    const current = generation;
    try { const data = await api('status'); if (current !== generation) return; delay = 2000; if (!busy) render(data); }
    catch (err) { if (current !== generation) return; delay = Math.min(delay * 2, 30000); if (!busy && !actionError) show(err.message, true); install.disabled = true; if (err.status === 401 || err.status === 403) { sessionReady = false; show('会话已失效，请从自己的工作室重新获取二维码。', true); } }
    schedule();
  }
  async function action(path, data) {
    if (busy) return;
    busy = true; generation++; actionError = null; if (path === 'install') installPending = true; connect.disabled = true; install.disabled = true; clearTimeout(timer);
    if (path === 'install') show('安装请求已发送，正在等待工作室响应和安装进度，请保持页面打开。');
    try { await api(path, data); delay = 2000; }
    catch (err) {
      installPending = false;
      installUncertain = path === 'install' && (err.timeout || !err.status);
      const message = installUncertain ? '安装请求结果暂不确定，请保持页面打开并等待状态更新；请勿重复安装。若长时间无变化，请检查工作室状态后重新打开页面。' : err.message;
      actionError = { stage, message }; show(message, true);
      if (err.status === 401 || err.status === 403) sessionReady = false;
    }
    finally { busy = false; connect.disabled = !sessionReady || ['installing','verified'].includes(stage); install.disabled = !sessionReady || installUncertain || installPending || stage !== 'install_ready'; }
    if (sessionReady) await poll();
  }
  $('connect-form').addEventListener('submit', (event) => {
    event.preventDefault(); const port = Number($('port').value);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) { show('请输入 1024–65535 的整数端口。', true); return; }
    action('connect', { port });
  });
  install.addEventListener('click', () => { if (stage === 'install_ready') action('install', {}); });
  async function copyField(id, label) {
    const value = $(id).textContent;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const field = document.createElement('textarea');
        field.value = value; field.readOnly = true;
        document.body.appendChild(field); field.select();
        const copied = document.execCommand('copy'); field.remove();
        if (!copied) throw new Error('clipboard unavailable');
      }
      $('copy-status').textContent = label + '已复制。请在系统 VPN 中清空原内容后粘贴，再点保存并连接。';
    } catch { $('copy-status').textContent = '浏览器未允许复制。请长按上方' + label + '复制完整内容，粘贴时不要加空格。'; }
  }
  $('copy-username').addEventListener('click', () => copyField('vpn-username', '用户名'));
  $('copy-password').addEventListener('click', () => copyField('vpn-password', 'VPN 密码'));
  document.addEventListener('visibilitychange', () => { clearTimeout(timer); if (!document.hidden && sessionReady) poll(); });
  async function start() {
    const fragment = location.hash.slice(1);
    // Remove the one-time token before any asynchronous work or request.
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    const params = new URLSearchParams(fragment);
    const token = params.get('token');
    try { if (token) await api('session', { token }); sessionReady = true; await poll(); }
    catch (err) { show(err.message || '会话建立失败，请重新扫码。', true); }
  }
  start();
})();
