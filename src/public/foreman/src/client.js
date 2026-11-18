'use strict';
const tls = require('node:tls');
const devices=require('./device-context');
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { isResumable, canImprove, projectedAppId } = require('./tasks');
const { parseRequest, parseWorkspace, parseJson, encode, id, MAX_LINE_BYTES } = require('./wire');
const { SessionService } = require('./session-service');
const { promptFor, parseAssistant, executeAction, publicOperations } = require('./assistant-actions');
const { discoveryContext, runDiscoveryAction, errorMessages:discoveryErrors } = require('./assistant-discovery');
const SYNC_WINDOW = 16;
const MAX_SYNC_DEFERRED = 256;
const MAX_WRITE_BUFFER = 256 * 1024;
const SYNC_WAIT_MS = 30000;

function validProfile(p) {
  return p && p.version === 2 && p.role === 'foreman' && typeof p.host === 'string' && p.host.length > 0 && Number.isInteger(p.port) && p.port > 0 && p.port <= 65535 && typeof p.serverName === 'string' && p.serverName.length > 0 && typeof p.ca === 'string' && p.ca.includes('BEGIN CERTIFICATE') && /^[a-fA-F0-9]{64}$/.test(p.serverCertSha256 || '') && id(p.credentialId) && typeof p.token === 'string' && p.token.length >= 16 && p.token.length <= 1024 && id(p.ownerId) && id(p.deviceId);
}
function safeCode(code) { return typeof code === 'string' && /^E_[A-Z0-9_]{1,60}$/.test(code) ? code : 'E_TASK_FAILED'; }
function redactReply(value, secret) {
  return value.split(secret).join('[已隐藏]')
    .replace(/(?:bearer\s+\S+|(?:token|api[_-]?key|secret|password)\s*[:=]\s*\S+)/ig,'[已隐藏]')
    .split(/(https?:\/\/[^\s<>"']+)/g).map((part,index)=>index%2 ?
      part.replace(/^(https?:\/\/)[^/@]+@/,'$1[已隐藏]@') :
      part.replace(/(?:[A-Za-z]:[\\/][^\s<>"']+|\/(?:home|root|Users|opt|var)\/[^\s<>"']+)/g,'[本机路径]')).join('');
}
function safeText(text, secret, max = 256) {
  if (typeof text !== 'string') return undefined;
  const preview=redactReply(text,secret).slice(0,max);
  return /[\uD800-\uDBFF]$/.test(preview)?preview.slice(0,-1):preview;
}
function safeReply(value, secret) {
  if (typeof value !== 'string') throw Object.assign(new Error(),{code:'E_AI_RESPONSE'});
  const reply=redactReply(value,secret);
  if (!reply.trim() || Buffer.byteLength(reply,'utf8') > 64*1024) throw Object.assign(new Error(),{code:'E_AI_OUTPUT_LIMIT'});
  return reply;
}
function snapshot(t, secret, projected = false, eligibility = null) {
  const out = { originDeviceId:t.originDeviceId||t.deviceId,...(t.clientRequestId?{clientRequestId:t.clientRequestId}:{}), version: 1, ownerId: t.ownerId, deviceId: t.deviceId, taskId: t.taskId, requestId: t.requestId, text: t.text, seq: t.seq, state: t.state, stage: t.stage, deliveryResumable: projected ? t.deliveryResumable === true : eligibility ? eligibility.isResumable(t) : isResumable(t), canImprove: projected ? t.canImprove === true : eligibility ? eligibility.canImprove(t) : canImprove(t) };
  const appId=projectedAppId(t);
  if (id(appId)) out.appId=appId;
  if (t.kind==='chat' && id(t.sessionId)) out.sessionId=t.sessionId;
  if (t.kind==='chat' && t.attachments?.length) out.attachments=structuredClone(t.attachments);
  if (['create','improve','chat','external_install','workspace_install'].includes(t.kind)) out.kind=t.kind;
  if (['external_install','workspace_install'].includes(t.kind) && t.sourceRef) out.sourceRef = structuredClone(t.sourceRef);
  const result = t.result, artifact = t.artifact;
  const lastEvent = t.events?.[t.events.length - 1];
  if (t.kind !== 'chat' && t.state === 'running' && t.stage === 'transferring' &&
      artifact?.checkpointVersion === 1 && /^[a-f0-9]{64}$/.test(artifact.sha256 || '') &&
      Number.isSafeInteger(artifact.bytes) && artifact.bytes > 0 && lastEvent?.seq === t.seq &&
      lastEvent.detail?.artifactBytes === artifact.bytes) out.artifactReady = true;
  const publicIdentity = value => value && typeof value.bundleName === 'string' &&
    /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(value.bundleName) &&
    Number.isSafeInteger(value.versionCode) && value.versionCode > 0 &&
    typeof value.versionName === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.versionName);
  const resultIdentity = publicIdentity(result) ? result : null;
  const artifactIdentity = publicIdentity(projected ? t : artifact) ? projected ? t : artifact : null;
  const conflict = resultIdentity && artifactIdentity &&
    (resultIdentity.bundleName !== artifactIdentity.bundleName || resultIdentity.versionCode !== artifactIdentity.versionCode ||
      resultIdentity.versionName !== artifactIdentity.versionName);
  const identity = conflict ? null : resultIdentity || artifactIdentity;
  if (identity) {
    out.bundleName = identity.bundleName;
    out.versionCode = identity.versionCode;
    out.versionName = identity.versionName;
  }
  if (t.result && typeof t.result === 'object') {
    const actions=publicOperations(t,eligibility,(value,max)=>safeText(value,secret,max));
    if (actions.length) out.operations=actions;
    if (t.result.cleanupPending === true && t.result.cleanupCode === 'E_EXTERNAL_CLEANUP') { out.cleanupPending=true; out.cleanupCode='E_EXTERNAL_CLEANUP'; }
    if (typeof t.result.summary === 'string') {
      out.summary = safeText(t.result.summary, secret, 2000);
      out.summaryTruncated = redactReply(t.result.summary,secret).length > out.summary.length;
    }
  }
  if (t.error) {
    const messages = {
      E_TASK_INTERRUPTED:'任务因服务中断停止，请检查已有产物和设备状态后重新发起。',
      E_RESUME_ARTIFACT:'签名产物不可用或已变化，请检查任务并重新创建。',
      E_RESUME_IDENTITY:'应用身份或版本记录不一致，请检查工作室配置。',
      E_IMPROVE_BASE:'未找到可核验的成功版本，请先创建应用。',
      E_IMPROVE_BASE_STALE:'该应用已有更新的成功版本，请从最新版本继续修改。',
      E_RESUME_SUPERSEDED:'该应用已有更新的成功版本，旧交付已停止。',
      E_IMPROVE_BASE_CHANGED:'已有源码与成功版本记录不一致，请先创建新的受控版本。',
      E_BUILD_SOURCE_CHANGED:'构建期间源码发生变化，请检查工作区后重新发起。',
      E_AI_INPUT_LIMIT:'业务源码超出本机命令行输入范围，请缩小应用或更换支持长输入的引擎。',
      E_APP_SIGNING_NOT_READY:'新应用独立签名尚未就绪，应用草稿已保留；请先完成云端签名配置。',
      E_EXTERNAL_INSTALL_UNCERTAIN:'该应用的上次安装状态未确认，请先核查设备；当前不能重新安装。',
      E_PACKAGE_DOWNLOAD_PENDING:'请在手机完成下载校验后继续安装。',
      E_PACKAGE_DEVICE_OFFLINE:'手机暂未在线，请恢复连接后继续安装。',
      E_DEVICE_OFFLINE:out.deliveryResumable ? '手机暂未在线。打开快递员并保持连接后，点击继续交付。' :
        '手机尚未在线，请打开快递员并连接工作室，再从应用页重新提交；当前没有可续接的安装包。',
      E_SIGNING_MATERIAL:'工作室签名保护材料未就绪，请在工作室管理台核对初始化结果，不要重建现有身份。',
      E_AGC_UNCERTAIN:'签名申请结果尚未确认，请在工作室核对原请求与材料，禁止重复申请或重建身份。',
      E_APP_SIGNING_UNCERTAIN:'签名准备结果尚未确认，请在工作室核对原有材料，不要重新申请或更换密钥。',
      E_AGC_CERT_CREATE_REJECTED:'证书申请未获受理，请核对华为账号的证书数量、权限与已有材料；不要废除其他证书或重建密钥。',
      E_AGC_IDENTITY_CONFLICT:'签名材料与原记录不一致，请在工作室核对原材料和完整备份，不要覆盖身份。',
      E_AGC_PROFILE_MISMATCH:'Profile 与应用、手机或证书不匹配，请核对原材料，暂不安装。',
      E_AGC_STORAGE:'签名材料保存未完成，请检查工作室磁盘和私有目录权限，核对原申请，不要重建密钥。',
      E_DEVICE_IDENTITY:'尚未核对目标手机，请恢复快递员连接后，在工作室检查设备通道。',
      E_AGC_DEVICE_NOT_FOUND:'目标手机尚未登记到所选 AGC 项目可用的调试设备中，请在工作室管理台核对。'
    };
    out.error = { code: safeCode(t.error.code), message: messages[t.error.code] ||
      (/^E_AGC_/.test(t.error.code||'')?'AGC 签名准备未完成，请在工作室管理台核对账号权限、项目与原有材料。':
        '任务未完成，请检查工作室配置及状态后重试。') };
  }
  return out;
}
class ForemanClient {
  constructor({ profile, store, provider, pipeline = null, workspaceApi = null, sessionService = null, notifications = null, connect = tls.connect, log = () => {}, onFatal = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
    if (!validProfile(profile)) { const e = new Error('E_CONFIG_PAIRING'); e.code = 'E_CONFIG_PAIRING'; throw e; }
    sessionService = sessionService || new SessionService({directory:store.directory,store});
    workspaceApi = workspaceApi || sessionService;
    Object.assign(this, { profile, store, provider, pipeline, workspaceApi, sessionService, notifications, connect, log, onFatal, setTimer, clearTimer });
    if (typeof workspaceApi.setTaskWake === 'function') workspaceApi.setTaskWake(() => { if (!this.stopped) this.pump(); });
    this.sessionService.cancelRunning=task=>this.cancelRunning(task);
    this.stopped = false; this.authenticated = false; this.active = false; this.delay = 1000; this.socket = null; this.timer = null; this.sync = null; this.deviceSyncs=new Map();this.clientsSeen=new Set(); this.syncBlocked = false;
  }
  cancelRunning(task) {
    if (!this.active || this.activeTaskId!==task.taskId || !this.activeAbort) return false;
    const current=this.store.get(task.taskId,task.ownerId,task.deviceId);
    if (['external_install','workspace_install'].includes(current.kind)) return false;
    if (current.state!=='running' || !new Set(['preparing','signing_identity','building_identity','verifying_identity',
      'generating','checking','building','signing','repairing','discussing','searching_sources','resolving_source']).has(current.stage)) return false;
    this.activeAbort.abort();
    return true;
  }
  start() { this.open(); }
  open() {
    if (this.stopped) return;
    const p = this.profile; this.authenticated = false;
    let socket;
    try { socket = this.connect({ host:p.host, port:p.port, servername:p.serverName, ca:p.ca, rejectUnauthorized:true, minVersion:'TLSv1.2' }); }
    catch { this.log('E_TLS_CONNECT'); this.schedule(); return; }
    this.socket = socket;
    const decoder = new StringDecoder('utf8'); let buffer = ''; let size = 0;
    socket.on('secureConnect', () => {
      if (this.stopped || this.socket !== socket) return;
      const cert = socket.getPeerCertificate(true);
      const actual = cert && cert.raw && crypto.createHash('sha256').update(cert.raw).digest('hex');
      const expected = p.serverCertSha256.toLowerCase();
      if (!socket.authorized || !actual || actual !== expected) return this.fatal('E_TLS_PIN');
      socket.write('AUTH ' + JSON.stringify({ version:2, credentialId:p.credentialId, token:p.token }) + '\n');
    });
    socket.on('data', chunk => {
      if (this.socket !== socket) return;
      const data = decoder.write(chunk); buffer += data;
      while (buffer.includes('\n')) {
        const index = buffer.indexOf('\n'); const line = buffer.slice(0,index).replace(/\r$/, ''); buffer = buffer.slice(index+1);
        if (Buffer.byteLength(line) > MAX_LINE_BYTES) return this.fatal('E_WIRE_LIMIT');
        try { this.receive(line); } catch (e) { this.log(safeCode(e.code)); socket.destroy(); return; }
      }
      size = Buffer.byteLength(buffer) + (decoder.lastNeed || 0);
      if (size > MAX_LINE_BYTES) this.fatal('E_WIRE_LIMIT');
    });
    socket.on('error', err => { if (this.stopped) return; if (/^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_CERT|HOSTNAME_MISMATCH)/.test(err.code || '')) this.fatal('E_TLS_VERIFY'); else this.log('E_TLS_CONNECTION'); });
    socket.on('close', () => { if (this.socket !== socket) return; this.cancelSync(); this.syncBlocked = false; this.socket = null; this.authenticated = false; if (!this.stopped) this.schedule(); });
  }
  schedule() { if (this.stopped || this.timer) return; const wait = this.delay; this.delay = Math.min(this.delay * 2, 30000); this.timer = this.setTimer(() => { this.timer = null; this.open(); }, wait); }
  fatal(code) { if (this.stopped) return; void this.stop(); this.log(safeCode(code)); this.onFatal(safeCode(code)); }
  stop() {
    this.workspaceApi.close?.();
    if (this.activeTaskId) {
      try { this.cancelRunning(this.store.get(this.activeTaskId,this.profile.ownerId,this.profile.deviceId)); } catch {}
    }
    this.cancelSync(); this.stopped = true; this.authenticated = false;
    if (this.timer) this.clearTimer(this.timer); this.timer = null;
    if (this.socket) this.socket.destroy();
    return this.activeCompletion || Promise.resolve();
  }
  send(type, value) {
    if(['WORKSPACE_RESULT','ACTION_ERROR'].includes(type)&&devices.current())value={...value,clientDeviceId:devices.current()};
    if (!this.authenticated || !this.socket || this.socket.destroyed) return;
    const line=encode(type,value)+'\n';
    if ((this.socket.writableLength || 0) + Buffer.byteLength(line) > MAX_WRITE_BUFFER) {
      this.log('E_SYNC_BACKPRESSURE'); this.socket.destroy(); return;
    }
    this.socket.write(line);
  }
  sendTask(task) {
    if (this.sessionService.isHiddenTask?.(task)) return;
    // Persist a generated title before the terminal task reaches the phone.
    if(task.kind==='chat'&&task.state==='succeeded')try{this.sessionService.refreshAutoTitle?.(task.ownerId,task.deviceId,task.sessionId);}catch{this.log('E_SESSION_TITLE_WRITE');}
    const taskSnapshot=()=>{const value=snapshot(task,this.profile.token,false,this.store);
      if(task.kind==='chat'&&task.state==='succeeded')try{const session=this.sessionService.publicSession(this.sessionService.scoped(task.ownerId,task.deviceId,task.sessionId));value.sessionTitle=session.title;value.sessionTitleMode=session.titleMode;}catch{}
      return value;};
    // The task is already durable. Push failures must never block its receipt,
    // pipeline, or ACK; the independent outbox retries eligible terminal events.
    if (this.notifications && (['succeeded','failed','interrupted','cancelled','waiting_configuration'].includes(task.state) || task.stage === 'transferring')) {
      Promise.resolve().then(() => this.notifications.queueTask(taskSnapshot()))
        .catch(() => this.log('E_PUSH_QUEUE'));
    }
    const excluded=[];
    for(const ctx of this.deviceSyncs.values()) {
      excluded.push(ctx.clientDeviceId);const pending=ctx.deferred;
      if(!pending.has(task.taskId)&&pending.size>=MAX_SYNC_DEFERRED){this.abortSync('E_SYNC_BACKPRESSURE',ctx);continue;}
      const existing=pending.get(task.taskId);if(!existing||task.seq>existing.seq)pending.set(task.taskId,taskSnapshot());
    }
    if(!this.syncBlocked&&(!excluded.length||[...this.clientsSeen].some(id=>!excluded.includes(id))))this.send('TASK',{...taskSnapshot(),...(excluded.length?{excludeClientDevices:excluded}:{})});
  }

  assistantRuntime() {
    let counts={queued:0,running:0,succeeded:0,failed:0,interrupted:0,cancelled:0};
    try {
      for(const task of this.store.list(this.profile.ownerId,this.profile.deviceId))
        if(Object.hasOwn(counts,task.state))counts[task.state]++;
    } catch {counts=null;}
    let signing='not_checked';
    try {
      const value=this.workspaceApi.assistantState?.().newAppSigningConfigured;
      if(typeof value==='boolean')signing=value?'configured':'not_configured';
    } catch {}
    return {observedAt:new Date().toISOString(),timeZone:'Asia/Shanghai',executionPlatform:process.platform,
      relayAuthenticated:this.authenticated,providerMode:['cli','api'].includes(this.provider?.name)?this.provider.name:
        this.provider?.name==='echo'?'simulation':'not_checked',taskCounts:counts,
      newApplicationSigning:signing,deviceStatus:'not_checked',installationStatus:'not_checked'};
  }
  cancelSync(clientDeviceId) {
    for(const [key,current] of this.deviceSyncs)if(clientDeviceId===undefined||key===clientDeviceId){
      this.deviceSyncs.delete(key);if(this.sync===current)this.sync=null;current.cancelled=true;
      for(const cancel of [...current.cancelWaiters])cancel();current.cancelWaiters.clear();current.deferred.clear();
    }
  }
  abortSync(code,ctx) { this.cancelSync(ctx?.clientDeviceId);if(!ctx||!ctx.clientDeviceId||ctx.clientDeviceId===this.profile.deviceId)this.syncBlocked=true;this.log(code); }
  syncActive(ctx) { return this.deviceSyncs.get(ctx.clientDeviceId)===ctx&&!ctx.cancelled&&this.socket===ctx.socket&&this.authenticated&&!ctx.socket.destroyed&&!this.stopped; }
  waitSync(ctx, register) {
    return new Promise(resolve => {
      let done=false, cleanup=()=>{}, timer;
      const finish = value => {
        if (done) return; done=true;
        if (timer) this.clearTimer(timer);
        ctx.cancelWaiters.delete(cancel); cleanup(); resolve(value);
      };
      const cancel=()=>finish(false);
      ctx.cancelWaiters.add(cancel);
      timer=this.setTimer(()=>{ if (this.syncActive(ctx)) this.abortSync('E_SYNC_TIMEOUT',ctx); else finish(false); },SYNC_WAIT_MS);
      cleanup=register(()=>finish(true));
      if (!this.syncActive(ctx)) finish(false);
    });
  }
  async writeSync(ctx, type, value) {
    if (!this.syncActive(ctx)) return false;
    const socket=ctx.socket;
    let ready;
    try {
      const line=encode(type,{...value,...(ctx.explicit||this.clientsSeen.size>1?{clientDeviceId:ctx.clientDeviceId}:{})})+'\n';
      if ((socket.writableLength || 0) + Buffer.byteLength(line) > MAX_WRITE_BUFFER) { this.abortSync('E_SYNC_BACKPRESSURE',ctx); return false; }
      ready=socket.write(line);
    } catch { this.abortSync('E_SYNC_BACKPRESSURE',ctx); return false; }
    if (ready !== false) return true;
    return this.waitSync(ctx, done=>{ socket.once('drain',done); return ()=>socket.removeListener('drain',done); });
  }
  async sendSyncWindow(ctx, task) {
    if (!this.syncActive(ctx)) return false;
    if (this.sessionService.isHiddenTask?.(task)) return true;
    ctx.sentHigh=Math.max(ctx.sentHigh,task.seq);
    if (!await this.writeSync(ctx,'TASK',task)) return false;
    ctx.windowCount++;
    if (ctx.windowCount < SYNC_WINDOW) return true;
    const threshold=ctx.sentHigh;
    if (ctx.ack < threshold) {
      const ok=await this.waitSync(ctx, done=>{
        ctx.onAck=()=>{ if (ctx.ack >= threshold) done(); };
        return ()=>{ ctx.onAck=null; };
      });
      if (!ok) return false;
    }
    ctx.windowCount=0;
    return this.syncActive(ctx);
  }
  startSync(value) {
    const clientDeviceId=value.clientDeviceId||this.profile.deviceId;this.cancelSync(clientDeviceId);this.syncBlocked=false;
    this.clientsSeen.add(clientDeviceId);const ctx={clientDeviceId,explicit:!!value.clientDeviceId,socket:this.socket,cancelled:false,cancelWaiters:new Set(),deferred:new Map(),
      ack:value.afterSeq,sentHigh:value.afterSeq,windowCount:0,onAck:null};
    this.deviceSyncs.set(clientDeviceId,ctx);this.sync=ctx;
    const records=this.store.listForSync(value.ownerId,value.deviceId,value.afterSeq)
      .filter(task=>!this.sessionService.isHiddenTask?.(task))
      .map(task=>snapshot(task,this.profile.token,true,this.store)).sort((a,b)=>a.seq-b.seq);
    (async()=>{
      for (const task of records) if (!await this.sendSyncWindow(ctx,task)) return;
      while (this.syncActive(ctx) && ctx.deferred.size) {
        const pending=[...ctx.deferred.values()].sort((a,b)=>a.seq-b.seq);ctx.deferred.clear();
        for (const task of pending) if (!await this.sendSyncWindow(ctx,task)) return;
      }
      if (!this.syncActive(ctx)) return;
      // No await between checking the deferred map and releasing the generation:
      // later live updates will be written after SYNC_DONE on the same socket.
      this.send('SYNC_DONE',{cursor:ctx.sentHigh,ownerId:this.profile.ownerId,deviceId:this.profile.deviceId,...(ctx.explicit?{clientDeviceId:ctx.clientDeviceId}:{})});
      this.deviceSyncs.delete(ctx.clientDeviceId);if (this.sync===ctx) this.sync=null;
    })().catch(()=>{ if(this.syncActive(ctx)) this.abortSync('E_SYNC_FAILED',ctx); });
  }
  receive(line){let v;try{v=JSON.parse(line.slice(line.indexOf(' ')+1));}catch{}if(v?.ownerId===this.profile.ownerId&&v?.deviceId===this.profile.deviceId)this.clientsSeen.add(v.clientDeviceId||v.deviceId);return devices.run(v?.clientDeviceId,()=>this.receiveScoped(line));}
  receiveScoped(line) {
    if (line === 'PING') { if (this.authenticated && this.socket && !this.socket.destroyed) this.socket.write('PONG\n'); return; }
    if (line === 'PONG') return;
    const space = line.indexOf(' '); if (space < 1) throw Object.assign(new Error(), { code:'E_REQUEST_FORMAT' });
    const type = line.slice(0,space), body = line.slice(space+1);
    if (type === 'AUTH_ERROR') { let code = 'E_AUTH'; try { const value = parseJson(body).code; if (typeof value === 'string' && /^E_[A-Z0-9_]{1,60}$/.test(value)) code = value; } catch {} return this.fatal(code); }
    if (!this.authenticated) {
      if (type !== 'AUTH_OK') return this.fatal('E_AUTH_PROTOCOL');
      let auth; try { auth = parseJson(body); } catch { return this.fatal('E_AUTH_PROTOCOL'); } const p = this.profile;
      if (auth.version !== 2 || auth.role !== 'foreman' || auth.ownerId !== p.ownerId || auth.deviceId !== p.deviceId) return this.fatal('E_AUTH_IDENTITY');
      this.authenticated = true; this.multiDeviceAccess=auth.deviceAccess===true; this.delay = 1000; this.pump(); return;
    }
    if (type === 'CHAT') {
      let request;
      const rejectImprove = (requestId, code) => this.send('ACTION_ERROR', { version:1, action:'improve', requestId,
        ownerId:this.profile.ownerId, deviceId:this.profile.deviceId,
        error:{ code, message:code === 'E_IMPROVE_BASE' ? '未找到可核验的成功版本，请先创建应用。' :
          code === 'E_IMPROVE_BASE_STALE' ? '该应用已有更新的成功版本，请从最新版本继续修改。' : '修改请求无效，请检查后重试。' } });
      try { request = parseRequest(body); }
      catch (error) {
        let candidate; try { candidate = parseJson(body); } catch {}
        if (candidate?.version===1 && id(candidate.requestId)) return this.send('ACTION_ERROR',{
          version:1,action:'chat',requestId:candidate.requestId,ownerId:this.profile.ownerId,deviceId:this.profile.deviceId,
          error:{code:'E_CLIENT_UPDATE_REQUIRED',message:'请先升级快递员，再继续发送。'}});
        if (candidate?.kind === 'improve' && id(candidate.requestId)) return rejectImprove(candidate.requestId, error.code === 'E_IMPROVE_BASE' ? 'E_IMPROVE_BASE' : 'E_REQUEST_FORMAT');
        throw error;
      }
      if (request.ownerId !== this.profile.ownerId || request.deviceId !== this.profile.deviceId) return this.fatal('E_AUTH_IDENTITY');
      const accept = defaultSelection => {
      try {
        if (this.store.findRequest(request.ownerId, request.deviceId, request.requestId)) {
          // Compare the complete payload using TaskStore's existing idempotency rule before
          // current session/app admission can reject an already durable request.
          const { task } = this.store.create(request);
          if (this.sessionService.isHiddenTask?.(task))
            throw Object.assign(new Error('E_SESSION_NOT_FOUND'), { code: 'E_SESSION_NOT_FOUND' });
          this.sendTask(task);
          return;
        }
        const binding=this.sessionService.resolveChat(request);
        request.sessionId=binding.sessionId;
        if (binding.selection || defaultSelection) request.selection=binding.selection || defaultSelection;
        if (binding.appId) request.appId=binding.appId;
        if (request.attachments?.length) {
          const resolved=this.workspaceApi.resolveAttachments(request,request.attachments.map(item=>item.id));
          if (resolved.some((item,index)=>['id','mimeType','bytes','sha256'].some(key=>item[key]!==request.attachments[index][key])))
            throw Object.assign(new Error('图片附件不匹配。'),{code:'E_ATTACHMENT'});
          request.attachments=resolved;
        }
        this.workspaceApi.assertTaskAdmission?.(request);
        if(request.selection)this.sessionService.bindSelection?.(request.ownerId,request.deviceId,request.sessionId,request.selection);
        const { task, created } = this.store.create(request);
        if (created) { try { this.sessionService.touch(request.ownerId,request.deviceId,request.sessionId); } catch { this.log('E_SESSION_WRITE'); } }
        this.sendTask(task); if (created) this.pump();
      } catch (error) {
        if (request.kind === 'improve' && ['E_IMPROVE_BASE','E_IMPROVE_BASE_STALE'].includes(error.code)) return rejectImprove(request.requestId, error.code);
        const code=safeCode(error.code);
        return this.send('ACTION_ERROR',{version:1,action:request.kind,requestId:request.requestId,
          ownerId:request.ownerId,deviceId:request.deviceId,error:{code,
            message:code==='E_SESSION_ARCHIVED'?'会话已归档，请新建或恢复会话后再发送。':
              code==='E_SESSION_NOT_FOUND'?'会话不存在，请重新选择。':
              code==='E_DEVICE_BUSY'?'设备正用于快递员升级或核验；请等待升级结果，再提交构建安装任务。':
              code==='E_UPDATE_STATE'?'快递员升级状态无法确认；请在工作室核对回执与清单后重试。':'需求未受理，请检查会话或应用后重试。'}});
      }
      };
      // The managed helper's active profile can change while a task waits.
      // Capture its trusted revision before accepting a default conversation.
      const existing=this.store.findRequest(request.ownerId,request.deviceId,request.requestId);
      let current;
      if(!existing)try{current=this.sessionService.resolveChat(request);}catch{return accept();}
      if (!existing && !current.selection && this.provider?.managedProfiles===true && typeof this.provider.capabilities==='function') {
        const socket=this.socket;
        this.provider.capabilities().then(data=>{
          if(this.socket!==socket||!this.authenticated||this.stopped)return;
          if(!data.defaultSelection)throw Object.assign(new Error(),{code:'E_AI_NOT_CONFIGURED'});
          accept(data.defaultSelection);
        }).catch(()=>{
          if(this.socket===socket&&this.authenticated&&!this.stopped)this.send('ACTION_ERROR',{version:1,action:'chat',requestId:request.requestId,ownerId:request.ownerId,deviceId:request.deviceId,error:{code:'E_AI_NOT_CONFIGURED',message:'无法确认默认执行配置，请检查工作室后重试。'}});
        });
      } else accept();
      return;
    }
    if (type === 'WORKSPACE') {
      let request;
      try { request=parseWorkspace(body); }
      catch { return this.send('WORKSPACE_RESULT',{version:1,requestId:'invalid',op:'invalid',ownerId:this.profile.ownerId,
        deviceId:this.profile.deviceId,ok:false,error:{code:'E_REQUEST_FORMAT',message:'工作台请求格式无效。'}}); }
      if (request.ownerId!==this.profile.ownerId||request.deviceId!==this.profile.deviceId) return this.fatal('E_AUTH_IDENTITY');
      const replySocket=this.socket;
      const trace=request.args.experienceTrace===true,receivedAt=Date.now();let startedAt=receivedAt;
      Promise.resolve().then(()=>{startedAt=Date.now();return this.workspaceApi.handle(request);}).then(data=>{
        if(trace&&data&&typeof data==='object'&&!Array.isArray(data))data={...data,_experience:{queueMs:Math.max(0,startedAt-receivedAt),workMs:Math.max(0,Date.now()-startedAt)}};
        if (this.socket===replySocket && this.authenticated && !replySocket.destroyed) {
          if (['projects.install','apps.develop','repositories.installUpdate','apps.install'].includes(request.op) && id(data?.taskId)) this.sendTask(this.store.get(data.taskId,request.ownerId,request.deviceId));
          if (['tasks.cancel','tasks.resume','packages.install','apps.install'].includes(request.op) && id(data?.task?.taskId)) {
            this.sendTask(this.store.get(data.task.taskId,request.ownerId,request.deviceId));
          }
          this.send('WORKSPACE_RESULT',{version:1,requestId:request.requestId,op:request.op,ownerId:request.ownerId,
            deviceId:request.deviceId,ok:true,data});
        }
        if (['tasks.resume','projects.install','apps.develop','packages.install','repositories.installUpdate','apps.install'].includes(request.op)) this.pump();
      }).catch(error=>{
        if (this.socket!==replySocket || !this.authenticated || replySocket.destroyed) return;
        const code=safeCode(error?.code);
        this.send('WORKSPACE_RESULT',{version:1,requestId:request.requestId,op:request.op,ownerId:request.ownerId,
          deviceId:request.deviceId,ok:false,error:{code,message:code==='E_CANCEL_RUNNING'?'设备交付可能已开始或任务不在当前执行进程中，不能安全停止；请等待结果并检查安装状态。':
            code==='E_CANCEL_STATE'?'任务当前不能取消。':
            code==='E_RESUME_SUPERSEDED'?'该应用已有更新的成功版本，旧交付已停止。':
            code==='E_RESUME_UNCERTAIN'?'无法确认设备安装状态，请先检查设备。':
            code==='E_TASK_NOT_RESUMABLE'?'任务当前不能继续交付，请查看任务状态。':
             code==='E_SOURCE_INSPECT_REQUIRED'?'请先检查此固定版本，再启动隔离构建。':
             code==='E_SOURCE_INSPECT'?'源码声明或检查结果不完整，请核对仓库和固定版本。':
             code==='E_SANDBOX_UNAVAILABLE'?'隔离构建环境不可用，请在工作室配置 Docker 和固定镜像。':
             code==='E_EXTERNAL_INSTALL_UNAVAILABLE'?'外部项目的受控签名和安装尚未接通；请保留项目并等待工作室支持。':
             code==='E_EXTERNAL_INSTALL_UNCERTAIN'?'该应用的上次安装状态未确认，请先核查设备；当前不能重新安装。':
             code==='E_EXTERNAL_INSTALL_BUSY'?'该应用已有安装任务，请在任务中心查看进度。':
            code==='E_DEVICE_BUSY'?'设备正用于交付或快递员升级核验；请等待当前操作结束，再重试。':
            code==='E_UPDATE_STATE'?'快递员升级状态无法确认；请在工作室核对回执与清单后重试。':
             code==='E_APP_BUSY'?'该应用已有进行中的制作任务，请等待结果。':
             code==='E_APP_INSTALL_UNCERTAIN'?'上次安装状态尚未确认，请先核对设备上的实际版本。':
             code==='E_IMPROVE_BASE'?'应用已有版本，但未找到可验证的修改基线；请先检查已有源码。':
             code==='E_TASK_REQUEST_CONFLICT'?'此请求标识已用于其他需求，请重新提交。':
            code==='E_TASK_NOT_FOUND'||code==='E_SESSION_NOT_FOUND'?'记录不存在或无权访问。':
              '工作台操作未完成，请检查参数或工作室状态。'}});
      });
      return;
    }
    if (type === 'RESUME') {
      let value;
      try { value = parseJson(body); } catch { value = {}; }
      const taskId = id(value.taskId) ? value.taskId : '';
      const reject = code => this.send('ACTION_ERROR', { version:1, action:'resume', taskId,
        ownerId:this.profile.ownerId, deviceId:this.profile.deviceId,
        error:{ code, message:code === 'E_TASK_NOT_FOUND' ? '任务不存在或无权访问。' :
          code === 'E_RESUME_UNCERTAIN' ? '无法确认设备安装状态，请检查设备后重新发起。' :
          code === 'E_RESUME_SUPERSEDED' ? '该应用已有更新的成功版本，旧交付已停止。' :
          code === 'E_DEVICE_BUSY' ? '设备正用于快递员升级或核验；请等待完成后再继续交付。' :
          code === 'E_UPDATE_STATE' ? '快递员升级状态无法确认；请在工作室核对回执与清单后重试。' :
          code === 'E_TASK_NOT_RESUMABLE' ? '任务当前不能恢复，请检查任务状态。' : '恢复请求无效，请检查后重试。' } });
      if (value.version !== 1 || !taskId || Object.keys(value).some(k => !['version','taskId','ownerId','deviceId','clientDeviceId'].includes(k))) return reject('E_REQUEST_FORMAT');
      if (value.ownerId !== this.profile.ownerId || value.deviceId !== this.profile.deviceId) return reject('E_TASK_NOT_FOUND');
      try { this.workspaceApi.assertTaskAdmission?.({kind:'create'}); const task = this.store.requestResume(taskId,value.ownerId,value.deviceId); this.sendTask(task); this.pump(); }
      catch (error) {
        if (error.code === 'E_TASK_WRITE') return this.fatal('E_TASK_WRITE');
        return reject(['E_TASK_NOT_FOUND','E_RESUME_UNCERTAIN','E_RESUME_SUPERSEDED','E_TASK_NOT_RESUMABLE','E_DEVICE_BUSY','E_UPDATE_STATE'].includes(error.code) ? error.code : 'E_REQUEST_FORMAT');
      }
      return;
    }
    if (type === 'SYNC') {
      const v = parseJson(body);
      if (v.ownerId !== this.profile.ownerId || v.deviceId !== this.profile.deviceId || !Number.isSafeInteger(v.afterSeq) || v.afterSeq < 0) return this.fatal('E_AUTH_IDENTITY');
      this.startSync(v); return;
    }
    if (type === 'ACK') {
      const v = parseJson(body);
      if (!Number.isSafeInteger(v.cursor) || v.cursor < 0) throw Object.assign(new Error(),{code:'E_REQUEST_FORMAT'});
      const ctx=this.deviceSyncs.get(v.clientDeviceId||this.profile.deviceId);
      if (ctx && v.ownerId===this.profile.ownerId && v.deviceId===this.profile.deviceId && v.cursor<=ctx.sentHigh && v.cursor>=ctx.ack) {
        ctx.ack=v.cursor; if (ctx.onAck) ctx.onAck();
      }
      return;
    }
    throw Object.assign(new Error(), { code:'E_REQUEST_FORMAT' });
  }
  async pump() {
    if (this.active || !this.authenticated || this.stopped) return;
    const task = this.store.pending().find(t => {
      if (t.ownerId !== this.profile.ownerId || t.deviceId !== this.profile.deviceId) return false;
      try { this.workspaceApi.assertTaskAdmission?.(t); return true; }
      catch (error) { if (['E_DEVICE_BUSY','E_UPDATE_STATE'].includes(error.code)) return false; throw error; }
    });
    if (!task) return;
    return devices.run(task.originDeviceId||(this.multiDeviceAccess?task.deviceId:undefined),()=>this.executeTask(task));
  }
  async executeTask(task) {
    this.active = true;
    this.activeTaskId=task.taskId;
    this.activeAbort=new AbortController();
    this.activeCompletion=new Promise(resolve=>{this.resolveActive=resolve;});
    try {
      if(devices.current()&&task.kind!=='chat')await this.workspaceApi.prepareDevice?.(task);
      this.workspaceApi.assertTaskAdmission?.(task);
      this.store.assertRunnable(task);
      const started = this.store.transition(task.taskId,{ state:'running', stage:'preparing' }); this.sendTask(started);
      let result;
      if (task.kind === 'chat') {
        if (!this.provider || typeof this.provider.call !== 'function') throw Object.assign(new Error(), {code:'E_CONFIG_PROVIDER'});
        this.sendTask(this.store.transition(task.taskId,{state:'running',stage:'discussing'}));
        const context=task.sessionId?this.sessionService.context(task.ownerId,task.deviceId,task.sessionId,task.taskId,task.appId):'';
        let registry=task.appId && typeof this.workspaceApi.getRegistry==='function' ? this.workspaceApi.getRegistry() : null;
        const app=task.appId && registry ? registry.get(task.appId,{ownerId:task.ownerId,deviceId:task.deviceId}) : null;
        const discovery=typeof this.workspaceApi.discoverApplications==='function'?discoveryContext(this.store,task):null;
        const prompt=promptFor(task,context,app,this.assistantRuntime(),discovery);
        const response = this.provider.name==='echo' ? '当前使用模拟引擎；请配置真实 AI 引擎后继续。' :
          await new Promise((resolve,reject) => this.provider.call(prompt,(err,text) => err ? reject(err) : resolve(text),{signal:this.activeAbort.signal,selection:task.selection,images:task.attachments?.length ? this.workspaceApi.attachmentImages(task,task.attachments) : undefined}));
        if (this.activeAbort.signal.aborted) throw Object.assign(new Error(),{code:'E_TASK_CANCELLED'});
        const parsed=parseAssistant(response);
        result = { summary:safeReply(parsed.reply,this.profile.token) };
        if (parsed.action?.type.startsWith('source.')) {
          try {
            result=await runDiscoveryAction({action:parsed.action,task,store:this.store,
              workspaceApi:this.workspaceApi,signal:this.activeAbort.signal,
              onProgress:stage=>this.sendTask(this.store.transition(task.taskId,{state:'running',stage}))});
            result.summary=safeReply(result.summary,this.profile.token);
          } catch(error) {
            if(error.code==='E_TASK_CANCELLED'||error.code==='E_TASK_WRITE')throw error;
            const code=/^E_[A-Z0-9_]+$/.test(error.code||'')?error.code:'E_DISCOVERY_FAILED';
            result={summary:code+'：'+(discoveryErrors[code]||'操作尚未完成，请检查查询条件、仓库地址或工作室网络后重试。')};
          }
        } else if (parsed.action) {
          try {
            if (!registry && typeof this.workspaceApi.getRegistry==='function') registry=this.workspaceApi.getRegistry();
            const accepted=await executeAction({action:parsed.action,task,registry,store:this.store,
              admit:value=>this.workspaceApi.assertTaskAdmission?.(value),signal:this.activeAbort.signal});
            result.operations=[accepted.operation];this.sendTask(accepted.task);
            this.sendTask(this.store.get(task.taskId,task.ownerId,task.deviceId));
            const appName=safeText(accepted.appName,this.profile.token,60);
            result.summary='已受理'+(appName?'“'+appName+'”的':'应用')+(accepted.operation.kind==='create'?'制作':'修改')+
              '任务，进度和结果以任务状态为准。'+(accepted.signingPending?'新应用草稿已保留；独立签名尚未就绪，请先完成云端签名配置。':'');
          } catch (error) {
            if (error.code==='E_TASK_CANCELLED') throw error;
            const explanation=error.code==='E_APP_TARGET'?'请在这条消息中引用要修改的应用。':
              error.code==='E_IMPROVE_BASE'?'该应用目前没有可验证的成功版本，请先完成首次制作。':
              error.code==='E_APP_BUSY'?'该应用已有进行中的制作任务，请等待结果。':
              error.code==='E_APP_INSTALL_UNCERTAIN'?'上次安装状态尚未确认，请先核对设备上的实际版本。':
              error.code==='E_DEVICE_BUSY'?'设备正在执行其他交付，请稍后重试。':
              '应用任务尚未受理，请检查工作室配置和应用状态后重试。';
            result.summary = explanation;
          }
        }
      } else {
        const resuming = task.stage === 'resume_queued';
        const method = resuming ? 'resume' : 'run';
        const selectedPipeline = task.kind==='workspace_install'&&task.baseTaskId ? this.workspaceApi.getInstallPipeline() : ['external_install','workspace_install'].includes(task.kind) ? this.workspaceApi.getExternalPipeline() : this.pipeline;
        if ((!resuming && !['external_install','workspace_install'].includes(task.kind) && (!this.provider || this.provider.name === 'echo')) || !selectedPipeline || typeof selectedPipeline[method] !== 'function') throw Object.assign(new Error(), {code:'E_CONFIG_PIPELINE'});
        const baseTask = !resuming && task.kind === 'improve'
          ? this.store.get(task.baseTaskId, task.ownerId, task.deviceId) : null;
        const provider=this.provider;
        result = await selectedPipeline[method](task, { provider, baseTask, signal:this.activeAbort.signal, emit: async event => {
          if (!event || typeof event.stage !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(event.stage)) throw Object.assign(new Error(),{code:'E_TASK_STAGE'});
          const patch = { state:'running', stage:event.stage };
          if (event.evidence && typeof event.evidence.workspace === 'string') patch.workspace = event.evidence.workspace;
          if (event.evidence && typeof event.evidence.artifactPath === 'string' && /^[a-f0-9]{64}$/.test(event.evidence.sha256 || '')) {
            patch.artifact = { path: event.evidence.artifactPath, sha256: event.evidence.sha256, bytes: event.evidence.artifactBytes,
              checkpointVersion: event.evidence.checkpointVersion, appId: event.evidence.appId,
              bundleName: event.evidence.bundleName, versionCode: event.evidence.versionCode,
              versionName: event.evidence.versionName, certSha256: event.evidence.certSha256, sourceFiles: event.evidence.sourceFiles, installationPossible: event.evidence.installationPossible,deviceUdidHashes:event.evidence.deviceUdidHashes,profileSha256:event.evidence.profileSha256,
              ...(typeof event.evidence.userSummary === 'string' && event.evidence.userSummary.trim()
                ? { userSummary: safeText(event.evidence.userSummary, this.profile.token, 2000) } : {}) };
          }
          if (event.stage === 'installing' || event.stage === 'verifying') {
            const latest = this.store.get(task.taskId, task.ownerId, task.deviceId);
            if (latest.artifact) patch.artifact = { ...latest.artifact, installationPossible: true };
          }
          if (event.stage === 'failed' && ['E_RESUME_ARTIFACT','E_RESUME_IDENTITY','E_SIGNING_VERIFY'].includes(event.evidence?.errorCode)) {
            const latest = this.store.get(task.taskId, task.ownerId, task.deviceId);
            if (latest.artifact) patch.artifact = { ...latest.artifact, blockedReason: event.evidence.errorCode };
          }
          // Keep the user-facing description out of diagnostic timeline entries.
          let timelineEvidence=event.evidence;
          if (timelineEvidence && Object.hasOwn(timelineEvidence, 'userSummary')) {
            timelineEvidence = { ...timelineEvidence };
            delete timelineEvidence.userSummary;
          }
          if (event.stage==='transferring' && Array.isArray(event.evidence?.sourceFiles)) {
            const current=new Map(event.evidence.sourceFiles.filter(item=>item&&typeof item.path==='string').map(item=>[item.path,item.sha256]));
            const previous=new Map((baseTask?.artifact?.sourceFiles||[]).filter(item=>item&&typeof item.path==='string').map(item=>[item.path,item.sha256]));
            timelineEvidence={...timelineEvidence,fileChanges:{
              added:[...current.keys()].filter(file=>!previous.has(file)),
              modified:[...current.keys()].filter(file=>previous.has(file)&&previous.get(file)!==current.get(file)),
              removed:[...previous.keys()].filter(file=>!current.has(file)) }};
          }
          const updated = this.store.transition(task.taskId,patch,timelineEvidence); this.sendTask(updated);
        }});
      }
      const verifiedMessage = result?.cleanupPending === true && result?.cleanupCode === 'E_EXTERNAL_CLEANUP' ? '已安装，临时文件待清理。' : task.kind==='workspace_install' ? '应用安装与实际版本核验完成。' : '构建、签名与设备验证完成。';
      const userSummary = ['create','improve'].includes(task.kind) && typeof result?.userSummary === 'string' && result.userSummary.trim()
        ? safeText(result.userSummary, this.profile.token, 2000).trim() : '';
      const discoveryReceipt=task.kind==='chat'?Object.fromEntries(['discovery','sourceResolution','sourceAdded']
        .filter(k=>result[k]!==undefined).map(k=>[k,result[k]])):{};
      const done = this.store.transition(task.taskId,{ state:'succeeded', stage:'succeeded', result: { summary:task.kind === 'chat' ? result.summary : userSummary ? userSummary + '\n\n' + verifiedMessage : verifiedMessage, ...discoveryReceipt, ...(task.kind==='chat'&&result.operations?{operations:result.operations}:{}), bundleName:result?.bundleName, versionCode:result?.versionCode, versionName:result?.versionName, ...(['external_install','workspace_install'].includes(task.kind)&&result?.appId===task.appId?{appId:task.appId}:{}), ...(result?.cleanupPending === true && result?.cleanupCode === 'E_EXTERNAL_CLEANUP' ? {cleanupPending:true,cleanupCode:'E_EXTERNAL_CLEANUP'} : {}) } }); this.sendTask(done);
    } catch (e) {
      try { const cancelled=e.code==='E_TASK_CANCELLED'&&this.activeAbort?.signal.aborted;
        const current=this.store.get(task.taskId,task.ownerId,task.deviceId);
        const waiting=!cancelled && ['create','improve'].includes(task.kind) && e.configurationWait===true && ['E_APP_SIGNING_NOT_READY','E_DEVICE_OFFLINE','E_DEVICE_IDENTITY','E_SIGNING_MATERIAL'].includes(e.code) && !current.workspace && !current.artifact;
        const downloadWaiting=!cancelled&&['E_PACKAGE_DOWNLOAD_PENDING','E_PACKAGE_DEVICE_OFFLINE'].includes(e.code)&&this.store.isResumable({...current,state:'waiting_download'});
        const failed = downloadWaiting ? this.store.transition(task.taskId,{state:'waiting_download',stage:'waiting_download',error:{code:e.code,message:e.code==='E_PACKAGE_DEVICE_OFFLINE'?'手机暂未在线，请恢复连接后继续安装。':'请在手机完成下载校验后继续安装。'}}) : cancelled ? this.store.transition(task.taskId,{state:'cancelled',stage:'cancelled'}) : waiting ?
          this.store.transition(task.taskId,{state:'waiting_configuration',stage:'waiting_configuration',error:{code:e.code,message:'请先完成配置或恢复设备连接，再继续此任务。'}},{errorCode:e.code}) :
          this.store.transition(task.taskId,{state:'failed',stage:'failed',error:{code:safeCode(e.code),message:'任务未完成，请检查工作室配置及状态后重试。'}});
        this.sendTask(failed); }
      catch { this.fatal('E_TASK_WRITE'); }
    } finally { this.active = false; this.activeTaskId=null; this.activeAbort=null;
      this.resolveActive?.();this.resolveActive=null;this.activeCompletion=null;
      if (!this.stopped) queueMicrotask(() => this.pump()); }
  }
}
module.exports = { ForemanClient, validProfile, snapshot };




