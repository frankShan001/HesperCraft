const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {readJson,writePrivate}=require('./store.cjs');
const {grantedScopes,initialReport,inspectPermissions}=require('./git-permissions.cjs');
const providers={gitee:{user:'https://gitee.com/api/v5/user'},github:{authorize:'https://github.com/login/oauth/authorize',token:'https://github.com/login/oauth/access_token',user:'https://api.github.com/user'},gitcode:{authorize:'https://gitcode.com/oauth/authorize',token:'https://gitcode.com/oauth/token',user:'https://api.gitcode.com/api/v5/user'}};
const err=(code,status=400)=>Object.assign(Error(code),{code,status});
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(x);
const appRevision=c=>crypto.createHash('sha256').update(JSON.stringify({clientId:c.clientId,kind:c.kind||'github-app',redirectUri:c.redirectUri,scope:c.scope})).digest('hex');
class GitAccounts {
 constructor(dir,{fetchImpl=fetch,now=()=>Date.now()}={}){this.file=path.join(dir,'git-accounts.json');this.fetch=fetchImpl;this.now=now;this.permissionFlights=new Map();this.reload();if(this.data.version!==1)throw Error('Invalid Git account store');}
 reload(){this.data=readJson(this.file,{version:1,configs:{},requests:[],accounts:[]});this.revision=this.digest();}
 digest(){try{return crypto.createHash('sha256').update(fs.readFileSync(this.file)).digest('hex');}catch(e){if(e.code==='ENOENT')return null;throw e;}}
 save(){const lock=this.file+'.lock',gate=lock+'.reclaim',nonce=crypto.randomBytes(16).toString('hex'),candidate=lock+'.'+nonce;let fd,owned=false;
  try{fd=fs.openSync(candidate,'wx',0o600);fs.writeFileSync(fd,JSON.stringify({pid:process.pid,nonce}));fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
   if(fs.existsSync(gate))throw err('E_GIT_BUSY',409);
   try{fs.linkSync(candidate,lock);owned=true;}catch(e){if(e.code!=='EEXIST')throw e;owned=this.reclaimLock(lock,gate,candidate);if(!owned)throw err('E_GIT_BUSY',409);}
   // A normal acquirer that raced with the arbiter backs out before writing.
   if(fs.existsSync(gate))throw err('E_GIT_BUSY',409);
   if(this.digest()!==this.revision)throw err('E_GIT_CONFLICT',409);writePrivate(this.file,JSON.stringify(this.data));this.revision=this.digest();
  }finally{if(fd!==undefined)fs.closeSync(fd);if(owned){try{const current=fs.lstatSync(lock),candidateStat=fs.lstatSync(candidate);if(current.dev===candidateStat.dev&&current.ino===candidateStat.ino)fs.unlinkSync(lock);}catch(e){if(e.code!=='ENOENT')throw e;}}try{fs.unlinkSync(candidate);}catch(e){if(e.code!=='ENOENT')throw e;}}
 }
 reclaimLock(lock,gate,candidate){if(process.platform==='win32')return false;let arbiter=false;try{
   // The exclusive arbiter prevents another reclaimer from removing a new lock.
   fs.linkSync(candidate,gate);arbiter=true;
   const before=fs.lstatSync(lock);if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid()||(before.mode&0o077)!==0||before.size>256)return false;
   const bytes=fs.readFileSync(lock,'utf8'),value=JSON.parse(bytes);if(!Number.isSafeInteger(value.pid)||value.pid<1||!/^[a-f0-9]{32}$/.test(value.nonce||''))return false;
   try{process.kill(value.pid,0);return false;}catch(e){if(e.code!=='ESRCH')return false;}
   const after=fs.lstatSync(lock);if(before.dev!==after.dev||before.ino!==after.ino||before.uid!==after.uid||before.mode!==after.mode||fs.readFileSync(lock,'utf8')!==bytes)return false;
   fs.unlinkSync(lock);fs.linkSync(candidate,lock);return true;
  }catch{return false;}finally{if(arbiter){try{const a=fs.lstatSync(gate),b=fs.lstatSync(candidate);if(a.dev===b.dev&&a.ino===b.ino)fs.unlinkSync(gate);}catch(e){if(e.code!=='ENOENT')throw e;}}}
 }
 configure(platform,input,origin){
  this.reload();
  if(!providers[platform]?.authorize||!input||typeof input.clientId!=='string'||!input.clientId.trim()||input.clientId.length>512||
    (input.clientSecret!==undefined&&typeof input.clientSecret!=='string'))throw err('E_GIT_CONFIG');
  const old=this.data.configs[platform],clientId=input.clientId.trim();
  const clientSecret=input.clientSecret||(old?.clientId===clientId?old.clientSecret:null);
  if(typeof clientSecret!=='string'||!clientSecret.trim()||clientSecret.length>2048)throw err('E_GIT_CONFIG');
  const u=new URL(input.redirectUri);
  if(u.protocol!=='https:'||!(Array.isArray(origin)?origin:[origin]).includes(u.origin)||u.pathname!=='/console/api/v1/git/callback/'+platform||u.search||u.hash||u.username||u.password)throw err('E_GIT_CALLBACK');
  if(platform==='gitcode'&&(typeof input.scope!=='string'||!input.scope.trim()||!/^[\w .:-]{1,512}$/.test(input.scope)))throw err('E_GIT_SCOPE');
  const kind=platform==='github'?(input.kind||old?.kind||'github-app'):undefined;
  if(platform==='github'&&!['github-app','oauth-app'].includes(kind))throw err('E_GIT_CONFIG');
  if(platform==='github'&&kind==='github-app'&&!/^[A-Za-z0-9-]{1,100}$/.test(input.appSlug||''))throw err('E_GIT_APP_SLUG');
  const scope=platform==='github'&&kind==='oauth-app'?(input.scope||'repo offline_access').trim():platform==='gitcode'?input.scope.trim():'';
  if(platform==='github'&&kind==='oauth-app'&&(!scope.split(/\s+/).every(v=>['repo','public_repo','offline_access'].includes(v))||!scope.split(/\s+/).some(v=>['repo','public_repo'].includes(v))))throw err('E_GIT_SCOPE');
  this.data.configs[platform]={...(platform==='github'?{kind}:{}),appSlug:platform==='github'&&kind==='github-app'?input.appSlug:'',clientId,clientSecret,redirectUri:u.href,scope};
  this.save();return this.status();
 }
 status(ownerId){this.reload();return {providers:Object.keys(providers).map(platform=>({platform,configured:!!this.data.configs[platform]||(!!ownerId&&this.data.accounts.some(a=>a.ownerId===ownerId&&a.platform===platform&&a.authType==='token')),oauthConfigured:!!this.data.configs[platform],authorizationKind:platform==='github'?(this.data.configs.github?.kind||'github-app'):undefined,configuration:this.publicConfiguration(platform),installUrl:platform==='github'&&this.data.configs.github?.kind!=='oauth-app'&&this.data.configs.github?.appSlug?'https://github.com/apps/'+this.data.configs.github.appSlug+'/installations/new':null,callbackPath:'/console/api/v1/git/callback/'+platform,accounts:this.data.accounts.filter(a=>a.platform===platform&&(!ownerId||a.ownerId===ownerId)).map(({id,remoteUserId,login,scope,expiresAt,clientId,authType,permissions})=>({id,remoteUserId,login,scope,expiresAt,permissions,authType:authType||'oauth',reauthorizationRequired:permissions?.authenticationInvalid===true|| (authType==='token'?false:!clientId||clientId!==this.data.configs[platform]?.clientId)}))}))};}
 async connectToken(platform,ownerId,token,{accountId}={}){
  if(!providers[platform]||!validId(ownerId)||accountId!==undefined&&!validId(accountId)||typeof token!=='string'||token.length<1||token.length>2048||token.trim()!==token||/[\r\n]/.test(token))throw err('E_GIT_INPUT');
  this.reload();const expected=accountId?this.data.accounts.find(a=>a.id===accountId&&a.ownerId===ownerId&&a.platform===platform):null;
  if(accountId&&!expected)throw err('E_GIT_ACCOUNT',404);
  const {user,scopeInfo}=await this.userInfo(platform,token),remoteUserId=String(user.id??'');
  if(!validId(remoteUserId)||!validId(user.login)||/[:\r\n]/.test(user.login))throw err('E_GIT_IDENTITY');
  this.reload();let account=this.data.accounts.find(a=>a.ownerId===ownerId&&a.platform===platform&&a.remoteUserId===remoteUserId);
  if(accountId&&(!account||account.id!==accountId||remoteUserId!==expected.remoteUserId))throw err('E_GIT_IDENTITY_CHANGED',409);
  if(!account){account={id:crypto.randomUUID(),ownerId,platform,remoteUserId};this.data.accounts.push(account);}
  Object.assign(account,{authType:'token',login:user.login,scope:'',accessToken:token,refreshToken:null,expiresAt:null,permissions:initialReport(platform,scopeInfo,this.now())});delete account.clientId;this.save();
  return {id:account.id,remoteUserId,login:account.login,authType:'token'};
 }
 publicConfiguration(platform){
  const c=this.data.configs[platform];
  return c?{clientId:c.clientId,redirectUri:c.redirectUri,scope:c.scope,appSlug:c.appSlug,...(platform==='github'?{kind:c.kind||'github-app'}:{}),clientSecretConfigured:!!c.clientSecret}:null;
 }
 async identityResponse(response){
  const text=typeof response.text==='function'?await response.text():JSON.stringify(await response.json());
  if(typeof text!=='string'||Buffer.byteLength(text)>1024*1024)throw err('E_GIT_RESPONSE');
  return JSON.parse(text.replace(/("id"\s*:\s*)(\d{16,})(?=\s*[,}])/g,'$1"$2"'));
 }

 start({platform,ownerId,requestId,accountId,returnTo='web'}){this.reload();if(!providers[platform]?.authorize||!validId(ownerId)||!validId(requestId)||!['web','app'].includes(returnTo)||returnTo==='app'&&platform!=='github')throw err('E_GIT_INPUT');const existing=this.data.requests.find(r=>r.ownerId===ownerId&&r.requestId===requestId);if(existing){if(existing.platform!==platform||existing.accountId!==(accountId||null)||(existing.returnTo||'web')!==returnTo)throw err('E_GIT_REQUEST_CONFLICT',409);return this.publicRequest(existing);}const config=this.data.configs[platform];if(!config)throw err('E_GIT_NOT_CONFIGURED',409);if(accountId&&!this.data.accounts.some(a=>a.id===accountId&&a.ownerId===ownerId&&a.platform===platform))throw err('E_GIT_ACCOUNT',404);const state=crypto.randomBytes(32).toString('base64url'),verifier=crypto.randomBytes(32).toString('base64url');const r={id:crypto.randomUUID(),ownerId,requestId,platform,returnTo,clientId:config.clientId,configRevision:appRevision(config),accountId:accountId||null,accountRevision:accountId?this.credentialFingerprint(this.data.accounts.find(a=>a.id===accountId)):null,stateHash:crypto.createHash('sha256').update(state).digest('hex'),verifier,expiresAt:new Date(this.now()+600000).toISOString(),status:'pending'};const u=new URL(providers[platform].authorize);for(const [k,v] of Object.entries({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:'code',state,...(platform==='gitcode'?{scope:config.scope}:{...(config.kind==='oauth-app'?{scope:config.scope}:{}),code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'})}))u.searchParams.set(k,v);r.authorizationUrl=u.href;this.data.requests.push(r);this.save();return this.publicRequest(r);}
 publicRequest(r){const status=['pending','processing'].includes(r.status)&&Date.parse(r.expiresAt)<=this.now()?'expired':r.status;return {id:r.id,requestId:r.requestId,platform:r.platform,status,expiresAt:r.expiresAt,...(r.returnTo==='app'?{returnTo:'app'}:{}),...(status==='pending'?{authorizationUrl:r.authorizationUrl}:{}),...(r.resultAccountId?{accountId:r.resultAccountId}:{}),...(r.errorCode?{errorCode:r.errorCode}:{})};}
 query(ownerId,id){this.reload();const r=this.data.requests.find(x=>x.ownerId===ownerId&&(x.id===id||x.requestId===id));if(!r)throw err('E_GIT_REQUEST',404);return this.publicRequest(r);}
 cancel(ownerId,id){this.reload();const r=this.data.requests.find(x=>x.ownerId===ownerId&&x.id===id);if(!r)throw err('E_GIT_REQUEST',404);if(['pending','processing'].includes(r.status)){r.status='cancelled';delete r.stateHash;delete r.verifier;delete r.authorizationUrl;this.save();}return this.publicRequest(r);}
 callbackRequest(platform,state){this.reload();if(typeof state!=='string'||!state||state.length>256)return null;const hash=crypto.createHash('sha256').update(state).digest('hex');const r=this.data.requests.find(x=>x.platform===platform&&x.stateHash===hash&&x.status==='pending');return r?this.publicRequest(r):null;}
 async callback(platform,{state,code,error}){this.reload();if(!providers[platform]||typeof state!=='string'||state.length>256)throw err('E_GIT_STATE');const hash=crypto.createHash('sha256').update(state).digest('hex'),r=this.data.requests.find(x=>x.platform===platform&&x.stateHash===hash);if(!r||r.status!=='pending'||Date.parse(r.expiresAt)<=this.now())throw err('E_GIT_STATE');r.status='processing';delete r.authorizationUrl;delete r.stateHash;this.save();try{if(error||typeof code!=='string'||!code||code.length>2048)throw err('E_GIT_DENIED');const c=this.data.configs[platform];if(!c)throw err('E_GIT_NOT_CONFIGURED');if(!r.clientId||r.clientId!==c.clientId||r.configRevision&&r.configRevision!==appRevision(c))throw err('E_GIT_CONFIG_CHANGED');const params={grant_type:'authorization_code',code,client_id:c.clientId,client_secret:c.clientSecret,redirect_uri:c.redirectUri,...(platform==='github'?{code_verifier:r.verifier}:{})};const configRevision=JSON.stringify(c);const token=await this.exchange(platform,params);const user=await this.user(platform,token.access_token);this.reload();if(JSON.stringify(this.data.configs[platform])!==configRevision)throw err('E_GIT_CONFIG_CHANGED');const pending=this.data.requests.find(x=>x.id===r.id);if(!pending||pending.status!=='processing')throw err('E_GIT_STATE');this.data.requests[this.data.requests.indexOf(pending)]=r;const remoteUserId=String(user.id??'');if(!validId(remoteUserId)||!validId(user.login)||/[:\r\n]/.test(user.login))throw err('E_GIT_IDENTITY');let account=this.data.accounts.find(a=>a.ownerId===r.ownerId&&a.platform===platform&&a.remoteUserId===remoteUserId);if(r.accountId&&(account?.id!==r.accountId||this.credentialFingerprint(account)!==r.accountRevision))throw err('E_GIT_IDENTITY_CHANGED',409);if(!account){account={id:crypto.randomUUID(),ownerId:r.ownerId,platform,remoteUserId};this.data.accounts.push(account);}Object.assign(account,{authType:'oauth',clientId:c.clientId,login:user.login,scope:typeof token.scope==='string'?token.scope:'',accessToken:token.access_token,refreshToken:token.refresh_token||null,expiresAt:token.expires_in?new Date(this.now()+Number(token.expires_in)*1000).toISOString():null});delete account.permissions;r.status='authorized';r.resultAccountId=account.id;delete r.verifier;this.save();return this.publicRequest(r);}catch(e){this.reload();const failed=this.data.requests.find(x=>x.id===r.id);const code=/^E_[A-Z0-9_]+$/.test(e.code||'')?e.code:'E_GIT_AUTH_FAILED';if(failed&&failed.status==='processing'){failed.status='failed';failed.errorCode=code;delete failed.verifier;this.save();}throw err(code,502);}}
 async installations(ownerId,accountId){const credential=await this.resolveCredential({ownerId,accountId,platform:'github'});if(this.data.configs.github?.kind==='oauth-app')return {installations:[],totalCount:0,authorizationKind:'oauth-app'};let installations=[],totalCount=0;for(let page=1;page<=10;page++){const response=await this.fetch('https://api.github.com/user/installations?per_page=100&page='+page,{headers:{authorization:'Bearer '+credential.token,accept:'application/vnd.github+json','user-agent':'HesperCraft'},redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw err('E_GIT_INSTALLATIONS');const data=await this.identityResponse(response);if(!Array.isArray(data.installations))throw err('E_GIT_INSTALLATIONS');totalCount=data.total_count;installations.push(...data.installations.map(i=>({id:String(i.id),account:i.account?.login||'',repositorySelection:i.repository_selection,permissions:i.permissions||{},suspended:!!i.suspended_at})));if(installations.length>=totalCount||data.installations.length===0)break;}return {installations,totalCount,truncated:installations.length<totalCount};}
 async exchange(platform,params){let url=providers[platform].token,body,headers={accept:'application/json'};if(platform==='gitcode'){const u=new URL(url);for(const key of ['grant_type','code','client_id','refresh_token'])if(params[key])u.searchParams.set(key,params[key]);url=u.href;body=new FormData();if(params.client_secret)body.set('client_secret',params.client_secret);}else{headers['content-type']='application/x-www-form-urlencoded';body=new URLSearchParams(params);}const response=await this.fetch(url,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw err('E_GIT_TOKEN');const value=await response.json();if(typeof value.access_token!=='string'||!value.access_token||value.error)throw err('E_GIT_TOKEN');return value;}
 async userInfo(platform,token){const response=await this.fetch(providers[platform].user,{headers:{authorization:'Bearer '+token,accept:'application/json','user-agent':'HesperCraft'},redirect:'error',signal:AbortSignal.timeout(15000)});if(!response.ok)throw err('E_GIT_USER');return {user:await this.identityResponse(response),scopeInfo:grantedScopes(response,token)};}
 async user(platform,token){return (await this.userInfo(platform,token)).user;}
 credentialFingerprint(a){return crypto.createHash('sha256').update(JSON.stringify([a.id,a.ownerId,a.platform,a.remoteUserId,a.authType,a.clientId,a.accessToken,a.refreshToken])).digest('hex');}
 async checkPermissions(ownerId,id){
  this.reload();const saved=this.data.accounts.find(a=>a.ownerId===ownerId&&a.id===id);if(!saved)throw err('E_GIT_ACCOUNT',404);
  const credential=await this.resolveCredential({ownerId,accountId:id,platform:saved.platform});this.reload();const account=this.data.accounts.find(a=>a.ownerId===ownerId&&a.id===id);
  if(!account||account.accessToken!==credential.token)throw err('E_GIT_CREDENTIAL_CHANGED',409);
  const fingerprint=this.credentialFingerprint(account),key=id+':'+fingerprint;if(this.permissionFlights.has(key))return this.permissionFlights.get(key);
  if(this.permissionFlights.size>=4)throw err('E_GIT_CHECK_BUSY',429);
  const began=this.now(),revision=account.permissions?.revision||crypto.randomUUID();
  const flight=(async()=>{
   const permissions=await inspectPermissions({platform:account.platform,token:credential.token,remoteUserId:account.remoteUserId,revision,fetchImpl:this.fetch,now:began});
   this.reload();const current=this.data.accounts.find(a=>a.ownerId===ownerId&&a.id===id);
   if(!current||this.credentialFingerprint(current)!==fingerprint)throw err('E_GIT_CREDENTIAL_CHANGED',409);
   if(current.permissions?.phase==='complete'&&Date.parse(current.permissions.checkedAt)>began)return {accountId:id,permissions:current.permissions};
   current.permissions=permissions;this.save();return {accountId:id,permissions};
  })();this.permissionFlights.set(key,flight);try{return await flight;}finally{this.permissionFlights.delete(key);}
 }
 async resolveCredential({ownerId,accountId,platform}){this.reload();const a=this.data.accounts.find(x=>x.ownerId===ownerId&&x.id===accountId&&x.platform===platform);if(!a)throw err('E_GIT_ACCOUNT',404);if(a.authType==='token')return {platform,accountId:a.id,remoteUserId:a.remoteUserId,login:a.login,token:a.accessToken};if(!a.clientId||a.clientId!==this.data.configs[platform]?.clientId)throw err('E_GIT_REAUTH',409);if(a.expiresAt&&Date.parse(a.expiresAt)<=this.now()+60000){if(!a.refreshToken)throw err('E_GIT_REAUTH',409);const c=this.data.configs[platform];if(!c)throw err('E_GIT_NOT_CONFIGURED',409);const previousRefresh=a.refreshToken,previousAccess=a.accessToken;const t=await this.exchange(platform,{grant_type:'refresh_token',refresh_token:previousRefresh,client_id:c.clientId,client_secret:c.clientSecret});this.reload();const current=this.data.accounts.find(x=>x.ownerId===ownerId&&x.id===accountId&&x.platform===platform);if(!current||current.refreshToken!==previousRefresh||current.accessToken!==previousAccess||JSON.stringify(this.data.configs[platform])!==JSON.stringify(c))throw err('E_GIT_CREDENTIAL_CHANGED',409);delete current.permissions;current.accessToken=t.access_token;current.refreshToken=t.refresh_token||previousRefresh;current.expiresAt=t.expires_in?new Date(this.now()+Number(t.expires_in)*1000).toISOString():null;this.save();return {platform,accountId:current.id,remoteUserId:current.remoteUserId,login:current.login,token:current.accessToken};}return {platform,accountId:a.id,remoteUserId:a.remoteUserId,login:a.login,token:a.accessToken};}
 unlink(ownerId,id){this.reload();const index=this.data.accounts.findIndex(a=>a.ownerId===ownerId&&a.id===id);if(index<0)throw err('E_GIT_ACCOUNT',404);this.data.accounts.splice(index,1);this.save();return {unlinked:true,remoteRevoked:false};}
}
module.exports={GitAccounts};
