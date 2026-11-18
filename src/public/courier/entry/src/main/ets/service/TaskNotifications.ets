import { common, wantAgent } from '@kit.AbilityKit';
import { notificationManager } from '@kit.NotificationKit';
import { preferences } from '@kit.ArkData';
import { TaskSnapshot } from '../model/Conversation';
import { ImportantNotificationEvent, NotificationDelivery, NotificationEntry,
  NotificationInbox, notificationMessageId } from '../model/NotificationInbox';

const PREFERENCES_NAME = 'courier_notifications';
const INBOX_KEY = 'inboxV1';

/** Process-local NotificationKit adapter. Durable inbox is independent of OS authorization. */
export class TaskNotifications {
  private enabled: boolean = false;
  private inbox: NotificationInbox = new NotificationInbox();
  private ready: boolean = false;
  private errorCode: string = '';
  private queue: Promise<void> = Promise.resolve();

  async initialize(context: common.UIAbilityContext): Promise<void> {
    try {
      const pref = await preferences.getPreferences(context, PREFERENCES_NAME);
      this.enabled = (await pref.get('enabled', false)) as boolean;
      const raw = (await pref.get(INBOX_KEY, '')) as string;
      if (raw) {
        if (!this.inbox.restore(raw)) { this.errorCode = 'E_NOTIFICATION_INBOX_READ'; return; }
      } else {
        // On upgrade, old TaskStore history is not a flood of new notifications.
        const factory = await preferences.getPreferences(context, 'factory');
        const cursor = (await factory.get('taskCursor', 0)) as number;
        this.inbox.seedTaskHighWater(cursor);
        await pref.put(INBOX_KEY, this.inbox.serialize()); await pref.flush();
      }
      this.ready = true;
      this.errorCode = '';
    } catch { this.errorCode = 'E_NOTIFICATION_INBOX_READ'; }
  }

  getEnabled(): boolean { return this.enabled; }
  getErrorCode(): string { return this.errorCode; }
  list(): NotificationEntry[] { return this.inbox.list(); }
  unreadCount(): number { return this.inbox.unreadCount(); }
  get(id: string): NotificationEntry | undefined { return this.inbox.get(id); }

  async enable(context: common.UIAbilityContext): Promise<boolean> {
    try {
      if (!(await notificationManager.isNotificationEnabled()))
        await notificationManager.requestEnableNotification(context);
      if (!(await notificationManager.isNotificationEnabled())) { this.errorCode = 'E_NOTIFICATION_PERMISSION'; return false; }
      const pref = await preferences.getPreferences(context, PREFERENCES_NAME);
      await pref.put('enabled', true); await pref.flush();
      this.enabled = true; this.errorCode = '';
      return true;
    } catch { this.errorCode = 'E_NOTIFICATION_PERMISSION'; return false; }
  }
  async disable(context: common.UIAbilityContext): Promise<void> {
    const pref = await preferences.getPreferences(context, PREFERENCES_NAME);
    await pref.put('enabled', false); await pref.flush();
    this.enabled = false;
  }

  notify(context: common.UIAbilityContext, task: TaskSnapshot, viewed: boolean = false): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.ready) { this.errorCode = 'E_NOTIFICATION_INBOX_READ'; return false; }
      const before = this.inbox.serialize();
      const entry = this.inbox.observeTask(task, Date.now());
      if (entry && viewed) { this.inbox.markRead(entry.id); entry.read = true; }
      if (this.inbox.serialize() === before) return false;
      if (!await this.saveInbox(context, before)) return false;
      return entry ? await this.publishEntry(context, entry) : false;
    });
  }

  notifyEvent(context: common.UIAbilityContext, event: ImportantNotificationEvent): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.ready) { this.errorCode = 'E_NOTIFICATION_INBOX_READ'; return false; }
      const before = this.inbox.serialize();
      const entry = this.inbox.observeEvent(event, Date.now());
      if (!entry) return false;
      if (!await this.saveInbox(context, before)) return false;
      return await this.publishEntry(context, entry);
    });
  }

  markRead(context: common.UIAbilityContext, id: string): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.ready) return false;
      const before = this.inbox.serialize();
      if (!this.inbox.markRead(id)) return false;
      return await this.saveInbox(context, before);
    });
  }
  markAllRead(context: common.UIAbilityContext): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.ready) return false;
      const before = this.inbox.serialize();
      if (!this.inbox.markAllRead()) return false;
      return await this.saveInbox(context, before);
    });
  }

  private enqueue(work: () => Promise<boolean>): Promise<boolean> {
    let complete: (value: boolean) => void = () => {};
    const result = new Promise<boolean>(resolve => { complete = resolve; });
    this.queue = this.queue.catch(() => {}).then(async () => {
      try { complete(await work()); } catch { this.errorCode = 'E_NOTIFICATION_INBOX_WRITE'; complete(false); }
    });
    return result;
  }

  private async saveInbox(context: common.UIAbilityContext, previous: string): Promise<boolean> {
    try {
      const pref = await preferences.getPreferences(context, PREFERENCES_NAME);
      await pref.put(INBOX_KEY, this.inbox.serialize()); await pref.flush();
      this.errorCode = '';
      return true;
    } catch {
      this.inbox.restore(previous);
      this.errorCode = 'E_NOTIFICATION_INBOX_WRITE';
      return false;
    }
  }

  private async recordDelivery(context: common.UIAbilityContext, id: string,
                               delivery: NotificationDelivery): Promise<void> {
    const before = this.inbox.serialize();
    if (this.inbox.setDelivery(id, delivery)) await this.saveInbox(context, before);
  }

  private requestId(id: string): number {
    let value = 0;
    for (let index = 0; index < id.length; index++) value = ((value * 31) + id.charCodeAt(index)) & 0x7fffffff;
    return value || 1;
  }

  private async publishEntry(context: common.UIAbilityContext, entry: NotificationEntry): Promise<boolean> {
    if (entry.read) { await this.recordDelivery(context, entry.id, 'suppressed'); return false; }
    if (!this.enabled) { await this.recordDelivery(context, entry.id, 'disabled'); return false; }
    try {
      if (!(await notificationManager.isNotificationEnabled())) {
        await this.recordDelivery(context, entry.id, 'denied');
        this.errorCode = 'E_NOTIFICATION_PERMISSION';
        return false;
      }
      const id = this.requestId(entry.id);
      const agent = await wantAgent.getWantAgent({
        wants: [{ bundleName: context.abilityInfo.bundleName, abilityName: 'EntryAbility',
          parameters: { courierTargetKind: entry.target.kind, courierNoticeId: entry.id,
            courierSessionId: entry.target.sessionId || '', courierTaskId: entry.target.taskId || '',
            courierAppId: entry.target.appId || '', courierSettingsSection: entry.target.section || '' } }],
        actionType: wantAgent.OperationType.START_ABILITY, requestCode: id,
        actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      });
      const request: notificationManager.NotificationRequest = {
        id, label: entry.id, appMessageId: notificationMessageId(entry.id), wantAgent: agent,
        notificationSlotType: entry.kind === 'chat_reply' ? notificationManager.SlotType.SOCIAL_COMMUNICATION :
          notificationManager.SlotType.SERVICE_INFORMATION,
        content: { notificationContentType: notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
          normal: { title: entry.title, text: entry.summary } }
      };
      await notificationManager.publish(request);
      await this.recordDelivery(context, entry.id, 'published');
      return true;
    } catch {
      await this.recordDelivery(context, entry.id, 'failed');
      this.errorCode = 'E_NOTIFICATION_PUBLISH';
      return false;
    }
  }
}
