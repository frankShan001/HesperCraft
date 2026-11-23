const tls = require('node:tls');
const net = require('node:net');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Registry, idPattern } = require('./auth');
const MAX_FRAME = 24576;
function publicTask(value,phone) {
  const {clientRequestId,clientDeviceId,excludeClientDevices,...result}=value;
  const target=phone.identity.clientDeviceId||phone.identity.deviceId;
  if(value.originDeviceId===target){if(clientRequestId)result.requestId=clientRequestId;}
  else if(value.taskId){result.requestId='shared-'+crypto.createHash('sha256').update(value.taskId).digest('hex').slice(0,40);result.deliveryResumable=false;result.artifactReady=false;}
  return result;
}
const MAX_INPUT_BUFFER = 262144;
const MAX_PENDING_PER_SESSION = 262144;
const MAX_TOTAL_PENDING_BYTES = 1024 * 1024;
const MAX_PEER_WRITE_BYTES = 512 * 1024;
const MAX_TOTAL_PEER_WRITE_BYTES = 8 * 1024 * 1024;
const MAX_CLOSED_SESSIONS_PER_PEER = 64;
const STATIC_EVENTS = new Set([
  'ENROLLMENT_ACCEPTED', 'RELAY_AUTH_COURIER', 'RELAY_AUTH_FOREMAN',
  'RELAY_DISCONNECT_COURIER', 'RELAY_DISCONNECT_FOREMAN', 'RELAY_TLS_REJECT',
  'RELAY_AUTH_TIMEOUT', 'RELAY_HEARTBEAT_TIMEOUT_COURIER', 'RELAY_HEARTBEAT_TIMEOUT_FOREMAN',
  'RELAY_SLOW_CONSUMER', 'RELAY_PROXY_READY_TIMEOUT', 'RELAY_PROXY_IDLE_TIMEOUT',
]);
const safeMessages = {
  E_AUTH_INVALID: '设备凭据无效或已撤销，请在管理端重新初始化设备。', E_AUTH_REQUIRED: '请连接管理端完成设备初始化和鉴权。',
  E_AUTH_ROLE: '当前身份无权执行此操作。', E_AUTH_REVOKED: '设备授权已撤销，请在管理端重新初始化设备。',
  E_AUTH_STATE: '连接身份不能变更，请重新连接。', E_PAIR_CODE: '自动初始化凭据已失效，请连接管理端重新初始化设备。',
  E_PAIRING_BUSY: '配对配置正在更新，请稍后重试。', E_MESSAGE_FORMAT: '消息格式异常，请更新客户端并重试。',
  E_AUTH_STORE: '工厂鉴权配置暂不可用，请检查工作室配置。',
};
const resumeErrors = Object.freeze({
  E_EXECUTOR_OFFLINE: '执行端未连接，任务暂时无法恢复。',
  E_TASK_NOT_FOUND: '未找到可恢复的任务。',
  E_TASK_NOT_RESUMABLE: '此任务当前不可恢复。',
  E_RESUME_UNCERTAIN: '安装可能已开始，请先核对手机上的实际版本，避免重复安装。',
  E_RESUME_SUPERSEDED: '该应用已有更新的成功版本，旧交付已停止。',
  E_TASK_WRITE: '任务状态写入失败，请稍后重试。',
  E_IMPROVE_BASE: '无法基于该任务继续改进；请确认任务已有成功结果。',
  E_IMPROVE_BASE_STALE: '该应用已有更新的成功版本，请从最新版本继续修改。',
  E_RESUME_FAILED: '任务恢复失败，请稍后重试。',
  E_ACTION_FAILED: '操作失败，请稍后重试。',
});
const chatErrors = Object.freeze({
  E_CLIENT_UPDATE_REQUIRED: '请升级快递员后继续发送；已有应用和任务保持不变。',
  E_SESSION_NOT_FOUND: '会话不存在或已删除，请刷新会话列表后重新选择。',
  E_SESSION_ARCHIVED: '会话已归档，请恢复该会话或新建会话后发送。',
  E_SESSION_DELETED: '会话已删除，请返回会话列表；应用任务继续执行。',
  E_SESSION_WRITE: '会话记录暂时无法保存，请检查工作室存储后重试。',
  E_APP_REFERENCE: '引用的应用不存在或无权访问，请重新选择 @ 应用。',
  E_APP_NOT_FOUND: '引用的应用不存在或无权访问，请重新选择 @ 应用。',
  E_DEVICE_BUSY: '设备正在执行其他交付，请等待结果后再发送。',
  E_UPDATE_STATE: '快递员升级状态尚未确认，请在工作室核对更新结果。',
  E_TASK_REQUEST_CONFLICT: '请求标识已用于其他内容，请保留原文后重新发送。',
  E_TASK_WRITE: '需求尚未受理，请检查工作室存储后重试。',
  E_ACTION_FAILED: '需求尚未受理，请检查会话、应用与工作室状态后重试。',
});
const key = x => x.ownerId + ':' + x.deviceId;
const phoneKey = x => key(x)+':'+(x.clientDeviceId||x.deviceId);
const route = x => x.clientDeviceId ? {clientDeviceId:x.clientDeviceId} : {};
const workspaceOperation = value => typeof value === 'string' &&
  /^(conversation|sessions|tasks|apps|source|catalog|projects|environment|courier|notifications|assistant|attachments|packages|repositories|devices)\.[A-Za-z]{1,32}$/.test(value);
function workspaceMessage(code) {
  const messages = {
    E_AUTH_REQUIRED:'请先连接工作室并完成身份初始化。',
    E_CANCEL_RUNNING:'任务已开始执行，当前阶段无法安全取消；安装开始后请等待核验。',
    E_CANCEL_STATE:'任务当前不能取消，请刷新状态。',
    E_SESSION_NOT_FOUND:'会话不存在或无权访问，请刷新会话列表。',
    E_TASK_NOT_FOUND:'任务不存在或无权访问，请刷新任务列表。',
    E_APP_NOT_FOUND:'应用不存在或无权访问，请刷新我的应用。',
    E_AUTH_REQUIRED_SIGNING:'签名账号尚未登录，请在自己的工作室完成官方工具登录。',
    E_SIGNING_UNCERTAIN:'上次签名结果尚未确认，请在工作室检查已有材料；不要重复创建身份。',
    E_SANDBOX_UNAVAILABLE:'隔离构建环境尚未配置，请在工作室配置 Docker 与构建镜像后重试。',
    E_EXTERNAL_INSTALL_UNAVAILABLE:'外部项目的签名身份绑定和安装尚未接通；请保留项目，先查看检查与构建状态。',
    E_SOURCE_INSPECT_REQUIRED:'请先检查这个固定提交的源码，再启动隔离构建。',
    E_APP_REFERENCE:'引用的应用不存在或无权访问，请重新选择。',
    E_SESSION_DELETED:'该会话已删除，请返回会话列表新建对话；应用任务继续执行。',
    E_CLIENT_UPDATE_REQUIRED:'请升级快递员后继续发送；已有应用和任务保持不变。',
    E_SESSION_ARCHIVED:'该会话已归档，请新建会话继续。',
    E_UPDATE_UNCERTAIN:'升级结果尚未确认，请恢复设备连接后检查更新状态。',
    E_UPDATE_MANIFEST:'工作室尚未提供有效更新清单，请先在工作室准备并核验更新包。',
    E_CATALOG_CONFIG:'中心地址尚未配置，请在工作室配置统一中心地址。',
    E_SOURCE_NOT_FOUND:'该版本尚无可核验源码，请先完成应用生成。',
  };
  return messages[code] || '操作未完成，请检查输入、连接和工作室状态后重试。';
}
const same = (a, b) => a.ownerId === b.ownerId && a.deviceId === b.deviceId;
function object(text) {
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('E_MESSAGE_FORMAT');
  return value;
}
function createRelay(config) {
  const registry = new Registry(config.stateFile);
  const couriers = new Map(), foremen = new Map(), peers = new Set(), sessions = new Map(), attempts = new Map();
  const onEvent = typeof config.onEvent === 'function' ? config.onEvent : () => {};
  const peerBySocket = new WeakMap();
  const tlsRejects = [];
  let sequence = 0, pendingBytesTotal = 0;
  const authTimeoutMs = config.authTimeoutMs || 15000;
  const heartbeatIntervalMs = config.heartbeatIntervalMs || 15000;
  const heartbeatTimeoutMs = config.heartbeatTimeoutMs || 90000;
  const proxyReadyTimeoutMs = config.proxyReadyTimeoutMs || 15000;
  const proxyIdleTimeoutMs = config.proxyIdleTimeoutMs || 300000;
  if (![authTimeoutMs, heartbeatIntervalMs, heartbeatTimeoutMs].every(Number.isSafeInteger) ||
      authTimeoutMs < 100 || authTimeoutMs > 300000 || heartbeatIntervalMs < 50 || heartbeatIntervalMs > 60000 ||
      heartbeatTimeoutMs < heartbeatIntervalMs * 2 || heartbeatTimeoutMs > 300000 ||
      !Number.isSafeInteger(proxyReadyTimeoutMs) || proxyReadyTimeoutMs < 100 || proxyReadyTimeoutMs > 300000 ||
      !Number.isSafeInteger(proxyIdleTimeoutMs) || proxyIdleTimeoutMs < 100 || proxyIdleTimeoutMs > 3600000) {
    throw new Error('E_CONFIG_TIMING');
  }
  function emit(code) {
    if (!STATIC_EVENTS.has(code)) return;
    try { onEvent(code); } catch { /* Logging must not affect Relay protocol handling. */ }
  }
  function totalPeerWriteBytes() {
    let total = 0;
    for (const peer of peers) total += peer.sock.writableLength || 0;
    return total;
  }
  function resumePeerInput(peer) {
    if (!peer || peer.sock.destroyed || peer.writeBlocked || peer.blockedCloudWrites.size) return;
    try { peer.consume(); }
    catch (error) { deny(peer.sock, error.code || error.message); return; }
    if (!peer.sock.destroyed && !peer.writeBlocked && !peer.blockedCloudWrites.size) peer.sock.resume();
  }
  function writePeer(peer, data, sourceSession = null) {
    const sock = peer.sock;
    if (sock.destroyed) return false;
    const nextSize = sock.writableLength + data.length;
    if (nextSize > MAX_PEER_WRITE_BYTES || totalPeerWriteBytes() + data.length > MAX_TOTAL_PEER_WRITE_BYTES) {
      emit('RELAY_SLOW_CONSUMER'); sock.destroy(); return false;
    }
    const accepted = sock.write(data);
    if (!accepted) {
      peer.writeBlocked = true;
      if (sourceSession) {
        sourceSession.blockedByPhone = true;
        sourceSession.cloud.pause();
      } else sock.pause();
    }
    return accepted;
  }
  const line = (sock, text) => {
    if (sock.destroyed) return;
    const peer = peerBySocket.get(sock);
    if (peer) writePeer(peer, Buffer.from(text + '\n'));
    else sock.write(text + '\n');
  };
  function json(sock, command, value) {
    const text = command + ' ' + JSON.stringify(value);
    if (Buffer.byteLength(text) > MAX_FRAME) throw new Error('E_MESSAGE_FORMAT');
    line(sock, text);
  }
  function deny(sock, code) {
    const known = safeMessages[code] ? code : 'E_MESSAGE_FORMAT';
    if (sock.destroyed || sock.writableEnded) return;
    sock.pause();
    sock.end('AUTH_ERROR ' + JSON.stringify({ code: known, message: safeMessages[known] }) + '\n');
  }
  function status(identity) {
    for(const phone of couriers.values())if(same(phone.identity,identity))json(phone.sock,'STATUS',{foremanReady:foremen.has(key(identity))});
  }
  function closeSession(sid) {
    const session = sessions.get(sid); if (!session) return;
    sessions.delete(sid);
    // A proxy can close while READY/CLOSE/DATA is still in flight from its
    // authenticated phone. Remember only this peer's recently closed sessions.
    session.peer.closedSessions.add(sid);
    if (session.peer.closedSessions.size > MAX_CLOSED_SESSIONS_PER_PEER) {
      session.peer.closedSessions.delete(session.peer.closedSessions.values().next().value);
    }
    clearTimeout(session.readyTimer); clearTimeout(session.idleTimer);
    pendingBytesTotal -= session.bytes; session.bytes = 0; session.pending = [];
    if (session.blockedByPhone) { session.blockedByPhone = false; session.peer.blockedCloudWrites.delete(session); }
    session.cloud.destroy();
    if (!session.phone.destroyed) line(session.phone, 'CLOSE ' + sid);
    resumePeerInput(session.peer);
  }
  function sendData(session, data) {
    const peer = session.peer, sock = peer.sock, sid = session.sid;
    if (sock.destroyed || !sessions.has(sid)) return false;
    let framedSize = data.length;
    for (let offset = 0; offset < data.length; offset += MAX_FRAME) framedSize += Buffer.byteLength(`DATA ${sid} ${Math.min(MAX_FRAME, data.length - offset)}\n`);
    if (sock.writableLength + framedSize > MAX_PEER_WRITE_BYTES ||
        totalPeerWriteBytes() + framedSize > MAX_TOTAL_PEER_WRITE_BYTES) {
      emit('RELAY_SLOW_CONSUMER'); sock.destroy(); return false;
    }
    let writable = true;
    for (let offset = 0; offset < data.length; offset += MAX_FRAME) {
      const body = data.subarray(offset, offset + MAX_FRAME);
      const frame = Buffer.concat([Buffer.from(`DATA ${sid} ${body.length}\n`), body]);
      if (!writePeer(peer, frame, session)) writable = false;
      if (sock.destroyed) return false;
    }
    return writable;
  }
  function flushPending(session) {
    while (session.ready && session.pending.length && !session.phone.destroyed) {
      const pending = session.pending.shift();
      session.bytes -= pending.length; pendingBytesTotal -= pending.length;
      if (!sendData(session, pending)) return;
    }
  }
  function touchSession(session) {
    clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      emit('RELAY_PROXY_IDLE_TIMEOUT'); closeSession(session.sid);
    }, proxyIdleTimeoutMs);
  }
  const server = tls.createServer({ cert: fs.readFileSync(config.certFile), key: fs.readFileSync(config.keyFile),
    minVersion: 'TLSv1.2', handshakeTimeout: 10000, requestCert: false }, sock => {
    if (peers.size >= 64) { sock.destroy(); return; }
    const peer = { sock, identity: null, writeBlocked: false, blockedCloudWrites: new Set(),
      closedSessions: new Set(), heartbeatPendingAt: 0 };
    peers.add(peer); peerBySocket.set(sock, peer);
    let buffer = Buffer.alloc(0), paired = false;
    const deadline = setTimeout(() => { emit('RELAY_AUTH_TIMEOUT'); deny(sock, 'E_AUTH_REQUIRED'); }, authTimeoutMs);
    sock.setKeepAlive(true, 15000);
    function authorized(role) {
      if (!peer.identity) throw new Error('E_AUTH_REQUIRED');
      if (!registry.active(peer.identity)) throw new Error('E_AUTH_REVOKED');
      if (role && peer.identity.role !== role) throw new Error('E_AUTH_ROLE');
      return peer.identity;
    }
    function dispatch(text) {
      const split = text.indexOf(' '), command = split < 0 ? text : text.slice(0, split), payload = split < 0 ? '' : text.slice(split + 1);
      if (command === 'PAIR') {
        if (peer.identity || paired) throw new Error('E_AUTH_STATE');
        const address = sock.remoteAddress || 'unknown', now = Date.now();
        const rate = attempts.get(address) || { at: now, count: 0 };
        if (now - rate.at > 60000) { rate.at = now; rate.count = 0; }
        if (++rate.count > 10) throw new Error('E_PAIR_CODE');
        attempts.set(address, rate);
        const pairedIdentity = registry.pair(object(payload));
        json(sock, 'PAIRED', pairedIdentity); paired = true; emit('ENROLLMENT_ACCEPTED'); return;
      }
      if (command === 'AUTH') {
        if (peer.identity) throw new Error('E_AUTH_STATE');
        const auth=object(payload);
        peer.identity = registry.authenticate(auth); clearTimeout(deadline);
        if(peer.identity.role==='courier'&&auth.deviceInfo!==undefined)registry.describeDevice(peer.identity,auth.deviceInfo);
        emit(peer.identity.role === 'courier' ? 'RELAY_AUTH_COURIER' : 'RELAY_AUTH_FOREMAN');
        const map = peer.identity.role === 'courier' ? couriers : foremen, peerKey=peer.identity.role==='courier'?phoneKey(peer.identity):key(peer.identity), previous = map.get(peerKey);
        map.set(peerKey, peer); if (previous && previous !== peer) previous.sock.destroy();
        json(sock, 'AUTH_OK', { version: 2, ...peer.identity, deviceAccess:true, foremanReady: foremen.has(key(peer.identity)) });
        refreshDeviceProxies();
        if(peer.identity.role==='courier')try{registry.observeDevice(peer.identity);}catch{}
        status(peer.identity); return;
      }
      const identity = authorized();
      if (command === 'PING') { line(sock, 'PONG'); return; }
      if (command === 'PONG') { if (peer.heartbeatPendingAt) peer.heartbeatPendingAt = 0;
        if(identity.role==='courier'&&Date.now()-(peer.lastSeenSaved||0)>60000)try{registry.observeDevice(identity);peer.lastSeenSaved=Date.now();}catch{}
        return; }
      if (command === 'WORKSPACE') {
        authorized('courier'); const value = object(payload);
        if (value.version !== 1 || typeof value.requestId !== 'string' || !idPattern.test(value.requestId) ||
            !workspaceOperation(value.op) ||
            !value.args || typeof value.args !== 'object' || Array.isArray(value.args) ||
            Object.keys(value).sort().join(',') !== 'args,op,requestId,version') throw new Error('E_MESSAGE_FORMAT');
        if(value.op==='devices.list'||value.op==='devices.remove'){
          let data,error;try{
            if(value.op==='devices.list'){if(Object.keys(value.args).length)throw Error('E_DEVICE_INPUT');data={devices:registry.devices(identity).map(d=>({...d,connection:couriers.has(phoneKey({...identity,clientDeviceId:d.deviceId}))?'connected':'offline'}))};}
            else {if(Object.keys(value.args).join(',')!=='deviceId')throw Error('E_DEVICE_INPUT');data=registry.removeDevice(identity,value.args.deviceId);for(const p of couriers.values())if(!registry.active(p.identity))deny(p.sock,'E_AUTH_REVOKED');}
          }catch(e){error={code:/^E_[A-Z_]+$/.test(e.code||e.message)?e.code||e.message:'E_DEVICE_OPERATION',message:'设备操作未完成，请刷新后重试。'};}
          json(sock,'WORKSPACE_RESULT',{version:1,requestId:value.requestId,op:value.op,ownerId:identity.ownerId,deviceId:identity.deviceId,ok:!error,...(error?{error}:{data})});return;
        }
        const executor = foremen.get(key(identity));
        if (!executor) {
          json(sock,'WORKSPACE_RESULT',{version:1,requestId:value.requestId,op:value.op,
            ownerId:identity.ownerId,deviceId:identity.deviceId,ok:false,
            error:{code:'E_EXECUTOR_OFFLINE',message:'执行端未连接，请在自己的工作室启动工厂后重试。'}});
          return;
        }
        json(executor.sock,'WORKSPACE',{...value,ownerId:identity.ownerId,deviceId:identity.deviceId,...route(identity)}); return;
      }
      if (command === 'WORKSPACE_RESULT') {
        authorized('foreman'); const value = object(payload);
        if (value.version !== 1 || !same(value,identity) || typeof value.requestId !== 'string' ||
            !idPattern.test(value.requestId) || typeof value.ok !== 'boolean' ||
            !workspaceOperation(value.op) ||
            Object.keys(value).some(k=>!['version','requestId','op','ownerId','deviceId','clientDeviceId','ok','data','error'].includes(k)))
          throw new Error('E_MESSAGE_FORMAT');
        if (!value.ok && (!value.error || !/^E_[A-Z0-9_]{1,60}$/.test(value.error.code || ''))) throw new Error('E_MESSAGE_FORMAT');
        const phone = couriers.get(phoneKey({...identity,...route(value)}));
        if (phone && registry.active(phone.identity)) {
          if (!value.ok) value.error={code:value.error.code,message:workspaceMessage(value.error.code)};
          json(phone.sock,'WORKSPACE_RESULT',value);
          if(value.ok&&!/\.(list|get|status|history|events|capabilities|read|diff|versions|timeline|pending)$/.test(value.op))for(const other of couriers.values())if(other!==phone&&same(other.identity,identity)&&registry.active(other.identity))json(other.sock,'WORKSPACE_CHANGED',{at:Date.now()});
        }
        return;
      }
      if (command === 'RESUME') {
        authorized('courier'); const value = object(payload);
        if (value.version !== 1 || typeof value.taskId !== 'string' || !idPattern.test(value.taskId) ||
            Object.keys(value).some(k => !['version', 'taskId'].includes(k))) {
          throw new Error('E_MESSAGE_FORMAT');
        }
        const executor = foremen.get(key(identity));
        if (!executor) {
          json(sock, 'ACTION_ERROR', { version: 1, action: 'resume', taskId: value.taskId,
            ownerId: identity.ownerId, deviceId: identity.deviceId,
            error: { code: 'E_EXECUTOR_OFFLINE', message: resumeErrors.E_EXECUTOR_OFFLINE } });
          return;
        }
        json(executor.sock, 'RESUME', { version: 1, taskId: value.taskId,
          ownerId: identity.ownerId, deviceId: identity.deviceId, ...route(identity) });
        return;
      }
      if (command === 'ACTION_ERROR') {
        authorized('foreman'); const value = object(payload), error = value.error;
        const expected = value.action === 'resume' ?
          ['action', 'deviceId', 'error', 'ownerId', 'taskId', 'version'] :
          ['improve','chat'].includes(value.action) ? ['action', 'deviceId', 'error', 'ownerId', 'requestId', 'version'] : [];
        if (!expected.length || Object.keys(value).filter(k=>k!=='clientDeviceId').sort().join(',') !== expected.join(',') || value.version !== 1 ||
            (value.action === 'resume' && (typeof value.taskId !== 'string' || !idPattern.test(value.taskId))) ||
            (['improve','chat'].includes(value.action) && (typeof value.requestId !== 'string' || !idPattern.test(value.requestId))) ||
            !same(value, identity) ||
            !error || typeof error !== 'object' || Array.isArray(error) ||
            Object.keys(error).sort().join(',') !== 'code,message' ||
            typeof error.code !== 'string' || !/^E_[A-Z0-9_]{1,60}$/.test(error.code) ||
            typeof error.message !== 'string' || error.message.length > 256) throw new Error('E_MESSAGE_FORMAT');
        const phone = couriers.get(phoneKey({...identity,...route(value)}));
        if (phone && registry.active(phone.identity)) {
          const response = value.action === 'resume' ?
            { version: 1, action: 'resume', taskId: value.taskId, ownerId: identity.ownerId, deviceId: identity.deviceId } :
            { version: 1, action: value.action, requestId: value.requestId, ownerId: identity.ownerId, deviceId: identity.deviceId };
          const resumeOnlyCodes = new Set(['E_TASK_NOT_FOUND', 'E_TASK_NOT_RESUMABLE', 'E_RESUME_UNCERTAIN', 'E_RESUME_SUPERSEDED', 'E_RESUME_FAILED']);
          const improveOnlyCodes = new Set(['E_IMPROVE_BASE', 'E_IMPROVE_BASE_STALE']);
          const messages = value.action === 'chat' ? chatErrors : resumeErrors;
          const knownCode = Object.hasOwn(messages, error.code) &&
            (!improveOnlyCodes.has(error.code) || value.action === 'improve') &&
            (!resumeOnlyCodes.has(error.code) || value.action === 'resume');
          const code = knownCode ? error.code : value.action === 'resume' ? 'E_RESUME_FAILED' : 'E_ACTION_FAILED';
          response.error = { code, message: messages[code] };
          json(phone.sock, 'ACTION_ERROR', response);
        }
        return;
      }
      if (command === 'READY' || command === 'CLOSE') {
        authorized('courier'); const session = sessions.get(payload);
        if (!session && peer.closedSessions.has(payload)) return;
        if (!session || session.phone !== sock) throw new Error('E_AUTH_ROLE');
        if (command === 'CLOSE') { closeSession(payload); return; }
        clearTimeout(session.readyTimer);
        session.ready = true; touchSession(session); flushPending(session); return;
      }
      if (command === 'CHAT' || command === 'SYNC' || command === 'ACK') {
        authorized('courier'); const value = object(payload), executor = foremen.get(key(identity));
        if (command === 'CHAT' && value.version === 1 && typeof value.requestId === 'string' && idPattern.test(value.requestId)) {
          // Decline obsolete commands using the error reply understood by that
          // client, keeping its authenticated device transport available for upgrade.
          json(sock,'CHAT-REPLY',{version:1,requestId:value.requestId,part:0,parts:1,
            errorCode:'E_CLIENT_UPDATE_REQUIRED',text:chatErrors.E_CLIENT_UPDATE_REQUIRED});
          return;
        }
        if (command === 'CHAT' && (typeof value.requestId !== 'string' || !idPattern.test(value.requestId) || value.version !== 2 ||
            typeof value.text !== 'string' || !value.text.trim() || value.text.length > 4000 ||
            typeof value.sessionId !== 'string' || !idPattern.test(value.sessionId))) throw new Error('E_MESSAGE_FORMAT');
        if (command === 'CHAT') {
          if (value.kind !== 'chat') throw new Error('E_MESSAGE_FORMAT');
          const allowedKeys = ['kind', 'requestId', 'sessionId', 'text', 'version'];
          if (value.attachments !== undefined) {
            if (!Array.isArray(value.attachments) || value.attachments.length > 3 || value.attachments.some(item =>
              !item || Object.keys(item).sort().join(',') !== 'bytes,id,mimeType,sha256' ||
              !/^[a-f0-9]{32}$/.test(item.id || '') || !['image/png','image/jpeg','image/webp'].includes(item.mimeType) ||
              !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > 2*1024*1024 || !/^[a-f0-9]{64}$/.test(item.sha256 || '')))
              throw new Error('E_MESSAGE_FORMAT');
            allowedKeys.push('attachments');
          }
          if (value.appId !== undefined) { if (typeof value.appId !== 'string' || !idPattern.test(value.appId)) throw new Error('E_MESSAGE_FORMAT'); allowedKeys.push('appId'); }
          if (Object.keys(value).sort().join(',') !== allowedKeys.sort().join(',')) throw new Error('E_MESSAGE_FORMAT');
        }
        const cursor = value.afterSeq === undefined ? value.cursor : value.afterSeq;
        if (command !== 'CHAT' && (!Number.isSafeInteger(cursor) || cursor < 0)) throw new Error('E_MESSAGE_FORMAT');
        if (!executor) {
          if (command === 'CHAT') json(sock, 'CHAT-REPLY', { version: 1, requestId: value.requestId,
            text: 'E_EXECUTOR_OFFLINE：执行端未连接，需求尚未受理。请恢复执行端后填回并发送。', part: 0, parts: 1, errorCode: 'E_EXECUTOR_OFFLINE' });
          else if (command === 'SYNC') json(sock, 'SYNC_DONE', { cursor: value.afterSeq, offline: true });
          return;
        }
        json(executor.sock, command, { ...value, ownerId: identity.ownerId, deviceId: identity.deviceId, ...route(identity) }); return;
      }
      if (command === 'TASK' || command === 'SYNC_DONE') {
        authorized('foreman'); const value = object(payload);
        if (!same(value, identity)) throw new Error('E_AUTH_ROLE');
        if(command==='SYNC_DONE'||value.clientDeviceId){const phone=couriers.get(phoneKey({...identity,...route(value)}));if(phone&&registry.active(phone.identity))json(phone.sock,command,command==='TASK'?publicTask(value,phone):value);}
        else for(const phone of couriers.values())if(same(phone.identity,identity)&&registry.active(phone.identity)&&!value.excludeClientDevices?.includes(phone.identity.clientDeviceId||phone.identity.deviceId))json(phone.sock,command,publicTask(value,phone));return;
      }
      throw new Error('E_AUTH_ROLE');
    }
    function consume() {
      while (!sock.destroyed && buffer.length) {
        const newline = buffer.indexOf(10);
        if (newline < 0) { if (buffer.length > MAX_FRAME) throw new Error('E_MESSAGE_FORMAT'); return; }
        if (newline > MAX_FRAME) throw new Error('E_MESSAGE_FORMAT');
        const text = buffer.subarray(0, newline).toString('utf8');
        if (text.startsWith('DATA ')) {
          authorized('courier'); const match = /^DATA (s\d+) (\d+)$/.exec(text);
          if (!match || +match[2] > MAX_FRAME || +match[2] < 1) throw new Error('E_MESSAGE_FORMAT');
          const session = sessions.get(match[1]);
          const closed = !session && peer.closedSessions.has(match[1]);
          if (!closed && (!session || session.phone !== sock)) throw new Error('E_AUTH_ROLE');
          const size = +match[2]; if (buffer.length < newline + 1 + size) return;
          if (closed) { buffer = buffer.subarray(newline + 1 + size); continue; }
          const accepted = session.cloud.write(buffer.subarray(newline + 1, newline + 1 + size));
          buffer = buffer.subarray(newline + 1 + size);
          if (session.ready) touchSession(session);
          if (!accepted) { peer.blockedCloudWrites.add(session); sock.pause(); return; }
        } else { buffer = buffer.subarray(newline + 1); dispatch(text); }
      }
    }
    peer.consume = consume;
    sock.on('drain', () => {
      peer.writeBlocked = false;
      for (const session of sessions.values()) if (session.peer === peer && session.blockedByPhone) {
        session.blockedByPhone = false; session.cloud.resume();
      }
      for (const session of sessions.values()) if (session.peer === peer) {
        if (peer.writeBlocked) break;
        flushPending(session);
      }
      resumePeerInput(peer);
    });
    sock.on('data', data => {
      try { if (buffer.length + data.length > MAX_INPUT_BUFFER) throw new Error('E_MESSAGE_FORMAT'); buffer = Buffer.concat([buffer, data]); consume(); }
      catch (error) { deny(sock, error.code || error.message); }
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      clearTimeout(deadline); peers.delete(peer);
      peer.heartbeatPendingAt = 0;
      if (peer.identity) {
        emit(peer.identity.role === 'courier' ? 'RELAY_DISCONNECT_COURIER' : 'RELAY_DISCONNECT_FOREMAN');
        const map = peer.identity.role === 'courier' ? couriers : foremen;
        const peerKey=peer.identity.role==='courier'?phoneKey(peer.identity):key(peer.identity);if(map.get(peerKey)===peer)map.delete(peerKey);
        if (peer.identity.role === 'courier') for (const [sid, s] of sessions) if (s.phone === sock) closeSession(sid);
        status(peer.identity);
      }
    });
  });
  server.on('tlsClientError', () => {
    const now = Date.now();
    while (tlsRejects.length && now - tlsRejects[0] >= 60000) tlsRejects.shift();
    if (tlsRejects.length >= 5) return;
    tlsRejects.push(now);
    emit('RELAY_TLS_REJECT');
  });
  server.maxConnections = 64;
  function createProxy(target) {return net.createServer(cloud => {
    let peer;
    try { peer = couriers.get(phoneKey({...registry.read().proxy,...(target?{clientDeviceId:target}:{})})); if (!peer || peer.sock.destroyed || !registry.active(peer.identity)) throw new Error(); }
    catch { cloud.destroy(); return; }
    if (sessions.size >= 8) { cloud.destroy(); return; }
    const sid = 's' + (++sequence), session = { sid, cloud, phone: peer.sock, peer, ready: false,
      pending: [], bytes: 0, blockedByPhone: false, readyTimer: null, idleTimer: null };
    session.readyTimer = setTimeout(() => {
      emit('RELAY_PROXY_READY_TIMEOUT'); closeSession(sid);
    }, proxyReadyTimeoutMs);
    sessions.set(sid, session); line(peer.sock, `OPEN ${sid} 127.0.0.1:50001`); cloud.setKeepAlive(true, 15000);
    cloud.on('drain', () => {
      peer.blockedCloudWrites.delete(session);
      resumePeerInput(peer);
    });
    cloud.on('data', data => {
      if (session.ready) { touchSession(session); sendData(session, data); }
      else if (session.bytes + data.length <= MAX_PENDING_PER_SESSION &&
               pendingBytesTotal + data.length <= MAX_TOTAL_PENDING_BYTES) {
        session.bytes += data.length; pendingBytesTotal += data.length; session.pending.push(data);
      } else { emit('RELAY_SLOW_CONSUMER'); closeSession(sid); }
    });
    cloud.on('close', () => closeSession(sid)); cloud.on('error', () => closeSession(sid));
  });}
  const proxy=createProxy();
  const deviceProxies=new Map();
  function refreshDeviceProxies(){for(const d of registry.deviceRows(registry.read())){if(d.status==='active'&&d.proxyPort&&!deviceProxies.has(d.id)){const listener=createProxy(d.id);deviceProxies.set(d.id,listener);listener.on('error',()=>{deviceProxies.delete(d.id);listener.close();});listener.listen(d.proxyPort,'127.0.0.1');}}}
  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const peer of peers) if (peer.identity) {
      try {
        if (!registry.active(peer.identity)) { deny(peer.sock, 'E_AUTH_REVOKED'); continue; }
        if (peer.heartbeatPendingAt) {
          if (now - peer.heartbeatPendingAt >= heartbeatTimeoutMs) {
            emit(peer.identity.role === 'courier' ? 'RELAY_HEARTBEAT_TIMEOUT_COURIER' : 'RELAY_HEARTBEAT_TIMEOUT_FOREMAN');
            peer.sock.destroy();
          }
          continue;
        }
        peer.heartbeatPendingAt = now;
        line(peer.sock, 'PING');
      }
      catch { deny(peer.sock, 'E_AUTH_STORE'); }
    }
    for (const [address, rate] of attempts) if (now - rate.at > 60000) attempts.delete(address);
  }, heartbeatIntervalMs);
  return { server, proxy,
    listen(regPort, proxyPort, host = '0.0.0.0') { server.listen(regPort, host); proxy.listen(proxyPort, '127.0.0.1'); },
    close() { clearInterval(heartbeat); for (const p of peers) p.sock.destroy(); for (const sid of [...sessions.keys()]) closeSession(sid); server.close(); proxy.close();for(const p of deviceProxies.values())p.close(); }
  };
}
if (require.main === module) {
  try {
    const duration = (name, fallback) => {
      const raw = process.env[name]; if (!raw) return fallback;
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) throw new Error('E_CONFIG_TIMING');
      return value;
    };
    const relay = createRelay({ stateFile: process.env.RELAY_STATE_FILE, certFile: process.env.TLS_CERT_FILE,
      keyFile: process.env.TLS_KEY_FILE, onEvent: code => console.log(code),
      authTimeoutMs: duration('RELAY_AUTH_TIMEOUT_MS', 15000),
      heartbeatIntervalMs: duration('RELAY_HEARTBEAT_INTERVAL_MS', 15000),
      heartbeatTimeoutMs: duration('RELAY_HEARTBEAT_TIMEOUT_MS', 90000),
      proxyReadyTimeoutMs: duration('RELAY_PROXY_READY_TIMEOUT_MS', 15000),
      proxyIdleTimeoutMs: duration('RELAY_PROXY_IDLE_TIMEOUT_MS', 300000) });
    relay.listen(Number(process.env.REG_PORT || 9100), Number(process.env.PROXY_PORT || 7101), process.env.REG_HOST || '0.0.0.0');
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { relay.close(); setTimeout(() => process.exit(0), 100).unref(); });
    console.log('RELAY_READY: TLS and paired device routing enabled');
  } catch { console.error('E_CONFIG_AUTH: 请配置 TLS_CERT_FILE / TLS_KEY_FILE / RELAY_STATE_FILE 后重试'); process.exitCode = 1; }
}
module.exports = { createRelay };
