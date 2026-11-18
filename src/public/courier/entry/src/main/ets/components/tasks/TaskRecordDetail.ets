import { ActionMaterial } from '../ControlMaterial';
import { UiLayout } from '../UiLayout';
import { SecondaryPageHeader } from '../PrimaryPageHeader';
import { Theme } from '../Theme';
import { WorkspaceItem, WorkspaceArgs, WorkspaceChanges, taskStatus, taskOutcome, taskNext,
  localEventTime, workspaceStateLabel, canCancelWorkspaceTask, timelineFacts } from '../../model/Workspace';

@Component
struct TaskRecordText {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop title: string = '';
  @Prop value: string = '';
  @Prop loading: boolean = false;
  @Prop connected: boolean = false;
  @State expanded: boolean = false;
  private canCollapse(): boolean { return this.value.length > 240 || this.value.split('\n').length > 8; }
  build() {
    Column({ space: 8 }) {
      Text(this.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      if (this.loading && !this.value) {
        Text('正在加载…').fontSize(14).fontColor(this.theme.secondary).width('100%')
      } else {
        if (this.loading) { Text('正在同步完整内容…').fontSize(12).fontColor(this.theme.faint) }
        Text(this.value || (this.connected ? '暂无内容' : '离线，暂无法加载内容')).fontSize(14).lineHeight(23)
          .fontColor(this.theme.ink).width('100%').wordBreak(WordBreak.BREAK_WORD)
          .maxLines(this.expanded || !this.canCollapse() ? 100000 : 8).textOverflow({ overflow: TextOverflow.Ellipsis }).copyOption(CopyOptions.LocalDevice)
        if (this.canCollapse()) {
          Button(this.expanded ? '收起' : '展开全文').fontSize(13).height(48).fontColor(this.theme.blue)
            .backgroundColor(Color.Transparent).onClick(() => { this.expanded = !this.expanded; })
        }
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14)
  }
}

@Component
export struct TaskRecordDetail {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop @Watch('contentChanged') task: WorkspaceItem = {};
  @Prop recordId: string = '';
  readScrollOffset:(key:string)=>number = ()=>0;
  onScrollOffset:(key:string,value:number)=>void = ()=>{};
  private scroller: Scroller = new Scroller();
  private restoreKey:string = '';
  private restoreTarget:number = -1;
  private restoreGeneration:number = 0;
  private contentChanged():void {if(this.restoreTarget>=0&&this.restoreKey)this.restoreScroll(this.restoreKey);}
  private restoreScroll(key:string):void {
    this.restoreKey=key;this.restoreTarget=this.readScrollOffset(key);const generation=++this.restoreGeneration;
    setTimeout(()=>{
      if(generation!==this.restoreGeneration)return;
      try{this.scroller.scrollTo({xOffset:0,yOffset:this.restoreTarget});}catch{}
      setTimeout(()=>{
        if(generation!==this.restoreGeneration)return;
        try{if(Math.abs(this.scroller.currentOffset().yOffset-this.restoreTarget)<2)this.restoreTarget=-1;}catch{}
      },40);
    },40);
  }
  aboutToDisappear():void {this.restoreGeneration++;}
  @Prop @Watch('contentChanged') requestText: string = '';
  @Prop @Watch('contentChanged') replyText: string = '';
  @Prop requestLoading: boolean = false;
  @Prop replyLoading: boolean = false;
  @Prop @Watch('contentChanged') timeline: WorkspaceItem[] = [];
  @Prop timelineLoading: boolean = false;
  @Prop hasMoreLogs: boolean = false;
  @Prop connected: boolean = false;
  @Prop feedback: string = '';
  @Prop busy: string = '';
  onLoadMoreLogs: () => void = () => {};
  onRefresh: () => void = () => {};
  onBack: () => void = () => {};
  onRequest: (op: string, args: WorkspaceArgs) => void = () => {};
  @State tab: number = 0;

  private taskId(): string { return this.recordId || this.task.taskId || this.task.id || ''; }
  private kind(): string {
    const kind = this.task.kind || '';
    if (kind === 'create') return '创建应用';
    if (kind === 'improve') return '修改应用';
    if (kind === 'external_install') return '安装开源应用';
    if (kind === 'workspace_install') return '安装创作应用';
    if (kind === 'chat') return '助手对话';
    if (kind === 'repository') return '源码仓库';
    return '操作';
  }
  private trigger(): string {
    if (this.task.trigger === 'assistant') return '助手自动发起';
    if (this.task.trigger === 'manual') return '手动发起';
    return '发起方式未记录';
  }
  private detailTitle(): string {
    return ['create', 'improve', 'external_install', 'workspace_install'].indexOf(this.task.kind || '') >= 0 ? '安装详情' : '操作详情';
  }
  private stage(item: WorkspaceItem): string {
    const value = item.stage || item.state || item.status || '';
    const label = workspaceStateLabel(value);
    return label === value ? '执行步骤' : label;
  }
  private safeCode(value: string): string {
    return /^E_[A-Z0-9_]{1,100}$/.test(value) ? value : '';
  }
  private safePaths(paths: string[] | undefined): string {
    return (paths || []).filter((path: string) => path.length <= 240 &&
      /^[A-Za-z0-9_./@+\-]+$/.test(path) && path.indexOf('..') < 0).slice(0, 20).join('、');
  }
  private files(item: WorkspaceItem): string {
    const detail = item.detail;
    if (!detail) return '';
    const changes: WorkspaceChanges | undefined = detail.changes;
    const lines: string[] = [];
    if (changes) {
      const added = this.safePaths(changes.added); const modified = this.safePaths(changes.modified);
      const removed = this.safePaths(changes.removed);
      if (added) lines.push('新增：' + added);
      if (modified) lines.push('修改：' + modified);
      if (removed) lines.push('删除：' + removed);
    }
    const files = this.safePaths(detail.files);
    if (files) lines.push('文件：' + files);
    return lines.join('\n');
  }
  private orderedLogs(): WorkspaceItem[] {
    return this.timeline.slice().sort((a: WorkspaceItem, b: WorkspaceItem) => (b.seq || 0) - (a.seq || 0));
  }
  private cancel(): void {
    AlertDialog.show({ title: '取消操作', message: '确定取消此操作吗？操作将等待安全停止。',
      primaryButton: { value: '暂不取消', action: () => {} },
      secondaryButton: { value: '确认取消', action: () => { this.onRequest('tasks.cancel', { taskId: this.taskId() }); } } });
  }
  @Builder
  detailPage() {
    Column({ space: 12 }) {
      if (!this.connected) { Text('当前离线，显示已保存的内容。').fontSize(13).fontColor(this.theme.secondary).width('100%') }
      Column({ space: 8 }) {
        Text(this.task.title || this.kind()).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
        Text(taskStatus(this.task)).fontSize(18).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
        Text(this.kind() + ' · ' + this.trigger()).fontSize(13).fontColor(this.theme.secondary).width('100%')
      }.alignItems(HorizontalAlign.Start).width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14)
      TaskRecordText({ title: '需求', value: this.requestText || this.task.request || '', loading: this.requestLoading, connected: this.connected })
      TaskRecordText({ title: '结果', value: this.replyText || (this.replyLoading ? '' : taskOutcome(this.task)), loading: this.replyLoading, connected: this.connected })
      Column({ space: 8 }) {
        if (this.safeCode(this.task.errorCode || '') &&
          !(this.task.state === 'waiting_download' && this.task.errorCode === 'E_PACKAGE_DOWNLOAD_PENDING')) {
          Text('原因：' + this.safeCode(this.task.errorCode || '')).fontSize(14).fontColor(this.theme.red).width('100%')
          if (this.replyText && this.replyText !== taskOutcome(this.task)) {
            Text(taskOutcome(this.task)).fontSize(14).lineHeight(22).fontColor(this.theme.ink).width('100%')
          }
        }
        Text('下一步').fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
        Text(taskNext(this.task)).fontSize(14).lineHeight(22).fontColor(this.theme.secondary).width('100%')
        if (localEventTime(this.task.createdAt)) {
          Text('创建于 ' + localEventTime(this.task.createdAt)).fontSize(12).fontColor(this.theme.faint).width('100%')
        }
        if (localEventTime(this.task.updatedAt)) {
          Text('更新于 ' + localEventTime(this.task.updatedAt)).fontSize(12).fontColor(this.theme.faint).width('100%')
        }
      }.alignItems(HorizontalAlign.Start).width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14)
      if (this.task.state === 'waiting_download') {
        Button('下载安装包').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => this.onRequest('packages.open', { taskId: this.taskId() })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      } else if (this.task.state === 'waiting_configuration' || this.task.deliveryResumable === true) {
        Button(this.task.state === 'waiting_configuration' ? '完成配置后继续' : '继续交付').width('100%').height(48)
          .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).enabled(this.connected && !this.busy)
          .onClick(() => this.onRequest('tasks.resume', { taskId: this.taskId() })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
      if (this.task.kind !== 'chat' && this.task.state === 'succeeded' && this.task.appId) {
        Button('打开应用').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .enabled(this.connected && !this.busy).onClick(() => this.onRequest('apps.open', { appId: this.task.appId })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
      if (canCancelWorkspaceTask(this.task)) {
        Button('取消操作').width('100%').height(48).fontColor(this.theme.red).backgroundColor(this.theme.surface)
          .enabled(this.connected && !this.busy).onClick(() => this.cancel()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
    }.width('100%')
  }
  @Builder
  logsPage() {
    Column({ space: 10 }) {
      Text('最新在上').fontSize(12).fontColor(this.theme.faint).width('100%')
      if (!this.connected) { Text('当前离线，显示已加载的记录。').fontSize(13).fontColor(this.theme.secondary).width('100%') }
      if (this.timeline.length === 0) {
        Text(this.timelineLoading ? '正在加载执行日志…' : (this.connected ? '暂无执行日志' : '离线，暂无已加载的日志'))
          .fontSize(14).fontColor(this.theme.secondary).width('100%').padding(20).backgroundColor(this.theme.surface).borderRadius(14)
      }
      ForEach(this.orderedLogs(), (item: WorkspaceItem, index: number) => {
        Column({ space: 6 }) {
          Row() {
            Text(this.stage(item)).fontSize(15)
              .fontWeight(FontWeight.Medium).fontColor(this.theme.ink).layoutWeight(1)
            Text(localEventTime(item.at)).fontSize(12).fontColor(this.theme.faint)
          }.width('100%')
          if (this.safeCode(item.detail?.errorCode || item.errorCode || '')) {
            Text('诊断：' + this.safeCode(item.detail?.errorCode || item.errorCode || ''))
              .fontSize(13).fontColor(this.theme.red).width('100%').copyOption(CopyOptions.LocalDevice)
          }
          if (timelineFacts(item.detail)) {
            Text(timelineFacts(item.detail)).fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')
              .copyOption(CopyOptions.LocalDevice)
          }
          if (this.files(item)) {
            Text(this.files(item)).fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')
              .wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice)
          }
        }.alignItems(HorizontalAlign.Start).width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14)
      }, (item: WorkspaceItem, index: number) => String(item.seq || index))
      if (this.hasMoreLogs) {
        Button(this.timelineLoading ? '正在加载…' : '查看更多步骤').width('100%').height(48)
          .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).enabled(this.connected && !this.busy && !this.timelineLoading)
          .onClick(() => this.onLoadMoreLogs()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
    }.width('100%')
  }
  build() {
    Column() {
      SecondaryPageHeader({ title: this.detailTitle(), showRefresh: true, busy: !this.connected || !!this.busy,
        onBack: this.onBack, onRefresh: this.onRefresh, backId: 'task-record-back', refreshId: 'task-record-refresh' })
        .padding({ left: UiLayout.page, right: UiLayout.page, top: 8, bottom: 8 })
      Row({ space: 8 }) {
        Button(this.detailTitle()).layoutWeight(1).height(48).fontColor(this.tab === 0 ? this.theme.blue : this.theme.secondary)
          .backgroundColor(this.tab === 0 ? this.theme.blueTint : this.theme.surface).onClick(() => { this.tab = 0; }).id('task-detail-tab').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        Button('执行日志').layoutWeight(1).height(48).fontColor(this.tab === 1 ? this.theme.blue : this.theme.secondary)
          .backgroundColor(this.tab === 1 ? this.theme.blueTint : this.theme.surface).onClick(() => { this.tab = 1; }).id('task-log-tab').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }.width('100%').padding({ left: 16, right: 16, bottom: 8 })
      if (this.feedback) { Text(this.feedback).fontSize(13).fontColor(this.theme.secondary).width('100%').padding({ left: 16, right: 16, bottom: 8 }) }
      ForEach([this.taskId()+':'+this.tab],(key:string)=>{
        Scroll(this.scroller) {
          Column() {
            if (this.tab === 0) { this.detailPage() } else { this.logsPage() }
          }.width('100%').padding({ left: 16, right: 16, top: 4, bottom: 24 })
        }.layoutWeight(1).width('100%').initialOffset({xOffset:0,yOffset:this.readScrollOffset(key)})
          .onAppear(()=>this.restoreScroll(key))
          .onTouch((event:TouchEvent)=>{if(event.type===TouchType.Move){this.restoreGeneration++;this.restoreTarget=-1;}})
          .onDidScroll(()=>{if(key===this.restoreKey&&this.restoreTarget<0)this.onScrollOffset(key,Math.max(0,this.scroller.currentOffset().yOffset));})
          .align(Alignment.TopStart).scrollBar(BarState.Auto).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
      },(key:string)=>key)
    }.width('100%').height('100%').backgroundColor(Color.Transparent)
  }
}



