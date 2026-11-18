import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

type DiagnosticCode = 'abilityForeground' | 'abilityBackground' | 'abilityDestroy' |
  'taskRequested' | 'taskRequestFailed' | 'taskActive' | 'taskSuspended' |
  'taskCanceled' | 'taskAbsent' | 'taskQueryFailed' | 'listenerFailed';

interface DiagnosticRecord {
  at: number;
  code: DiagnosticCode;
  reason: number;
}

export class BackgroundDiagnostics {
  private pref?: preferences.Preferences;
  private initPromise?: Promise<void>;
  private records: DiagnosticRecord[] = [];
  private revision: number = 0;
  private cachedRevision: number = -1;
  private cachedRecent: string[] = [];
  private cachedBytes: number = 0;
  getRevision(): number { return this.revision; }
  private writeChain: Promise<void> = Promise.resolve();
  private subscribed: boolean = false;
  private taskId: number = -1;
  private mode: string = 'multiDeviceConnection';
  private status: string = '后台连续连接尚未验证；返回长庚开物会检查并恢复连接。';
  onChange?: () => void;

  getStatus(): string { return this.status; }
  setMode(mode: string): void { this.mode = mode === 'taskKeeping' ? mode : 'multiDeviceConnection'; }
  private cache(): void {
    if(this.cachedRevision===this.revision)return;
    this.cachedBytes=JSON.stringify(this.records).length;
    this.cachedRecent=this.records.slice(-8).reverse().map((item:DiagnosticRecord)=>{
      const time=new Date(item.at).toLocaleTimeString('zh-CN',{hour12:false});
      return `${time} ${item.code}${item.reason ? ' ('+item.reason+')' : ''}`;
    });
    this.cachedRevision=this.revision;
  }
  getPayloadBytes(): number { this.cache(); return this.cachedBytes; }
  getRecent(): string[] { this.cache(); return this.cachedRecent; }

  async initialize(context: common.UIAbilityContext): Promise<void> {
    if (this.pref) return;
    if (!this.initPromise) this.initPromise = this.open(context);
    await this.initPromise;
  }

  private async open(context: common.UIAbilityContext): Promise<void> {
    try {
      const pref = await preferences.getPreferences(context, 'courierRuntimeDiagnostics');
      const saved = await pref.get('backgroundEvents', '[]') as string;
      const value = JSON.parse(saved) as DiagnosticRecord[];
      if (Array.isArray(value)) {
        this.records = value.filter(item => item && typeof item.at === 'number' &&
          typeof item.code === 'string' && typeof item.reason === 'number').slice(-40);
        this.revision++;
        const last = this.records[this.records.length - 1];
        if (last) this.updateStatus(last.code, last.reason);
      }
      this.pref = pref;
    } catch {
      // Diagnostics are best effort and must never block the authenticated connection.
      this.initPromise = undefined;
    }
  }

  record(code: DiagnosticCode, reason: number = 0): void {
    const safeReason = Number.isSafeInteger(reason) ? reason : 0;
    const event: DiagnosticRecord = { at: Date.now(), code: code, reason: safeReason };
    this.records.push(event);
    this.revision++;
    if (this.records.length > 40) this.records.shift();
    this.updateStatus(code, safeReason);
    const pref = this.pref;
    if (pref) {
      const saved = JSON.stringify(this.records);
      this.writeChain = this.writeChain.then(async () => {
        await pref.put('backgroundEvents', saved);
        await pref.flush();
      }).catch(() => {});
    }
  }

  subscribe(): void {
    if (this.subscribed) return;
    this.subscribed = true;
    try {
      backgroundTaskManager.on('continuousTaskCancel', info => {
        if (this.taskId < 0 || info.id === this.taskId) {
          this.record('taskCanceled', info.reason);
        }
      });
      backgroundTaskManager.on('continuousTaskSuspend', info => {
        if (this.taskId < 0 || info.continuousTaskId === this.taskId) {
          this.record(info.suspendState ? 'taskSuspended' : 'taskActive', info.suspendReason);
        }
      });
      backgroundTaskManager.on('continuousTaskActive', info => {
        if (this.taskId < 0 || info.id === this.taskId) this.record('taskActive');
      });
    } catch {
      this.record('listenerFailed');
    }
  }

  async refresh(context: common.UIAbilityContext): Promise<void> {
    try {
      const tasks = await backgroundTaskManager.getAllContinuousTasks(context, true);
      const own = tasks.find(item => item.abilityName === 'EntryAbility' &&
        item.wantAgentBundleName === context.abilityInfo.bundleName &&
        item.backgroundModes.indexOf(this.mode) >= 0);
      if (own) {
        this.taskId = own.continuousTaskId;
        // ContinuousTaskInfo does not expose a reason; preserve it from the event.
        const last = this.records[this.records.length - 1];
        const reason = own.suspendState && last?.code === 'taskSuspended' ? last.reason : 0;
        this.record(own.suspendState ? 'taskSuspended' : 'taskActive', reason);
      } else {
        this.taskId = -1;
        this.record('taskAbsent');
      }
    } catch {
      this.record('taskQueryFailed');
    }
  }

  private updateStatus(code: DiagnosticCode, reason: number): void {
    if (code === 'taskRequested' || code === 'taskActive') {
      this.status = '后台操作已登记；持续运行仍以系统状态为准。';
    } else if (code === 'taskSuspended') {
      this.status = `后台操作被系统暂停（原因 ${reason}）；返回长庚开物后会恢复连接。`;
    } else if (code === 'taskCanceled') {
      this.status = `后台操作被系统取消（原因 ${reason}）；请保持长庚开物前台进行交付。`;
    } else if (code === 'taskRequestFailed') {
      this.status = reason === 201 ? '缺少系统后台权限：请使用包含后台 ACL 的官方调试 Profile 重新签名升级。' :
        `后台操作申请失败（代码 ${reason}）；请检查调试 Profile 和设备后台操作状态。`;
    } else if (code === 'taskAbsent') {
      this.status = '系统未登记后台操作；请保持长庚开物前台进行交付。';
    } else if (code === 'taskQueryFailed' || code === 'listenerFailed') {
      this.status = '无法读取后台操作状态；请保持长庚开物前台进行交付。';
    }
    if (this.onChange) this.onChange();
  }
}
