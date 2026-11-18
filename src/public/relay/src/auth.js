const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
function digest(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function equalHash(a, b) {
  return typeof a === 'string' && typeof b === 'string' && /^[a-f0-9]{64}$/.test(a) &&
    /^[a-f0-9]{64}$/.test(b) && crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
function fault(code) { return Object.assign(new Error(code), { code }); }
class Registry {
  constructor(file) { if (!file) throw fault('E_CONFIG_AUTH'); this.file = path.resolve(file); this.read(); }
  read() {
    let value;
    try { value = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { throw fault('E_AUTH_STORE'); }
    if (![2,3].includes(value.version) || !Array.isArray(value.credentials) || !Array.isArray(value.invitations) ||
        !value.proxy || !idPattern.test(value.proxy.ownerId || '') || !idPattern.test(value.proxy.deviceId || '')) throw fault('E_AUTH_STORE');
    this.deviceRows(value);return value;
  }
  authenticate(value) {
    if (value.version !== 2 || !idPattern.test(value.credentialId || '') ||
        typeof value.token !== 'string' || value.token.length < 32 || value.token.length > 128) throw fault('E_AUTH_INVALID');
    const item = this.read().credentials.find(x => x.credentialId === value.credentialId);
    if (!item || item.revoked || !['courier', 'foreman'].includes(item.role) ||
        !idPattern.test(item.ownerId || '') || !idPattern.test(item.deviceId || '') ||
        !equalHash(item.tokenHash, digest(value.token))) throw fault('E_AUTH_INVALID');
    const identity = { credentialId: item.credentialId, ownerId: item.ownerId, deviceId: item.deviceId, role: item.role,
      ...(item.clientDeviceId||item.role==='courier'&&this.read().devices ? {clientDeviceId:item.clientDeviceId||item.deviceId} : {}) };
    if (!this.active(identity)) throw fault('E_AUTH_INVALID');
    return identity;
  }
  active(identity) {
    const item = this.read().credentials.find(x => x.credentialId === identity.credentialId);
    const state=this.read(), device=state.devices?.find(d=>d.id===(identity.clientDeviceId||identity.deviceId));
    return !!item && !item.revoked && item.ownerId === identity.ownerId && item.deviceId === identity.deviceId && item.role === identity.role &&
      (item.clientDeviceId||item.deviceId)===(identity.clientDeviceId||identity.deviceId) &&
      (identity.role==='foreman'||!state.devices&&!item.clientDeviceId||
       !item.clientDeviceId&&(item.ownerId!==state.proxy.ownerId||item.deviceId!==state.proxy.deviceId)||device?.status==='active');
  }
  deviceRows(state) {
    if(state.devices!==undefined && (!Array.isArray(state.devices)||state.devices.length>128||state.devices.some(d=>
      !d||!idPattern.test(d.id||'')||!['active','revoked'].includes(d.status)||!Number.isSafeInteger(d.revision)||d.revision<1||
      (d.id!==state.proxy.deviceId&&(!Number.isInteger(d.proxyPort)||d.proxyPort<12000||d.proxyPort>12127)))||
      new Set(state.devices.map(d=>d.id)).size!==state.devices.length))throw fault('E_AUTH_STORE');
    return state.devices || (state.credentials.some(c=>c.role==='courier'&&!c.clientDeviceId&&!c.revoked)?[{id:state.proxy.deviceId,label:'原有设备',type:'phone',status:'active',revision:1,createdAt:null,lastSeenAt:null}]:[]);
  }
  scopedDevice(state,actor,target=actor.clientDeviceId||actor.deviceId) {
    if(!actor||actor.ownerId!==state.proxy.ownerId||actor.deviceId!==state.proxy.deviceId||!idPattern.test(target||''))throw fault('E_AUTH_ROLE');
    const rows=this.deviceRows(state), self=rows.find(d=>d.id===(actor.clientDeviceId||actor.deviceId));
    if(!self||self.status!=='active')throw fault('E_AUTH_REVOKED');
    const device=rows.find(d=>d.id===target);if(!device)throw fault('E_DEVICE_NOT_FOUND');
    return device;
  }
  devices(actor) {
    const state=this.read();this.scopedDevice(state,actor);
    return this.deviceRows(state).filter(d=>d.status==='active').map(d=>({deviceId:d.id,
      name:['原有设备','长庚开物 手机','未命名设备'].includes(d.label)?d.reportedName||d.label:d.label,model:d.model||'',type:d.type,
      current:d.id===(actor.clientDeviceId||actor.deviceId),createdAt:d.createdAt,lastSeenAt:d.lastSeenAt}));
  }
  describeDevice(actor,info) {
    if(actor?.role!=='courier')throw fault('E_AUTH_ROLE');
    if(!info||typeof info!=='object'||Array.isArray(info)||Object.keys(info).sort().join(',')!=='model,name'||
      [info.name,info.model].some(v=>typeof v!=='string'||v.length>80||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v))||
      !info.name.trim()&&!info.model.trim())throw fault('E_DEVICE_INPUT');
    return this.transaction(state=>{
      this.scopedDevice(state,actor);state.devices=structuredClone(this.deviceRows(state));
      const device=state.devices.find(d=>d.id===(actor.clientDeviceId||actor.deviceId));
      device.reportedName=info.name.trim()||info.model.trim();device.model=info.model.trim();
      return {described:true};
    });
  }
  resolveDevice(actor) {
    const state=this.read(),d=this.scopedDevice(state,actor);
    return {deviceId:d.id,legacy:d.id===state.proxy.deviceId,revision:d.revision,
      ...(d.proxyPort?{target:'127.0.0.1:'+d.proxyPort}:{}),...(d.udid?{udid:d.udid}:{}),type:d.type};
  }
  transaction(work) {
    const lock=fs.openSync(this.file+'.lock','wx',0o600),temporary=this.file+'.'+crypto.randomBytes(12).toString('hex')+'.tmp';
    try {const state=this.read(),result=work(state);const raw=JSON.stringify(state);if(Buffer.byteLength(raw)>1024*1024)throw fault('E_AUTH_STORE');
      const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      fs.renameSync(temporary,this.file);if(process.platform!=='win32'){const dir=fs.openSync(path.dirname(this.file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}
      return result;
    }finally{fs.closeSync(lock);fs.unlinkSync(this.file+'.lock');try{fs.unlinkSync(temporary);}catch{}}
  }
  enrollDevice(input) {
    if(!input||!idPattern.test(input.clientDeviceId||'')||!idPattern.test(input.credentialId||'')||!/^[a-f0-9]{64}$/.test(input.hash||'')||
      typeof input.label!=='string'||!input.label.trim()||input.label.length>80||/[\x00-\x1f]/.test(input.label))throw fault('E_DEVICE_INPUT');
    return this.transaction(state=>{
      if(input.ownerId!==state.proxy.ownerId||input.deviceId!==state.proxy.deviceId||input.clientDeviceId===state.proxy.deviceId)throw fault('E_AUTH_ROLE');
      state.devices=structuredClone(this.deviceRows(state));let d=state.devices.find(x=>x.id===input.clientDeviceId);
      const existing=state.credentials.find(x=>x.credentialId===input.credentialId);
      if(existing){if(existing.revoked||existing.tokenHash!==input.hash||existing.clientDeviceId!==input.clientDeviceId||d?.status!=='active')throw fault('E_AUTH_REVOKED');return {status:'enrolled'};}
      if(d?.status==='revoked')throw fault('E_AUTH_REVOKED');
      if(!d){if(state.devices.length>=128)throw fault('E_DEVICE_LIMIT');const used=new Set(state.devices.map(x=>x.proxyPort));let port=12000;while(used.has(port))port++;
        d={id:input.clientDeviceId,label:input.label,type:'unknown',proxyPort:port,status:'active',revision:1,createdAt:new Date().toISOString(),lastSeenAt:null};state.devices.push(d);}
      state.version=3;
      state.credentials.push({credentialId:input.credentialId,tokenHash:input.hash,role:'courier',ownerId:input.ownerId,deviceId:input.deviceId,clientDeviceId:input.clientDeviceId,revoked:false});
      return {status:'enrolled'};
    });
  }
  removeDevice(actor,target) {
    return this.transaction(state=>{
      this.scopedDevice(state,actor,target);const self=actor.clientDeviceId||actor.deviceId;if(target===self)throw fault('E_DEVICE_SELF');
      state.devices=structuredClone(this.deviceRows(state));const device=state.devices.find(d=>d.id===target);
      if(device.status==='revoked')return {deviceId:target,removed:true};
      if(state.devices.filter(d=>d.status==='active').length<2)throw fault('E_DEVICE_LAST');
      device.status='revoked';device.revision++;device.revokedAt=new Date().toISOString();
      for(const c of state.credentials)if(c.role==='courier'&&(c.clientDeviceId||c.deviceId)===target)c.revoked=true;
      return {deviceId:target,removed:true};
    });
  }
  observeDevice(actor,{udid,type}={}) {
    return this.transaction(state=>{
      this.scopedDevice(state,actor);state.devices=structuredClone(this.deviceRows(state));const d=state.devices.find(x=>x.id===(actor.clientDeviceId||actor.deviceId));
      if(udid!==undefined){if(typeof udid!=='string'||!/^[A-Fa-f0-9]{8,128}$/.test(udid)||d.udid&&d.udid.toLowerCase()!==udid.toLowerCase())throw fault('E_DEVICE_IDENTITY');d.udid=udid;}
      if(['phone','emulator','tablet'].includes(type))d.type=type;d.lastSeenAt=new Date().toISOString();return {observed:true};
    });
  }
  pair(value) {
    if (value.version !== 2 || typeof value.code !== 'string' || !/^[A-Za-z0-9_-]{20,128}$/.test(value.code)) throw fault('E_PAIR_CODE');
    let lock;
    try { lock = fs.openSync(this.file + '.lock', 'wx', 0o600); } catch { throw fault('E_PAIRING_BUSY'); }
    try {
      const state = this.read();
      const invitation = state.invitations.find(x => equalHash(x.codeHash, digest(value.code)));
      if (!invitation || invitation.used || !Number.isFinite(invitation.expiresAt) || invitation.expiresAt <= Date.now() ||
          invitation.role !== 'courier' || invitation.ownerId !== state.proxy.ownerId || invitation.deviceId !== state.proxy.deviceId ||
          !idPattern.test(invitation.ownerId || '') || !idPattern.test(invitation.deviceId || '')) throw fault('E_PAIR_CODE');
      const token = crypto.randomBytes(32).toString('base64url');
      const credentialId = crypto.randomBytes(16).toString('hex');
      for (const item of state.credentials) if (item.role === 'courier' && item.ownerId === invitation.ownerId && item.deviceId === invitation.deviceId) item.revoked = true;
      invitation.used = true;
      state.credentials.push({ credentialId, tokenHash: digest(token), role: 'courier', ownerId: invitation.ownerId, deviceId: invitation.deviceId, revoked: false });
      const temporary = this.file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp'; let fd;
      try {
        fd = fs.openSync(temporary, 'wx', 0o600); fs.writeFileSync(fd, JSON.stringify(state)); fs.fsyncSync(fd);
        fs.closeSync(fd); fd = undefined; fs.renameSync(temporary, this.file);
      } finally { if (fd !== undefined) fs.closeSync(fd); if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
      return { version: 2, credentialId, token, role: 'courier', ownerId: invitation.ownerId, deviceId: invitation.deviceId };
    } finally { fs.closeSync(lock); fs.unlinkSync(this.file + '.lock'); }
  }
}
module.exports = { Registry, idPattern };
