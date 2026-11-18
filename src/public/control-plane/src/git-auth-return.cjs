const crypto=require('node:crypto');

// The return URI is fixed; OAuth codes and credentials never enter it.
function gitAuthReturn(request,{success=true}={}) {
  const app=request?.platform==='github'&&request.returnTo==='app'&&/^[0-9a-f-]{36}$/i.test(request.id||'');
  const target=app?'hespercraft://git-auth/callback?requestId='+request.id:'/console/?settings=git#settings';
  const nonce=crypto.randomBytes(18).toString('base64');
  const name=request?.platform==='gitcode'?'GitCode':'GitHub';
  const title=success?name+' 账号已连接':name+' 授权未完成';
  const label=app?'返回长庚开物':'返回工作室';
  return {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`},
    body:`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style nonce="${nonce}">body{font:16px system-ui;margin:3rem auto;padding:1.5rem;max-width:34rem;color:#183c37;background:#f2faf7}a{display:inline-block;padding:1rem 1.5rem;background:#08796c;color:white;border-radius:1rem;text-decoration:none}</style><h1>${title}</h1><p>正在返回${app?'长庚开物':'工作室'}。如果浏览器没有自动打开，请点击下方按钮。</p><a id="git-return" href="${target}">${label}</a><script nonce="${nonce}">history.replaceState(null,'',location.pathname);setTimeout(()=>location.replace(document.getElementById('git-return').href),100);</script></html>`};
}
module.exports={gitAuthReturn};
