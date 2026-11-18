import { DEFAULT_DEBUG_PORT, isHdcdRoute, parseDebugPort } from '../model/DebugPort';
import { socket, connection } from '@kit.NetworkKit';
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { wantAgent, common, bundleManager, abilityAccessCtrl } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { TaskSnapshot } from '../model/Conversation';
import { ChatImageReference, validImageReference } from '../model/ChatAttachments';
import { WorkspaceArgs, WorkspaceResult, WorkspaceError } from '../model/Workspace';
import { validWorkspaceOperation, validActionErrorTarget } from '../model/WorkspaceProtocol';
import { BackgroundDiagnostics } from './BackgroundDiagnostics';
import { heartbeatExpired, foregroundProbeExpired, foregroundProbeDecision, nextReconnectDelay,
  HEARTBEAT_INTERVAL_MS, FOREGROUND_PROBE_TIMEOUT_MS } from '../model/ConnectionPolicy';
import { PendingByteBudget } from '../model/PendingByteBudget';
import { RequestOutcomeGuard } from '../model/RequestOutbox';

const TAG = 'HDC_TUNNEL';
interface DeviceDescription { name: string; model: string; }
function currentDeviceDescription(): DeviceDescription {
  return { name: deviceInfo.marketName || deviceInfo.productModel || '未命名设备', model: deviceInfo.productModel };
}

export interface LogEntry {
  text: string;
  ok: boolean;
}
export interface ChatReply {
  requestId: string;
  text: string;
  part: number;
  parts: number;
  errorCode: string;
}
interface WireReply {
  version: number;
  requestId: string;
  text: string;
  part?: number;
  parts?: number;
  errorCode?: string;
}
interface WireRequest {
  attachments?: ChatImageReference[];
  version: number;
  requestId: string;
  text: string;
  kind: string;
  appId?: string;
  sessionId?: string;
}
interface WireWorkspaceRequest { version: number; requestId: string; op: string; args: WorkspaceArgs; }
interface WireWorkspaceResult {
  version: number; requestId: string; op: string; ownerId: string; deviceId: string;
  ok: boolean; data?: Object; error?: WorkspaceError;
}
export interface CourierCredential {
  clientDeviceId?: string;
  version: number;
  credentialId: string;
  token: string;
  ownerId: string;
  deviceId: string;
  role: string;
}
export interface RelayTrust {
  version: number;
  host: string;
  port: number;
  serverName: string;
  ca: string;
  serverCertSha256: string;
}
export interface SyncDone {
  cursor: number;
  offline: boolean;
  socketEpoch: number;
  recoveryEpoch: number;
  online: boolean;
}
export interface ActionError {
  action: string;
  taskId?: string;
  requestId?: string;
  code: string;
  message: string;
}
interface WireActionErrorBody {
  code: string;
  message: string;
}
interface WireActionError {
  version: number;
  action: string;
  taskId?: string;
  requestId?: string;
  ownerId: string;
  deviceId: string;
  error: WireActionErrorBody;
}
interface CloudFrame {
  payload: string | ArrayBuffer;
  bytes: number;
  isData: boolean;
}
const DOMAIN = 0x0000;
const MAX_FRAME = 24576;
const MAX_HDCD_SESSIONS = 8;
const MAX_SID_PENDING = 256 * 1024;
const MAX_TUNNEL_PENDING = 1024 * 1024;
const MAX_CONTROL_RESERVE = 64 * 1024;

export class TunnelService {
  static readonly CLOUD_HOST: string = '';
  static readonly CLOUD_PORT: number = 0;
  private static shared?: TunnelService;

  static getShared(): TunnelService {
    const existing = TunnelService.shared;
    if (existing) return existing;
    const service = new TunnelService();
    TunnelService.shared = service;
    return service;
  }

  private cloud?: socket.TLSSocket;
  private trust?: RelayTrust;
  private credential?: CourierCredential;
  private pairingCode: string = '';
  private pairOwnerId: string = '';
  private pairDeviceId: string = '';
  private beforePairSend?: () => Promise<void>;
  private pairingAttempted: boolean = false;
  private cloudVerified: boolean = false;
  private foremanReady: boolean = false;
  private syncCursor: number = 0;
  private socketEpoch: number = 0;
  private recoveryEpoch: number = 0;
  private requestOutcome: RequestOutcomeGuard = new RequestOutcomeGuard();
  private hdcdMap: Map<string, socket.TCPSocket> = new Map();
  private rxbuf: Uint8Array = new Uint8Array(0);
  private connected: boolean = false;
  private connectionIssue: string = '';
  private connectionPhase: string = '';
  private running: boolean = false;
  private keepTimer: number = -1;
  private foregroundProbeTimer: number = -1;
  private foregroundDeferTimer: number = -1;
  private foregroundDeferStarted: number = 0;
  private foregroundProbeStarted: number = 0;
  private foregroundProbePongCount: number = 0;
  private pongCount: number = 0;
  private lastPong: number = 0;
  private reconnectDelay: number = 2000;
  private initialTlsRetries: number = 0;
  private bgFailedLogged: boolean = false;
  private cloudQueue: CloudFrame[] = [];
  private cloudSending: boolean = false;
  private cloudDataBudget: PendingByteBudget = new PendingByteBudget(MAX_TUNNEL_PENDING, MAX_TUNNEL_PENDING);
  private cloudTotalBudget: PendingByteBudget = new PendingByteBudget(
    MAX_TUNNEL_PENDING + MAX_CONTROL_RESERVE, MAX_TUNNEL_PENDING + MAX_CONTROL_RESERVE);
  private sendQueues: Map<string, ArrayBuffer[]> = new Map();
  private sendingSids: Set<string> = new Set();
  private hdcdBudget: PendingByteBudget = new PendingByteBudget(MAX_SID_PENDING, MAX_TUNNEL_PENDING);
  private netConn?: connection.NetConnection;
  private reconnecting: boolean = false;
  private cloudHost: string = TunnelService.CLOUD_HOST;
  private cloudPort: number = TunnelService.CLOUD_PORT;
  private debugPort: number = DEFAULT_DEBUG_PORT;
  onChatReply: (() => void) | undefined = undefined;
  onTask: (() => void) | undefined = undefined;
  onContentChanged: (() => void) | undefined = undefined;
  onWorkspace: (() => void) | undefined = undefined;
  onPairing: (() => void) | undefined = undefined;
  pendingTasks: TaskSnapshot[] = [];
  pendingWorkspace: WorkspaceResult[] = [];
  pendingPairings: CourierCredential[] = [];
  pendingSyncDone: SyncDone[] = [];
  pendingActionErrors: ActionError[] = [];
  private reconnectTimer: number = -1;
  private backgroundDiagnostics: BackgroundDiagnostics = new BackgroundDiagnostics();
  private systemBackgroundGranted: boolean = false;

  getBackgroundStatus(): string {
    return (this.systemBackgroundGranted ? '系统后台权限已授予；' : '系统后台权限未授予，锁屏后可能暂停；') +
      this.backgroundDiagnostics.getStatus();
  }
  getBackgroundRevision(): number { return this.backgroundDiagnostics.getRevision(); }
  getBackgroundHistory(): string[] { return this.backgroundDiagnostics.getRecent(); }
  getBackgroundDiagnosticBytes(): number { return this.backgroundDiagnostics.getPayloadBytes(); }

  noteAbilityBackground(context: common.UIAbilityContext): void {
    this.backgroundDiagnostics.initialize(context).then(() => {
      this.backgroundDiagnostics.record('abilityBackground');
      this.backgroundDiagnostics.refresh(context);
    }).catch(() => {});
  }

  noteAbilityDestroy(context: common.UIAbilityContext): void {
    this.backgroundDiagnostics.initialize(context).then(() => {
      this.backgroundDiagnostics.record('abilityDestroy');
    }).catch(() => {});
  }

  noteAbilityForeground(context: common.UIAbilityContext): void {
    this.backgroundDiagnostics.initialize(context).then(() => {
      this.backgroundDiagnostics.record('abilityForeground');
      this.backgroundDiagnostics.refresh(context);
    }).catch(() => {});
    if (!this.running) return;
    if (this.connected && this.cloud && this.cloudVerified) {
      this.probeForeground();
    } else {
      this.failCloud('E_RELAY_FOREGROUND：返回长庚开物后重新检查安全连接。');
      this.reconnectNow();
    }
  }

  private probeForeground(): void {
    if (!this.connected || !this.cloud || !this.cloudVerified) return;
    const decision = foregroundProbeDecision(this.cloudQueue.length, this.cloudSending,
      this.foregroundDeferStarted ? Date.now() - this.foregroundDeferStarted : 0);
    if (decision !== 'probe') {
      if (!this.foregroundDeferStarted) this.foregroundDeferStarted = Date.now();
      if (decision === 'reconnect') {
        this.failCloud('E_RELAY_FOREGROUND：传输期间连接长时间无响应，正在重新连接。');
        this.reconnectNow();
        return;
      }
      if (this.foregroundDeferTimer < 0) this.foregroundDeferTimer = setTimeout(() => {
        this.foregroundDeferTimer = -1;
        this.probeForeground();
      }, 2000);
      return;
    }
    this.clearForegroundProbe();
    const tcp = this.cloud;
    this.foregroundProbeStarted = Date.now();
    this.foregroundProbePongCount = this.pongCount;
    this.sendLine('PING');
    this.foregroundProbeTimer = setTimeout(() => {
      this.foregroundProbeTimer = -1;
      if (this.cloud === tcp && this.running && this.connected &&
          foregroundProbeExpired(this.foregroundProbePongCount, this.pongCount)) {
        this.failCloud('E_RELAY_FOREGROUND：连接未响应，正在重新连接。');
        this.reconnectNow();
      }
    }, FOREGROUND_PROBE_TIMEOUT_MS);
  }

  private clearForegroundProbe(): void {
    if (this.foregroundProbeTimer >= 0) clearTimeout(this.foregroundProbeTimer);
    if (this.foregroundDeferTimer >= 0) clearTimeout(this.foregroundDeferTimer);
    this.foregroundProbeTimer = -1;
    this.foregroundDeferTimer = -1;
    this.foregroundDeferStarted = 0;
    this.foregroundProbeStarted = 0;
  }

  private reconnectNow(): void {
    if (!this.running || this.connected || this.cloud) return;
    if (this.reconnectTimer >= 0) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = -1;
    this.reconnecting = false;
    this.connectCloud();
  }

  setServer(host: string, port: number): void {
    this.cloudHost = host;
    this.cloudPort = port;
  }

  setDebugPort(port: number): void {
    this.debugPort = parseDebugPort(String(port));
  }

  setCredential(credential?: CourierCredential): void { this.credential = credential; }
  setConfirmedTrust(value: RelayTrust): void {
    if (this.running || this.cloud || this.connected || !value || value.version!==2 ||
        !value.host || !value.serverName || !Number.isInteger(value.port) || value.port<1 || value.port>65535 ||
        !value.ca.includes('-----BEGIN CERTIFICATE-----') || !/^[a-f0-9]{64}$/.test(value.serverCertSha256))
      throw new Error('E_NODE_TRUST');
    this.trust=value;this.cloudHost=value.host;this.cloudPort=value.port;
  }
  getClientDeviceId(): string { return this.credential?.clientDeviceId || this.credential?.deviceId || ''; }
  hasCredential(): boolean { return this.credential !== undefined; }
  libraryScope(): string {
    return this.credential ? this.cloudHost + ':' + this.cloudPort.toString() + ':' +
      (this.trust?.serverCertSha256 || '') + ':' + this.credential.ownerId + ':' + this.credential.deviceId +
      (this.credential.clientDeviceId && this.credential.clientDeviceId !== this.credential.deviceId ? ':' + this.credential.clientDeviceId : '') : '';
  }
  setPairingTicket(code: string, ownerId: string, deviceId: string,
                   beforeSend: () => Promise<void>): void {
    const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
    if (!/^[A-Za-z0-9_-]{43}$/.test(code) || !id.test(ownerId) || !id.test(deviceId)) {
      throw new Error('E_TICKET_FORMAT');
    }
    if (this.pairingCode !== code) this.pairingAttempted = false;
    this.pairingCode = code;
    this.pairOwnerId = ownerId;
    this.pairDeviceId = deviceId;
    this.beforePairSend = beforeSend;
  }
  setSyncCursor(cursor: number): void { if (Number.isSafeInteger(cursor) && cursor >= 0) this.syncCursor = cursor; }
  getSocketEpoch(): number { return this.socketEpoch; }
  getRecoveryEpoch(): number { return this.recoveryEpoch; }
  watchRequest(requestId: string): void {
    this.requestOutcome.watch(requestId);
    if (requestId && (this.pendingTasks.some(item => item.requestId === requestId) ||
        this.pendingReplies.some(item => item.requestId === requestId) ||
        this.pendingActionErrors.some(item => item.action === 'improve' && item.requestId === requestId))) {
      this.requestOutcome.observe(requestId);
    }
  }
  hasObservedRequestResult(requestId: string): boolean { return this.requestOutcome.hasResult(requestId); }
  requestSync(): boolean {
    if (!this.connected || !this.cloud || !this.cloudVerified) return false;
    this.sendLine('SYNC ' + JSON.stringify({ version: 1, afterSeq: this.syncCursor }));
    return true;
  }
  isForemanReady(): boolean { return this.connected && this.foremanReady; }
  acknowledge(cursor: number): void {
    if (this.connected && Number.isSafeInteger(cursor) && cursor >= 0) this.sendLine('ACK ' + JSON.stringify({ version: 1, cursor }));
  }
  completePairing(credential: CourierCredential): void {
    if (!this.cloud || !this.cloudVerified || this.connected || !this.validCredential(credential)) return;
    this.credential = credential;
    this.pairingCode = '';
    this.pairOwnerId = '';
    this.pairDeviceId = '';
    this.beforePairSend = undefined;
    this.sendLine('AUTH ' + JSON.stringify({ version: 2, credentialId: credential.credentialId, token: credential.token,
      deviceInfo: currentDeviceDescription() }));
  }

  sendChat(text: string, requestId: string, appId: string = '', sessionId: string = '', attachments: ChatImageReference[] = []): boolean {
    if (!this.cloud || !this.connected) return false;
    if (appId && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(appId)) return false;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sessionId || 'default')) return false;
    const request: WireRequest = { version: 2, requestId: requestId, text: text, kind: 'chat' };
    if (attachments.length) {
      if (attachments.length > 3 || !attachments.every(validImageReference)) return false;
      request.attachments = attachments;
    }
    if (appId) request.appId = appId;
    if (sessionId) request.sessionId = sessionId;
    if (!this.sendLine('CHAT ' + JSON.stringify(request))) return false;
    this.log('需求已发送，等待工厂持久化受理', true);
    return true;
  }
  sendWorkspace(op: string, args: WorkspaceArgs, requestId: string): boolean {
    if (!this.cloud || !this.connected || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(requestId) ||
        !validWorkspaceOperation(op)) return false;
    const request: WireWorkspaceRequest = { version: 1, requestId: requestId, op: op, args: args };
    const payload = JSON.stringify(request);
    if (payload.length > 18000) return false;
    return this.sendLine('WORKSPACE ' + payload);
  }
  sendResume(taskId: string): boolean {
    if (!this.cloud || !this.connected || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskId)) return false;
    return this.sendLine('RESUME ' + JSON.stringify({ version: 1, taskId: taskId }));
  }
  onLog: (() => void) | undefined = undefined;
  onState: (() => void) | undefined = undefined;
  pendingLogs: LogEntry[] = [];
  pendingReplies: ChatReply[] = [];

  isRunning(): boolean {
    return this.running;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getConnectionIssue(): string {
    return this.connectionIssue;
  }

  getConnectionPhase(): string {
    return this.connectionPhase;
  }

  private phase(value: string): void {
    this.connectionPhase = value;
    this.state();
  }

  sessionCount(): number {
    return this.hdcdMap.size;
  }

  private log(text: string, ok: boolean): void {
    hilog.info(DOMAIN, TAG, '%{public}s', text);
    this.pendingLogs.push({ text: text, ok: ok });
    if (this.pendingLogs.length > 100) this.pendingLogs.shift();
    if (this.onLog) {
      this.onLog();
    }
  }

  private state(): void {
    if (this.onState) {
      this.onState();
    }
  }

  private encoder: util.TextEncoder = new util.TextEncoder();
  private decoder: util.TextDecoder = new util.TextDecoder('utf-8');

  private strBytes(s: string): Uint8Array {
    return this.encoder.encodeInto(s);
  }

  private bytesStr(b: Uint8Array): string {
    return this.decoder.decodeToString(b);
  }

  private validCredential(value: CourierCredential): boolean {
    const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
    return !!value && typeof value === 'object' && value.version === 2 && value.role === 'courier' &&
      typeof value.credentialId === 'string' && typeof value.ownerId === 'string' &&
      typeof value.deviceId === 'string' && (value.clientDeviceId === undefined || (typeof value.clientDeviceId === 'string' && id.test(value.clientDeviceId))) &&
      id.test(value.credentialId) && id.test(value.ownerId) && id.test(value.deviceId) &&
      typeof value.token === 'string' && value.token.length >= 16 && value.token.length <= 1024;
  }

  async loadTrust(context: common.UIAbilityContext): Promise<RelayTrust> {
    if (this.trust) return this.trust;
    let value: RelayTrust;
    try {
      const bytes = await context.resourceManager.getRawFileContent('relay-trust.json');
      value = JSON.parse(this.bytesStr(bytes)) as RelayTrust;
    } catch {
      throw new Error('E_CONFIG_TRUST：缺少公开信任锚，请安装已配置工厂身份的长庚开物。');
    }
    if (!value || value.version !== 2 || typeof value.host !== 'string' || !value.host ||
        !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 ||
        typeof value.serverName !== 'string' || !value.serverName ||
        typeof value.ca !== 'string' || !value.ca.includes('-----BEGIN CERTIFICATE-----') ||
        !/^[0-9a-fA-F]{64}$/.test(value.serverCertSha256 || '')) {
      throw new Error('E_CONFIG_TRUST：工厂信任配置不完整，请重新安装正确版本。');
    }
    this.trust = value;
    if (!this.cloudHost) this.cloudHost = value.host;
    if (!this.cloudPort) this.cloudPort = value.port;
    return value;
  }

  private async certificateFingerprint(raw: Uint8Array): Promise<string> {
    let der = raw;
    const text = this.bytesStr(raw);
    if (text.includes('-----BEGIN CERTIFICATE-----')) {
      const match = /-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\r\n]+)-----END CERTIFICATE-----/.exec(text);
      if (!match) throw new Error('E_TLS_PIN');
      der = new util.Base64Helper().decodeSync(match[1].replace(/[\r\n]/g, ''));
    }
    try {
      if (!canIUse('SystemCapability.Security.CryptoFramework.MessageDigest')) throw new Error('E_TLS_PIN');
      const md = cryptoFramework.createMd('SHA256');
      await md.update({ data: der });
      this.phase('TLS_SHA_UPDATED');
      const digest = (await md.digest()).data;
      this.phase('TLS_SHA_DIGESTED');
      let hex = '';
      for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
      return hex;
    } catch { throw new Error('E_TLS_PIN'); }
  }

  async start(context: common.UIAbilityContext): Promise<void> {
    if (this.running) {
      return;
    }
    await this.loadTrust(context);
    if (!this.credential && (!this.pairingCode || this.pairingAttempted)) {
      this.connectionIssue = 'E_ENROLLMENT_REQUIRED：等待开发机初始化设备。';
      this.state();
      throw new Error(this.connectionIssue);
    }
    this.initialTlsRetries = 0;
    this.running = true;
    await this.backgroundDiagnostics.initialize(context);
    this.backgroundDiagnostics.onChange = () => this.state();
    this.backgroundDiagnostics.subscribe();
    try {
      const waInfo: wantAgent.WantAgentInfo = {
        wants: [{ bundleName: context.abilityInfo.bundleName, abilityName: 'EntryAbility' }],
        operationType: wantAgent.OperationType.START_ABILITY,
        requestCode: 0,
        wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      };
      const wa = await wantAgent.getWantAgent(waInfo);
      try {
        const info = await bundleManager.getBundleInfoForSelf(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
        const granted = await abilityAccessCtrl.createAtManager().verifyAccessToken(info.appInfo.accessTokenId,
          'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM');
        this.systemBackgroundGranted = granted === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
      } catch { this.systemBackgroundGranted = false; }
      this.backgroundDiagnostics.setMode(this.systemBackgroundGranted ? 'taskKeeping' : 'multiDeviceConnection');
      await backgroundTaskManager.startBackgroundRunning(context, this.systemBackgroundGranted ?
        backgroundTaskManager.BackgroundMode.TASK_KEEPING : backgroundTaskManager.BackgroundMode.MULTI_DEVICE_CONNECTION, wa);
      this.backgroundDiagnostics.record('taskRequested');
      this.backgroundDiagnostics.refresh(context);
      this.log('后台操作已登记，实际持续连接按设备状态核对', true);
    } catch (e) {
      const err = e as BusinessError;
      const code = err.code;
      this.backgroundDiagnostics.record('taskRequestFailed', code);
      if (!this.bgFailedLogged) {
        this.bgFailedLogged = true;
        this.log(`长时操作启动失败 code=${code}（前台仍可用）`, false);
      }
    }
    try {
      const nc = connection.createNetConnection();
      nc.on('netAvailable', () => {
        if (!this.running) return;
        if (this.connected) this.probeForeground();
        else if (!this.cloud) this.reconnectNow();
      });
      nc.on('netLost', () => {
        if (this.running && this.cloud) {
          this.failCloud('E_NETWORK_LOST：网络切换，正在重新连接。');
        }
      });
      nc.register(() => {});
      this.netConn = nc;
    } catch (e) {
      const err = e as BusinessError;
      this.log(`网络监听注册失败 code=${err.code}`, false);
    }
    this.connectCloud();
  }

  async stop(context?: common.UIAbilityContext): Promise<void> {
    if (this.connected) this.recoveryEpoch++;
    this.running = false;
    this.connectionIssue = '';
    if (this.reconnectTimer >= 0) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = -1;
    this.reconnecting = false;
    this.stopKeepAlive();
    this.clearForegroundProbe();
    this.hdcdMap.forEach((sock: socket.TCPSocket) => {
      sock.off('message');
      sock.off('error');
      sock.off('close');
      sock.close().catch(() => {});
    });
    this.hdcdMap.clear();
    this.sendQueues.clear();
    this.sendingSids.clear();
    this.hdcdBudget.reset();
    this.cloudQueue = [];
    this.cloudSending = false;
    this.cloudDataBudget.reset();
    this.cloudTotalBudget.reset();
    if (this.cloud) {
      this.cloud.off('message');
      this.cloud.close().catch(() => {});
      this.cloud = undefined;
    }
    this.connected = false;
    this.cloudVerified = false;
    this.foremanReady = false;
    this.pendingSyncDone = [];
    this.state();
    if (this.netConn) {
      try {
        this.netConn.unregister(() => {});
      } catch (e) {
        // ignore
      }
      this.netConn = undefined;
    }
    if (context) {
      try {
        await backgroundTaskManager.stopBackgroundRunning(context);
      } catch (e) {
        // ignore
      }
    }
    this.log('隧道已停止', false);
  }

  private connectCloud(): void {
    if (!this.running || this.cloud) {
      return;
    }
    if (!this.trust) { this.failCloud('E_CONFIG_TRUST：缺少公开信任锚，连接已停止。', true); return; }
    this.log(`连接工厂 ${this.cloudHost}:${this.cloudPort} …`, true);
    const tcp = socket.constructTLSSocketInstance();
    this.socketEpoch++;
    this.phase('TLS_CREATED');
    this.cloud = tcp;
    this.cloudVerified = false;
    this.rxbuf = new Uint8Array(0);
    tcp.on('connect', () => {
      if (this.cloud === tcp && this.running) this.phase('TLS_CONNECT_EVENT');
    });
    tcp.on('error', (e: BusinessError) => {
      if (this.cloud === tcp && this.running) {
        if (!this.connected && e.code === 2303504) {
          this.failCloud('E_TLS_CA：服务器证书链验证失败，连接已停止。', true);
        } else if (!this.connected) this.failInitialTls('E_TLS_CONNECT');
        else this.failCloud('E_RELAY_CLOSED：连接中断，正在自动重连；请检查工厂服务和网络。');
      }
    });
    try {
      tcp.on('close', () => {
        if (this.cloud === tcp && this.running) {
          if (!this.connected) this.failInitialTls('E_TLS_CONNECT');
          else this.failCloud('E_RELAY_CLOSED：连接已关闭，正在自动重连；请检查工厂服务和网络。');
        }
      });
    } catch (e) {
      const err = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'close 事件不可用 %{public}d', err.code);
    }
    tcp.bind({ address: '0.0.0.0', port: 0, family: 1 }).then(() => {
      this.phase('TLS_BOUND');
      return this.resolveAddress();
    }).then((address: string) => {
      if (!this.running || this.cloud !== tcp) throw new Error('E_CONNECT_CANCELLED');
      this.phase('TLS_CONNECTING');
      return new Promise<void>((resolve, reject) => {
        tcp.connect({ address: { address: address, port: this.cloudPort, family: 1 },
          secureOptions: { ca: this.trust!.ca, protocols: [socket.Protocol.TLSv12, socket.Protocol.TLSv13] },
          timeout: 6000 }, (error: BusinessError) => {
          if (error) reject(error);
          else { this.phase('TLS_CONNECT_CALLBACK'); resolve(); }
        });
      });
    })
      .then(async () => {
        if (!this.running || this.cloud !== tcp) {
          return;
        }
        this.phase('TLS_CONNECT_RETURNED');
        const certificate = await tcp.getRemoteCertificate();
        if (this.cloud !== tcp || !this.running) return;
        this.phase('TLS_CERT_READ');
        if (await this.certificateFingerprint(certificate.data) !== this.trust!.serverCertSha256.toLowerCase()) {
          this.failCloud('E_TLS_PIN：服务器身份不匹配，连接已停止。', true);
          return;
        }
        this.phase('TLS_PIN_OK');
        this.cloudVerified = true;
        this.initialTlsRetries = 0;
        tcp.on('message', (value: socket.SocketMessageInfo) => {
          if (this.cloud === tcp && this.running && this.cloudVerified) {
            this.phase('TLS_MESSAGE');
            this.onCloudData(value.message);
          }
        });
        this.connectionIssue = '';
        this.lastPong = Date.now();
        this.state();
        if (this.credential && this.validCredential(this.credential)) {
          this.sendLine('AUTH ' + JSON.stringify({ version: 2,
            credentialId: this.credential.credentialId, token: this.credential.token,
            deviceInfo: currentDeviceDescription() }));
          this.phase('AUTH_QUEUED');
        } else if (this.pairingCode && !this.pairingAttempted) {
          try {
            if (!this.beforePairSend) throw new Error('E_TICKET_SAVE');
            await this.beforePairSend();
          } catch {
            this.failCloud('E_TICKET_SAVE：无法记录票据发送状态，请检查本机存储。', true);
            return;
          }
          if (this.cloud !== tcp || !this.running) return;
          this.pairingAttempted = true;
          this.sendLine('PAIR ' + JSON.stringify({ version: 2, code: this.pairingCode }));
          this.phase('PAIR_QUEUED');
        } else this.failCloud('E_TICKET_ATTEMPTED：票据已发送，请由开发机核对后重新下发。', true);
      })
      .catch((e: Error) => {
        if (this.cloud !== tcp || !this.running) return;
        const message = e.message;
        const code = (e as BusinessError).code;
        if (message === 'E_DNS_LOOKUP') {
          this.failInitialTls('E_DNS_LOOKUP');
        } else if (message === 'E_DNS_IPV4') {
          this.failInitialTls('E_DNS_IPV4');
        } else if (message === 'E_TLS_PIN') {
          this.failCloud('E_TLS_PIN：无法核对服务器证书，连接已停止。', true);
        } else if (code === 2303504) {
          this.failCloud('E_TLS_CA：服务器证书链验证失败，连接已停止。', true);
        } else {
          this.failInitialTls('E_TLS_CONNECT');
        }
      });
  }

  private async resolveAddress(): Promise<string> {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(this.cloudHost)) return this.cloudHost;
    try {
      const addresses = await connection.getAddressesByName(this.cloudHost);
      for (let index = 0; index < addresses.length; index++) {
        if (addresses[index].address.indexOf(':') < 0) return addresses[index].address;
      }
    } catch (error) {
      throw new Error('E_DNS_LOOKUP');
    }
    throw new Error('E_DNS_IPV4');
  }

  private sendLine(line: string): boolean {
    if (!this.cloud || !this.cloudVerified || this.strBytes(line).length > MAX_FRAME) {
      return false;
    }
    return this.enqueueCloud(line + '\n');
  }

  private sendData(sid: string, body: ArrayBuffer): void {
    if (!this.cloud || !this.connected) {
      return;
    }
    if (body.byteLength > MAX_FRAME) {
      const bytes = new Uint8Array(body);
      for (let offset = 0; offset < bytes.length; offset += MAX_FRAME) {
        const part = bytes.slice(offset, Math.min(offset + MAX_FRAME, bytes.length));
        this.sendData(sid, part.buffer as ArrayBuffer);
      }
      return;
    }
    const head = this.strBytes(`DATA ${sid} ${body.byteLength}\n`);
    const bodyU8 = new Uint8Array(body);
    const total = new Uint8Array(head.length + bodyU8.length);
    total.set(head, 0);
    total.set(bodyU8, head.length);
    this.enqueueCloud(total.buffer as ArrayBuffer, true);
  }

  private enqueueCloud(data: string | ArrayBuffer, isData: boolean = false): boolean {
    const bytes = typeof data === 'string' ? this.strBytes(data).length : data.byteLength;
    if (isData && !this.cloudDataBudget.reserve('data', bytes)) {
      this.failCloud('E_TUNNEL_BACKPRESSURE：工厂读取过慢，设备通道已关闭；请检查网络后重试。');
      return false;
    }
    if (!this.cloudTotalBudget.reserve('all', bytes)) {
      if (isData) this.cloudDataBudget.release('data', bytes);
      this.failCloud('E_TUNNEL_BACKPRESSURE：工厂读取过慢，设备通道已关闭；请检查网络后重试。');
      return false;
    }
    this.cloudQueue.push({ payload: data, bytes: bytes, isData: isData });
    this.pumpCloud();
    return true;
  }

  private pumpCloud(): void {
    if (this.cloudSending || !this.cloud || !this.cloudVerified) {
      return;
    }
    const frame = this.cloudQueue.shift();
    if (!frame) {
      return;
    }
    this.cloudSending = true;
    const tcp = this.cloud;
    this.phase('TLS_SENDING');
    tcp.send(frame.payload).then(() => {
      if (this.cloud !== tcp) return;
      this.cloudTotalBudget.release('all', frame.bytes);
      if (frame.isData) this.cloudDataBudget.release('data', frame.bytes);
      this.phase('TLS_SEND_DONE');
      this.cloudSending = false;
      this.pumpCloud();
    }).catch(() => {
      if (this.cloud !== tcp || !this.running) return;
      this.failCloud('E_RELAY_SEND：发送失败，连接正在恢复；请检查网络后手动重新发送需求。');
    });
  }

  private onCloudData(data: ArrayBuffer): void {
    hilog.info(DOMAIN, TAG, 'onCloudData 收到 %{public}d 字节', data.byteLength);
    if (data.byteLength > 262144 - this.rxbuf.length) {
      this.failCloud('E_WIRE_LIMIT：工厂消息超过限制，连接正在恢复。'); return;
    }
    const chunk = new Uint8Array(data);
    const merged = new Uint8Array(this.rxbuf.length + chunk.length);
    merged.set(this.rxbuf, 0);
    merged.set(chunk, this.rxbuf.length);
    this.rxbuf = merged;
    if (this.rxbuf.length > 262144) { this.failCloud('E_WIRE_LIMIT：工厂消息超过限制，连接正在恢复。'); return; }
    this.processRx();
  }

  private processRx(): void {
    while (true) {
      let nl = -1;
      for (let i = 0; i < this.rxbuf.length; i++) {
        if (this.rxbuf[i] === 0x0A) {
          nl = i;
          break;
        }
      }
      if (nl < 0) {
        if (this.rxbuf.length > MAX_FRAME) this.failCloud('E_WIRE_LIMIT：工厂消息超过限制，连接正在恢复。');
        return;
      }
      if (nl > MAX_FRAME) { this.failCloud('E_WIRE_LIMIT：工厂消息超过限制，连接正在恢复。'); return; }
      const line = this.bytesStr(this.rxbuf.slice(0, nl)).trim();
      const parts = line.split(/\s+/);
      const cmd = parts[0];

      if (cmd === 'DATA') {
        const sid = parts[1] || '';
        const len = parseInt(parts[2] || '0');
        if (!/^s\d+$/.test(sid) || !Number.isInteger(len) || len < 1 || len > MAX_FRAME) {
          this.failCloud('E_WIRE_FORMAT：设备数据格式异常，连接正在恢复。'); return;
        }
        if (this.rxbuf.length < nl + 1 + len) {
          return;
        }
        const body = this.rxbuf.slice(nl + 1, nl + 1 + len);
        this.rxbuf = this.rxbuf.slice(nl + 1 + len);
        const ab = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
        this.forwardToHdcd(sid, ab);
        continue;
      }

      this.rxbuf = this.rxbuf.slice(nl + 1);
      if (cmd === 'SERVER_HELLO') {
        try {
          const hello = JSON.parse(line.slice(13)) as Record<string, number>;
          if (hello.version !== 2) throw new Error('E_HELLO_VERSION');
        } catch {
          this.failCloud('E_AUTH_PROTOCOL：工厂握手版本异常，连接已停止。', true);
          return;
        }
      } else if (cmd === 'AUTH_ERROR') {
        this.receiveAuthError(line.slice(11));
        return;
      } else if (cmd === 'PAIRED') {
        this.receivePaired(line.slice(7));
      } else if (cmd === 'AUTH_OK') {
        this.receiveAuthOk(line.slice(8));
      } else if (cmd === 'STATUS') {
        this.receiveStatus(line.slice(7));
      } else if (cmd === 'TASK') {
        this.receiveTask(line.slice(5));
      } else if (cmd === 'WORKSPACE_CHANGED') {
        if (this.onContentChanged) this.onContentChanged();
      } else if (cmd === 'WORKSPACE_RESULT') {
        this.receiveWorkspace(line.slice(17));
      } else if (cmd === 'ACTION_ERROR') {
        this.receiveActionError(line.slice(13));
      } else if (cmd === 'SYNC_DONE') {
        this.receiveSyncDone(line.slice(10));
      } else if (!this.connected) {
        this.failCloud('E_AUTH_PROTOCOL：工厂鉴权响应异常，连接已停止。', true);
        return;
      } else if (cmd === 'OPEN') {
        if (!isHdcdRoute(parts[2]) || !/^s\d+$/.test(parts[1] || '')) {
          this.failCloud('E_DEVICE_ROUTE：设备调试目标异常，连接已停止。', true); return;
        }
        this.openHdcd(parts[1] || '');
      } else if (cmd === 'CLOSE') {
        this.closeHdcd(parts[1] || '', false);
      } else if (cmd === 'PING') {
        this.sendLine('PONG');
      } else if (cmd === 'PONG') {
        this.lastPong = Date.now();
        this.pongCount++;
        if (this.foregroundProbeStarted > 0 && this.pongCount > this.foregroundProbePongCount) {
          this.clearForegroundProbe();
        }
      } else if (cmd === 'CHAT-REPLY') {
        this.receiveChat(line.slice(11));
      }
    }
  }

  private receivePaired(text: string): void {
    try {
      const credential = JSON.parse(text) as CourierCredential;
      if (!this.validCredential(credential) || !this.pairingCode || !this.pairingAttempted ||
          credential.ownerId !== this.pairOwnerId || credential.deviceId !== this.pairDeviceId) {
        throw new Error('E_PAIR_FORMAT');
      }
      this.phase('PAIRED_RECEIVED');
      this.pendingPairings.push(credential);
      if (this.onPairing) this.onPairing();
    } catch {
      this.failCloud('E_PAIR_FORMAT：票据作用域与配对结果不一致，请由开发机重新下发。', true);
    }
  }

  private receiveAuthOk(text: string): void {
    try {
      const value = JSON.parse(text) as Record<string, Object>;
      const credential = this.credential;
      if (!credential || value.version !== 2 || value.role !== 'courier' ||
          value.ownerId !== credential.ownerId || value.deviceId !== credential.deviceId ||
          typeof value.foremanReady !== 'boolean') throw new Error('E_AUTH_IDENTITY');
      this.connected = true;
      this.foremanReady = value.foremanReady as boolean;
      this.connectionIssue = '';
      this.reconnectDelay = 2000;
      this.lastPong = Date.now();
      this.startKeepAlive();
      this.requestSync();
      this.state();
      this.log('设备已安全连接，正在同步工厂操作', true);
    } catch {
      this.failCloud('E_AUTH_IDENTITY：工厂身份与本机配对不一致，连接已停止。', true);
    }
  }

  private receiveAuthError(text: string): void {
    let code = 'E_AUTH_INVALID';
    try {
      const value = JSON.parse(text) as Record<string, string>;
      if (/^E_[A-Z0-9_]{1,60}$/.test(value.code || '')) code = value.code;
    } catch {}
    this.failCloud(`${code}：票据或凭证无效、过期或被撤销。请由开发机重新下发票据。`, true);
  }

  private receiveStatus(text: string): void {
    if (!this.connected) return;
    try {
      const value = JSON.parse(text) as Record<string, boolean>;
      if (typeof value.foremanReady !== 'boolean') return;
      if (this.foremanReady && !value.foremanReady) this.recoveryEpoch++;
      const becameReady = !this.foremanReady && value.foremanReady;
      this.foremanReady = value.foremanReady;
      this.state();
      if (becameReady) this.requestSync();
    } catch {}
  }

  private receiveWorkspace(text: string): void {
    if (!this.connected || !this.credential || text.length > 24000) return;
    try {
      const value = JSON.parse(text) as WireWorkspaceResult;
      if (value.version !== 1 || value.ownerId !== this.credential.ownerId ||
          value.deviceId !== this.credential.deviceId || typeof value.ok !== 'boolean' ||
          typeof value.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.requestId) ||
          typeof value.op !== 'string' || !validWorkspaceOperation(value.op))
        throw new Error('E_WORKSPACE_FORMAT');
      if (!value.ok && (!value.error || !/^E_[A-Z0-9_]{1,60}$/.test(value.error.code) ||
          typeof value.error.message !== 'string')) throw new Error('E_WORKSPACE_FORMAT');
      if (this.pendingWorkspace.length >= 100) throw new Error('E_WORKSPACE_BUFFER');
      const result: WorkspaceResult = { version: 1, requestId: value.requestId, op: value.op, ok: value.ok };
      if (value.ok) result.data = JSON.stringify(value.data || {});
      else result.error = { code: value.error!.code, message: value.error!.message.slice(0, 240) };
      this.pendingWorkspace.push(result);
      if (this.onWorkspace) this.onWorkspace();
    } catch { this.failCloud('E_WORKSPACE_FORMAT：工作台响应异常，请重新连接后刷新。'); }
  }

  private receiveTask(text: string): void {
    if (!this.connected || !this.credential) return;
    try {
      const task = JSON.parse(text) as TaskSnapshot;
      if (task.version !== 1 || task.ownerId !== this.credential.ownerId ||
          task.deviceId !== this.credential.deviceId || !task.requestId || !task.taskId ||
          !Number.isSafeInteger(task.seq) || task.seq < 1) throw new Error('E_TASK_FORMAT');
      this.requestOutcome.observe(task.requestId);
      this.pendingTasks.push(task);
      if (this.onTask) this.onTask();
    } catch { this.failCloud('E_TASK_FORMAT：工厂操作快照异常，连接正在恢复。'); }
  }

  private receiveActionError(text: string): void {
    if (!this.connected || !this.credential) return;
    try {
      const value = JSON.parse(text) as WireActionError;
      if (value.version !== 1 || !validActionErrorTarget(value.action, value.requestId, value.taskId) ||
          value.ownerId !== this.credential.ownerId || value.deviceId !== this.credential.deviceId ||
          !value.error || typeof value.error.code !== 'string' ||
          !/^E_[A-Z0-9_]{1,60}$/.test(value.error.code) || typeof value.error.message !== 'string') {
        throw new Error('E_ACTION_FORMAT');
      }
      this.pendingActionErrors.push({ action: value.action, taskId: value.taskId,
        requestId: value.requestId, code: value.error.code,
        message: value.error.message.slice(0, 200) });
      if ((value.action === 'improve' || value.action === 'chat') && value.requestId) this.requestOutcome.observe(value.requestId);
      if (this.onTask) this.onTask();
    } catch {
      this.failCloud('E_ACTION_FORMAT：工厂操作响应作用域或格式异常，连接已停止。', true);
    }
  }

  private receiveSyncDone(text: string): void {
    if (!this.connected || !this.credential) return;
    try {
      const value = JSON.parse(text) as Record<string, Object>;
      if (!Number.isSafeInteger(value.cursor) || (value.cursor as number) < 0) return;
      if (value.offline !== true && (value.ownerId !== this.credential.ownerId ||
          value.deviceId !== this.credential.deviceId)) return;
      const done: SyncDone = { cursor: value.cursor as number, offline: value.offline === true,
        socketEpoch: this.socketEpoch, recoveryEpoch: this.recoveryEpoch, online: this.foremanReady };
      this.pendingSyncDone.push(done);
      if (this.onTask) this.onTask();
    } catch {}
  }

  private receiveChat(text: string): void {
    let reply: ChatReply;
    if (text.startsWith('{')) {
      try {
        const value: WireReply = JSON.parse(text) as WireReply;
        if (value.version !== 1 || typeof value.requestId !== 'string' || !value.requestId || typeof value.text !== 'string') {
          this.log('E_REPLY_FORMAT：回复格式不正确，请检查工厂执行端版本', false);
          return;
        }
        if (!value.errorCode || !/^E_[A-Z0-9_]{1,60}$/.test(value.errorCode)) return;
        reply = { requestId: value.requestId, text: value.text,
          part: value.part === undefined ? 0 : value.part,
          parts: value.parts === undefined ? 1 : value.parts,
          errorCode: value.errorCode || '' };
      } catch (error) {
        this.log('E_REPLY_FORMAT：无法解析回复，请检查工厂执行端', false);
        return;
      }
    } else {
      this.log('E_EXECUTOR_VERSION：旧回复没有需求标识，已忽略。', false);
      return;
    }
    this.requestOutcome.observe(reply.requestId);
    this.pendingReplies.push(reply);
    if (this.pendingReplies.length > 256) this.pendingReplies.shift();
    if (this.onChatReply) this.onChatReply();
  }

  private openHdcd(sid: string): void {
    if (!this.connected) return;
    if (this.hdcdMap.has(sid)) {
      this.log('E_SESSION_DUPLICATE：重复的设备会话已关闭。', false);
      this.closeHdcd(sid, true);
      return;
    }
    if (this.hdcdMap.size >= MAX_HDCD_SESSIONS) {
      this.log('E_SESSION_LIMIT：设备会话过多，已拒绝新连接。', false);
      this.sendLine(`CLOSE ${sid}`);
      return;
    }
    this.log(`会话 ${sid}: 连接本机 hdcd :${this.debugPort}`, true);
    const tcp = socket.constructTCPSocketInstance();
    this.hdcdMap.set(sid, tcp);
    tcp.on('message', (value: socket.SocketMessageInfo) => {
      if (this.hdcdMap.get(sid) === tcp && this.connected) this.sendData(sid, value.message);
    });
    tcp.on('error', (error: BusinessError) => {
      if (this.hdcdMap.get(sid) !== tcp) return;
      this.log(`会话 ${sid}: 本机连接异常 code=${error.code}`, false);
      this.closeHdcd(sid, true);
    });
    tcp.on('close', () => {
      if (this.hdcdMap.get(sid) !== tcp) return;
      this.closeHdcd(sid, true);
    });
    tcp.connect({
      address: { address: '127.0.0.1', port: this.debugPort, family: 1 },
      timeout: 5000
    })
      .then(() => {
        if (this.hdcdMap.get(sid) !== tcp || !this.connected) {
          return;
        }
        this.sendLine(`READY ${sid}`);
        this.state();
        this.log(`会话 ${sid}: hdcd 已连接`, true);
      })
      .catch((e: BusinessError) => {
        if (this.hdcdMap.get(sid) !== tcp) return;
        this.log(`会话 ${sid}: hdcd 连接失败 code=${e.code}`, false);
        this.closeHdcd(sid, true);
      });
  }

  private closeHdcd(sid: string, notify: boolean): void {
    const sock = this.hdcdMap.get(sid);
    if (sock) {
      this.hdcdMap.delete(sid);
      this.sendQueues.delete(sid);
      this.sendingSids.delete(sid);
      this.hdcdBudget.clearStream(sid);
      sock.off('message');
      sock.off('error');
      sock.off('close');
      sock.close().catch(() => {});
      if (notify) {
        this.sendLine(`CLOSE ${sid}`);
      }
      this.state();
      this.log(`会话 ${sid} 已关闭`, false);
    }
  }

  private forwardToHdcd(sid: string, data: ArrayBuffer): void {
    const sock = this.hdcdMap.get(sid);
    if (!sock) {
      return;
    }
    if (!this.hdcdBudget.reserve(sid, data.byteLength)) {
      this.log('E_HDCD_BACKPRESSURE：设备读取过慢，会话已关闭。', false);
      this.closeHdcd(sid, true);
      return;
    }
    let queue = this.sendQueues.get(sid);
    if (!queue) {
      queue = [];
      this.sendQueues.set(sid, queue);
    }
    const bytes = new Uint8Array(data);
    for (let offset = 0; offset < bytes.length; offset += MAX_FRAME) {
      const part = bytes.slice(offset, Math.min(offset + MAX_FRAME, bytes.length));
      queue.push(part.buffer as ArrayBuffer);
    }
    this.pumpQueue(sid);
  }

  private pumpQueue(sid: string): void {
    if (this.sendingSids.has(sid)) {
      return;
    }
    const queue = this.sendQueues.get(sid);
    const sock = this.hdcdMap.get(sid);
    if (!queue || queue.length === 0 || !sock) {
      return;
    }
    const data = queue.shift();
    if (!data) {
      return;
    }
    this.sendingSids.add(sid);
    sock.send({ data: data }).then(() => {
      if (this.hdcdMap.get(sid) !== sock) return;
      this.hdcdBudget.release(sid, data.byteLength);
      this.sendingSids.delete(sid);
      this.pumpQueue(sid);
    }).catch((e: BusinessError) => {
      if (this.hdcdMap.get(sid) !== sock) return;
      this.sendingSids.delete(sid);
      this.log(`会话 ${sid}: 转发失败 code=${e.code}`, false);
      this.closeHdcd(sid, true);
    });
  }

  private startKeepAlive(): void {
    if (this.keepTimer >= 0) {
      return;
    }
    this.keepTimer = setInterval(() => {
      if (!this.running || !this.connected) {
        return;
      }
      this.sendLine('PING');
      if (heartbeatExpired(Date.now(), this.lastPong)) {
        this.failCloud('E_RELAY_HEARTBEAT：连接心跳超时，正在自动重连；请检查网络和工厂服务。');
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopKeepAlive(): void {
    if (this.keepTimer >= 0) {
      clearInterval(this.keepTimer);
      this.keepTimer = -1;
    }
  }

  private failInitialTls(code: string): void {
    if (this.credential) {
      this.failCloud(code + '：安全连接暂不可用，正在自动重连；请检查网络与工厂服务。');
      return;
    }
    if (this.pairingAttempted) {
      this.failCloud('E_TICKET_UNCERTAIN：票据发送后连接中断，请由开发机核对后重新下发。', true);
      return;
    }
    const delays = [1000, 2000, 4000, 8000, 15000];
    if (this.initialTlsRetries >= delays.length) {
      this.failCloud('E_TLS_RETRY_EXHAUSTED：安全连接仍不可用；请检查工厂TLS入口后手动连接。', true);
      return;
    }
    const delay = delays[this.initialTlsRetries];
    this.initialTlsRetries++;
    this.failCloud(code + '：安全连接暂不可用，' + Math.floor(delay / 1000) +
      '秒后重试（' + this.initialTlsRetries + '/5）；票据尚未发送。', false, delay);
  }

  private failCloud(issue: string, permanent: boolean = false, retryDelay?: number): void {
    if (this.pairingAttempted && !this.credential && !permanent) {
      issue = 'E_TICKET_UNCERTAIN：票据发送后连接中断，请由开发机核对后重新下发。';
      permanent = true;
    }
    if (this.connected) this.recoveryEpoch++;
    this.connectionIssue = issue;
    this.connected = false;
    this.cloudVerified = false;
    this.foremanReady = false;
    this.pendingSyncDone = [];
    this.log(issue, false);
    this.clearForegroundProbe();
    this.teardownCloud();
    if (permanent) { this.running = false; this.stopKeepAlive(); }
    else this.scheduleReconnect(retryDelay);
  }

  private teardownCloud(): void {
    this.hdcdMap.forEach((sock: socket.TCPSocket) => {
      sock.off('message');
      sock.off('error');
      sock.off('close');
      sock.close().catch(() => {});
    });
    this.hdcdMap.clear();
    this.sendQueues.clear();
    this.sendingSids.clear();
    this.hdcdBudget.reset();
    if (this.cloud) {
      this.cloud.off('message');
      this.cloud.close().catch(() => {});
      this.cloud = undefined;
    }
    this.cloudSending = false;
    this.cloudQueue = [];
    this.cloudDataBudget.reset();
    this.cloudTotalBudget.reset();
    this.rxbuf = new Uint8Array(0);
    this.state();
  }

  private scheduleReconnect(overrideDelay?: number): void {
    if (this.reconnecting) {
      return;
    }
    this.reconnecting = true;
    const delay = overrideDelay === undefined ? this.reconnectDelay : overrideDelay;
    if (overrideDelay === undefined) this.reconnectDelay = nextReconnectDelay(this.reconnectDelay);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = -1;
      this.reconnecting = false;
      if (this.running && !this.connected) {
        this.connectCloud();
      }
    }, delay);
  }
}
