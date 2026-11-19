(() => {
  'use strict';
  const $=id=>document.getElementById(id), pages=new Map(), sessionKey='harmony-control-session-v1';
  const state={sessionToken:null,csrf:null,page:'overview',authenticated:false};
  const titles={guide:['初始化向导','按步骤配置自己的工作室，随时可以回来继续。'],overview:['总览','运行状态、近期操作与需要关注的事项。'],applications:['应用管理','查看个人工作室制作与安装的应用、源码版本和交付记录。'],sessions:['会话历史','按 AI 工具查阅完整交流；可单独查看已删除会话在节点上保留的只读记录。'],tasks:['操作记录','统一查看人工指令和自动流程的执行记录，最新操作在前。'],logs:['日志','查看执行事件和工作室服务日志，按来源检索并导出。'],tools:['AI 工具','管理工作室的 CLI、账号和模型；选择工具不会自动安装或重新授权。'],models:['模型与 API Key','集中配置 AI 服务地址、API Key 和可用模型，保存一次供兼容工具使用。'],connections:['连接管理','连接手机、代码托管账号和电脑 AI 工具。'],settings:['工作室设置','管理应用签名、通知、账号安全与首次配置。']};
  const statusLabels={succeeded:'已完成',failed:'失败',running:'执行中',queued:'排队中',interrupted:'已中断',cancelled:'已取消',cancelling:'正在取消',waiting_download:'等待下载安装',waiting_configuration:'等待配置',waiting_device:'等待设备',waiting_input:'等待输入',checking:'检查中',installed:'交付有记录',draft:'草稿',creating:'创建中',ready:'可用'};
  const kindLabels={chat:'助手交流',create:'创作应用',improve:'修改应用',external_install:'源码构建安装',install:'安装应用',delivery_resume:'继续交付',resume:'继续操作',courier_upgrade:'客户端升级',repository:'源码仓库'};
  let noticeTimer,navigationEpoch=0,visibilityEpoch=0;const positions=new Map();
  function el(tag,attrs={},...children){const n=document.createElement(tag);for(const [k,v] of Object.entries(attrs||{})){if(v===undefined||v===null)continue;if(k==='text')n.textContent=String(v);else if(k==='className')n.className=v;else if(k==='dataset')Object.assign(n.dataset,v);else if(k.startsWith('on')&&typeof v==='function')n.addEventListener(k.slice(2).toLowerCase(),v);else if(k in n)n[k]=v;else n.setAttribute(k,String(v));}for(const child of children.flat(Infinity)){if(child===null||child===undefined||child===false)continue;n.append(child instanceof Node?child:document.createTextNode(String(child)));}return n;}
  function button(text,action,cls='secondary',attrs={}){return el('button',{type:'button',className:'button '+cls,text,...attrs,onClick:action});}
  function notify(message,error=false){
    const text=typeof message==='string'?message.trim():'';if(!text||/^(?:notice|undefined|null|\[object .*\])$/i.test(text))return;
    clearTimeout(noticeTimer);const target=$('notice');target.replaceChildren(el('strong',{text:error?'操作未完成':'操作提示'}),el('span',{text}),button('关闭',()=>{target.hidden=true;clearTimeout(noticeTimer);},'secondary',{'aria-label':'关闭操作提示'}));target.className='notice'+(error?' error':'');target.hidden=false;noticeTimer=setTimeout(()=>target.hidden=true,error?10000:4500);
  }
  function time(value){const d=new Date(value);return value&&Number.isFinite(d.getTime())?d.toLocaleString('zh-CN',{hour12:false}):'—';}
  function tag(value,label){return el('span',{className:'tag '+String(value||'unknown').replace(/[^a-z_-]/gi,''),text:label||statusLabels[value]||value||'待检查'});}
  function download(name,text,type='text/plain'){const url=URL.createObjectURL(new Blob([text],{type:type+';charset=utf-8'}));const a=el('a',{href:url,download:name});a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function qr(canvas,value){if(typeof window.qrcode!=='function')throw Error('二维码组件不可用');const code=window.qrcode(0,'M');code.addData(value);code.make();const count=code.getModuleCount(),cell=Math.max(1,Math.floor(264/(count+8))),side=cell*(count+8);canvas.width=side;canvas.height=side;const c=canvas.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,side,side);c.fillStyle='#182530';for(let y=0;y<count;y++)for(let x=0;x<count;x++)if(code.isDark(y,x))c.fillRect((x+4)*cell,(y+4)*cell,cell,cell);}
  async function api(route,options={}){const h=new Headers(options.headers||{});h.set('Accept','application/json');if(state.sessionToken)h.set('X-Node-Session',state.sessionToken);if(options.body)h.set('Content-Type','application/json');if(options.method&&!['GET','HEAD'].includes(options.method))h.set('X-CSRF-Token',state.csrf||'');const response=await fetch('/console/api/v1'+route,{...options,headers:h,credentials:'omit'});let body;try{body=await response.json();}catch{throw Object.assign(Error('工作室返回内容无法读取'),{code:'E_RESPONSE'});}if(!response.ok){const code=body.error?.code||'HTTP_'+response.status;if(response.status===401&&code==='E_AUTH'&&!['/session','/password'].includes(route)){forgetSession();showLogin();}throw Object.assign(Error(body.error?.next||code),{code,status:response.status});}if(state.page==='guide'&&options.method&&!['GET','HEAD'].includes(options.method)&&route!=='/onboarding/guide')window.dispatchEvent(new Event('hc:guide-change'));return body;}
  // API credentials are editable configuration values, not website login passwords.
  function credentialInput(input){input.type='text';input.dataset.credential='true';input.autocomplete='off';input.readOnly=false;input.spellcheck=false;input.setAttribute('autocapitalize','none');input.setAttribute('autocorrect','off');input.setAttribute('data-lpignore','true');input.setAttribute('data-1p-ignore','true');return input;}
  function clearCredentials(root){root?.querySelectorAll('[data-credential]').forEach(input=>{input.value='';});}
  // Only presentation state is captured; input values and credentials are excluded.
  function captureView(root){
    const details=new Map([...root.querySelectorAll('details[data-view-key]')].map(n=>[n.dataset.viewKey,n.open]));
    const active=document.activeElement,focus=root.contains(active)?{id:active.id,formId:active.form?.id,name:active.name,start:active.selectionStart,end:active.selectionEnd}:null;
    return {details,scrollTop:root.scrollTop,focus};
  }
  function restoreView(root,view,{focus=true}={}){
    if(!view)return;
    for(const item of root.querySelectorAll('details[data-view-key]'))if(view.details.has(item.dataset.viewKey))item.open=view.details.get(item.dataset.viewKey);
    root.scrollTop=view.scrollTop;
    const saved=view.focus,target=saved?.id?$(saved.id):saved?.formId&&saved.name?$(saved.formId)?.elements.namedItem(saved.name):null;
    if(focus&&document.visibilityState==='visible'&&target instanceof HTMLElement&&root.contains(target)){target.focus({preventScroll:true});if(Number.isInteger(saved.start)&&Number.isInteger(saved.end)&&typeof target.setSelectionRange==='function')target.setSelectionRange(saved.start,saved.end);}
  }
  function register(name,controller){pages.set(name,controller);}
  function stopPages(){for(const p of pages.values())p.stop?.();}
  function forgetSession(){state.sessionToken=null;state.csrf=null;state.authenticated=false;try{sessionStorage.removeItem(sessionKey);}catch{}stopPages();window.dispatchEvent(new Event('hc:logout'));for(const field of document.querySelectorAll('input[type=password],[data-credential]'))field.value='';}
  function maskLoginSecret(){const input=$('owner-token'),toggle=$('login-visibility');input.type='password';toggle.setAttribute('aria-pressed','false');toggle.setAttribute('aria-label','显示管理凭据');toggle.title='显示管理凭据';}
  async function showLogin(){
    state.authenticated=false;$('notice').hidden=true;clearTimeout(noticeTimer);$('app-view').hidden=true;$('password-view').hidden=true;$('login-view').hidden=false;if($('detail-dialog').open)$('detail-dialog').close();
    maskLoginSecret();$('owner-token').removeAttribute('aria-invalid');$('login-error').textContent='';$('login-node-address').textContent=location.host;$('login-password-label').textContent='管理凭据';$('login-description').textContent='正在读取登录方式…';$('login-hint').textContent='请使用当前工作室的管理凭据。';
    try{const auth=await api('/authentication');const legacy=auth.loginMethod==='legacy-token';$('login-password-label').textContent=legacy?'管理令牌':'管理密码';$('login-description').textContent=legacy?'请输入当前工作室的管理令牌。':auth.mustChangePassword?'初始管理密码：666666。首次登录后需要设置自己的密码。':'请输入你设置的管理密码。';$('login-hint').textContent=legacy?'登录后可在「工作室设置 → 账号安全」设置管理密码。':auth.mustChangePassword?'设置完成后，初始密码将失效。':'此密码仅用于当前工作室管理台。';}
    catch{$('login-description').textContent='暂时无法读取工作室登录方式，请检查连接后重试。';}
  }
  function acceptSession(result){if(result.sessionToken)state.sessionToken=result.sessionToken;state.csrf=result.csrf;try{sessionStorage.setItem(sessionKey,state.sessionToken);}catch{}$('login-view').hidden=true;if(result.mustChangePassword){state.authenticated=false;$('app-view').hidden=true;$('password-view').hidden=false;$('new-password').focus();return;}state.authenticated=true;$('password-view').hidden=true;$('app-view').hidden=false;$('node-address').textContent=location.host;$('control-state').textContent='管理台已登录';$('control-state').className='tag good';state.guideStep=result.guideStep;void navigate(state.guideStep?'guide':location.hash.slice(1)||(new URLSearchParams(location.search).has('tool')?'tools':'overview'));}
  async function logout(){try{await api('/session',{method:'DELETE'});}catch{}forgetSession();await showLogin();}
  async function navigate(page,options={}){if(!state.authenticated)return;if(!titles[page])page='overview';const epoch=++navigationEpoch,changed=state.page!==page;if(changed){$('notice').hidden=true;clearTimeout(noticeTimer);positions.set(state.page,window.scrollY);pages.get(state.page)?.stop?.();if($('detail-dialog').open)$('detail-dialog').close();}state.page=page;for(const n of document.querySelectorAll('.page'))n.hidden=n.id!==page+'-page';for(const a of document.querySelectorAll('.nav-link')){const active=a.dataset.page===page;a.classList.toggle('active',active);if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');}$('page-title').textContent=titles[page][0];$('page-description').textContent=titles[page][1];$('page-feedback').textContent='';if(location.hash!=='#'+page)history.pushState(null,'','#'+page);try{await pages.get(page)?.load?.(options);if(changed&&state.page===page&&epoch===navigationEpoch)window.scrollTo(0,positions.get(page)||0);}catch(e){if(state.page===page&&epoch===navigationEpoch)pageError(e);} }
  function pageError(e){$('page-feedback').textContent='更新失败，已有内容保留。'+(e.code==='E_CONSOLE_UNAVAILABLE'?'工作室业务读取服务尚未配置。':e.code==='E_CONSOLE_DATA'?'工作室记录暂不可读。':e.code==='E_CONSOLE_LOGS'?'服务日志暂不可读取。':e.message||'请稍后重试。')+'（'+(e.code||'NETWORK')+'）';$('page-feedback').className='feedback error';}
  function signingBadge(state) {
    const badges={
      ready:['ready','项目访问已验证'], selection_required:['configured','待选择项目'],
      checking:['configured','检查中'], check_failed:['error','项目检查失败'],
      configured_unchecked:['configured','已保存 · 待检查'], not_configured:['missing','未配置'],
      executor_unavailable:['error','执行器不可用']
    };
    return badges[state] || ['error','状态暂不可用'];
  }
  window.HC={$,el,api,credentialInput,clearCredentials,captureView,restoreView,register,notify,time,download,qr,navigate,acceptSession,confirm:async message=>window.confirm(message),state,button,tag,statusLabels,kindLabels,signingBadge,pageError,controller:name=>pages.get(name)};
  document.addEventListener('DOMContentLoaded',async()=>{
    $('login-visibility').addEventListener('click',()=>{const input=$('owner-token'),toggle=$('login-visibility'),visible=input.type==='password';input.type=visible?'text':'password';toggle.setAttribute('aria-pressed',String(visible));toggle.setAttribute('aria-label',visible?'隐藏管理凭据':'显示管理凭据');toggle.title=visible?'隐藏管理凭据':'显示管理凭据';});
    $('owner-token').addEventListener('input',()=>{$('owner-token').removeAttribute('aria-invalid');$('login-error').textContent='';});
    $('login-form').addEventListener('submit',async e=>{
      e.preventDefault();const form=e.currentTarget,b=form.querySelector('button[type=submit]'),input=$('owner-token'),toggle=$('login-visibility');if(b.disabled)return;
      b.disabled=true;b.textContent='正在登录…';toggle.disabled=true;input.readOnly=true;form.setAttribute('aria-busy','true');maskLoginSecret();$('login-error').textContent='';
      try{const result=await api('/session',{method:'POST',body:JSON.stringify({password:input.value})});input.value='';acceptSession(result);}
      catch(error){$('login-error').textContent=error.code==='E_AUTH'?'登录凭据无效或尝试过于频繁，请稍后重试。':'无法登录，请检查工作室连接后重试。';if(error.code==='E_AUTH')input.setAttribute('aria-invalid','true');input.focus();}
      finally{b.disabled=false;b.textContent='登录';toggle.disabled=false;input.readOnly=false;form.removeAttribute('aria-busy');}
    });
    $('password-form').addEventListener('submit',async e=>{e.preventDefault();const b=e.currentTarget.querySelector('button[type=submit]'),value=$('new-password').value;$('password-error').textContent='';if(value!==$('confirm-password').value){$('password-error').textContent='两次输入的密码不一致，请重新核对。';return;}b.disabled=true;try{const r=await api('/password',{method:'POST',body:JSON.stringify({newPassword:value})});if(!r.sessionToken||r.mustChangePassword!==false)throw Error('E_SESSION');e.target.reset();acceptSession(r);}catch(error){$('password-error').textContent=error.code==='E_PASSWORD_POLICY'?'密码需要 8–128 个字符。':'密码尚未确认保存，请重新登录或重试。';}finally{b.disabled=false;}});
    $('logout-button').addEventListener('click',logout);$('password-logout').addEventListener('click',logout);
    $('page-refresh').addEventListener('click',async()=>{const b=$('page-refresh'),page=state.page,epoch=navigationEpoch;b.disabled=true;$('notice').hidden=true;clearTimeout(noticeTimer);$('page-feedback').textContent='';try{const result=await pages.get(page)?.load?.({refresh:true});if(state.page===page&&epoch===navigationEpoch&&result?.ok!==false)notify('内容已刷新');}catch(e){if(state.page===page&&epoch===navigationEpoch)pageError(e);}finally{b.disabled=false;}});
    for(const link of document.querySelectorAll('.nav-link'))link.addEventListener('click',e=>{e.preventDefault();void navigate(link.dataset.page);});
    $('detail-close').addEventListener('click',()=>$('detail-dialog').close());$('detail-dialog').addEventListener('click',e=>{if(e.target===$('detail-dialog')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();}});
    window.addEventListener('popstate',()=>void navigate(location.hash.slice(1)||'overview'));window.addEventListener('hashchange',()=>{const p=location.hash.slice(1);if(p!==state.page)void navigate(p);});
    document.addEventListener('visibilitychange',()=>{
      if(document.visibilityState==='hidden')maskLoginSecret();
      if(!state.authenticated)return;const name=state.page,page=pages.get(name),epoch=navigationEpoch,turn=++visibilityEpoch;
      // Covering or minimizing the window pauses polling; it is not navigation.
      if(document.visibilityState==='hidden')page?.pause?.();
      else Promise.resolve(page?.resume?page.resume():page?.load?.()).catch(error=>{
        if(state.authenticated&&state.page===name&&epoch===navigationEpoch&&turn===visibilityEpoch&&document.visibilityState==='visible')pageError(error);
      });
    });
    try{state.sessionToken=sessionStorage.getItem(sessionKey);}catch{}if(!state.sessionToken){await showLogin();return;}try{acceptSession(await api('/session'));}catch{forgetSession();await showLogin();}
  });
})();
