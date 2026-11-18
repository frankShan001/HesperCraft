import { SigningAuthorization, SigningCallback } from '../model/SigningAuthorization';
import { preferences } from '@kit.ArkData';
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { http } from '@kit.NetworkKit';
import { huks } from '@kit.UniversalKeystoreKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { util } from '@kit.ArkTS';
import { DeviceRequest, NodeAuthorization, NodeGrant, NodeJob, NodePlan, NodeSnapshot, NodeTool,
  ProfileTestResult, NodeAgcStatus, checkedAgcStatus, NODE_API_BASE, NODE_CONSOLE_URL } from '../model/NodeManagement';
import { ensureNodePublicKey, officialCodeBuddyUrl, validNodeGrant } from '../model/NodeManagement';
import { NodeDescriptor, parseNodeDescriptor } from '../model/NodeDescriptor';
import { CourierCredential } from './TunnelService';
import { RelayClaimPayload, validRelayClaim } from '../model/NodeEnrollment';
import { GitStatus, GitProvider, GitAuthorization, GitPlatform, GitInstallations, validGitStatus, validGitAuthorization } from '../model/GitRepository';

const KEY_ALIAS: string = 'courier.node-management.rsa3072.v1';
const GRANT_KEY: string = 'nodeManagementGrantEnvelopeV1';
const NODE_KEY: string = 'nodeManagementNodeIdV1';
const PENDING_KEY: string = 'nodeEnrollmentPendingV1';
const HUKS_LOG_TAG: string = 'NODE_MGMT';

interface ClaimResult {
  state: string;
  ciphertext?: string;
  relayExpiresAt?: string;
}
interface RelayEnvelope { version: number; algorithm: string; keyCiphertext: string; iv: string; ciphertext: string; tag: string; }
interface RelayClaimResult { state: string; envelope?: RelayEnvelope; }

interface ErrorBody {
  error?: NodeError;
}
interface NodeError { code?: string; next?: string; }
interface DeviceRequestPayload { publicKeyPem: string; deviceLabel: string; clientNonce: string; relayPairing?: boolean; }
interface ClaimPayload { requestId: string; claimToken: string; }
interface PlanPayload { toolId: string; version?: string; }
interface InstallPayload { planId: string; }
interface EmptyPayload {}
interface GitAuthorizationPayload { platform: GitPlatform; requestId: string; accountId?: string; returnTo: 'app' | 'web'; }
interface TestPayload { confirmUsage: boolean; }
interface HealthResponse { status?: string; }
interface CapabilitiesResponse { toolInstallation?: boolean; }
interface SetupResponse { initialized?: boolean; state?: string; next?: string; authorization?: string;
  activeProfileId?: string; activeToolId?: string; checkedAt?: string; }
interface StatusResponse { foreman?: string; relay?: string; device?: string; aiStatus?: string; }
interface ToolsResponse { tools?: NodeTool[]; }
interface JobsResponse { jobs?: NodeJob[]; }
interface JobResponse { job?: NodeJob; }
interface AuthorizationResponse { authorization?: NodeAuthorization; }
interface SigningAuthorizationResponse { authorization?: SigningAuthorization; }

function managementError(code: string, next: string): Error {
  return new Error(code + '：' + next);
}

function logKeyFailure(stage: string, error: Error): void {
  const code = (error as BusinessError).code;
  hilog.error(0x0000, HUKS_LOG_TAG, 'HUKS %{public}s code %{public}d',
    stage, typeof code === 'number' ? code : -1);
}

function keyOptions(): huks.HuksOptions {
  return { properties: [
    { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: huks.HuksKeyAlg.HUKS_ALG_RSA },
    { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: huks.HuksKeySize.HUKS_RSA_KEY_SIZE_3072 },
    { tag: huks.HuksTag.HUKS_TAG_PURPOSE,
      value: huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT | huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT }
  ] };
}

function decryptOptions(input: Uint8Array): huks.HuksOptions {
  return { properties: [
    { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: huks.HuksKeyAlg.HUKS_ALG_RSA },
    { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: huks.HuksKeySize.HUKS_RSA_KEY_SIZE_3072 },
    { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT },
    { tag: huks.HuksTag.HUKS_TAG_PADDING, value: huks.HuksKeyPadding.HUKS_PADDING_OAEP },
    { tag: huks.HuksTag.HUKS_TAG_BLOCK_MODE, value: huks.HuksCipherMode.HUKS_MODE_ECB },
    { tag: huks.HuksTag.HUKS_TAG_DIGEST, value: huks.HuksKeyDigest.HUKS_DIGEST_SHA256 }
  ], inData: input };
}

function encodePem(bytes: Uint8Array): string {
  const base64 = new util.Base64Helper().encodeToStringSync(bytes);
  let lines = '';
  for (let offset = 0; offset < base64.length; offset += 64) lines += base64.slice(offset, offset + 64) + '\n';
  return '-----BEGIN PUBLIC KEY-----\n' + lines + '-----END PUBLIC KEY-----\n';
}

export class NodeManagementService {
  private pref: preferences.Preferences;
  private activeRequests: Set<http.HttpRequest> = new Set();
  private snapshotPending: Promise<NodeSnapshot> | undefined;
  private pending: DeviceRequest | undefined;
  private grantEnvelope: string = '';
  private nodeId: string = '';
  private busy: boolean = false;
  private descriptor: NodeDescriptor | undefined;
  private apiBase: string = NODE_API_BASE;

  constructor(pref: preferences.Preferences) { this.pref = pref; }

  async load(): Promise<boolean> {
    const descriptorRaw=await this.pref.get('nodeDescriptorV1','');
    if (typeof descriptorRaw==='string' && descriptorRaw) {
      this.descriptor=parseNodeDescriptor(descriptorRaw);this.apiBase=this.descriptor.apiBase;
      const saved=await this.pref.get(PENDING_KEY,'');
      if (typeof saved==='string' && saved) {
        try {
          const pending=JSON.parse(saved) as DeviceRequest;
          if (pending.nodeId===this.descriptor.nodeId && /^[0-9a-f-]{36}$/i.test(pending.requestId) &&
              /^[A-Za-z0-9_-]{24,256}$/.test(pending.claimToken) && /^SHA256:[A-Za-z0-9_-]{20,64}$/.test(pending.fingerprint) &&
              Number.isFinite(Date.parse(pending.expiresAt))) this.pending=pending;
        } catch {}
      }
    }
    const envelope = await this.pref.get(GRANT_KEY, '');
    const node = await this.pref.get(NODE_KEY, '');
    this.grantEnvelope = typeof envelope === 'string' ? envelope : '';
    this.nodeId = typeof node === 'string' ? node : '';
    if (!this.grantEnvelope || !this.nodeId) return false;
    try { const grant = await this.decryptGrant(this.grantEnvelope); return validNodeGrant(grant, this.nodeId, Date.now(),this.apiBase) &&
      (!this.descriptor || this.nodeId===this.descriptor.nodeId); }
    catch { return false; }
  }

  isBusy(): boolean { return this.busy; }
  pendingRequest(): DeviceRequest | undefined { return this.pending; }
  isNodeEnrollment(): boolean { return this.descriptor!==undefined; }
  consoleUrl(): string { return this.descriptor?.consoleUrl || NODE_CONSOLE_URL; }

  cancel(): void {
    this.activeRequests.forEach((request: http.HttpRequest) => request.destroy());
    this.activeRequests.clear();
  }

  private async request(path: string, method: http.RequestMethod, body?: Object,
    token?: string, idempotencyKey?: string, readTimeout: number = 20000): Promise<string> {
    if (path !== '/git/status?includeGitee=1' && !/^\/[A-Za-z0-9/_-]+$/.test(path)) throw managementError('E_NODE_PATH', '工作室接口地址异常。');
    const request = http.createHttp();
    this.activeRequests.add(request);
    const headers: Record<string, string> = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    try {
      const response = await request.request(this.apiBase + path, {
        method: method, header: headers, extraData: body ? JSON.stringify(body) : undefined,
        connectTimeout: 8000, readTimeout: readTimeout, usingCache: false, usingProxy: false, maxRedirects: 0, maxLimit: 65536
      });
      const result = typeof response.result === 'string' ? response.result : JSON.stringify(response.result);
      if (result.length > 65536) throw managementError('E_NODE_RESPONSE_SIZE', '工作室响应过大，请在工作室管理台检查。');
      if (response.responseCode < 200 || response.responseCode >= 300) {
        let error: ErrorBody = {};
        try { error = JSON.parse(result) as ErrorBody; } catch {}
        if (response.responseCode === 401 || response.responseCode === 403) {
          throw managementError('E_NODE_AUTH_EXPIRED', '管理授权已失效，请重新在工作室管理台批准。');
        }
        const code = error.error?.code;
        const next = error.error?.next;
        throw managementError(code && /^E_[A-Z0-9_]+$/.test(code) ? code : 'E_NODE_HTTP_' + response.responseCode,
          next && next.length < 160 ? next : '请在工作室管理台查看状态后重试。');
      }
      return result;
    } catch (err) {
      if (err instanceof Error && /^E_[A-Z0-9_]+：/.test(err.message)) throw err;
      throw managementError('E_NODE_NETWORK', '无法连接工作室管理接口，请检查网络与 HTTPS 证书。');
    } finally {
      request.destroy();
      this.activeRequests.delete(request);
    }
  }

  private async ensureKey(): Promise<string> {
    try {
      const publicKey = await ensureNodePublicKey({
        hasKey: async (): Promise<boolean> => {
          try { return await huks.hasKeyItem(KEY_ALIAS, { properties: [] }); }
          catch (error) { logKeyFailure('check', error as Error); throw new Error('key-check'); }
        },
        generate: async (): Promise<void> => {
          try { await huks.generateKeyItem(KEY_ALIAS, keyOptions()); }
          catch (error) { logKeyFailure('generate', error as Error); throw new Error('key-generate'); }
        },
        exportPublic: async (): Promise<Uint8Array> => {
          try {
            const exported = await huks.exportKeyItem(KEY_ALIAS, { properties: [] });
            return exported.outData ?? new Uint8Array();
          } catch (error) { logKeyFailure('export', error as Error); throw new Error('key-export'); }
        }
      });
      if (publicKey.length < 300 || publicKey.length > 2048) {
        hilog.error(0x0000, HUKS_LOG_TAG, 'HUKS %{public}s code %{public}d', 'public-format', -1);
        throw new Error('public-format');
      }
      return encodePem(publicKey);
    } catch {
      throw managementError('E_NODE_KEY', '无法建立手机安全密钥，请检查设备密钥服务。');
    }
  }

  private async decryptGrant(ciphertext: string): Promise<NodeGrant> {
    let input: Uint8Array;
    try { input = new util.Base64Helper().decodeSync(ciphertext); }
    catch { throw managementError('E_NODE_ENVELOPE', '管理授权密文无效，请重新授权。'); }
    if (input.length !== 384) throw managementError('E_NODE_ENVELOPE', '管理授权密文长度异常，请重新授权。');
    let handle: number = -1;
    try {
      const options = decryptOptions(input);
      let session: huks.HuksSessionHandle;
      try { session = await huks.initSession(KEY_ALIAS, options); }
      catch (error) { logKeyFailure('decrypt-init', error as Error); throw new Error('decrypt-init'); }
      handle = session.handle;
      let result: huks.HuksReturnResult;
      try { result = await huks.finishSession(handle, options); }
      catch (error) { logKeyFailure('decrypt-finish', error as Error); throw new Error('decrypt-finish'); }
      handle = -1;
      if (!result.outData || result.outData.length < 40 || result.outData.length > 318) throw new Error('payload');
      const plaintext = result.outData;
      try { return JSON.parse(new util.TextDecoder('utf-8').decodeToString(plaintext)) as NodeGrant; }
      finally { plaintext.fill(0); }
    } catch {
      throw managementError('E_NODE_DECRYPT', '手机无法解密管理授权，请重新申请并在工作室管理台批准。');
    } finally {
      input.fill(0);
      if (handle >= 0) await huks.abortSession(handle, { properties: [] }).catch(() => {});
    }
  }

  async createDeviceRequest(): Promise<DeviceRequest> {
    if (this.busy) throw managementError('E_NODE_BUSY', '请等待当前操作完成。');
    if (this.pending && Date.parse(this.pending.expiresAt)>Date.now()) return this.pending;
    if (this.descriptor && this.pending) throw managementError('E_NODE_REQUEST_EXPIRED', '原申请已过期，请在工作室管理台核对，不能自动重新申请。');
    if (this.descriptor && await this.pref.get('nodeRelayClaimUncertainV1',false)===true)
      throw managementError('E_NODE_PAIRING_UNCERTAIN', '上次开发连接领取状态未确认，请先在工作室管理台核对，不能重复申请。');
    this.busy = true;
    try {
      const publicKeyPem = await this.ensureKey();
      const random = cryptoFramework.createRandom().generateRandomSync(32).data;
      let nonce = '';
      for (let i = 0; i < random.length; i++) nonce += random[i].toString(16).padStart(2, '0');
      const payload: DeviceRequestPayload = { publicKeyPem: publicKeyPem, deviceLabel: deviceInfo.marketName || deviceInfo.productModel || '未命名设备', clientNonce: nonce };
      if (this.descriptor) payload.relayPairing=true;
      const raw = await this.request('/device-requests', http.RequestMethod.POST, payload);
      const value = JSON.parse(raw) as DeviceRequest;
      if (!value || !/^[0-9a-f-]{36}$/i.test(value.requestId) || !/^[A-Za-z0-9_-]{24,256}$/.test(value.claimToken) ||
          !/^SHA256:[A-Za-z0-9_-]{20,64}$/.test(value.fingerprint) || !/^[0-9a-f-]{36}$/i.test(value.nodeId) ||
          !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= Date.now()) {
        throw managementError('E_NODE_REQUEST', '授权申请响应无效，请在工作室管理台检查。');
      }
      if (this.descriptor && value.nodeId!==this.descriptor.nodeId) throw managementError('E_NODE_IDENTITY', '工作室身份与已核对的信息不一致。');
      if (this.descriptor) {
        const der=new util.Base64Helper().decodeSync(publicKeyPem.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\s/g,''));
        const md=cryptoFramework.createMd('SHA256');await md.update({data:der});
        const digest=(await md.digest()).data;
        const fingerprint='SHA256:'+new util.Base64Helper().encodeToStringSync(digest).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
        if (value.fingerprint!==fingerprint) throw managementError('E_NODE_IDENTITY','手机公钥指纹与申请响应不一致。');
      }
      if (this.descriptor) { await this.pref.put(PENDING_KEY,JSON.stringify(value));await this.pref.flush(); }
      this.pending = value;
      return value;
    } finally { this.busy = false; }
  }

  async claimRelay(): Promise<CourierCredential | undefined> {
    if (!this.descriptor || !this.pending) throw managementError('E_NODE_REQUEST', '请先申请工作室授权。');
    if (this.busy) throw managementError('E_NODE_BUSY', '请等待当前操作完成。');
    this.busy=true;
    let wrapped=new Uint8Array();let secret=new Uint8Array();let plain=new Uint8Array();let handle:number=-1;
    try {
      const pending=this.pending;
      if (Date.parse(pending.expiresAt)<=Date.now()) throw managementError('E_NODE_REQUEST_EXPIRED', '原申请已过期，请在工作室管理台核对，暂不重新申请。');
      const existing=await this.pref.get('courierCredential','');
      const existingNode=await this.pref.get('nodeCredentialNodeIdV1','');
      if (typeof existing!=='string') throw managementError('E_NODE_SWITCH', '本机连接凭据状态异常，不能覆盖。');
      let partialExisting='';
      if (existing) {
        if (!existingNode && await this.pref.get('nodeRelayClaimUncertainV1',false)===true) partialExisting=existing;
        else if (existingNode!==this.descriptor.nodeId) throw managementError('E_NODE_SWITCH', '本机已有其他工作室的连接凭据，不能覆盖。');
        else {
        const saved=JSON.parse(existing) as CourierCredential;
        const savedValue: RelayClaimPayload={version:1,nodeId:this.descriptor.nodeId,requestId:pending.requestId,
          fingerprint:pending.fingerprint,credential:{version:saved.version,credentialId:saved.credentialId,token:saved.token,
            ownerId:saved.ownerId,deviceId:saved.deviceId,role:saved.role,clientDeviceId:saved.clientDeviceId}};
        if (!validRelayClaim(savedValue,this.descriptor.nodeId,pending.requestId,pending.fingerprint)) throw new Error('E_NODE_ENVELOPE');
        await this.pref.put(PENDING_KEY,'');await this.pref.put('nodeRelayClaimUncertainV1',false);await this.pref.flush();
        this.pending=undefined;return saved;
        }
      }
      await this.pref.put('nodeRelayClaimUncertainV1',true);await this.pref.flush();
      const response=JSON.parse(await this.request('/device-requests/relay-claim',http.RequestMethod.POST,
        {requestId:pending.requestId,claimToken:pending.claimToken} as ClaimPayload)) as RelayClaimResult;
      if (response.state==='pending') { await this.pref.put('nodeRelayClaimUncertainV1',false);await this.pref.flush();return undefined; }
      const e=response.envelope;
      if (response.state!=='approved' || !e || e.version!==1 || e.algorithm!=='RSA-OAEP-256+A256GCM' ||
          Object.keys(e).sort().join(',')!=='algorithm,ciphertext,iv,keyCiphertext,tag,version' ||
          ![e.keyCiphertext,e.iv,e.ciphertext,e.tag].every((v:string):boolean => typeof v==='string' && /^[A-Za-z0-9+/]+={0,2}$/.test(v))) throw new Error('E_NODE_ENVELOPE');
      const base64=new util.Base64Helper();wrapped=base64.decodeSync(e.keyCiphertext);
      const iv=base64.decodeSync(e.iv),ciphertext=base64.decodeSync(e.ciphertext),tag=base64.decodeSync(e.tag);
      if (wrapped.length!==384 || iv.length!==12 || tag.length!==16 || ciphertext.length<32 || ciphertext.length>4096) throw new Error('E_NODE_ENVELOPE');
      const options=decryptOptions(wrapped),session=await huks.initSession(KEY_ALIAS,options);handle=session.handle;
      const result=await huks.finishSession(handle,options);handle=-1;secret=result.outData || new Uint8Array();
      if (secret.length!==32) throw new Error('E_NODE_ENVELOPE');
      const key=await cryptoFramework.createSymKeyGenerator('AES256').convertKey({data:secret});
      const cipher=cryptoFramework.createCipher('AES256|GCM|NoPadding');
      const params: cryptoFramework.GcmParamsSpec={algName:'GcmParamsSpec',iv:{data:iv},aad:{data:new Uint8Array()},authTag:{data:tag}};
      await cipher.init(cryptoFramework.CryptoMode.DECRYPT_MODE,key,params);
      plain=(await cipher.doFinal({data:ciphertext})).data;
      const value=JSON.parse(util.TextDecoder.create('utf-8',{fatal:true}).decodeToString(plain)) as RelayClaimPayload;
      if (!validRelayClaim(value,this.descriptor.nodeId,pending.requestId,pending.fingerprint)) throw new Error('E_NODE_ENVELOPE');
      const c: CourierCredential={version:value.credential.version,credentialId:value.credential.credentialId,
        token:value.credential.token,ownerId:value.credential.ownerId,deviceId:value.credential.deviceId,role:value.credential.role,clientDeviceId:value.credential.clientDeviceId};
      if (partialExisting && partialExisting!==JSON.stringify(c))
        throw managementError('E_NODE_SWITCH','现有连接凭据与原申请不一致，不能覆盖；请在工作室管理台核对。');
      const currentCredential=await this.pref.get('courierCredential','');
      const currentNode=await this.pref.get('nodeCredentialNodeIdV1','');
      if (typeof currentCredential!=='string' || (currentCredential && currentCredential!==JSON.stringify(c)) ||
          (currentNode && currentNode!==this.descriptor.nodeId))
        throw managementError('E_NODE_SWITCH','本机连接凭据已变化，不能覆盖；请在工作室管理台核对。');
      await this.pref.put('courierCredential',JSON.stringify(c));await this.pref.put('nodeCredentialNodeIdV1',this.descriptor.nodeId);
      await this.pref.flush();await this.pref.put(PENDING_KEY,'');await this.pref.put('nodeRelayClaimUncertainV1',false);await this.pref.flush();
      this.pending=undefined;return c;
    } catch (error) {
      if (error instanceof Error && /^E_[A-Z0-9_]+：/.test(error.message)) throw error;
      throw managementError('E_NODE_ENVELOPE', '无法核对或解密工作室配对凭据；申请已保留，可重新领取。');
    } finally {
      wrapped.fill(0);secret.fill(0);plain.fill(0);
      if (handle>=0) await huks.abortSession(handle,{properties:[]}).catch(()=>{});
      this.busy=false;
    }
  }

  async claim(): Promise<boolean> {
    if (!this.pending) throw managementError('E_NODE_REQUEST', '请先申请管理授权。');
    if (this.busy) throw managementError('E_NODE_BUSY', '请等待当前操作完成。');
    this.busy = true;
    try {
      const pending = this.pending;
      if (!this.descriptor && Date.parse(pending.expiresAt) <= Date.now()) throw managementError('E_NODE_REQUEST_EXPIRED', '申请已过期，请重新申请。');
      const payload: ClaimPayload = { requestId: pending.requestId, claimToken: pending.claimToken };
      const raw = await this.request('/device-requests/claim', http.RequestMethod.POST, payload);
      const claim = JSON.parse(raw) as ClaimResult;
      if (claim.state === 'pending') return false;
      if (claim.state !== 'approved' || !claim.ciphertext || !/^[A-Za-z0-9+/]+={0,2}$/.test(claim.ciphertext)) {
        throw managementError('E_NODE_CLAIM', '授权状态异常，请在工作室管理台重新批准。');
      }
      const grant = await this.decryptGrant(claim.ciphertext);
      if (!validNodeGrant(grant, pending.nodeId, Date.now(),this.apiBase)) {
        throw managementError('E_NODE_GRANT', '工作室身份、地址或有效期不符，请重新申请。');
      }
      if (this.descriptor) {
        if (typeof claim.relayExpiresAt!=='string' || !Number.isFinite(Date.parse(claim.relayExpiresAt)) ||
            Date.parse(claim.relayExpiresAt)<=Date.now() || Date.parse(claim.relayExpiresAt)>Date.now()+65*60000 ||
            (grant.version===1 && claim.relayExpiresAt!==grant.expiresAt))
          throw managementError('E_NODE_CLAIM', '原申请的恢复期限无法核对，请在工作室管理台检查。');
        pending.expiresAt=claim.relayExpiresAt;
        await this.pref.put(PENDING_KEY,JSON.stringify(pending));
      }
      await this.pref.put(GRANT_KEY, claim.ciphertext);
      await this.pref.put(NODE_KEY, pending.nodeId);
      await this.pref.flush();
      this.grantEnvelope = claim.ciphertext;
      this.nodeId = pending.nodeId;
      if (!this.descriptor) this.pending = undefined;
      return true;
    } finally { this.busy = false; }
  }

  private async withGrant<T>(run: (token: string) => Promise<T>): Promise<T> {
    if (this.busy) throw managementError('E_NODE_BUSY', '请等待当前操作完成。');
    this.busy = true;
    try {
      if (!this.grantEnvelope || !this.nodeId) throw managementError('E_NODE_AUTH_REQUIRED', '请先在工作室管理台批准手机。');
      const grant = await this.decryptGrant(this.grantEnvelope);
      if (!validNodeGrant(grant, this.nodeId, Date.now(),this.apiBase) || (this.descriptor && this.nodeId!==this.descriptor.nodeId)) {
        throw managementError('E_NODE_AUTH_EXPIRED', '管理授权已过期，请重新申请。');
      }
      return await run(grant.token);
    } finally { this.busy = false; }
  }

  async snapshot(): Promise<NodeSnapshot> {
    if (this.snapshotPending) return this.snapshotPending;
    this.snapshotPending = this.withGrant(async (token: string): Promise<NodeSnapshot> => {
      // Independent reads share the same grant, not seven sequential round trips.
      // Optional AGC information cannot block the useful required snapshot.
      const agcRead = this.request('/signing/agc', http.RequestMethod.GET, undefined, token)
        .then((raw: string): NodeAgcStatus | undefined => checkedAgcStatus(JSON.parse(raw) as NodeAgcStatus))
        .catch((): NodeAgcStatus | undefined => undefined);
      const raw = await Promise.all(['/health', '/capabilities', '/setup', '/status', '/tools', '/jobs']
        .map((path: string): Promise<string> => this.request(path, http.RequestMethod.GET, undefined, token)))
        .catch((error: Error): string[] => { this.cancel(); throw error; });
      const health = JSON.parse(raw[0]) as HealthResponse;
      const capabilities = JSON.parse(raw[1]) as CapabilitiesResponse;
      const setup = JSON.parse(raw[2]) as SetupResponse;
      const status = JSON.parse(raw[3]) as StatusResponse;
      const tools = JSON.parse(raw[4]) as ToolsResponse;
      const jobs = JSON.parse(raw[5]) as JobsResponse;
      const agc = await agcRead;
      return { health: health.status || 'unknown', toolInstallationAvailable: capabilities.toolInstallation === true,
        agc: agc,
        initialized: setup.initialized === true, setupState: setup.state || 'unknown', setupNext: setup.next || '',
        setupAuthorization: setup.authorization || 'unknown', aiStatus: status.aiStatus || 'unknown',
        activeProfileId: setup.activeProfileId || '', activeToolId: setup.activeToolId || '',
        checkedAt: setup.checkedAt || '',
        foreman: status.foreman || 'unknown', relay: status.relay || 'unknown', device: status.device || 'unknown',
        tools: Array.isArray(tools.tools) ? tools.tools : [], jobs: Array.isArray(jobs.jobs) ? jobs.jobs : [] };
    });
    try { return await this.snapshotPending; }
    finally { this.snapshotPending = undefined; }
  }

  gitAuthorizationScope(): string { return this.nodeId + '|' + this.apiBase; }

  async gitStatus(): Promise<GitStatus> {
    return this.withGrant(async (token: string): Promise<GitStatus> => {
      const result = JSON.parse(await this.request('/git/status?includeGitee=1', http.RequestMethod.GET, undefined, token)) as GitStatus;
      if (!validGitStatus(result)) throw managementError('E_GIT_RESPONSE', '代码托管账号状态异常。');
      result.providers.sort((a: GitProvider, b: GitProvider) => (a.platform === 'gitcode' ? 0 : 1) - (b.platform === 'gitcode' ? 0 : 1));
      return result;
    });
  }
  async startGitAuthorization(platform: GitPlatform, requestId: string, accountId?: string): Promise<GitAuthorization> {
    return this.withGrant(async (token: string): Promise<GitAuthorization> => {
      const payload: GitAuthorizationPayload = { platform, requestId, accountId, returnTo: platform === 'github' ? 'app' : 'web' };
      const result = JSON.parse(await this.request('/git/authorizations', http.RequestMethod.POST, payload, token)) as GitAuthorization;
      if (!validGitAuthorization(result) || result.platform !== platform || result.requestId !== requestId)
        throw managementError('E_GIT_RESPONSE', '代码托管授权请求不匹配。');
      return result;
    });
  }
  async gitAuthorization(id: string): Promise<GitAuthorization> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw managementError('E_GIT_REQUEST', '授权标识无效。');
    return this.withGrant(async (token: string): Promise<GitAuthorization> => {
      const result = JSON.parse(await this.request('/git/authorizations/' + id, http.RequestMethod.GET, undefined, token)) as GitAuthorization;
      if (!validGitAuthorization(result) || (result.id !== id && result.requestId !== id))
        throw managementError('E_GIT_RESPONSE', '代码托管授权结果不匹配。');
      return result;
    });
  }
  async cancelGitAuthorization(id: string): Promise<GitAuthorization> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw managementError('E_GIT_REQUEST', '授权标识无效。');
    return this.withGrant(async (token: string): Promise<GitAuthorization> => {
      const result=JSON.parse(await this.request('/git/authorizations/'+id,http.RequestMethod.DELETE,undefined,token)) as GitAuthorization;
      if(!validGitAuthorization(result)||result.id!==id)throw managementError('E_GIT_RESPONSE','取消结果尚未确认，请刷新核对。');
      return result;
    });
  }
  async unlinkGitAccount(id: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw managementError('E_GIT_ACCOUNT', '账号标识无效。');
    await this.withGrant(async (token: string): Promise<void> => {
      await this.request('/git/accounts/' + id, http.RequestMethod.DELETE, undefined, token);
    });
  }
  async gitInstallations(id: string): Promise<GitInstallations> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw managementError('E_GIT_ACCOUNT', '账号标识无效。');
    return this.withGrant(async (token: string): Promise<GitInstallations> => {
      const result = JSON.parse(await this.request('/git/accounts/' + id + '/installations', http.RequestMethod.GET, undefined, token)) as GitInstallations;
      if (!Array.isArray(result.installations) || result.installations.length > 100) throw managementError('E_GIT_RESPONSE', '仓库授权范围异常。');
      return result;
    });
  }

  async plan(toolId: string, version?: string): Promise<NodePlan> {
    return this.withGrant(async (token: string): Promise<NodePlan> => {
      const body: PlanPayload = { toolId: toolId };
      if (version) body.version = version;
      const plan = JSON.parse(await this.request('/tools/plan', http.RequestMethod.POST, body, token)) as NodePlan;
      if (!plan || !/^[0-9a-f-]{36}$/i.test(plan.planId) || plan.toolId !== toolId ||
          !Number.isFinite(Date.parse(plan.expiresAt)) || Date.parse(plan.expiresAt) <= Date.now()) {
        throw managementError('E_NODE_PLAN', '安装计划无效，请重新选择工具。');
      }
      return plan;
    });
  }

  async install(planId: string, idempotencyKey: string): Promise<NodeJob> {
    return this.withGrant(async (token: string): Promise<NodeJob> => {
      const payload: InstallPayload = { planId: planId };
      const result = JSON.parse(await this.request('/tools/install', http.RequestMethod.POST,
        payload, token, idempotencyKey)) as JobResponse;
      if (!result.job || !result.job.id) throw managementError('E_NODE_JOB', '安装作业未返回，请在工作室管理台核对后重试。');
      return result.job;
    });
  }

  async job(id: string): Promise<NodeJob> {
    return this.withGrant(async (token: string): Promise<NodeJob> => {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw managementError('E_NODE_JOB', '作业标识无效。');
      const result = JSON.parse(await this.request('/jobs/' + id, http.RequestMethod.GET, undefined, token)) as JobResponse;
      if (!result.job || result.job.id !== id) throw managementError('E_NODE_JOB', '工作室未返回此作业，请在工作室管理台检查。');
      return result.job;
    });
  }

  private parseAuthorization(raw: string): NodeAuthorization {
    const response = JSON.parse(raw) as AuthorizationResponse;
    const value = response.authorization;
    if (!value || !/^[0-9a-f-]{36}$/i.test(value.id) || value.toolId !== 'codebuddy' ||
        !['starting', 'waiting', 'authorized', 'expired', 'cancelled', 'failed'].includes(value.state) ||
        !Number.isFinite(Date.parse(value.expiresAt)) ||
        (value.authorizationUrl !== undefined && !officialCodeBuddyUrl(value.authorizationUrl)) ||
        (value.profileId !== undefined && !/^[A-Za-z0-9_-]{1,48}$/.test(value.profileId))) {
      throw managementError('E_NODE_AUTH_RESPONSE', '官方授权状态异常，请在工作室管理台检查。');
    }
    return value;
  }

  async startCodeBuddyAuthorization(): Promise<NodeAuthorization> {
    return this.withGrant(async (token: string): Promise<NodeAuthorization> => {
      const body: EmptyPayload = {};
      return this.parseAuthorization(await this.request('/tools/codebuddy/authorization', http.RequestMethod.POST, body, token));
    });
  }

  async authorization(id: string): Promise<NodeAuthorization> {
    return this.withGrant(async (token: string): Promise<NodeAuthorization> => {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw managementError('E_NODE_AUTH_ID', '授权会话标识异常。');
      const value = this.parseAuthorization(await this.request('/authorizations/' + id, http.RequestMethod.GET, undefined, token));
      if (value.id !== id) throw managementError('E_NODE_AUTH_RESPONSE', '授权会话不匹配。');
      return value;
    });
  }

  async cancelAuthorization(id: string): Promise<NodeAuthorization> {
    return this.withGrant(async (token: string): Promise<NodeAuthorization> => {
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw managementError('E_NODE_AUTH_ID', '授权会话标识异常。');
      const value = this.parseAuthorization(await this.request('/authorizations/' + id, http.RequestMethod.DELETE, undefined, token));
      if (value.id !== id) throw managementError('E_NODE_AUTH_RESPONSE', '授权会话不匹配。');
      return value;
    });
  }

  private signingResponse(raw: string, expectedId: string = ''): SigningAuthorization {
    const response = JSON.parse(raw) as SigningAuthorizationResponse;
    const value = response.authorization;
    if (!value || !/^[0-9a-f-]{36}$/i.test(value.id) || (expectedId && value.id !== expectedId) ||
        !['starting', 'waiting', 'authorized', 'expired', 'cancelled', 'failed'].includes(value.state) ||
        !Number.isFinite(Date.parse(value.expiresAt))) throw new Error('E_SIGNING_AUTH_RESPONSE');
    return value;
  }
  async startSigningAuthorization(): Promise<SigningAuthorization> {
    return this.withGrant(async (token: string): Promise<SigningAuthorization> => {
      const body: EmptyPayload = {};
      return this.signingResponse(await this.request('/signing/authorization', http.RequestMethod.POST, body, token));
    });
  }
  async signingAuthorization(id: string): Promise<SigningAuthorization> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('E_SIGNING_AUTH_ID');
    return this.withGrant(async (token: string): Promise<SigningAuthorization> =>
      this.signingResponse(await this.request('/signing/authorization/' + id, http.RequestMethod.GET, undefined, token), id));
  }
  async signingCallback(id: string, value: SigningCallback): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('E_SIGNING_AUTH_ID');
    await this.withGrant(async (token: string): Promise<void> => {
      await this.request('/signing/authorization/' + id + '/callback', http.RequestMethod.POST, value, token);
    });
  }
  async cancelSigningAuthorization(id: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('E_SIGNING_AUTH_ID');
    await this.withGrant(async (token: string): Promise<void> => {
      await this.request('/signing/authorization/' + id, http.RequestMethod.DELETE, undefined, token);
    });
  }

  async testProfile(profileId: string): Promise<ProfileTestResult> {
    return this.withGrant(async (token: string): Promise<ProfileTestResult> => {
      if (!/^[A-Za-z0-9_-]{1,48}$/.test(profileId)) throw managementError('E_NODE_PROFILE', '配置标识异常。');
      const body: TestPayload = { confirmUsage: true };
      // The node allows 180 seconds for a model invocation. Allow time to return its result.
      let raw: string;
      try {
        raw = await this.request('/profiles/' + profileId + '/test', http.RequestMethod.POST, body, token, undefined, 195000);
      } catch (error) {
        if (error instanceof Error && !error.message.startsWith('E_NODE_NETWORK：')) throw error;
        throw managementError('E_NODE_TEST_UNKNOWN', '尚未收到模型验证结果。请刷新工作室状态，查看最近核验时间。');
      }
      const result = JSON.parse(raw) as ProfileTestResult;
      if (!result || typeof result.ready !== 'boolean' || !Number.isFinite(Date.parse(result.checkedAt))) {
        throw managementError('E_NODE_TEST_RESPONSE', '验证结果异常，请在工作室管理台检查。');
      }
      return result;
    });
  }
}
