import type { ChatImageDraft, ChatImageReference } from './ChatAttachments';
import { validImageDraft, validImageReference } from './ChatAttachments';

export interface ApplicationOperation {
  taskId: string;
  appId: string;
  kind: string;
  state?: string;
  stage?: string;
  summary?: string;
  errorCode?: string;
  seq?: number;
}

export interface ChatMessage {
  images?: ChatImageDraft[];
  id: string;
  requestId: string;
  role: string;
  text: string;
  time: string;
  status: string;
  revision: number;
  taskId?: string;
  stage?: string;
  serverSeq?: number;
  errorCode?: string;
  deliveryResumable?: boolean;
  resumePending?: boolean;
  actionError?: string;
  canImprove?: boolean;
  baseTaskId?: string;
  bundleName?: string;
  versionCode?: number;
  superseded?: boolean;
  appId?: string;
  sessionId?: string;
  kind?: string;
  summaryTruncated?: boolean;
  requestTruncated?: boolean;
  referenceName?: string;
  operations?: ApplicationOperation[];
}

export interface TaskSnapshot {
  originDeviceId?: string;
  attachments?: ChatImageReference[];
  version: number;
  ownerId: string;
  deviceId: string;
  taskId: string;
  requestId: string;
  text: string;
  seq: number;
  state: string;
  stage: string;
  summary?: string;
  error?: { code: string; message: string };
  bundleName?: string;
  versionCode?: number;
  versionName?: string;
  deliveryResumable?: boolean;
  artifactReady?: boolean;
  canImprove?: boolean;
  appId?: string;
  sessionId?: string;
  kind?: string;
  summaryTruncated?: boolean;
  operations?: ApplicationOperation[];
}

export interface ResumeAttemptToken {
  taskId: string;
  token: number;
}

interface InstalledVersion {
  bundleName: string;
  versionCode: number;
}

interface SavedConversation {
  version: number;
  messages: ChatMessage[];
  installedVersions: InstalledVersion[];
  deletedSessionIds?: string[];
}

interface ResumeAttempt {
  token: number;
  sentRecoveryEpoch: number;
}

const STAGES: Record<string, string> = {
  queued: '排队中', preparing: '准备工程', generating: '生成源码', checking: '检查文件',
  building: '构建应用', signing: '校验签名', transferring: '传输安装包',
  installing: '安装到手机', verifying: '核对实际版本', repairing: '修正编译问题',
  resume_queued: '等待继续交付', succeeded: '已完成',
  failed: '未完成', interrupted: '执行中断', cancelled: '已取消', waiting_configuration: '等待完成配置', discussing: '讨论需求',
  signing_identity: '准备独立签名', building_identity: '初始化应用工程', verifying_identity: '核验应用身份',
  searching_sources: '搜索应用来源', resolving_source: '核对仓库版本', adding_source: '加入我的收藏'
};

export function stageLabel(stage: string): string { return STAGES[stage] || '处理中'; }
function safeCode(value: string): string { return /^E_[A-Z0-9_]{1,60}$/.test(value) ? value : 'E_TASK_FAILED'; }

function operationReceipts(values: ApplicationOperation[] | undefined): ApplicationOperation[] {
  if (!Array.isArray(values)) return [];
  return values.slice(0, 1).filter(item => !!item &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.taskId || '') &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.appId || '') &&
    ['create', 'improve'].indexOf(item.kind) >= 0).map(item => ({
      taskId: item.taskId, appId: item.appId, kind: item.kind,
      state: item.state, stage: item.stage, summary: item.summary?.slice(0, 2000),
      errorCode: item.errorCode ? safeCode(item.errorCode) : undefined, seq: item.seq
    }));
}

function display(snapshot: TaskSnapshot): string {
  if (snapshot.state === 'waiting_download') return '安装包已准备好。请到配置管理 → 安装包管理查看下载进度，校验完成后点击安装。';
  if (snapshot.state === 'waiting_configuration') return '任务已保留，等待完成工作室或设备配置；完成后可在任务详情继续。';
  if (snapshot.state === 'cancelled') return '任务已取消，未继续执行安装。';
  if (snapshot.state === 'succeeded') {
    if (snapshot.kind === 'chat') return snapshot.summary || '讨论已完成。';
    const version = snapshot.versionName ? `（版本 ${snapshot.versionName}）` : '';
    return (snapshot.summary || '应用已安装并完成实际版本核对。') + version;
  }
  if (snapshot.state === 'failed' || snapshot.state === 'interrupted') {
    const code = safeCode(snapshot.error?.code || (snapshot.state === 'interrupted' ? 'E_TASK_INTERRUPTED' : 'E_TASK_FAILED'));
    if (['E_AUTH_REQUIRED', 'E_AUTH_STATUS', 'E_AUTH_UNKNOWN'].includes(code)) {
      return '未完成 · ' + code + '：请在工作室管理台管理台核对 AGC 接入与签名配置。尚未尝试生成的新应用身份会保留；当前输入可先保存为草稿。';
    }
    if (['E_SIGNING_TOOL', 'E_AUTH_BRIDGE_TOOL'].includes(code)) {
      return '未完成 · ' + code + '：工作室缺少可用的官方签名 CLI，请在工作室管理台检查安装环境后继续。';
    }
    const action = snapshot.deliveryResumable === true ? '核对设备后可继续交付。' :
      '请检查连接和工厂状态；已受理任务不要重复提交。';
    return `${stageLabel(snapshot.state)} · ${code}：${snapshot.error?.message || action} ${action}`;
  }
  return `${stageLabel(snapshot.stage)} · 工厂任务正在继续，断线后可重新连接查看进度。`;
}

export class Conversation {
  messages: ChatMessage[] = [];
  activeRequestId: string = '';
  private sequence: number = 0;
  private resumeSequence: number = 0;
  private resumeAttempts: Map<string, ResumeAttempt> = new Map();
  private installedVersions: Map<string, number> = new Map();
  private deletedSessionIds: Set<string> = new Set();

  private invalidateSuperseded(): void {
    const latest = this.installedVersions;
    for (const item of this.messages) {
      if (item.role === 'assistant' && item.status === 'received' && item.bundleName &&
          Number.isSafeInteger(item.versionCode) && (item.versionCode || 0) > 0) {
        latest.set(item.bundleName, Math.max(latest.get(item.bundleName) || 0, item.versionCode || 0));
      }
    }
    this.messages = this.messages.map(item => {
      if (item.role !== 'assistant' || !item.bundleName || !Number.isSafeInteger(item.versionCode) ||
          (item.versionCode || 0) < 1 || (latest.get(item.bundleName) || 0) <= (item.versionCode || 0) ||
          (item.superseded && !item.canImprove && !item.deliveryResumable && !item.resumePending)) return item;
      if (item.taskId) this.resumeAttempts.delete(item.taskId);
      return { ...item, canImprove: false, deliveryResumable: false, resumePending: false,
        superseded: true, revision: item.revision + 1 };
    });
  }

  recoverableResumeAttempts(recoveryEpoch: number): ResumeAttemptToken[] {
    const result: ResumeAttemptToken[] = [];
    this.resumeAttempts.forEach((attempt, taskId) => {
      if (attempt.sentRecoveryEpoch < recoveryEpoch) result.push({ taskId, token: attempt.token });
    });
    return result;
  }

  confirmResumeSync(attempts: ResumeAttemptToken[]): boolean {
    let changed = false;
    for (const candidate of attempts) {
      const current = this.resumeAttempts.get(candidate.taskId);
      if (!current || current.token !== candidate.token) continue;
      this.resumeAttempts.delete(candidate.taskId);
      this.messages = this.messages.map(item => {
        if (item.taskId !== candidate.taskId || item.role !== 'assistant' || !item.resumePending) return item;
        changed = true;
        return { ...item, resumePending: false, revision: item.revision + 1 };
      });
    }
    return changed;
  }

  private trimMessages(): void {
    if (this.messages.length <= 60) return;
    const protectedRows = this.activeRequestId ? this.messages.filter(item =>
      item.requestId === this.activeRequestId && (item.role === 'user' || item.role === 'assistant')) : [];
    const protectedIds = new Set(protectedRows.map(item => item.id));
    const recent = this.messages.filter(item => !protectedIds.has(item.id)).slice(-(60 - protectedRows.length));
    const keep = new Set([...protectedRows, ...recent].map(item => item.id));
    this.messages = this.messages.filter(item => keep.has(item.id));
  }

  begin(text: string, time: string, now: number = Date.now(), baseTaskId: string = '', appId: string = '',
        sessionId: string = '', kind: string = '', referenceName: string = ''): string {
    if (this.activeRequestId) {
      const active = this.messages.find(item => item.requestId === this.activeRequestId && item.role === 'assistant');
      if (!active?.taskId || !sessionId || (active.sessionId || 'default') === sessionId) throw new Error('E_CHAT_BUSY');
    }
    const value = text.trim();
    if (!value) throw new Error('E_CHAT_EMPTY');
    if (value.length > 4000) throw new Error('E_CHAT_LENGTH');
    const id = `request-${now}-${++this.sequence}`;
    this.activeRequestId = id;
    this.messages = [...this.messages, { id: id + '-user', requestId: id, role: 'user', text: value,
      time, status: 'sent', revision: 0, baseTaskId: baseTaskId || undefined,
      appId: appId || undefined, sessionId: sessionId || undefined, kind: kind || undefined,
      referenceName: referenceName.slice(0, 100) || undefined },
      { id: id + '-reply', requestId: id, role: 'assistant',
      text: '正在提交需求…', time, status: 'waiting', revision: 0,
      baseTaskId: baseTaskId || undefined, appId: appId || undefined,
      sessionId: sessionId || undefined, kind: kind || undefined }];
    this.trimMessages();
    return id;
  }

  applyTask(snapshot: TaskSnapshot, time: string): boolean {
    if (snapshot.version !== 1 || !snapshot.requestId || !snapshot.taskId ||
        !Number.isSafeInteger(snapshot.seq) || snapshot.seq < 1 || !snapshot.text ||
        !['queued', 'running', 'waiting_download', 'waiting_configuration', 'succeeded', 'failed', 'interrupted', 'cancelled'].includes(snapshot.state)) return false;
    if ((!snapshot.kind || snapshot.kind === 'chat') && snapshot.sessionId &&
        this.deletedSessionIds.has(snapshot.sessionId)) return true;
    let reply = this.messages.find(item => item.requestId === snapshot.requestId && item.role === 'assistant');
    // Application jobs are independent of chat history. Only existing receipts
    // may observe their status; a new job must never manufacture chat messages.
    if (snapshot.kind && snapshot.kind !== 'chat' && !reply) {
      if (snapshot.state === 'succeeded' && snapshot.bundleName && snapshot.versionCode) {
        const previous = this.installedVersions.get(snapshot.bundleName) || 0;
        this.installedVersions.set(snapshot.bundleName, Math.max(previous, snapshot.versionCode));
        this.invalidateSuperseded();
      }
      this.messages = this.messages.map(message => {
        if (!message.operations?.some(item => item.taskId === snapshot.taskId &&
            item.appId === snapshot.appId && (item.seq || 0) < snapshot.seq)) return message;
        return { ...message, revision: message.revision + 1,
          operations: message.operations.map(item => item.taskId === snapshot.taskId && item.appId === snapshot.appId ?
            { taskId: item.taskId, appId: item.appId, kind: item.kind, state: snapshot.state,
              stage: snapshot.stage, summary: snapshot.summary?.slice(0, 2000),
              errorCode: snapshot.error?.code ? safeCode(snapshot.error.code) : undefined, seq: snapshot.seq } : item) };
      });
      return true;
    }
    if (reply?.taskId && reply.taskId !== snapshot.taskId) return false;
    if (reply && reply.serverSeq !== undefined && snapshot.seq <= reply.serverSeq) return false;
    this.resumeAttempts.delete(snapshot.taskId);
    if (!this.messages.some(item => item.requestId === snapshot.requestId && item.role === 'user')) {
      this.messages.push({ id: snapshot.requestId + '-user', requestId: snapshot.requestId,
        role: 'user', text: snapshot.text, time, status: 'sent', revision: 0,
        appId: snapshot.appId, sessionId: snapshot.sessionId, kind: snapshot.kind,
        images: snapshot.attachments?.filter(validImageReference).map((ref: ChatImageReference) =>
          ({ localId: ref.id, uri: '', mimeType: ref.mimeType, bytes: ref.bytes, sha256: ref.sha256, attachmentId: ref.id, uploaded: true })) });
    }
    const status = snapshot.state === 'succeeded' ? 'received' :
      snapshot.state === 'failed' ? 'failed' : snapshot.state === 'interrupted' ? 'interrupted' :
      snapshot.state === 'cancelled' ? 'cancelled' : 'working';
    const text = display(snapshot);
    const bundleName = typeof snapshot.bundleName === 'string' &&
      /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(snapshot.bundleName) ? snapshot.bundleName : undefined;
    const versionCode = Number.isSafeInteger(snapshot.versionCode) && (snapshot.versionCode || 0) > 0 ?
      snapshot.versionCode : undefined;
    if (reply) {
      const next: ChatMessage = { ...reply, taskId: snapshot.taskId, stage: snapshot.stage,
        serverSeq: snapshot.seq, status, text, errorCode: snapshot.error?.code || '',
        deliveryResumable: snapshot.deliveryResumable === true &&
          (status === 'failed' || status === 'interrupted'), resumePending: false,
        actionError: '', canImprove: status === 'received' && snapshot.canImprove === true,
        bundleName: bundleName, versionCode: versionCode,
        appId: snapshot.appId, sessionId: snapshot.sessionId || reply.sessionId, kind: snapshot.kind,
        summaryTruncated: snapshot.summaryTruncated === true,
        operations: snapshot.operations === undefined ? reply.operations : operationReceipts(snapshot.operations),
        revision: reply.revision + 1 };
      this.messages = this.messages.map(item => item.id === reply!.id ? next : item);
    } else {
      this.messages.push({ id: snapshot.requestId + '-reply', requestId: snapshot.requestId,
        role: 'assistant', text, time, status, revision: 0, taskId: snapshot.taskId,
        stage: snapshot.stage, serverSeq: snapshot.seq, errorCode: snapshot.error?.code || '',
        bundleName: bundleName, versionCode: versionCode,
        appId: snapshot.appId, sessionId: snapshot.sessionId, kind: snapshot.kind,
        summaryTruncated: snapshot.summaryTruncated === true,
        deliveryResumable: snapshot.deliveryResumable === true &&
          (status === 'failed' || status === 'interrupted'),
        canImprove: status === 'received' && snapshot.canImprove === true,
        operations: operationReceipts(snapshot.operations) });
    }
    this.invalidateSuperseded();
    this.trimMessages();
    if (this.activeRequestId === snapshot.requestId && ['succeeded', 'failed', 'interrupted', 'cancelled'].includes(snapshot.state)) {
      this.activeRequestId = '';
    } else if (!this.activeRequestId && (snapshot.state === 'queued' || snapshot.state === 'running')) {
      this.activeRequestId = snapshot.requestId;
    }
    return true;
  }

  receiveError(text: string, requestId: string, errorCode: string): boolean {
    if (!requestId || !errorCode) return false;
    const reply = this.messages.find(item => item.requestId === requestId && item.role === 'assistant');
    if (!reply || reply.taskId || reply.status === 'failed') return false;
    const code = safeCode(errorCode);
    const next: ChatMessage = { ...reply, text: `${code}：${text.slice(0, 300)}`,
      status: 'failed', errorCode: code, revision: reply.revision + 1 };
    this.messages = this.messages.map(item => item.id === reply.id ? next : item);
    if (this.activeRequestId === requestId) this.activeRequestId = '';
    return true;
  }

  rejectUnconfirmed(requestId: string, requestText: string, baseTaskId: string,
                    time: string, text: string, errorCode: string): boolean {
    const reply = this.messages.find(item => item.requestId === requestId && item.role === 'assistant');
    if (reply) return this.receiveError(text, requestId, errorCode);
    if (!requestId || !requestText || requestText.length > 4000 || !errorCode) return false;
    if (!this.messages.some(item => item.requestId === requestId && item.role === 'user')) {
      this.messages.push({ id: requestId + '-user', requestId, role: 'user', text: requestText,
        time, status: 'sent', revision: 0, baseTaskId: baseTaskId || undefined });
    }
    const code = safeCode(errorCode);
    this.messages.push({ id: requestId + '-reply', requestId, role: 'assistant',
      text: `${code}：${text.slice(0, 300)}`, time, status: 'failed', revision: 0,
      errorCode: code, baseTaskId: baseTaskId || undefined });
    if (this.activeRequestId === requestId) this.activeRequestId = '';
    this.trimMessages();
    return true;
  }

  canResume(taskId: string): boolean {
    return !!this.messages.find(item => item.role === 'assistant' && item.taskId === taskId &&
      (item.status === 'failed' || item.status === 'interrupted') &&
      item.deliveryResumable === true && item.resumePending !== true && item.superseded !== true);
  }

  canImprove(taskId: string): boolean {
    return !!this.messages.find(item => item.role === 'assistant' && item.taskId === taskId &&
      item.status === 'received' && item.canImprove === true && item.superseded !== true);
  }

  setRequestContext(requestId: string, appId: string, sessionId: string, kind: string): void {
    this.messages = this.messages.map(item => item.requestId === requestId ?
      { ...item, appId: appId || undefined, sessionId: sessionId || undefined,
        kind: kind || undefined, revision: item.revision + 1 } : item);
  }
  completeReply(taskId: string, text: string): boolean {
    if (!text || text.length > 65536) return false;
    let changed = false;
    this.messages = this.messages.map(item => {
      if (item.taskId !== taskId || item.role !== 'assistant' || item.status !== 'received') return item;
      changed = true;
      return { ...item, text: text, summaryTruncated: false, revision: item.revision + 1 };
    });
    return changed;
  }

  baseTaskIdForRequest(requestId: string): string {
    return this.messages.find(item => item.role === 'user' && item.requestId === requestId)?.baseTaskId || '';
  }

  markResumePending(taskId: string, recoveryEpoch: number = 0): boolean {
    if (!this.canResume(taskId) || !Number.isSafeInteger(recoveryEpoch) || recoveryEpoch < 0) return false;
    this.resumeAttempts.set(taskId, { token: ++this.resumeSequence, sentRecoveryEpoch: recoveryEpoch });
    this.messages = this.messages.map(item => item.taskId === taskId && item.role === 'assistant' ?
      { ...item, resumePending: true, actionError: '', revision: item.revision + 1 } : item);
    return true;
  }

  cancelResumePending(taskId: string): boolean {
    const attempt = this.resumeAttempts.get(taskId);
    if (!attempt) return false;
    this.resumeAttempts.delete(taskId);
    this.messages = this.messages.map(item => item.role === 'assistant' && item.taskId === taskId &&
      item.resumePending ? { ...item, resumePending: false, revision: item.revision + 1 } : item);
    return true;
  }

  receiveActionError(taskId: string, codeValue: string, message: string): boolean {
    const reply = this.messages.find(item => item.role === 'assistant' && item.taskId === taskId);
    if (!reply || (reply.status !== 'failed' && reply.status !== 'interrupted')) return false;
    this.resumeAttempts.delete(taskId);
    const code = safeCode(codeValue);
    const actionError = `${code}：${message.replace(/[\r\n\t]/g, ' ').slice(0, 200)}`;
    this.messages = this.messages.map(item => item.id === reply.id ? { ...item,
      resumePending: false, actionError: actionError,
      deliveryResumable: code === 'E_RESUME_UNCERTAIN' || code === 'E_RESUME_SUPERSEDED' ||
        code === 'E_TASK_NOT_FOUND' ? false : item.deliveryResumable,
      revision: item.revision + 1 } : item);
    return true;
  }

  timeout(requestId: string): boolean {
    const reply = this.messages.find(item => item.requestId === requestId && item.role === 'assistant');
    if (!reply || reply.taskId || reply.status === 'timeout' || this.activeRequestId !== requestId) return false;
    this.messages = this.messages.map(item => item.id === reply.id ? { ...item,
      text: '受理回执尚未确认。请核对工厂状态，再用原请求编号重试；不要新建任务。',
      status: 'timeout', revision: item.revision + 1 } : item);
    return true;
  }

  unconfirmed(requestId: string): boolean {
    const reply = this.messages.find(item => item.requestId === requestId && item.role === 'assistant');
    if (!reply || reply.taskId || reply.status === 'failed') return false;
    if (reply.status === 'timeout' && reply.text ===
        '尚未收到受理回执。请核对工厂状态，再用原请求编号重试。') return false;
    this.messages = this.messages.map(item => item.id === reply.id ? { ...item,
      text: '尚未收到受理回执。请核对工厂状态，再用原请求编号重试。',
      status: 'timeout', revision: item.revision + 1 } : item);
    return true;
  }

  fail(requestId: string, text: string): void { this.receiveError(text, requestId, 'E_SEND_OFFLINE'); }
  requestText(requestId: string): string {
    return this.messages.find(item => item.requestId === requestId && item.role === 'user')?.text || '';
  }
  hasTask(requestId: string): boolean {
    return !!this.messages.find(item => item.requestId === requestId && item.role === 'assistant' && item.taskId);
  }
  latestSeq(): number { return this.messages.reduce((value, item) => Math.max(value, item.serverSeq || 0), 0); }
  clear(): void {
    this.messages = []; this.activeRequestId = ''; this.resumeAttempts.clear();
  }

  removeSession(sessionId: string): void {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sessionId)) return;
    this.deletedSessionIds.add(sessionId);
    const removed = this.messages.filter(item => (item.sessionId || 'default') === sessionId);
    this.messages = this.messages.filter(item => (item.sessionId || 'default') !== sessionId);
    if (removed.some(item => item.requestId === this.activeRequestId)) this.activeRequestId = '';
  }

  isSessionDeleted(sessionId: string): boolean { return this.deletedSessionIds.has(sessionId); }

  serialize(): string {
    const installedVersions: InstalledVersion[] = [];
    this.installedVersions.forEach((versionCode: number, bundleName: string) => {
      installedVersions.push({ bundleName: bundleName, versionCode: versionCode });
    });
    const saved: SavedConversation = { version: 1, messages: this.messages, installedVersions: installedVersions,
      deletedSessionIds: Array.from(this.deletedSessionIds) };
    return JSON.stringify(saved);
  }

  restoreUnconfirmed(requestId: string, text: string, baseTaskId: string, time: string): boolean {
    if (!requestId || !text || text.length > 4000 ||
        (this.activeRequestId && this.activeRequestId !== requestId)) return false;
    const user = this.messages.find(item => item.requestId === requestId && item.role === 'user');
    const reply = this.messages.find(item => item.requestId === requestId && item.role === 'assistant');
    if ((user && (user.text !== text || (user.baseTaskId || '') !== baseTaskId)) ||
        (reply && (reply.baseTaskId || '') !== baseTaskId)) return false;
    if (reply && (reply.taskId || reply.status === 'failed' || reply.status === 'received' ||
        reply.status === 'interrupted')) return false;
    if (!user) {
      this.messages.push({ id: requestId + '-user', requestId, role: 'user', text,
        time, status: 'sent', revision: 0, baseTaskId: baseTaskId || undefined });
    }
    if (!reply) this.messages.push({ id: requestId + '-reply', requestId, role: 'assistant',
      text: '尚未收到受理回执。请核对工厂状态，再用原请求编号重试。', time,
      status: 'timeout', revision: 0, baseTaskId: baseTaskId || undefined });
    this.activeRequestId = requestId;
    this.trimMessages();
    return true;
  }

  recoverPending(requestId: string, text: string, baseTaskId: string, time: string): string {
    if (this.restoreUnconfirmed(requestId, text, baseTaskId, time)) return 'ready';
    const reply = this.messages.find(item => item.requestId === requestId && item.role === 'assistant');
    if (reply?.taskId || reply?.status === 'failed' || reply?.status === 'received' ||
        reply?.status === 'interrupted') return 'terminal';
    return 'deferred';
  }

  restore(raw: string): void {
    this.clear();
    let values: unknown;
    try { values = JSON.parse(raw); } catch { return; }
    if (values && typeof values === 'object' && !Array.isArray(values)) {
      const saved = values as Record<string, unknown>;
      if (saved.version !== 1 || !Array.isArray(saved.messages) || !Array.isArray(saved.installedVersions) ||
          saved.installedVersions.length > 4096) return;
      if (Array.isArray(saved.deletedSessionIds)) {
        for (const sessionId of saved.deletedSessionIds) {
          if (typeof sessionId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sessionId))
            this.deletedSessionIds.add(sessionId);
        }
      }
      for (const item of saved.installedVersions) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const value = item as Record<string, unknown>;
        if (typeof value.bundleName === 'string' && /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(value.bundleName) &&
            Number.isSafeInteger(value.versionCode) && (value.versionCode as number) > 0) {
          this.installedVersions.set(value.bundleName,
            Math.max(this.installedVersions.get(value.bundleName) || 0, value.versionCode as number));
        }
      }
      values = saved.messages;
    }
    if (!Array.isArray(values)) return;
    for (const item of values.slice(-60)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const value = item as Record<string, unknown>;
      if (typeof value.id !== 'string' || typeof value.requestId !== 'string' ||
          typeof value.text !== 'string' || typeof value.time !== 'string' ||
          !['user', 'assistant'].includes(String(value.role)) ||
          !['sent', 'waiting', 'receiving', 'working', 'received', 'timeout', 'failed', 'interrupted', 'cancelled'].includes(String(value.status))) continue;
      const status = value.status === 'receiving' ? 'timeout' : String(value.status);
      if (this.deletedSessionIds.has(typeof value.sessionId === 'string' ? value.sessionId : 'default')) continue;
      this.messages.push({ id: value.id, requestId: value.requestId, role: String(value.role),
        text: value.text, time: value.time, status, revision: 0,
        taskId: typeof value.taskId === 'string' ? value.taskId : undefined,
        stage: typeof value.stage === 'string' ? value.stage : undefined,
        serverSeq: Number.isSafeInteger(value.serverSeq) ? value.serverSeq as number : undefined,
        errorCode: typeof value.errorCode === 'string' ? value.errorCode : undefined,
        deliveryResumable: value.deliveryResumable === true,
        actionError: typeof value.actionError === 'string' ? value.actionError.slice(0, 250) : undefined,
        canImprove: value.canImprove === true,
        bundleName: typeof value.bundleName === 'string' &&
          /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(value.bundleName) ? value.bundleName : undefined,
        versionCode: Number.isSafeInteger(value.versionCode) && (value.versionCode as number) > 0 ?
          value.versionCode as number : undefined,
        superseded: value.superseded === true,
        appId: typeof value.appId === 'string' ? value.appId : undefined,
        sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
        kind: typeof value.kind === 'string' ? value.kind : undefined,
        summaryTruncated: value.summaryTruncated === true,
        referenceName: typeof value.referenceName === 'string' ? value.referenceName.slice(0, 100) : undefined,
        images: Array.isArray(value.images) ? (value.images as ChatImageDraft[]).filter(validImageDraft).slice(0, 3) : undefined,
        operations: operationReceipts(value.operations as ApplicationOperation[] | undefined),
        baseTaskId: typeof value.baseTaskId === 'string' ? value.baseTaskId : undefined });
    }
    this.invalidateSuperseded();
    for (const item of this.messages) if (item.role === 'assistant' &&
      ['waiting', 'working', 'timeout'].includes(item.status)) this.activeRequestId = item.requestId;
  }
}
