import { common } from '@kit.AbilityKit';
import { Lab } from '../service/Lab';

@Entry
@Component
struct Index {
  @State status: string = 'unknown';
  @State mode: string = '未选择';
  @State taskState: string = '未知';
  @State busy: boolean = false;
  @State issue: string = '';
  @State events: string[] = [];
  @State count: number = 0;
  private timer: number = -1;
  private lab: Lab = Lab.shared();
  private context(): common.UIAbilityContext { return this.getUIContext().getHostContext() as common.UIAbilityContext; }
  private refresh(): void {
    this.status = this.lab.status; this.mode = this.lab.mode; this.taskState = this.lab.taskState;
    this.busy = this.lab.busy; this.issue = this.lab.issue;
    this.events = this.lab.events.slice(); this.count = this.lab.count;
  }
  aboutToAppear(): void { this.lab.initialize(this.context()); this.timer = setInterval(() => this.refresh(), 500); }
  aboutToDisappear(): void { if (this.timer >= 0) clearInterval(this.timer); }
  build() {
    Scroll() {
      Column({ space: 12 }) {
        Text('后台任务实验').fontSize(24).fontWeight(FontWeight.Bold)
        Text('SYSTEM ACL：' + this.status + '　模式：' + this.mode)
        Text('系统任务状态：' + this.taskState)
        Text('本地计时 tick：' + this.count.toString() + '（仅代表进程内计时，不代表后台成功）')
        if (this.issue) { Text(this.issue).fontColor('#B42318') }
        Button('启动 TASK_KEEPING').enabled(!this.busy).onClick(() => { this.lab.start(this.context(), true); })
        Button('启动 MULTI_DEVICE_CONNECTION').enabled(!this.busy).onClick(() => { this.lab.start(this.context(), false); })
        Button('停止').enabled(!this.busy).onClick(() => { this.lab.stop(this.context()); })
        Text('最近事件（最多 60 条）').fontWeight(FontWeight.Bold)
        ForEach(this.events, (item: string, index: number) => { Text(item).width('100%') }, (item: string, index: number) => item + ':' + index.toString())
      }.padding(20).width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%')
  }
}
