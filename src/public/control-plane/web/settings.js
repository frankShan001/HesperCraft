(() => {
  'use strict';
  const HC = window.HC;
  const $ = id => HC.$(id);
  const node = (tag, className, text) => HC.el(tag, {className, text});
  const button = (text, action, className='button secondary') => {
    const value=node('button',className,text);
    value.type='button';value.addEventListener('click',action);return value;
  };
  const field = (title, type='text', maxLength) => {
    const label=node('label','field');
    const caption=node('span','',title);
    const input=document.createElement('input');input.type=type;
    if(maxLength)input.maxLength=maxLength;
    label.append(caption,input);return {label,input};
  };
  const message=(element,value,error=false)=>{element.textContent=value;element.classList.toggle('error',error);};
  const errorCode=error=>error?.code||'NETWORK';
  function protectSecret(input){HC.credentialInput(input);}
  function clearSettingsSecrets(){HC.clearCredentials($('settings-root'));$('settings-root')?.querySelectorAll('input[type=password]').forEach(input=>{input.value='';});}
  function configurationState(status,state,label){
    const card=status.closest('.panel');if(!card)return;card.classList.add('configuration-card');card.dataset.setupState=state;
    let head=card.querySelector(':scope > .configuration-head');if(!head){head=card.querySelector(':scope > .section-head');if(!head)return;head.classList.add('configuration-head');head.append(node('span','tag'));}
    const badge=head.querySelector('.tag');badge.textContent=label;badge.className='tag '+(state==='ready'?'good':state==='error'?'error':state==='configured'?'warning':'');
  }
  const sections=['phone','signing','push','git','mcp','security','first'];
  const groups={connections:['phone','git','mcp'],settings:['signing','push','security','first']},lastSection={connections:'phone',settings:'signing'};
  const titles={phone:'手机接入',signing:'应用签名',push:'通知',git:'代码托管',mcp:'MCP 接入',security:'账号安全',first:'首次配置'};
  let initialized=false,active='phone',alive=false,revision=0,pushTimer=null,pushBusy=false,pushAuth=null,pushConfigured=false;
  let pushRead=0,pushReadError='';
  let connectionValue='',deviceRequests=[],deviceBusy=null,agcStatus=null,agcDeviceDirty=false,agcRead=0,projects=[];
  let mcpBusy=false,mcpLostResult=false,mcpEpoch=0;
  let gitRevision=0,gitSaving=false;const gitRendered=new Map(),gitPermissionFlights=new Map(),gitPermissionAuto=new Set();

  function build(){
    if(initialized)return;initialized=true;
    const root=$('settings-root');
    const tabs=node('div','tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','工作室设置');
    for(const id of sections){const tab=button(titles[id],()=>show(id),'button secondary');tab.dataset.settingsTab=id;tab.setAttribute('role','tab');tabs.append(tab);}
    root.append(tabs);
    for(const id of sections){const panel=node('div','stack');panel.id='settings-'+id;panel.hidden=true;panel.setAttribute('role','tabpanel');root.append(panel);}
    buildPhone();buildSigning();buildPush();buildGit();buildMcp();buildSecurity();buildFirst();show(active);
  }
  function show(id){
    if(!sections.includes(id))return;
    if(active==='mcp'&&id!=='mcp')clearMcpSecret();
    if(active==='git'&&id!=='git')clearGitSecrets();
    if(active!==id)clearSettingsSecrets();
    if(id!==active)clearInstall();
    active=id;if(HC.state.page==='connections'||HC.state.page==='settings')lastSection[HC.state.page]=id;
    for(const key of sections){$('settings-'+key).hidden=key!==id;}
    $('settings-root').querySelectorAll('[data-settings-tab]').forEach(tab=>{const selected=tab.dataset.settingsTab===id;tab.classList.remove('primary');tab.classList.toggle('secondary',!selected);tab.classList.toggle('active',selected);tab.setAttribute('aria-selected',String(selected));});
    if(id!=='push')stopPush();
    if(alive)void refresh(id);
  }
  async function refresh(id){
    if(id==='phone'){const results=await Promise.all([loadConnection(),loadDevices(),phoneInstall().then(()=>true)]);return results.every(Boolean);}
    if(id==='signing')return loadAgc();
    if(id==='push')return loadPush();
    if(id==='git')return loadGit();
    if(id==='mcp')return loadMcp();
    if(id==='first')return loadFirst();
    return true;
  }
  function panel(id,title,description){
    const wrap=node('section','panel');const head=node('div','section-head');
    head.append(node('h2','',title));wrap.append(head);
    if(description)wrap.append(node('p','muted',description));
    $(id).append(wrap);return wrap;
  }
  let installTimer, installRequest=0;
  function clearInstall(){
    clearTimeout(installTimer);installRequest++;
    const canvas=$('phone-install-qr');
    if(canvas){canvas.hidden=true;canvas.width=0;}
  }
  async function phoneInstall(action='status'){
    clearInstall();
    const turn=installRequest, feedback=$('phone-install-feedback'), control=$('phone-install-action');
    control.hidden=true;
    message(feedback,action==='start'?'正在启动安装服务…':'正在检查安装服务…');
    const offer=(label,next)=>{control.textContent=label;control.hidden=false;control.onclick=()=>phoneInstall(next);};
    try{
      const result=await HC.api('/onboarding/phone-install'+(action==='issue'?'/invitation':''),
        action==='status'?{}:{method:'POST',body:'{}'});
      if(turn!==installRequest||!alive||active!=='phone')return;
      const hints={
        available:'第一次使用时，需要在服务器准备 VPN、无线调试服务和快递员工程。请先在云防火墙放行 UDP 500 和 4500。',
        preparing:'正在准备手机安装服务并试编译快递员，完成后可生成二维码。',
        ready:'可以生成安装二维码。扫码并允许无线调试后，工作室将使用你的华为开发者账号登记这台手机并签名。',
        signing:'请先在「应用签名」中保存华为开发者凭据，选定项目并验证项目访问。',
        network:'扫码安装目前需要由工作室管理 HTTPS 证书的公网 IPv4 地址。当前网络配置可通过电脑和 USB 安装快递员。',
        tools:'服务器缺少手机安装所需的 HDC、Java 或签名运行环境。请先完成工作室构建工具的安装，然后重新检查。',
        conflict:'服务器上已有其他手机安装配置。请保留原配置，或通过电脑和 USB 安装。',
        service:'手机安装服务已停止，请在服务器检查 VPN、HDC 和手机安装服务的运行状态。',
        scanned:'安装邀请已在手机上打开。请回到手机浏览器继续操作。',
        installed:'工作室已核对安装结果。请打开手机上的快递员，扫描下方的工作室接入码。',
        unavailable:'当前节点没有手机安装执行器。可用电脑上的 DevEco Studio 通过 USB 安装。'
      };
      if(result.state==='issued'){
        const canvas=$('phone-install-qr');canvas.hidden=false;HC.qr(canvas,result.url);
        const expires=result.expiresAt*1000;
        message(feedback,'用手机浏览器扫码。二维码可使用一次，有效至 '+new Date(expires).toLocaleTimeString()+'。');
        installTimer=setTimeout(()=>phoneInstall(),Math.max(0,expires-Date.now()));
      }else if(result.state==='failed'){
        const failures={E_PHONE_VPN_PACKAGES:'VPN 软件安装失败，请检查系统软件源和已有 VPN 服务。',
          E_PHONE_VPN_SETUP:'VPN 未能启动，请检查 HTTPS 证书、VPN 地址段和 UDP 500、4500 端口。',
          E_PHONE_PREPARE:'安装服务或快递员试编译失败，请检查 SDK、构建工具和服务器日志。'};
        message(feedback,failures[result.code]||'安装服务准备失败，请检查服务器日志。',true);
        offer('重新准备安装服务','start');
      }else{
        if(!hints[result.state])throw Error();
        message(feedback,hints[result.state]);
        if(result.state==='available')offer('准备手机安装服务','start');
        else if(result.state==='service')offer('启动手机安装服务','start');
        else if(result.state==='ready')offer('生成安装二维码','issue');
        else if(result.state==='preparing')installTimer=setTimeout(()=>phoneInstall(),4000);
        else offer('重新检查','status');
      }
    }catch(error){
      if(turn!==installRequest)return;
      message(feedback,'暂时无法检查手机安装服务。请确认工作室的 HTTPS 和连接配置后重试。',true);
      offer('重新检查','status');
    }
  }
  function buildPhone(){
    const install=panel('settings-phone','首次安装快递员','手机已经安装快递员时，直接使用下方的工作室接入码。');
    const info=node('p','feedback');info.id='phone-install-feedback';info.setAttribute('role','status');
    const action=node('button','button secondary');action.id='phone-install-action';action.type='button';action.hidden=true;
    const image=node('canvas');image.id='phone-install-qr';image.hidden=true;image.setAttribute('aria-label','快递员安装二维码');
    install.append(info,action,image);
    const connect=panel('settings-phone','扫码接入','用快递员扫描接入码，在手机核对工作室名称与证书指纹后，再批准该手机的申请。二维码不含管理令牌。');
    connect.append(button('刷新接入码',loadConnection));
    const qr=document.createElement('canvas');qr.id='settings-connection-qr';qr.setAttribute('aria-label','个人工作室接入二维码');qr.hidden=true;connect.append(qr);
    connect.append(node('p','help','接入码可复制到手机，内容由当前工作室签发。'));
    const code=document.createElement('textarea');code.id='settings-connection-code';code.readOnly=true;code.rows=3;code.setAttribute('aria-label','工作室接入码');connect.append(code);
    connect.append(button('复制接入码',async()=>{if(!connectionValue)return;try{await navigator.clipboard.writeText(connectionValue);message($('settings-connection-feedback'),'接入码已复制。');}catch{code.select();message($('settings-connection-feedback'),'请手动复制已选中的接入码。');}}));
    const identity=node('p','help');identity.id='settings-connection-identity';connect.append(identity);
    const feedback=node('p','feedback');feedback.id='settings-connection-feedback';feedback.setAttribute('role','status');connect.append(feedback);
    const devices=panel('settings-phone','手机申请与授权','待批准申请约 10 分钟有效。核对设备名称和密钥指纹后再批准；长期管理授权可在这里撤销。');
    devices.append(button('刷新手机申请',loadDevices));
    const list=node('div','stack');list.id='settings-device-list';devices.append(list);
    const note=node('p','feedback');note.id='settings-device-feedback';note.setAttribute('role','status');devices.append(note);
  }
  function validConnection(value){
    if(typeof value?.qrValue!=='string'||value.qrValue.length>4096||!/^[a-f0-9]{64}$/.test(value.sha256||''))return false;
    try{const qr=new URL(value.qrValue),descriptor=new URL(value.descriptorUrl),api=new URL(value.descriptor?.apiBase);
      return qr.protocol==='harmony-factory:'&&qr.hostname==='connect'&&qr.searchParams.get('sha256')===value.sha256&&qr.searchParams.get('descriptor')===descriptor.href&&descriptor.protocol==='https:'&&!descriptor.username&&!descriptor.password&&!descriptor.search&&!descriptor.hash&&descriptor.href===api.href+'/onboarding/descriptor';
    }catch{return false;}
  }
  async function loadConnection(){
    const generation=revision;message($('settings-connection-feedback'),'正在读取接入信息…');
    try{const value=await HC.api('/onboarding/connection');if(!validConnection(value))throw Object.assign(Error(),{code:'E_NODE_CONNECTION_INVALID'});if(generation!==revision)return;
      connectionValue=value.qrValue;$('settings-connection-code').value=value.qrValue;
      $('settings-connection-identity').textContent=value.descriptor.name+' · '+new URL(value.descriptor.apiBase).host;
      const canvas=$('settings-connection-qr');canvas.hidden=false;HC.qr(canvas,value.qrValue);
      message($('settings-connection-feedback'),'请在手机核对工作室与证书指纹。');
      return true;
    }catch(error){if(generation!==revision)return false;connectionValue='';$('settings-connection-code').value='';$('settings-connection-qr').hidden=true;message($('settings-connection-feedback'),`接入码暂不可用（${errorCode(error)}）。请检查可信 HTTPS 与连接服务。`,true);return false;}
  }
  async function loadDevices({preserveFeedback=false}={}){
    const generation=revision;if(!preserveFeedback)message($('settings-device-feedback'),'正在读取申请…');
    try{const data=await HC.api('/device-requests');if(generation!==revision)return false;if(!Array.isArray(data.requests))throw Object.assign(Error(),{code:'E_DEVICE_STATUS'});deviceRequests=data.requests;renderDevices();if(!preserveFeedback)message($('settings-device-feedback'),'');return true;}
    catch(error){if(generation!==revision)return false;const prefix=preserveFeedback?$('settings-device-feedback').textContent+' ':'';message($('settings-device-feedback'),`${prefix}列表刷新失败（${errorCode(error)}）。请刷新核对，不要重复提交。`,true);return false;}
  }
  function renderDevices(){
    const list=$('settings-device-list');list.replaceChildren();
    if(!deviceRequests.length){list.append(node('div','empty-state','当前没有手机申请。'));return;}
    for(const item of deviceRequests){
      const row=node('article','list-row configuration-row');row.dataset.setupState=item.state==='approved'?'ready':item.state==='pending'?'configured':'missing';
      const content=node('div','stack');content.append(node('strong','',item.deviceLabel||'未命名设备'));
      content.append(node('span','tag '+(item.state==='approved'?'good':item.state==='pending'?'warning':''),({approved:'已批准',pending:'待批准',expired:'已过期',rejected:'已拒绝',revoked:'已撤销'})[item.state]||'状态待检查'));
      content.append(node('span','help','密钥指纹：'+(item.fingerprint||'未知')));
      content.append(node('span','help','申请时间：'+HC.time(item.createdAt)));
      content.append(node('span','help',item.state==='approved'?'管理授权：'+(item.grantExpiresAt===null?'长期有效，直至撤销':HC.time(item.grantExpiresAt||item.expiresAt)):'申请有效至：'+HC.time(item.expiresAt)));
      if (item.relayPairing && item.state==='approved') {
        const progress={
          not_issued:'待领取。请在快递员中检查授权结果，点击「领取开发连接」。',
          provisioning:'正在签发。请稍后刷新状态。',
          issued:'凭据已签发。请在手机上确认工作室已连接。',
          expired:'领取期限已过。请在手机重新发起接入申请。',
          uncertain:'签发结果未确认。请先刷新状态，并在手机核对已有连接。'
        };
        const relayState=item.relayState || 'not_issued';
        content.append(node('span','help','开发连接 · '+(progress[relayState]||'状态未知，请刷新核对。')));
        if (relayState!=='issued') row.dataset.setupState=relayState==='uncertain'?'error':'configured';
      }
      row.append(content);
      const approved=item.state==='approved';
      const action=button(approved?'撤销手机管理':item.relayPairing?'批准管理与开发连接':'批准此手机',()=>approved?revokeDevice(item):approveDevice(item),approved?'button danger':'button primary');
      action.disabled=deviceBusy!==null||Boolean(approved&&!item.grantId);if(approved||item.state==='pending')row.append(action);list.append(row);
    }
  }
  async function approveDevice(item){
    if(deviceBusy||!item.requestId)return;deviceBusy=item.requestId;renderDevices();
    try{await HC.api('/device-requests/'+encodeURIComponent(item.requestId)+'/approve',{method:'POST',body:'{}'});message($('settings-device-feedback'),'申请已批准。授权密文只发往手机。');await loadDevices({preserveFeedback:true});}
    catch(error){message($('settings-device-feedback'),`批准结果未确认（${errorCode(error)}）。请先刷新状态，再决定是否重试。`,true);}
    finally{deviceBusy=null;renderDevices();}
  }
  async function revokeDevice(item){
    if(deviceBusy||!item.grantId||!await HC.confirm('撤销这部手机的工作室管理权限？再次管理需要重新批准。'))return;
    deviceBusy=item.requestId;renderDevices();
    try{await HC.api('/grants/'+encodeURIComponent(item.grantId),{method:'DELETE'});message($('settings-device-feedback'),'管理授权已撤销。');await loadDevices({preserveFeedback:true});}
    catch(error){message($('settings-device-feedback'),`撤销结果未确认（${errorCode(error)}）。请刷新核对。`,true);}
    finally{deviceBusy=null;renderDevices();}
  }
  function buildSigning(){
    const wrap=panel('settings-signing','AGC Connect API','保存自己的 API Client 后，先做只读检查，再选择签名项目。此处不创建应用、证书或 Profile，也不会重建既有签名身份。');
    wrap.append(button('刷新状态',loadAgc));
    const status=node('p','feedback','正在读取签名配置…');status.id='settings-agc-status';status.setAttribute('role','status');wrap.append(status);
    const form=node('form','form-grid');form.id='settings-agc-form';form.autocomplete='off';
    const id=field('Client ID','text',256),secret=field('Client Secret','password',2048);id.input.required=true;secret.input.required=true;id.input.autocomplete='off';id.input.name='clientId';secret.input.name='clientSecret';
    form.append(id.label,secret.label);
    protectSecret(secret.input);const save=node('button','button primary','保存 API Client 凭据');save.type='submit';form.append(save);
    form.addEventListener('submit',saveAgcCredentials);const credentials=node('details','signing-credentials');credentials.id='settings-agc-credentials';credentials.append(node('summary','','配置或更换 API Client 凭据'),form);wrap.append(credentials);
    credentials.addEventListener('toggle',()=>{if(!credentials.open){form.reset();}});
    const tools=node('div','toolbar'),check=button('检查项目访问',checkAgc);check.id='settings-agc-check';check.disabled=true;tools.append(check);wrap.append(tools);
    const picker=node('div','stack');picker.id='settings-agc-picker';picker.hidden=true;
    const label=node('label','field');label.append(node('span','','签名项目'));
    const select=document.createElement('select');select.id='settings-agc-project';label.append(select);picker.append(label,button('保存所选项目',saveAgcProject));wrap.append(picker);
    const device=node('div','stack');
    const allow=document.createElement('input');allow.type='checkbox';allow.id='settings-agc-allow';allow.addEventListener('change',()=>{agcDeviceDirty=true;$('settings-agc-device-save').disabled=false;$('settings-agc-device-save').hidden=false;});
    const allowLabel=node('label','inline-check');allowLabel.append(allow,node('span','','允许登记当前已配对手机用于调试签名'));
    const saveDevice=button('保存设备登记选择',saveAgcDevice);saveDevice.id='settings-agc-device-save';saveDevice.disabled=true;saveDevice.hidden=true;device.append(allowLabel,saveDevice);
    device.append(node('p','help','仅绑定当前已配对手机；关闭后不会删除已有 AGC 设备记录。实际登记发生在新应用签名准备时。'));wrap.append(device);
    const feedback=node('p','feedback');feedback.id='settings-agc-feedback';feedback.setAttribute('role','status');wrap.append(feedback);
  }
  async function loadAgc(snapshot){
    const generation=revision,read=++agcRead;
    try{if(snapshot===null)throw Object.assign(Error(),{code:'E_SIGNING_STATUS_UNAVAILABLE'});
      const value=snapshot?.state?snapshot:await HC.api('/signing/agc');if(generation!==revision||read!==agcRead)return;agcStatus=value;const credentials=$('settings-agc-credentials');if(!credentials.dataset.loaded&&value.state!=='executor_unavailable'){credentials.open=value.state==='not_configured';credentials.dataset.loaded='true';}credentials.querySelector('summary').textContent=value.configured?'更换 API Client 凭据':'配置 API Client 凭据';
      const summary={ready:'上次只读项目检查通过；新应用仍需逐一签名与核验。',selection_required:'凭据可用，待选择项目。',checking:'正在检查项目。',check_failed:`上次只读检查失败（${value.code||'E_AGC_CHECK_FAILED'}）。配置保留。`,configured_unchecked:'配置已保存，待只读检查。',not_configured:'尚未配置 AGC API Client。',executor_unavailable:'签名配置执行器不可用。'};
      message($('settings-agc-status'),summary[value.state]||'状态待检查',value.state==='check_failed'||value.state==='executor_unavailable');
      configurationState($('settings-agc-status'),...HC.signingBadge(value.state));
      $('settings-agc-check').textContent=value.state==='ready'?'重新检查项目访问':'检查项目访问';
      $('settings-agc-check').disabled=!value.configured;
      if(!agcDeviceDirty)$('settings-agc-allow').checked=value.allowDeviceRegistration===true;
      $('settings-agc-allow').disabled=!value.projectSelected;
      $('settings-agc-device-save').disabled=!value.projectSelected||!agcDeviceDirty;
      $('settings-agc-device-save').hidden=!agcDeviceDirty;
      $('settings-agc-picker').hidden=projects.length===0;
      return true;
    }catch(error){if(generation!==revision||read!==agcRead)return false;message($('settings-agc-status'),`签名状态读取失败（${errorCode(error)}），请刷新状态。`,true);configurationState($('settings-agc-status'),...HC.signingBadge());return false;}
  }
  async function saveAgcCredentials(event){
    event.preventDefault();const form=event.currentTarget,id=form.elements.clientId,secret=form.elements.clientSecret;
    if(secret.readOnly||!secret.value){message($('settings-agc-feedback'),'请主动填写新的 Client Secret 后保存。',true);return;}
    const submit=form.querySelector('[type="submit"]');submit.disabled=true;
    try{await HC.api('/signing/agc',{method:'PUT',body:JSON.stringify({version:1,clientId:id.value,clientSecret:secret.value,projectId:''})});id.value='';secret.value='';$('settings-agc-credentials').open=false;projects=[];$('settings-agc-picker').hidden=true;const success='凭据已保存。请运行只读检查并选择项目。';message($('settings-agc-feedback'),success);if(!await loadAgc())message($('settings-agc-feedback'),`${success} 状态刷新失败，请刷新核对，不要重复提交。`,true);}
    catch(error){secret.value='';message($('settings-agc-feedback'),`保存结果未确认（${errorCode(error)}）。请刷新状态核对后再提交。`,true);}
    finally{submit.disabled=false;}
  }
  async function checkAgc(){
    agcRead++;
    message($('settings-agc-status'),'正在检查项目访问…');configurationState($('settings-agc-status'),...HC.signingBadge('checking'));message($('settings-agc-feedback'),'正在只读查询项目…');
    try{const value=await HC.api('/signing/agc/check',{method:'POST',body:'{}'});projects=Array.isArray(value.projects)?value.projects:[];
      const select=$('settings-agc-project');select.replaceChildren();const prompt=document.createElement('option');prompt.value='';prompt.textContent='请选择签名项目';select.append(prompt);
      for(const project of projects){const item=document.createElement('option');item.value=project.projectId;item.textContent=project.name+' ('+project.projectId+')';select.append(item);}
      $('settings-agc-picker').hidden=!projects.length;const success=value.status==='ready'?'项目访问已验证。':'请选择项目并保存，然后再次检查。';message($('settings-agc-feedback'),success);if(!await loadAgc())message($('settings-agc-feedback'),`${success} 状态刷新失败，请刷新核对。`,true);
    }catch(error){message($('settings-agc-feedback'),`本次项目检查未完成（${errorCode(error)}），请查看当前签名状态。`,true);await loadAgc();}
  }
  async function saveAgcProject(){
    const projectId=$('settings-agc-project').value;if(!projectId)return;
    try{await HC.api('/signing/agc',{method:'PUT',body:JSON.stringify({projectId})});const success='项目已保存，请再次运行只读检查。';message($('settings-agc-feedback'),success);if(!await loadAgc())message($('settings-agc-feedback'),`${success} 状态刷新失败，请刷新核对，不要重复提交。`,true);}
    catch(error){message($('settings-agc-feedback'),`项目保存未确认（${errorCode(error)}）。请刷新核对。`,true);}
  }
  async function saveAgcDevice(){
    if(!agcStatus?.projectSelected)return;
    const allowed=$('settings-agc-allow').checked;
    try{await HC.api('/signing/agc',{method:'PUT',body:JSON.stringify({allowDeviceRegistration:allowed})});agcDeviceDirty=false;const success=allowed?'已允许登记当前已配对手机。':'已关闭后续自动登记；已有记录保留。';message($('settings-agc-feedback'),success);if(!await loadAgc())message($('settings-agc-feedback'),`${success} 状态刷新失败，请刷新核对，不要重复提交。`,true);}
    catch(error){message($('settings-agc-feedback'),`选择保存未确认（${errorCode(error)}）。请刷新核对。`,true);}
  }
  function buildPush(){
    const wrap=panel('settings-push','测试通知','先配置 AGC 项目，再用华为账号扫码授权，最后明确开通并配置本工作室的测试通知。');
    const status=node('p','feedback','正在读取通知配置…');status.id='settings-push-status';status.setAttribute('role','status');wrap.append(status);
    const actions=node('div','toolbar');actions.append(button('刷新状态',loadPush),button('生成华为授权二维码',startPush),button('开通并配置测试通知',configurePush,'button primary'));actions.children[1].id='settings-push-start';actions.children[2].id='settings-push-configure';wrap.append(actions);
    actions.children[1].hidden=true;actions.children[2].hidden=true;
    const canvas=document.createElement('canvas');canvas.id='settings-push-qr';canvas.setAttribute('aria-label','华为账号授权二维码');canvas.hidden=true;wrap.append(canvas);
    const feedback=node('p','feedback');feedback.id='settings-push-feedback';feedback.setAttribute('role','status');wrap.append(feedback);
    wrap.append(node('p','help','测试模式为 MARKETING 分类。每项目每天最多 1000 次 REST 成功请求，每次最多 10 个 Token；发送成功不保证设备送达。正式业务分类需按官方权益另行配置。'));
    const links=node('p','help');for(const [label,url] of [['华为请求参数说明','https://developer.huawei.com/consumer/cn/doc/harmonyos-references/push-scenariozed-api-request-param/'],['华为通知发送说明','https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/push-send-alert/']]){const a=document.createElement('a');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=label;links.append(a,document.createTextNode('　'));}wrap.append(links);
  }
  function stopPush(){clearTimeout(pushTimer);pushTimer=null;}
  function renderPush(){
    if(pushReadError){
      stopPush();
      for(const id of ['settings-push-start','settings-push-configure','settings-push-qr'])$(id).hidden=true;
      configurationState($('settings-push-status'),'error','状态暂不可用');
      message($('settings-push-status'),pushReadError,true);
      return;
    }
    const state=pushAuth?.state;
    $('settings-push-start').disabled=pushBusy||pushConfigured;
    $('settings-push-configure').disabled=pushBusy||pushConfigured||state!=='authorized';
    $('settings-push-start').hidden=pushConfigured||state==='authorized';
    $('settings-push-configure').hidden=pushConfigured||state!=='authorized';
    const badge={waiting_scan:'等待扫码',waiting_confirmation:'等待手机确认',authorized:'待完成配置',expired:'二维码已过期',failed:'授权失败'};
    const tone=({expired:'error',failed:'error',authorized:'configured',waiting_scan:'configured',waiting_confirmation:'configured'})[state]||'missing';
    configurationState($('settings-push-status'),pushConfigured?'configured':tone,pushConfigured?'发送端已配置':badge[state]||'未配置');
    const labels={waiting_scan:'等待扫码。',waiting_confirmation:'等待手机确认授权。',authorized:'授权成功，请明确开通并配置测试通知。',expired:'二维码已过期，可重新生成。',failed:`授权失败（${pushAuth?.errorCode||'E_AUTH'}），可重新生成。`};
    message($('settings-push-status'),pushConfigured?'测试通知已配置；设备接收和 Profile 仍需分别核验。':labels[state]||'尚未配置测试通知。');
    const canvas=$('settings-push-qr');canvas.hidden=true;
    if(!pushConfigured&&['waiting_scan','waiting_confirmation'].includes(state)&&pushAuth?.qrContent){canvas.hidden=false;HC.qr(canvas,pushAuth.qrContent);}
    if(alive&&document.visibilityState==='visible'&&active==='push'&&!pushConfigured&&['waiting_scan','waiting_confirmation'].includes(state)){stopPush();pushTimer=setTimeout(pollPush,2000);}
  }
  async function loadPush(){
    stopPush();const generation=revision,read=++pushRead;
    try{const result=await HC.api('/push/status');if(generation!==revision||read!==pushRead)return;pushReadError='';pushConfigured=result.configured===true;pushAuth=result.authorization||null;renderPush();
      message($('settings-push-feedback'),result.activationRequired?'发送端已配置；请完成 Courier 身份与含 Push 能力的 Profile。':result.profileRefreshRequired?'需要更新相关应用 Profile 并重新构建，实际接收仍待核验。':'');
      return true;
    }catch(error){if(generation!==revision||read!==pushRead)return false;pushReadError=`通知状态读取失败（${errorCode(error)}），请刷新状态。`;message($('settings-push-feedback'),'');renderPush();return false;}
  }
  async function startPush(){
    if(pushBusy)return;pushBusy=true;renderPush();message($('settings-push-feedback'),'正在获取华为官方授权二维码…');
    try{const result=await HC.api('/push/authorization',{method:'POST',body:'{}'});pushAuth=result.authorization;message($('settings-push-feedback'),'');}
    catch(error){message($('settings-push-feedback'),`无法开始授权（${errorCode(error)}）。`,true);}
    finally{pushBusy=false;renderPush();}
  }
  async function pollPush(){
    if(pushBusy||!alive||active!=='push'||!pushAuth?.id)return;
    pushBusy=true;const read=pushRead,generation=revision;
    try{const result=await HC.api('/push/authorization/'+encodeURIComponent(pushAuth.id));if(!alive||active!=='push'||read!==pushRead||generation!==revision)return;pushAuth={...pushAuth,...result.authorization};}
    catch(error){if(alive&&active==='push'&&read===pushRead&&generation===revision)pushReadError=`授权状态读取失败（${errorCode(error)}），请刷新状态。`;}
    finally{pushBusy=false;if(alive&&active==='push')renderPush();}
  }
  async function configurePush(){
    if(pushBusy||pushConfigured||pushAuth?.state!=='authorized')return;
    pushBusy=true;renderPush();message($('settings-push-feedback'),'正在开通并配置，请等待结果…');
    try{const result=await HC.api('/push/configure',{method:'POST',body:'{}'});pushConfigured=result.configured===true;pushAuth=null;
      message($('settings-push-feedback'),result.activationRequired?'发送端已配置；请完成 Courier 身份及 Push Profile。':result.profileRefreshRequired?'配置完成；相关应用 Profile 需更新并重新构建。':'配置完成；实际设备接收仍需验证。');}
    catch(error){message($('settings-push-feedback'),`配置结果未确认（${errorCode(error)}）。请先刷新状态，再决定是否重试。`,true);}
    finally{pushBusy=false;renderPush();}
  }
  function clearMcpSecret(){
    mcpEpoch++;
    const once=$('settings-mcp-once');if(once)once.hidden=true;
    const output=$('settings-mcp-config');if(output){output.value='';output.hidden=true;}
    const copy=$('settings-mcp-copy');if(copy)copy.disabled=true;
  }
  function buildMcp(){
    const wrap=panel('settings-mcp','电脑 AI 接入工作室','为你信任的电脑 AI 创建独立的 HTTP MCP 凭据。默认只读；管理权限应只授予需要发起受控操作的客户端。');
    wrap.append(node('p','help','电脑 AI 可在授权范围内读取会话和脱敏日志。MCP 不提供任意 shell 命令或 root 文件操作。密钥只在创建成功时展示一次，离开此页即清除。'));
    const endpoint=node('p','help');endpoint.id='settings-mcp-endpoint';endpoint.textContent='正在读取接入地址…';wrap.append(endpoint);
    const form=node('form','form-grid');form.id='settings-mcp-form';
    const name=field('客户端名称','text',64);name.input.name='name';name.input.required=true;name.input.placeholder='例如：我的电脑 AI';form.append(name.label);
    const permission=node('label','field');permission.append(node('span','','授权范围'));
    const permissionInput=document.createElement('select');permissionInput.name='permission';for(const [value,label] of [['read','只读'],['manage','管理']]){const option=document.createElement('option');option.value=value;option.textContent=label;permissionInput.append(option);}permission.append(permissionInput);form.append(permission);
    const duration=node('label','field');duration.append(node('span','','有效期'));
    const durationInput=document.createElement('select');durationInput.name='days';for(const [value,label] of [[30,'30 天'],[7,'7 天'],[90,'90 天'],[0,'长期有效，直至撤销']]){const option=document.createElement('option');option.value=String(value);option.textContent=label;durationInput.append(option);}duration.append(durationInput);form.append(duration);
    const submit=node('button','button primary','创建客户端并显示配置');submit.type='submit';form.append(submit);form.addEventListener('submit',createMcpClient);wrap.append(form);
    const createFeedback=node('p','feedback');createFeedback.id='settings-mcp-create-feedback';createFeedback.setAttribute('role','status');wrap.append(createFeedback);
    const oneTime=node('div','stack');oneTime.id='settings-mcp-once';oneTime.hidden=true;oneTime.append(node('h3','','一次性连接配置'),node('p','help','请立即复制到自己电脑 AI 的 MCP 配置中。这里的 Bearer 密钥不会再次返回，也不会保存在浏览器存储。'));
    const config=document.createElement('textarea');config.id='settings-mcp-config';config.readOnly=true;config.rows=8;config.hidden=true;config.setAttribute('aria-label','一次性 MCP 客户端配置');oneTime.append(config);
    const copy=button('复制连接配置',async()=>{if(!config.value)return;try{await navigator.clipboard.writeText(config.value);message($('settings-mcp-create-feedback'),'配置已复制，请在自己电脑的受信任客户端中保存。');}catch{config.select();message($('settings-mcp-create-feedback'),'复制失败，请手动复制已选中的配置。',true);}});copy.id='settings-mcp-copy';copy.disabled=true;oneTime.append(copy);wrap.append(oneTime);
    const clients=panel('settings-mcp','已授权客户端','撤销后该客户端不能再用原密钥连接。');clients.append(button('刷新客户端与记录',loadMcp));
    const list=node('div','stack');list.id='settings-mcp-clients';clients.append(list);
    const auditTitle=node('h3','','最近 20 条操作');clients.append(auditTitle);
    const audit=node('div','stack');audit.id='settings-mcp-audit';clients.append(audit);
    const feedback=node('p','feedback');feedback.id='settings-mcp-feedback';feedback.setAttribute('role','status');clients.append(feedback);
  }
  async function loadMcp({preserveFeedback=false}={}){
    const generation=revision;
    if(mcpLostResult){message($('settings-mcp-create-feedback'),'上次创建在离页后完成，密钥已丢弃且无法再次显示。请在下方撤销该客户端并重新创建。',true);mcpLostResult=false;}
    try{const data=await HC.api('/mcp/clients');if(generation!==revision||!alive||active!=='mcp')return;
      const endpoint=$('settings-mcp-endpoint');endpoint.textContent=`HTTP MCP 接入地址：${data.endpoint||'未返回'} · 协议版本：${data.protocolVersion||'未知'}`;
      const list=$('settings-mcp-clients');list.replaceChildren();const clients=Array.isArray(data.clients)?data.clients:[];
      if(!clients.length)list.append(node('p','empty-state','还没有电脑 AI 客户端。'));
      for(const client of clients){const expired=client.expiresAt&&Date.parse(client.expiresAt)<=Date.now(),available=!client.revoked&&!expired,row=node('article','list-row configuration-row');row.dataset.setupState=available?'ready':'missing';const details=node('div','stack');details.append(node('strong','',client.name||client.id),node('span','tag '+(available?'good':''),client.revoked?'已撤销':expired?'已过期':client.permission==='manage'?'管理权限':'只读权限'));
        details.append(node('small','help',`创建：${HC.time(client.createdAt)} · 到期：${client.expiresAt?HC.time(client.expiresAt):'撤销前长期有效'} · 最近使用：${client.lastUsedAt?HC.time(client.lastUsedAt):'暂无'}`));row.append(details);
        if(!client.revoked)row.append(button('撤销',()=>revokeMcpClient(client),'button danger'));list.append(row);}
      const audit=$('settings-mcp-audit');audit.replaceChildren();const entries=Array.isArray(data.audit)?data.audit:[];
      if(!entries.length)audit.append(node('p','empty-state','暂无操作记录。'));
      for(const item of entries.slice(0,20)){const row=node('div','list-row');row.append(node('span','',`${HC.time(item.at)} · ${item.tool||'未知操作'}`),node('span','tag',({started:'开始',ok:'完成',denied:'拒绝'})[item.status]||item.status||'未知'),node('small','muted',clients.find(c=>c.id===item.clientId)?.name||item.clientId||'未知客户端'));audit.append(row);}
      if(!preserveFeedback)message($('settings-mcp-feedback'),'');
      return true;
    }catch(error){if(generation!==revision||!alive||active!=='mcp')return false;const prefix=preserveFeedback?$('settings-mcp-feedback').textContent+' ':'';message($('settings-mcp-feedback'),`${prefix}客户端状态刷新失败（${errorCode(error)}）。请刷新核对，不要重复提交。`,true);return false;}
  }
  async function createMcpClient(event){
    event.preventDefault();if(mcpBusy)return;
    const form=event.currentTarget,name=form.elements.name.value.trim(),permission=form.elements.permission.value,days=Number(form.elements.days.value);
    if(!name||!['read','manage'].includes(permission)||![7,30,90,0].includes(days))return;
    const generation=revision;mcpBusy=true;clearMcpSecret();const secretEpoch=mcpEpoch;form.querySelector('[type="submit"]').disabled=true;
    message($('settings-mcp-create-feedback'),'正在创建客户端…');
    try{const result=await HC.api('/mcp/clients',{method:'POST',body:JSON.stringify({name,permission,days})});
      if(generation!==revision||secretEpoch!==mcpEpoch||!alive||active!=='mcp'){mcpLostResult=true;return;}
      if(typeof result.token!=='string'||!result.token||!result.config?.mcpServers?.hespercraft)throw Object.assign(Error(),{code:'E_MCP_RESPONSE'});
      const config=$('settings-mcp-config');config.value=JSON.stringify(result.config,null,2);config.hidden=false;$('settings-mcp-once').hidden=false;$('settings-mcp-copy').disabled=false;
      form.elements.name.value='';const success='客户端已创建。连接配置和密钥只显示这一次；复制后妥善保管。';message($('settings-mcp-create-feedback'),success);if(!await loadMcp())message($('settings-mcp-create-feedback'),`${success} 列表刷新失败，请刷新核对，不要重复创建。`,true);
    }catch(error){if(generation===revision&&alive&&active==='mcp')message($('settings-mcp-create-feedback'),`创建结果未确认（${errorCode(error)}）。请先刷新列表，避免重复创建。`,true);}
    finally{mcpBusy=false;form.querySelector('[type="submit"]').disabled=false;}
  }
  async function revokeMcpClient(client){
    if(mcpBusy||!client?.id||!await HC.confirm(`撤销“${client.name||client.id}”的 MCP 连接权限？`))return;
    mcpBusy=true;message($('settings-mcp-feedback'),'正在撤销客户端…');
    try{await HC.api('/mcp/clients/'+encodeURIComponent(client.id),{method:'DELETE'});message($('settings-mcp-feedback'),'客户端已撤销。');await loadMcp({preserveFeedback:true});}
    catch(error){message($('settings-mcp-feedback'),`撤销结果未确认（${errorCode(error)}）。请刷新核对。`,true);}
    finally{mcpBusy=false;}
  }
  function buildGit(){
    const wrap=panel('settings-git','代码托管账号','连接自己的 GitCode、GitHub 或 Gitee 账号，凭据保存在个人工作室。');
    const list=node('div','stack');list.id='git-provider-list';wrap.append(list);
    const feedback=node('p','feedback');feedback.id='git-feedback';feedback.setAttribute('role','status');wrap.append(feedback);
    wrap.append(button('刷新账号状态',loadGit));
    window.addEventListener('pagehide',clearGitSecrets);
    sessionStorage.removeItem('hc-github-authorization');
    window.addEventListener('hc:logout',()=>{gitRendered.clear();gitPermissionAuto.clear();$('git-provider-list')?.replaceChildren();});
  }
  const gitHelp={
    gitcode:{name:'GitCode',create:'https://gitcode.com/setting/token-classic',docs:'https://docs.gitcode.com/docs/help/home/user_center/security_management/user_pat/',permissions:'在个人设置的“访问令牌”中新建令牌。按用途选择账号身份读取、项目及仓库读写；需要建议或代码贡献时，再授予 Issue / PR 对应权限，以官网显示为准。'},
    github:{name:'GitHub',create:'https://github.com/settings/tokens/new?scopes=public_repo',docs:'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens'},
    gitee:{name:'Gitee',create:'https://gitee.com/profile/personal_access_tokens',docs:'https://gitee.com/api/v5/swagger#/',permissions:'进入个人设置的“私人令牌”，点击“生成新令牌”。按用途授权账号身份读取、仓库访问与写入；需要 Issue / PR 时再增加相应权限，不必为连接账号勾选全部权限。'}
  };
  function resetGitArea(box,{close=false}={}){
    box.querySelectorAll('.git-token-form').forEach(form=>{form.resetSecret?.();if(close&&form.dataset.mode!=='initial')form.remove();});
    if(close){box.querySelectorAll('.git-token-toggle').forEach(control=>control.setAttribute('aria-expanded','false'));if(!box.querySelector('.git-token-form'))box.querySelector('.git-connection-area').hidden=true;}
  }
  function clearGitSecrets(){gitRevision++;$('git-provider-list')?.querySelectorAll('.git-provider-card').forEach(box=>resetGitArea(box,{close:true}));}
  function permissionList(parent,title,items,key){
    parent.append(node('strong','',title));const list=node('ul','git-permission-list');list.setAttribute('aria-label',title);list.dataset.permissionList=key;
    for(const [scope,usage] of items){const row=node('li','');row.append(node('code','',scope),node('span','',usage));list.append(row);}parent.append(list);
  }
  function githubPermissions(guide){
    permissionList(guide,'必须权限：按用途二选一',[
      ['public_repo','只操作公开仓库：创建公开仓、读写源码、Fork，以及公开仓的 Issue / PR。'],
      ['repo','包含私有仓，或需要公私切换：勾选 repo 父项；它已包含 public_repo，不必再另选一次。']
    ],'required');
    guide.append(node('p','','只读公开资料或验证账号身份不需要额外 user 权限；本应用只读取账号 ID 和用户名。勾选 repo 后，repo:status、repo_deployment、public_repo、repo:invite、security_events 等子项自动勾选属于正常情况，无需逐个配置。'));
    const recommendation=node('p','help git-permission-recommendation');recommendation.dataset.permissionRecommendation='';guide.append(node('strong','','建议配置'),recommendation);
    guide.append(node('p','','建议只勾选当前用途需要的范围，不额外增加其他权限。账号还必须实际拥有目标仓的相应访问权；公私切换需要仓库管理员权限，PAT scope 不能替代仓库角色。'));
    permissionList(guide,'按需权限：默认不勾选',[
      ['workflow','仅在新增或修改 .github/workflows/ 下的 GitHub Actions 文件时考虑，通常需要额外授权。长庚开物在个人节点构建应用，本身不要求此项。']
    ],'optional');
    const unused=node('details','help');unused.dataset.viewKey='github-unneeded-permissions';unused.append(node('summary','','其余权限为什么不用勾选？（对应官网清单）'));
    permissionList(unused,'无需额外勾选的权限',[
      ['user / read:user / user:email / user:follow','当前不读取私密资料或邮箱、不修改个人资料，也不管理关注关系。'],
      ['delete_repo','当前不提供删除远端仓库；解除账号连接、撤回收录都不需要删除仓库权限。'],
      ['project / read:project','这是 GitHub Projects 看板权限，不是普通代码仓库权限；建仓不需要它。'],
      ['admin:public_key / write:public_key / read:public_key；admin:gpg_key / write:gpg_key / read:gpg_key；admin:ssh_signing_key / write:ssh_signing_key / read:ssh_signing_key','当前不管理账号的 SSH、GPG 或提交签名密钥。'],
      ['admin:repo_hook / write:repo_hook / read:repo_hook / admin:org_hook','当前不配置 Webhook；无需单独追加这些项。repo / public_repo 本身可能已包含部分钩子能力。'],
      ['admin:org / write:org / read:org / manage_runners:org','当前不管理组织、成员或组织运行器。组织仓库仍可能受 SSO 或组织策略限制，遇到限制按官网处理，不要直接追加组织管理权限。'],
      ['write:packages / read:packages / delete:packages','当前不使用 GitHub Packages；个人节点构建和下载 HAP 不需要这组权限。'],
      ['gist / notifications / write:discussion / read:discussion','当前不管理 Gist、GitHub 通知或 Discussions；本应用自己的建议跟踪通过 Issue / PR 接口完成。'],
      ['admin:enterprise / manage_runners:enterprise / manage_billing:enterprise / read:enterprise / scim:enterprise；audit_log / read:audit_log','当前不管理企业、账单、人员配置或审计日志。'],
      ['codespace / codespace:secrets；copilot / manage_billing:copilot；write:network_configurations / read:network_configurations','当前不管理 Codespaces、Copilot 或组织托管计算网络。']
    ],'unused');guide.append(unused);return recommendation;
  }
  function otherGitPermissions(provider,guide){
    const gitee=provider.platform==='gitee';
    permissionList(guide,'必须权限：按当前用途授予',gitee?[
      ['user_info（用户信息）','连接账号时用于核对账号身份。'],
      ['projects（仓库）','使用自己的仓库、建仓、读取与推送源码时需要；实际可访问范围仍受仓库角色限制。']
    ]:[
      ['用户 / 账号身份：读取','连接时核对账号 ID 与用户名；不因连接账号而要求个人资料写入。'],
      ['项目 / Repository：读取；保存源码时增加写入','按官网分类授权仓库及项目访问。建仓、推送、公私切换等操作需要对应写入或管理能力；只读使用不必扩大写权限。']
    ],'required');
    permissionList(guide,'按需权限：使用对应功能时才需要',gitee?[
      ['issues','创建、查看和管理建议（Issue）。'],
      ['pull_requests','创建、查看和管理代码贡献（PR）。'],
      ['notes','仅当官网将评论能力独立列出时，按需用于评论或回复；已有 Issue / PR 权限包含评论时不必重复扩大。']
    ]:[
      ['Issue：读取 / 写入','提交收录、更新、撤回申请或提交应用建议时，需要创建 Issue；跟踪只读、回复或关闭时再授予相应写权限。'],
      ['PR / Pull Request：读取 / 写入','查看、提交及跟踪代码贡献时按操作授予。'],
      ['评论 / Notes：读取 / 写入','查看或补充回复时，按官网是否独立列出该分类授权。']
    ],'optional');
    guide.append(node('strong','','建议配置'),node('p','',gitee?'完整源码与协作流程可按需组合 user_info、projects、issues、pull_requests、notes；不使用的功能不必授权。':'完整源码与投稿协作可按需组合用户身份读取、项目/仓库读写、Issue、PR及评论权限；以官网实际分类名称为准，不套用 GitHub 的 repo scope。'));
    guide.append(node('strong','','无需额外授予'),node('p','',gitee?'不需要 keys、hook、groups、gists、enterprises 等账号密钥、钩子、群组、代码片段或企业管理能力。若官网合并权限组，按实际组说明核对。':'当前不需要账号密钥、Webhook、组织成员、企业账单、流水线或制品管理权限；不要为连接账号选择全部权限。'));
    guide.append(node('p','','以上按当前接口用途整理；连接成功只表示身份验证通过，不表示所有仓库操作已获授权。平台权限组和组织策略可能变化，最终以官网说明及实际操作结果为准。'));
  }
  function gitGuide(provider,area,create){
    const {name,docs,permissions}=gitHelp[provider.platform],details=node('details','help git-pat-guide');details.dataset.viewKey=provider.platform+'-pat-guide';details.dataset.gitPatHelp=provider.platform;
    if(provider.platform==='github')details.dataset.githubPatHelp='';
    details.append(node('summary','','创建指引与权限说明'));
    const guide=node('div','stack git-guide-content');guide.append(node('strong','','1. 选择需要的权限'));
    if(provider.platform==='github'){
      guide.append(node('p','','以下清单对应 GitHub 的 Tokens (classic) 页面。请按实际用途在官网勾选；Classic 范围较广。'));const recommendation=githubPermissions(guide);
      const label=node('label','field'),select=document.createElement('select');label.append(node('span','','需要操作的仓库范围'));select.setAttribute('aria-label','需要操作的仓库范围');
      for(const [value,text] of [['public_repo','仅公开仓库（public_repo）'],['repo','包含私有仓库（repo）']]){const option=node('option','',text);option.value=value;select.append(option);}const update=()=>{create.href='https://github.com/settings/tokens/new?scopes='+select.value;recommendation.textContent=select.value==='repo'?'当前建议：repo（公开与私有仓），有效期 90 天；临时测试可选 7 天。':'当前建议：public_repo（仅公开仓），有效期 90 天；临时测试可选 7 天。';};select.addEventListener('change',update);update();label.append(select);guide.insertBefore(label,guide.querySelector('[data-permission-list]')?.previousElementSibling||null);
    }else{guide.append(node('p','',permissions));otherGitPermissions(provider,guide);}
    guide.append(node('strong','','2. 设置名称和有效期'),node('p','',provider.platform==='github'?'Note 建议填“长庚开物”。Expiration 日常使用建议选 90 days，临时测试选 7 days；这是使用建议，不是 GitHub 强制要求。除上方按用途选择的权限外，不建议额外勾选。组织策略可能限制期限和权限。':'名称建议填“长庚开物”。平台支持设置有效期时，日常使用建议 90 天，临时测试建议 7 天；以官网可选期限和组织策略为准，不建议设置永不过期。'));
    guide.append(node('strong','','3. 复制后回来连接'),node('p','',provider.platform==='github'?'点击 Generate token 后复制只显示一次的完整令牌，回到上方输入框粘贴并连接。到期或撤销后，在原账号点“更换令牌”，应用和仓库关联保留。':'生成后复制完整令牌，回到上方输入框粘贴并连接。妥善保管令牌；到期或撤销后，在原账号点“更换令牌”，应用和仓库关联保留。'));
    if(provider.platform==='github'){
      const more=node('details','help');more.dataset.viewKey='github-fine-pat-guide';more.append(node('summary','','只操作自己的指定仓库？使用细粒度令牌'),node('p','','GitHub 优先推荐 Fine-grained tokens，可缩小到自己的指定仓库；它使用下方独立的权限名称，新建仓、跨组织及向他人公开仓贡献仍有额外限制。'));
      permissionList(more,'细粒度令牌：已有仓库权限',[
        ['Metadata: Read','基础仓库元数据，一般由 GitHub 自动授予。'],
        ['Account permissions → Starring','读取 Star 状态选 Read；添加或取消 Star 选 Read and write。'],
        ['Contents: Read / Read and write','只读源码选 Read；需要保存源码选 Read and write。'],
        ['Issues / Pull requests: Read and write','仅在需要创建或管理对应建议/代码贡献时增加，不作为只读源码的必需项。']
      ],'fine-grained');
      const fine=node('a','','创建细粒度令牌（预填 90 天及源码读写）↗');fine.href='https://github.com/settings/personal-access-tokens/new?name=HesperCraft&expires_in=90&contents=write';fine.target='_blank';fine.rel='noopener noreferrer';more.append(fine);guide.append(more);
    }
    const official=node('a','',provider.platform==='gitee'?'查看 Gitee 官方接口说明 ↗':'查看 '+name+' 官方说明 ↗');official.href=docs;official.target='_blank';official.rel='noopener noreferrer';guide.append(official);details.append(guide);area.append(details);
  }
  const gitCapabilityLabels={publicRepository:'公开仓范围',privateRepository:'私有仓范围',createPublicRepository:'创建公开仓',createPrivateRepository:'创建私有仓',sourcePush:'保存源码',issuePr:'Issue / PR 协作',workflow:'Actions 工作流',deleteRepository:'删除远端仓库（本应用不使用）'};
  const githubScopeNames={repo:'公开与私有仓库',public_repo:'公开仓库',workflow:'Actions 工作流文件',delete_repo:'删除远端仓库',user:'修改用户资料（含邮箱与关注）','read:user':'读取用户资料','user:email':'读取邮箱','user:follow':'管理关注关系',project:'Projects 看板','read:project':'读取 Projects 看板','admin:enterprise':'管理企业','admin:org':'管理组织','write:org':'修改组织资料','read:org':'读取组织资料','admin:org_hook':'管理组织 Webhook','admin:repo_hook':'管理仓库 Webhook','write:repo_hook':'修改仓库 Webhook','read:repo_hook':'读取仓库 Webhook','admin:public_key':'管理 SSH 公钥','write:public_key':'添加 SSH 公钥','read:public_key':'读取 SSH 公钥','admin:gpg_key':'管理 GPG 密钥','write:gpg_key':'添加 GPG 密钥','read:gpg_key':'读取 GPG 密钥','admin:ssh_signing_key':'管理 SSH 签名密钥','write:ssh_signing_key':'添加 SSH 签名密钥','read:ssh_signing_key':'读取 SSH 签名密钥',audit_log:'审计日志','read:audit_log':'读取审计日志',codespace:'管理 Codespaces','codespace:secrets':'管理 Codespaces 密钥',copilot:'管理 Copilot','manage_billing:copilot':'管理 Copilot 账单','write:packages':'发布 Packages','read:packages':'读取 Packages','delete:packages':'删除 Packages',gist:'管理 Gist',notifications:'管理通知','write:discussion':'修改 Discussion','read:discussion':'读取 Discussion','write:network_configurations':'修改网络配置','read:network_configurations':'读取网络配置'};
  function permissionSummary(value){
    if(!value)return '尚未校验权限';
    if(value.authenticationInvalid)return '身份校验未通过，请检查或更换令牌';
    if(value.checks?.repositories?.status==='denied')return '仓库读取被拒绝，请核对授权和组织策略';
    if(value.checks?.identity?.status!=='verified')return '本次权限校验未完成';
    if(value.capabilities?.publicRepository==='not_granted')return '账号已验证，缺少仓库操作范围';
    if(value.checks?.repositories?.status==='verified')return value.scopes?.known?'仓库读取已验证，令牌范围已识别':'仓库读取已验证，写入范围尚无法确认';
    return value.phase==='identity'?'账号已验证，等待只读权限校验':'仓库读取尚未确认';
  }
  function renderGitPermissions(target,provider,account,value=account.permissions,settled=false){
    const view=HC.captureView(target),scroll=target.querySelector('.git-permission-detail')?.scrollTop||0;
    target.dataset.credentialRevision=value?.revision||'legacy';target.replaceChildren();
    const busy=!settled&&gitPermissionFlights.has(account.id),head=node('div','git-permission-head'),summary=node('p','help git-permission-summary',busy?'正在只读校验权限…':permissionSummary(value));summary.setAttribute('role','status');summary.dataset.permissionSummary='';
    if(value?.authenticationInvalid||value?.checks?.repositories?.status==='denied'||value?.capabilities?.publicRepository==='not_granted')summary.classList.add('error');
    const check=button(value?'重新校验权限':'校验权限',()=>checkGitPermissions(provider,{...account,permissions:value}),'button secondary');check.id='git-permission-check-'+account.id;check.disabled=busy;head.append(summary,check);target.append(head);
    if(value?.checkedAt)target.append(node('small','help','最近校验：'+HC.time(value.checkedAt)));
    if(!value)return;
    const details=node('details','help'),body=node('div','stack git-permission-detail');details.dataset.viewKey='git-account-permissions:'+account.id;body.tabIndex=0;body.setAttribute('aria-label',gitHelp[provider.platform].name+' 权限清单，可滚动');
    const scopes=Array.isArray(value.scopes?.scopes)?value.scopes.scopes.slice(0,128):[];
    const extra=provider.platform==='github'?scopes.filter(scope=>githubScopeNames[scope]&&!['repo','public_repo','workflow'].includes(scope)):[];
    if(extra.length){const note=node('p','help git-permission-extra','检测到 '+extra.length+' 项当前功能无需额外授权的范围。可在官网缩小范围，或创建较小范围的新令牌后更换；本页不会自动修改授权。');note.dataset.permissionExtra='';target.append(note);}
    details.append(node('summary','','查看权限清单'+(value.scopes?.known?'（平台声明 '+scopes.length+' 项）':'（完整范围未知）')));
    const rows=node('ul','git-permission-list');
    for(const [key,title] of [['identity','账号身份'],['repositories','仓库列表读取']]){
      const result=value.checks?.[key],labels={verified:'实际读取已验证',unchecked:'尚未检查',invalid:'令牌无法认证',denied:'读取被拒绝',mismatch:'与已连接账号不一致',unknown:'暂时无法确认'};
      const row=node('li','');row.append(node('strong','',title),node('span','',labels[result?.status]||'尚未检查'));if(result?.code)row.append(node('small','help',result.code==='E_GIT_RATE_LIMIT'?'平台请求限额已用尽，请稍后重试。':result.code==='E_GIT_CHECK_UNAVAILABLE'?'网络或平台暂不可用，不能据此判定权限缺失。':result.code==='E_GIT_RESPONSE'?'平台响应无法核对，请稍后重试。':''));rows.append(row);
    }
    for(const [key,title] of Object.entries(gitCapabilityLabels)){
      const state=value.capabilities?.[key],row=node('li','');row.append(node('strong','',title),node('span','',state==='declared'?'平台声明允许；未执行写操作验证':state==='not_granted'?'平台未授予此范围':'平台未提供足够信息，待对应操作核验'));rows.append(row);
    }
    body.append(rows,node('p','','本次只读校验不会创建仓库、推送源码或发送建议。实际写入仍受仓库角色、组织策略和令牌范围共同限制。'));
    body.append(node('strong','','平台返回的原始权限范围'));
    if(value.scopes?.known){const list=node('div','git-granted-scopes');if(!scopes.length)list.append(node('span','','未授予额外 scope（空清单）。'));for(const scope of scopes){const item=node('div','git-granted-scope');item.append(node('code','',scope));if(provider.platform==='github'&&githubScopeNames[scope])item.append(node('span','',githubScopeNames[scope]));if(extra.includes(scope))item.append(node('small','help','当前功能无需额外授权'));else if(provider.platform==='github'&&scope==='workflow')item.append(node('small','help','仅修改 .github/workflows/ 时按需保留'));list.append(item);}body.append(list,node('p','help','来源：平台响应的 X-OAuth-Scopes。已包含的子权限不重复展开。'));}
    else body.append(node('p','help',value.scopes?.truncated?'平台范围信息异常或过长，未据此推断授权。':'平台未返回完整 scope；细粒度或按仓授权的令牌也可能不提供该清单。未将“未知”当作“无权限”或“全部允许”。'));
    details.append(body);target.append(details);HC.restoreView(target,view);body.scrollTop=scroll;
  }
  async function checkGitPermissions(provider,account){
    if(gitPermissionFlights.has(account.id))return gitPermissionFlights.get(account.id);
    const revision=account.permissions?.revision||'legacy';gitPermissionAuto.add(account.id+':'+revision);
    const flight=(async()=>{
      try{const result=await HC.api('/git/accounts/'+account.id+'/permissions/check',{method:'POST',body:'{}'});
        if(result.accountId!==account.id||result.permissions?.version!==1||!Array.isArray(result.permissions.scopes?.scopes))throw Error('E_GIT_RESPONSE');
        const target=$('git-permissions-'+account.id);if(alive&&active==='git'&&target?.dataset.credentialRevision===revision)renderGitPermissions(target,provider,account,result.permissions,true);
      }catch{const target=$('git-permissions-'+account.id);if(alive&&active==='git'&&target?.dataset.credentialRevision===revision){const note=target.querySelector('[data-permission-summary]');if(note){note.textContent='权限校验未完成，已有结果保留；可稍后重新校验。';note.classList.add('error');}}}
      finally{gitPermissionFlights.delete(account.id);const control=$('git-permission-check-'+account.id);if(control)control.disabled=false;if(alive&&active==='git')void loadGit();}
    })();gitPermissionFlights.set(account.id,flight);const control=$('git-permission-check-'+account.id);if(control)control.disabled=true;const target=$('git-permissions-'+account.id)?.querySelector('[data-permission-summary]');if(target)target.textContent='正在只读校验权限…';return flight;
  }
  function scheduleGitPermissionChecks(providers){
    if(!alive||active!=='git')return;
    for(const provider of providers)for(const account of provider.accounts){
      if(gitPermissionFlights.size>=2)return;
      const key=account.id+':'+(account.permissions?.revision||'legacy');
      if((!account.permissions||account.permissions.phase==='identity')&&!gitPermissionAuto.has(key)&&!gitPermissionFlights.has(account.id))void checkGitPermissions(provider,account);
    }
  }
  function gitEditor(provider,box,control,account,restoring=false){
    if(gitSaving)return;
    const area=box.querySelector('.git-connection-area'),slot=area.querySelector('.git-editor-slot');
    const wasOpen=control?.getAttribute('aria-expanded')==='true';
    if(wasOpen){slot.querySelector('[data-credential]')?.focus();return;}
    const current=slot.querySelector('form');
    if(!restoring&&current?.dataset.accountId!==(account?.id||'new')&&current?.querySelector('[data-credential]')?.value){message($('git-feedback'),'请先保存或取消 '+gitHelp[provider.platform].name+' 当前的令牌编辑，再切换账号。',true);return;}
    if(!restoring)resetGitArea(box,{close:true});
    control?.setAttribute('aria-expanded','true');area.hidden=false;
    const {name}=gitHelp[provider.platform],form=node('form','git-token-form');form.autocomplete='off';form.dataset.accountId=account?.id||'new';form.dataset.mode=provider.accounts.length?'edit':'initial';
    const token=field(name+' 访问令牌（PAT）','text',2048);token.input.required=true;token.input.name='hc-'+provider.platform+'-access-token';token.input.id='git-token-'+provider.platform;protectSecret(token.input);token.input.value='';let edited=false;
    const actions=node('div','git-account-actions'),save=node('button','button primary',account?'保存新令牌':'连接 '+name);save.type='submit';save.disabled=true;
    const cancel=provider.accounts.length?button('取消',()=>{resetGitArea(box,{close:true});control?.focus();}):null;
    const hint=node('p','help git-token-hint',account?'填写 '+account.login+' 的新令牌，保存后沿用原账号关联。':'令牌只保存到自己的工作室；已保存的令牌不会回显。');
    const feedback=node('p','feedback git-token-hint');feedback.setAttribute('role','status');
    form.resetSecret=()=>{token.input.value='';edited=false;save.disabled=true;feedback.textContent='';};
    token.input.addEventListener('input',event=>{if(event.isTrusted&&!token.input.readOnly){edited=true;save.disabled=!token.input.value.trim();feedback.textContent='';}});
    actions.append(save);if(cancel)actions.append(cancel);form.append(token.label,actions,hint,feedback);slot.replaceChildren(form);
    form.addEventListener('submit',async event=>{
      event.preventDefault();if(gitSaving||!edited||!token.input.value.trim())return;
      const generation=gitRevision,secret=token.input.value;form.resetSecret();if(cancel)cancel.disabled=true;gitSaving=true;save.textContent='正在连接…';
      try{await HC.api('/git/accounts/'+provider.platform+'/token',{method:'POST',body:JSON.stringify({token:secret,...(account?{accountId:account.id}:{})})});
        gitSaving=false;if(generation!==gitRevision||!alive||active!=='git')return;
        resetGitArea(box,{close:true});message($('git-feedback'),name+' 账号已连接。');await loadGit();
      }catch(e){if(generation===gitRevision)message(feedback,errorCode(e)==='E_GIT_IDENTITY_CHANGED'?'令牌不属于此账号，请填写 '+account.login+' 的令牌。':errorCode(e)==='E_GIT_USER'?'令牌无法验证，可能已到期、撤销或权限不足。请在 '+name+' 创建新令牌后重试。':`暂时无法连接（${errorCode(e)}）。请检查工作室网络后重试。`,true);}
      finally{gitSaving=false;if(cancel)cancel.disabled=false;save.textContent=account?'保存新令牌':'连接 '+name;}
    });
  }
  async function loadGit(){
    if(gitSaving)return false;const generation=++gitRevision;
    try{
      const data=await HC.api('/git/status');if(generation!==gitRevision||!alive||active!=='git')return false;
      const list=$('git-provider-list'),visible=new Set(),scroll=window.scrollY,order={gitcode:0,github:1,gitee:2};
      for(const provider of [...data.providers].sort((a,b)=>order[a.platform]-order[b.platform])){
        visible.add(provider.platform);const previous=gitRendered.get(provider.platform),stamp=JSON.stringify(provider);
        if(previous?.box.parentElement===list&&(previous.stamp===stamp||[...previous.box.querySelectorAll('[data-credential]')].some(input=>input.value)))continue;
        const view=previous?HC.captureView(previous.box):null,scope=previous?.box.querySelector('[aria-label="需要操作的仓库范围"]')?.value;
        const permissionScroll=new Map([...(previous?.box.querySelectorAll('.git-account-permissions')||[])].map(el=>[el.id,el.querySelector('.git-permission-detail')?.scrollTop||0]));
        const oldForm=previous?.box.querySelector('.git-token-form'),editing=oldForm?.dataset.mode==='edit'?oldForm.dataset.accountId:null;
        const {name,create:creationUrl}=gitHelp[provider.platform],connected=provider.accounts.some(a=>!a.reauthorizationRequired),box=node('section','git-provider-card '+(connected?'is-connected':'is-disconnected'));box.dataset.gitProvider=provider.platform;
        const head=node('div','git-provider-head'),identity=node('div','git-provider-title'),mark=node('span','git-provider-mark',provider.platform==='github'?'GH':provider.platform==='gitee'?'GE':'GC');mark.setAttribute('aria-hidden','true');identity.append(mark,node('h3','',name));head.append(identity,node('span','tag '+(connected?'good':provider.accounts.length?'warning':''),connected?'已连接':provider.accounts.length?'需重新连接':'未连接'));box.append(head);
        const controls=new Map();
        for(const account of provider.accounts){
          const row=node('div','git-account-row'),who=node('div','git-account-identity');who.append(node('strong','',account.login),node('span','help',account.reauthorizationRequired?'需重新连接':account.authType==='token'?'个人访问令牌':'OAuth 授权'));
          const actions=node('div','git-account-actions'),replace=button('更换令牌',()=>gitEditor(provider,box,replace,account),'button secondary git-token-toggle');replace.setAttribute('aria-expanded','false');controls.set(account.id,replace);
          actions.append(replace,button('解除连接',async()=>{if(gitSaving||!confirm(`解除 ${account.login} 的本地绑定？平台侧授权需在平台另行撤销。`))return;try{await HC.api('/git/accounts/'+account.id,{method:'DELETE'});await loadGit();message($('git-feedback'),'本地凭据已删除；如需撤销平台授权，请到平台设置操作。');}catch(e){message($('git-feedback'),`解绑未确认（${errorCode(e)}）。`,true);}},'button git-unlink'));row.append(who,actions);box.append(row);const permissions=node('div','git-account-permissions');permissions.id='git-permissions-'+account.id;box.append(permissions);renderGitPermissions(permissions,provider,account);
        }
        if(provider.accounts.length){const add=button('添加其他账号',()=>gitEditor(provider,box,add),'button secondary git-token-toggle');add.setAttribute('aria-expanded','false');controls.set('new',add);box.append(add);}
        const area=node('div','stack git-connection-area'),slot=node('div','git-editor-slot');area.hidden=provider.accounts.length>0;area.append(slot);
        const links=node('div','git-create-tools'),create=node('a','','创建 '+name+' 令牌 ↗');create.href=creationUrl;create.target='_blank';create.rel='noopener noreferrer';links.append(node('span','help','没有令牌？'),create);area.append(links,node('p','help git-expiry-hint','日常使用建议 90 天，临时测试建议 7 天；以平台可选期限和组织策略为准。'));gitGuide(provider,area,create);box.append(area);
        if(previous?.box.parentElement===list)previous.box.replaceWith(box);else list.append(box);gitRendered.set(provider.platform,{box,stamp});
        if(!provider.accounts.length)gitEditor(provider,box,null,null,true);
        else if(editing){const account=editing==='new'?null:provider.accounts.find(a=>a.id===editing);if(editing==='new'||account)gitEditor(provider,box,controls.get(editing),account,true);}
        if(scope==='repo'){const select=box.querySelector('[aria-label="需要操作的仓库范围"]');if(select){select.value=scope;select.dispatchEvent(new Event('change'));}}
        HC.restoreView(box,view);for(const el of box.querySelectorAll('.git-account-permissions')){const detail=el.querySelector('.git-permission-detail');if(detail)detail.scrollTop=permissionScroll.get(el.id)||0;}
      }
      for(const [platform,entry] of gitRendered)if(!visible.has(platform)){entry.box.remove();gitRendered.delete(platform);}
      window.scrollTo(0,scroll);scheduleGitPermissionChecks(data.providers);return true;
    }catch(e){if(generation===gitRevision)message($('git-feedback'),`读取失败（${errorCode(e)}）。`,true);return false;}
  }

  function buildSecurity(){
    const wrap=panel('settings-security','修改管理密码','修改后，当前登录会话会更新，其他会话失效。首次登录强制改密由登录流程处理。');
    const form=node('form','form-grid');
    const current=field('当前管理密码','password'),next=field('新密码（8–128 个字符）','password',128),confirm=field('再次输入新密码','password',128);
    for(const [name,item] of [['currentPassword',current],['newPassword',next],['confirmPassword',confirm]]){item.input.name=name;item.input.required=true;item.input.autocomplete=name==='currentPassword'?'current-password':'new-password';form.append(item.label);}
    const save=node('button','button primary','修改密码');save.type='submit';form.append(save);form.addEventListener('submit',changePassword);wrap.append(form);
    const feedback=node('p','feedback');feedback.id='settings-password-feedback';feedback.setAttribute('role','status');wrap.append(feedback);
  }
  async function changePassword(event){
    event.preventDefault();const form=event.currentTarget,old=form.elements.currentPassword,newPassword=form.elements.newPassword.value;
    if(newPassword!==form.elements.confirmPassword.value){message($('settings-password-feedback'),'两次新密码不一致。',true);return;}
    if(newPassword.length<8||newPassword.length>128){message($('settings-password-feedback'),'新密码须为 8–128 个字符。',true);return;}
    const submit=form.querySelector('[type="submit"]');submit.disabled=true;
    try{const result=await HC.api('/password',{method:'POST',body:JSON.stringify({currentPassword:old.value,newPassword})});form.reset();HC.acceptSession(result);message($('settings-password-feedback'),'管理密码已更新。');}
    catch(error){old.value='';form.elements.newPassword.value='';form.elements.confirmPassword.value='';message($('settings-password-feedback'),({E_CURRENT_PASSWORD:'当前密码不正确。',E_PASSWORD_UNCHANGED:'新密码与当前密码相同。',E_PASSWORD_POLICY:'新密码须为 8–128 个字符。'})[errorCode(error)]||`修改未确认（${errorCode(error)}）。`,true);}
    finally{submit.disabled=false;}
  }
  function buildFirst(){
    const wrap=panel('settings-first','首次配置进度','此处展示工作室当前检查结果。配置状态不等于真实生成、签名、安装或应用运行验收。');
    wrap.append(button('打开初始化向导',()=>HC.navigate('guide'),'button primary'),button('刷新进度',loadFirst));const list=node('div','stack');list.id='settings-first-list';wrap.append(list);
    const feedback=node('p','feedback');feedback.id='settings-first-feedback';feedback.setAttribute('role','status');wrap.append(feedback);
  }
  async function loadFirst(){
    const generation=revision;
    try{const data=await HC.api('/onboarding');if(generation!==revision)return;
      if(data.version!==1||!Array.isArray(data.stages)||data.stages.length!==4)throw Object.assign(Error(),{code:'E_NODE_STATUS'});
      const list=$('settings-first-list');list.replaceChildren();
      const action={node:()=>HC.navigate('overview'),ai:()=>HC.navigate('tools'),phone:()=>show('phone'),'first-app':()=>show('signing')};
      const labels={verified:'已验证',configured:'已配置',needs_action:'待完成',not_configured:'未配置'};
      for(const stage of data.stages){if(!action[stage.id]||!labels[stage.status])throw Object.assign(Error(),{code:'E_NODE_STATUS'});
        const row=node('article','list-row');const body=node('div','stack');body.append(node('strong','',stage.label),node('span','tag',labels[stage.status]),node('p','help',stage.next),node('small','muted',stage.code));row.append(body,button(stage.id==='ai'?'打开 AI 工具':stage.id==='first-app'?'打开应用签名':stage.id==='phone'?'打开手机接入':'查看工作室状态',action[stage.id]));list.append(row);}
      message($('settings-first-feedback'),data.note||'请按实际结果继续配置。');
      return true;
    }catch(error){if(generation!==revision)return false;message($('settings-first-feedback'),`无法读取配置进度（${errorCode(error)}）。已有配置不会清除。`,true);return false;}
  }
  async function loadSettings({section,guideSigning}={}){
    alive=false;const requested=section||(!initialized?new URLSearchParams(location.search).get('settings'):null),page=HC.state.page;
    if(page==='settings'&&groups.connections.includes(requested)){await HC.navigate('connections',{section:requested});return {ok:true};}
    build();if(page==='settings'||page==='connections'){
      $(page+'-page').append($('settings-root'));const group=groups[page];for(const tab of $('settings-root').querySelectorAll('[data-settings-tab]'))tab.hidden=!group.includes(tab.dataset.settingsTab);
      show(group.includes(requested)?requested:lastSection[page]);$('settings-root').querySelector('[role=tablist]').setAttribute('aria-label',page==='connections'?'连接管理':'工作室设置');
    }else{for(const tab of $('settings-root').querySelectorAll('[data-settings-tab]'))tab.hidden=false;if(requested&&sections.includes(requested))show(requested);}
    alive=true;revision++;return {ok:active==='signing'&&guideSigning!==undefined?await loadAgc(guideSigning):await refresh(active)};
  }
  const settingsController={load:loadSettings,syncGuideSigning:loadAgc,pause:()=>{stopPush();clearInstall();},resume:async()=>{alive=true;return {ok:await refresh(active)};},stop:()=>{alive=false;revision++;clearInstall();stopPush();clearMcpSecret();clearGitSecrets();clearSettingsSecrets();}};
  HC.register('settings',settingsController);HC.register('connections',settingsController);

})();
