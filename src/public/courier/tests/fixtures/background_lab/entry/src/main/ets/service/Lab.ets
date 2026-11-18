import { common, wantAgent, bundleManager } from '@kit.AbilityKit';
import { abilityAccessCtrl } from '@kit.AbilityKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { preferences } from '@kit.ArkData';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';

interface SnapshotError { code: string; number: number; }
interface SnapshotReason { event: string; reason: number; }
interface Snapshot {
  version: number; updatedAt: number; acl: string; mode: string; taskState: string; tick: number;
  errors: SnapshotError[]; reasons: SnapshotReason[]; requestId: string; action: string;
}

export class Lab {
  private static instance: Lab = new Lab();
  static shared(): Lab { return Lab.instance; }
  status: string = 'unknown';
  mode: string = '未选择';
  taskState: string = '未知';
  busy: boolean = false;
  private taskId: number = -1;
  private observedId: number = -1;
  private observedState: string = '';
  issue: string = '';
  events: string[] = [];
  count: number = 0;
  private timer: number = -1;
  private initialization?: Promise<void>;
  private loaded: boolean = false;
  private writes: Promise<void> = Promise.resolve();
  private snapshotWrites: Promise<void> = Promise.resolve();
  private reasons: SnapshotReason[] = [];
  private requestId: string = '';
  private action: string = '';

  initialize(context: common.UIAbilityContext): Promise<void> {
    if (!this.initialization) this.initialization = this.load(context);
    return this.initialization;
  }

  private async load(context: common.UIAbilityContext): Promise<void> {
    try {
      const pref = await preferences.getPreferences(context, 'background_lab');
      const raw = await pref.get('events', '[]') as string;
      const parsed: Object = JSON.parse(raw) as Object;
      if (Array.isArray(parsed) && parsed.every((item: Object) => typeof item === 'string')) {
        const saved = parsed as string[];
        this.events = [...this.events, ...saved].slice(0, 60);
      } else {
        this.issue = 'E_LAB_HISTORY：记录格式异常，已保留本次事件并重新开始记录。';
      }
      const savedCount = await pref.get('count', 0) as number;
      if (typeof savedCount === 'number' && savedCount >= 0 && Number.isFinite(savedCount)) this.count = savedCount;
    } catch (error) { this.issue = 'E_LAB_HISTORY：无法读取记录，可继续实验并重新记录。'; }
    this.loaded = true;
    try {
      const info = await bundleManager.getBundleInfoForSelf(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION);
      const manager = abilityAccessCtrl.createAtManager();
      const grant = await manager.verifyAccessToken(info.appInfo.accessTokenId, 'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM');
      this.status = grant === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED ? 'granted' : 'denied';
    } catch (error) { this.status = 'unknown'; }
    try {
      backgroundTaskManager.on('continuousTaskCancel', (info: backgroundTaskManager.ContinuousTaskCancelInfo) => {
        const reason: SnapshotReason = { event: 'cancel', reason: info.reason };
        this.reasons = [reason, ...this.reasons].slice(0, 40);
        this.observedId = info.id; this.observedState = '已取消';
        if (info.id === this.taskId) this.taskState = this.observedState;
        this.event(context, '系统取消 taskId=' + info.id.toString() + ' reason=' + info.reason.toString());
      });
      backgroundTaskManager.on('continuousTaskSuspend', (info: backgroundTaskManager.ContinuousTaskSuspendInfo) => {
        if (info.suspendState) {
          const reason: SnapshotReason = { event: 'suspend', reason: info.suspendReason };
          this.reasons = [reason, ...this.reasons].slice(0, 40);
        }
        this.observedId = info.continuousTaskId; this.observedState = info.suspendState ? '已暂停' : '已恢复';
        if (info.continuousTaskId === this.taskId) this.taskState = this.observedState;
        this.event(context, (info.suspendState ? '系统暂停' : '系统恢复') + ' taskId=' +
          info.continuousTaskId.toString() + ' reason=' + info.suspendReason.toString());
      });
      backgroundTaskManager.on('continuousTaskActive', (info: backgroundTaskManager.ContinuousTaskActiveInfo) => {
        this.observedId = info.id; this.observedState = '已恢复';
        if (info.id === this.taskId) this.taskState = this.observedState;
        this.event(context, '系统恢复 taskId=' + info.id.toString());
      });
    } catch (error) {
      this.issue = 'E_LAB_SUBSCRIBE：无法订阅系统任务事件，请检查权限后重启实验。';
    }
    this.event(context, '实验界面启动');
    if (this.timer < 0) this.timer = setInterval(() => {
      this.count++; this.event(context, '本地 tick ' + this.count.toString());
    }, 10000);
  }

  event(context: common.UIAbilityContext, name: string): void {
    this.events = [new Date().toLocaleString() + ' ' + name, ...this.events].slice(0, 60);
    this.snapshot(context);
    if (!this.loaded) return;
    const raw = JSON.stringify(this.events);
    const count = this.count;
    this.writes = this.writes.then(async () => {
      const pref = await preferences.getPreferences(context, 'background_lab');
      await pref.put('events', raw); await pref.put('count', count); await pref.flush();
    }).catch(() => { this.issue = 'E_LAB_SAVE：记录未保存，请检查应用存储后重试。'; this.snapshot(context); });
  }

  complete(context: common.UIAbilityContext, action: string, requestId: string): Promise<void> {
    this.action = action;
    this.requestId = requestId;
    return this.snapshot(context);
  }

  snapshot(context: common.UIAbilityContext): Promise<void> {
    const errors: SnapshotError[] = [];
    const match = this.issue.match(/^(E_LAB_[A-Z_]+)(?: \((-?\d+)\))?/);
    if (match) errors.push({ code: match[1], number: match[2] ? Number(match[2]) : 0 });
    const snapshot: Snapshot = { version: 1, updatedAt: Date.now(), acl: this.status, mode: this.mode,
      taskState: this.taskState, tick: this.count, errors: errors, reasons: this.reasons.slice(0, 40),
      requestId: this.requestId, action: this.action };
    const raw = JSON.stringify(snapshot);
    this.snapshotWrites = this.snapshotWrites.then(async () => {
      let file: fileIo.File | undefined;
      try {
        const data = new util.TextEncoder().encodeInto(raw);
        if (data.length > 8192) throw new Error('E_LAB_SNAPSHOT_SIZE');
        const path = context.filesDir + '/lab-snapshot.json';
        const temp = path + '.tmp';
        file = await fileIo.open(temp, fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
        let offset = 0;
        while (offset < data.length) {
          const bytes = data.buffer.slice(data.byteOffset + offset, data.byteOffset + data.byteLength) as ArrayBuffer;
          const count = await fileIo.write(file.fd, bytes);
          if (count < 1) throw new Error('E_LAB_SNAPSHOT_WRITE');
          offset += count;
        }
        await fileIo.fsync(file.fd);
        await fileIo.close(file); file = undefined;
        await fileIo.rename(temp, path);
      } finally {
        if (file) await fileIo.close(file);
      }
    }).catch(() => { this.issue = 'E_LAB_SNAPSHOT：状态回执写入失败，请检查应用存储后重试。'; });
    return this.snapshotWrites;
  }

  private async stopCurrent(context: common.UIAbilityContext): Promise<boolean> {
    try {
      const tasks = await backgroundTaskManager.getAllContinuousTasks(context, true);
      for (const task of tasks) {
        if (task.abilityName === 'EntryAbility' &&
          (task.bundleName === 'com.harmonyfactory.backgroundlab' ||
            (task.bundleName === undefined && task.wantAgentBundleName === 'com.harmonyfactory.backgroundlab'))) {
          await backgroundTaskManager.stopBackgroundRunning(context, task.continuousTaskId);
          this.event(context, '显式停止 taskId=' + task.continuousTaskId.toString());
        }
      }
      this.taskId = -1;
      this.taskState = '已停止';
      return true;
    } catch (error) {
      const code = (error as BusinessError).code;
      this.issue = 'E_LAB_STOP (' + String(code) + ')：查询或停止旧任务失败，请检查权限及系统状态后重试。';
      this.event(context, '查询或停止失败');
      return false;
    }
  }

  async stop(context: common.UIAbilityContext): Promise<void> {
    if (this.busy) { this.issue = 'E_LAB_BUSY：操作进行中，请稍后重试。'; await this.snapshot(context); return; }
    this.busy = true;
    try {
      await this.initialize(context);
      if (await this.stopCurrent(context)) { this.mode = '未选择'; this.issue = ''; }
    } finally { this.busy = false; await this.snapshot(context); }
  }

  async start(context: common.UIAbilityContext, taskKeeping: boolean): Promise<void> {
    if (this.busy) { this.issue = 'E_LAB_BUSY：操作进行中，请稍后重试。'; await this.snapshot(context); return; }
    this.busy = true;
    try {
      await this.initialize(context);
      if (!(await this.stopCurrent(context))) return;
      const info: wantAgent.WantAgentInfo = {
        wants: [{ bundleName: 'com.harmonyfactory.backgroundlab', abilityName: 'EntryAbility' }],
        operationType: wantAgent.OperationType.START_ABILITY, requestCode: 0,
        wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      };
      const agent = await wantAgent.getWantAgent(info);
      this.observedId = -1; this.observedState = '';
      await backgroundTaskManager.startBackgroundRunning(context, taskKeeping ?
        backgroundTaskManager.BackgroundMode.TASK_KEEPING : backgroundTaskManager.BackgroundMode.MULTI_DEVICE_CONNECTION, agent);
      this.mode = taskKeeping ? 'TASK_KEEPING' : 'MULTI_DEVICE_CONNECTION';
      this.taskId = -1;
      this.taskState = '登记未确认';
      const tasks = await backgroundTaskManager.getAllContinuousTasks(context, true);
      const selected = taskKeeping ? 'taskKeeping' : 'multiDeviceConnection';
      const matches = tasks.filter((task: backgroundTaskManager.ContinuousTaskInfo) =>
        task.abilityName === 'EntryAbility' &&
        (task.bundleName === 'com.harmonyfactory.backgroundlab' ||
          (task.bundleName === undefined && task.wantAgentBundleName === 'com.harmonyfactory.backgroundlab')) &&
        task.backgroundModes.indexOf(selected) >= 0);
      if (matches.length === 1) {
        this.taskId = matches[0].continuousTaskId;
        this.taskState = this.observedId === this.taskId ? this.observedState :
          (matches[0].suspendState ? '已暂停' : '已登记');
        this.issue = '';
        this.event(context, '登记确认 ' + this.mode + ' taskId=' + this.taskId.toString());
      } else {
        this.issue = 'E_LAB_CONFIRM：系统任务登记未确认，请检查任务状态后重试或停止。';
        this.event(context, '任务登记未确认');
      }
    } catch (error) {
      const code = (error as BusinessError).code;
      this.taskState = '启动失败';
      this.issue = 'E_LAB_START (' + String(code) + ')：启动失败，请检查权限、签名与设备支持后重试。';
      this.event(context, '启动失败');
    } finally { this.busy = false; await this.snapshot(context); }
  }
}
