export interface TaskNoticeSnapshot {
  taskId: string;
  seq: number;
  state: string;
  kind?: string;
  appId?: string;
  sessionId?: string;
  deliveryResumable?: boolean;
  artifactReady?: boolean;
  error?: { code: string; message: string };
}

export type NotificationKind = 'chat_reply' | 'task_succeeded' | 'task_failed' |
  'artifact_ready' | 'task_device_waiting' | 'task_action_required' | 'task_interrupted' | 'task_cancelled' |
  'chat_failed' | 'chat_interrupted' | 'chat_cancelled' |
  'authorization_required' | 'authorization_expiring' | 'connection_attention';
export type NotificationTargetKind = 'session' | 'task' | 'app' | 'settings';
export type NotificationDelivery = 'pending' | 'published' | 'disabled' | 'denied' | 'failed' | 'suppressed';

export interface NotificationTarget {
  kind: NotificationTargetKind;
  noticeId?: string;
  sessionId?: string;
  taskId?: string;
  appId?: string;
  section?: string;
}

export interface NotificationEntry {
  id: string;
  kind: NotificationKind;
  title: string;
  summary: string;
  createdAt: number;
  target: NotificationTarget;
  read: boolean;
  delivery: NotificationDelivery;
}

export interface ImportantNotificationEvent {
  id: string;
  kind: 'authorization_required' | 'authorization_expiring' | 'connection_attention';
  target: NotificationTarget;
}

interface InboxSnapshot {
  version: number;
  taskHighWaterSeq: number;
  eventIds: string[];
  pendingReadIds?: string[];
  entries: NotificationEntry[];
}

const MAX_ENTRIES = 200;
const MAX_EVENT_IDS = 2048;
const MAX_SERIALIZED_LENGTH = 600000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const KINDS: NotificationKind[] = ['chat_reply', 'task_succeeded', 'task_failed', 'artifact_ready', 'task_device_waiting', 'task_action_required',
  'task_interrupted', 'task_cancelled', 'chat_failed', 'chat_interrupted', 'chat_cancelled',
  'authorization_required', 'authorization_expiring', 'connection_attention'];
const DELIVERIES: NotificationDelivery[] = ['pending', 'published', 'disabled', 'denied', 'failed', 'suppressed'];

/** Same stable, Push Kit-safe identifier is used by local and cloud notification channels. */
export function notificationMessageId(id: string): string {
  let first = 2166136261;
  let second = 2166136261 ^ 0x9e3779b9;
  for (let index = 0; index < id.length; index++) {
    const value = id.charCodeAt(index);
    first = Math.imul(first ^ value, 16777619);
    second = Math.imul(second ^ value, 16777619);
  }
  return 'courier_' + ('00000000' + (first >>> 0).toString(16)).slice(-8) +
    ('00000000' + (second >>> 0).toString(16)).slice(-8);
}

export function validNotificationTarget(target: NotificationTarget): boolean {
  if (!target || typeof target !== 'object') return false;
  if (target.noticeId !== undefined && (typeof target.noticeId !== 'string' ||
    !/^(task:[0-9]+|event:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(target.noticeId))) return false;
  if (target.kind === 'session') return typeof target.sessionId === 'string' && SAFE_ID.test(target.sessionId);
  if (target.kind === 'task') return typeof target.taskId === 'string' && SAFE_ID.test(target.taskId);
  if (target.kind === 'app') return typeof target.appId === 'string' && SAFE_ID.test(target.appId) &&
    (target.taskId === undefined || (typeof target.taskId === 'string' && SAFE_ID.test(target.taskId)));
  return target.kind === 'settings' && typeof target.section === 'string' && SAFE_ID.test(target.section);
}

export function normalizeNotificationTarget(target: NotificationTarget): NotificationTarget | undefined {
  if (!validNotificationTarget(target)) return undefined;
  // Older app/session notifications can carry both identities. A task is the
  // precise destination; session-only historical notifications remain usable.
  if ((target.kind === 'app' || target.kind === 'session') &&
    typeof target.taskId === 'string' && SAFE_ID.test(target.taskId))
    return {kind:'task',taskId:target.taskId,...(target.noticeId?{noticeId:target.noticeId}:{})};
  if(target.kind==='settings' && target.section==='notifications-center')
    return {kind:'settings',section:'notifications',...(target.noticeId?{noticeId:target.noticeId}:{})};
  return {...target};
}

export function notificationLaunchTarget(target: NotificationTarget, noticeId: unknown): NotificationTarget | undefined {
  const normalized=normalizeNotificationTarget(target);
  if (!normalized) return undefined;
  if (typeof noticeId === 'string' &&
    /^(task:[0-9]+|event:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(noticeId)) normalized.noticeId = noticeId;
  return normalized;
}

function targetForTask(task: TaskNoticeSnapshot): NotificationTarget {
  return { kind: 'task', taskId: task.taskId };
}

function taskContent(task: TaskNoticeSnapshot): { kind: NotificationKind; title: string; summary: string } | undefined {
  if (task.state === 'succeeded') return task.kind === 'chat' ?
    { kind: 'chat_reply', title: '收到新回复', summary: '有一条新回复，打开任务记录查看。' } :
    { kind: 'task_succeeded', title: '应用已安装', summary: '设备验证已完成，打开长庚开物查看详情。' };
  if (task.kind === 'chat' && task.state === 'failed') return { kind: 'chat_failed',
    title: '聊天回复暂未完成', summary: '请打开长庚开物查看原因和下一步。' };
  if (task.kind === 'chat' && task.state === 'interrupted') return { kind: 'chat_interrupted',
    title: '会话处理已中断', summary: '请打开长庚开物查看恢复方式。' };
  if (task.kind === 'chat' && task.state === 'cancelled') return { kind: 'chat_cancelled',
    title: '聊天请求已取消', summary: '打开长庚开物查看任务记录。' };
  if (task.kind !== 'chat' && task.state === 'running' && task.artifactReady === true) return { kind: 'artifact_ready',
    title: '应用构建和签名已完成', summary: '正在交付手机；请保持长庚开物连接，安装结果以任务状态为准。' };
  if (task.kind !== 'chat' && task.state === 'waiting_configuration' &&
    ['E_DEVICE_OFFLINE', 'E_DEVICE_IDENTITY'].includes(task.error?.code || '')) return { kind: 'task_device_waiting',
    title: '任务等待手机连接', summary: '请打开长庚开物并连接工作室，随后查看任务的继续方式。' };
  if (task.kind !== 'chat' && task.state === 'waiting_configuration') return { kind: 'task_action_required',
    title: '任务等待完成配置', summary: '完成配置后可打开任务继续。' };
  if (task.kind !== 'chat' && task.state === 'failed' && task.error?.code === 'E_DEVICE_OFFLINE') return {
    kind: 'task_device_waiting', title: '任务等待手机连接', summary: '请打开长庚开物并连接工作室，随后查看任务的继续方式。' };
  if (task.state === 'failed' && (task.deliveryResumable === true ||
    ['E_AUTH_REQUIRED', 'E_AUTH_STATUS', 'E_AUTH_UNKNOWN', 'E_NODE_AUTH_REQUIRED'].includes(task.error?.code || '')))
    return { kind: 'task_action_required', title: '任务需要处理', summary: '请打开长庚开物查看原因和下一步。' };
  if (task.state === 'failed') return { kind: 'task_failed', title: '应用任务未完成',
    summary: '请打开长庚开物查看原因和下一步。' };
  if (task.state === 'interrupted') return { kind: 'task_interrupted', title: '应用任务已中断',
    summary: '请打开长庚开物查看恢复方式。' };
  if (task.state === 'cancelled') return { kind: 'task_cancelled', title: '应用任务已取消',
    summary: '打开长庚开物查看任务记录。' };
  return undefined;
}

function importantContent(kind: ImportantNotificationEvent['kind']): { title: string; summary: string } {
  if (kind === 'authorization_required') return { title: '授权需要处理',
    summary: '请打开长庚开物查看授权状态和下一步。' };
  if (kind === 'authorization_expiring') return { title: '授权即将到期',
    summary: '请打开长庚开物检查并续领授权。' };
  return { title: '工作室连接需要检查', summary: '请打开长庚开物检查连接状态。' };
}

/** Bounded private inbox. Task sequence is an unbounded high-water mark across restarts. */
export class NotificationInbox {
  private entries: NotificationEntry[] = [];
  private eventIds: string[] = [];
  private taskHighWaterSeq: number = 0;
  private pendingReadIds: string[] = [];

  highWater(): number { return this.taskHighWaterSeq; }
  seedTaskHighWater(seq: number): void {
    if (Number.isSafeInteger(seq) && seq >= 0) this.taskHighWaterSeq = Math.max(this.taskHighWaterSeq, seq);
  }
  list(): NotificationEntry[] { return this.entries.slice().reverse().map(item => ({ ...item, target: { ...item.target } })); }
  unreadCount(): number { return this.entries.filter(item => !item.read).length; }
  get(id: string): NotificationEntry | undefined {
    const item = this.entries.find(entry => entry.id === id);
    return item ? { ...item, target: { ...item.target } } : undefined;
  }
  markRead(id: string): boolean {
    const item = this.entries.find(entry => entry.id === id);
    if (!item) {
      if (!/^(task:[0-9]+|event:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(id) ||
        id.length > 134 || this.pendingReadIds.includes(id)) return false;
      this.pendingReadIds.push(id);
      this.pendingReadIds = this.pendingReadIds.slice(-MAX_ENTRIES);
      return true;
    }
    if (item.read) return false;
    item.read = true;
    return true;
  }
  markAllRead(): boolean {
    let changed = false;
    for (const item of this.entries) if (!item.read) { item.read = true; changed = true; }
    return changed;
  }
  setDelivery(id: string, delivery: NotificationDelivery): boolean {
    const item = this.entries.find(entry => entry.id === id);
    if (!item || !DELIVERIES.includes(delivery) || item.delivery === delivery) return false;
    item.delivery = delivery;
    return true;
  }
  observeTask(task: TaskNoticeSnapshot, now: number): NotificationEntry | undefined {
    if (!task || !SAFE_ID.test(task.taskId) || !Number.isSafeInteger(task.seq) || task.seq < 0 ||
      task.seq <= this.taskHighWaterSeq) return undefined;
    this.taskHighWaterSeq = task.seq;
    const content = taskContent(task);
    if (!content) return undefined;
    const entry: NotificationEntry = { id: 'task:' + task.seq, kind: content.kind,
      title: content.title, summary: content.summary, createdAt: now,
      target: targetForTask(task), read: this.pendingReadIds.includes('task:' + task.seq), delivery: 'pending' };
    this.pendingReadIds = this.pendingReadIds.filter(id => id !== entry.id);
    this.entries.push(entry);
    this.entries = this.entries.slice(-MAX_ENTRIES);
    return { ...entry, target: { ...entry.target } };
  }
  observeEvent(event: ImportantNotificationEvent, now: number): NotificationEntry | undefined {
    if (!event || !SAFE_ID.test(event.id) || !validNotificationTarget(event.target) ||
      !['authorization_required', 'authorization_expiring', 'connection_attention'].includes(event.kind) ||
      this.eventIds.includes(event.id)) return undefined;
    const content = importantContent(event.kind);
    const entry: NotificationEntry = { id: 'event:' + event.id, kind: event.kind, title: content.title,
      summary: content.summary, createdAt: now, target: { ...event.target },
      read: this.pendingReadIds.includes('event:' + event.id), delivery: 'pending' };
    this.pendingReadIds = this.pendingReadIds.filter(id => id !== entry.id);
    this.eventIds.push(event.id);
    this.eventIds = this.eventIds.slice(-MAX_EVENT_IDS);
    this.entries.push(entry);
    this.entries = this.entries.slice(-MAX_ENTRIES);
    return { ...entry, target: { ...entry.target } };
  }
  serialize(): string {
    return JSON.stringify({ version: 1, taskHighWaterSeq: this.taskHighWaterSeq,
      eventIds: this.eventIds, pendingReadIds: this.pendingReadIds, entries: this.entries } as InboxSnapshot);
  }
  restore(raw: string): boolean {
    if (typeof raw !== 'string' || raw.length > MAX_SERIALIZED_LENGTH) return false;
    let value: InboxSnapshot;
    try { value = JSON.parse(raw) as InboxSnapshot; } catch { return false; }
    if (!value || typeof value !== 'object' || value.version !== 1 ||
      !Number.isSafeInteger(value.taskHighWaterSeq) || value.taskHighWaterSeq < 0 ||
      !Array.isArray(value.entries) || value.entries.length > MAX_ENTRIES ||
      !Array.isArray(value.eventIds) || value.eventIds.length > MAX_EVENT_IDS) return false;
    const pendingReadIds: string[] = [];
    if (value.pendingReadIds !== undefined) {
      if (!Array.isArray(value.pendingReadIds) || value.pendingReadIds.length > MAX_ENTRIES) return false;
      for (const id of value.pendingReadIds) {
        if (typeof id !== 'string' || id.length > 134 ||
          !/^(task:[0-9]+|event:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(id) || pendingReadIds.includes(id)) return false;
        pendingReadIds.push(id);
      }
    }
    const ids: string[] = [];
    for (const id of value.eventIds) {
      if (typeof id !== 'string' || !SAFE_ID.test(id) || ids.includes(id)) return false;
      ids.push(id);
    }
    const entries: NotificationEntry[] = [];
    for (const item of value.entries) {
      if (!item || typeof item.id !== 'string' || !/^(task:[0-9]+|event:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(item.id) ||
        entries.some(old => old.id === item.id) || !KINDS.includes(item.kind) ||
        typeof item.title !== 'string' || item.title.length > 80 ||
        typeof item.summary !== 'string' || item.summary.length > 160 ||
        !Number.isSafeInteger(item.createdAt) || item.createdAt < 0 ||
        typeof item.read !== 'boolean' || !DELIVERIES.includes(item.delivery) || !validNotificationTarget(item.target)) return false;
      entries.push({ id: item.id, kind: item.kind, title: item.title, summary: item.summary,
        createdAt: item.createdAt, target: { ...item.target }, read: item.read, delivery: item.delivery });
    }
    this.entries = entries; this.eventIds = ids; this.taskHighWaterSeq = value.taskHighWaterSeq;
    this.pendingReadIds = pendingReadIds;
    return true;
  }
}
