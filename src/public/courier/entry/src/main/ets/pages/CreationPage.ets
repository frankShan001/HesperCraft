import { UiLayout, UiDataSource } from '../components/UiLayout';
import { ActionMaterial, ControlSurface, FrostedSurface } from '../components/ControlMaterial';
import { PrimaryPageHeader } from '../components/PrimaryPageHeader';
import { ChatImageDraft } from '../model/ChatAttachments';
import { ChatMessage } from '../model/Conversation';
import { MessageBubble } from '../components/MessageBubble';
import { AgentEventBubble } from '../components/AgentEventBubble';
import { StudioProjectsPanel } from '../components/StudioProjectsPanel';
import { StudioProject,StudioExecution,studioTargetLabel } from '../model/StudioProjects';
import { AgentItem, AgentOption, agentDisplayItems } from '../model/AgentConversation';
import { ConversationPosition, readingAnchorIndex } from '../model/ConversationScroll';
import { Theme } from '../components/Theme';
import { ConversationAvailability, WorkspaceItem, AssistantSelection, AssistantTool, AssistantModel, workspaceStateLabel, copySessionItem, assistantToolLabel } from '../model/Workspace';
import { sessionGroup } from '../model/ChatPresentation';
import { appMentionMatches, mentionTrigger, removeMentionTrigger } from '../model/AppMentions';

interface SessionWindowRow { group: string; item: WorkspaceItem; key: string; }

@Component
export struct CreationPage {
  @Prop studioProjects:StudioProject[]=[];
  @Prop studioExecutions:StudioExecution[]=[];
  @Prop studioSelectedIds:string[]=[];
  @Prop studioFeedback:string='';
  @Prop studioCapacity:number=1;
  @Prop studioHasMore:boolean=false;
  @Prop studioParallel:boolean=false;
  onStudioSelect:(ids:string[])=>void=()=>{};
  onStudio:(action:string,value:string)=>void=()=>{};
  @State studioSheet:boolean=false;
  @Prop @Watch('agentItemsChanged') agentItems: AgentItem[] = [];
  @Prop nativeMode: boolean = true;
  @Prop permissionMode: string = 'ask';
  @Prop permissionModeBusy: boolean = false;
  onPermissionMode: (mode:string)=>void = ()=>{};
  onStop: () => void = () => {};
  onPermission: (permissionId: string, optionId: string) => void = () => {};
  onDelivery: (operationId: string) => void = () => {};
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop messages: ChatMessage[] = [];
  @Prop imageDrafts: ChatImageDraft[] = [];
  @Prop imagesBusy: boolean = false;
  onAddImages: () => void = () => {};
  onRemoveImage: (localId: string) => void = () => {};
  @Prop assistantTools: AssistantTool[] = [];
  @Prop assistantSelection: AssistantSelection = { toolId: '', model: '' };
  @Prop assistantStatus: string = '';
  @Prop assistantBusy: boolean = false;
  @Prop availability: ConversationAvailability = {state:'checking',label:'正在检查 AI 工具',reason:'',action:'recheck',canSend:false};
  @Prop blockedMessage: boolean = false;
  onAvailabilityCheck: ()=>void = ()=>{};
  onBlockedResume: ()=>void = ()=>{};
  @Prop boundToolId: string = '';
  @Prop toolBindingUnknown: boolean = false;
  @Prop @Watch('sessionFilterChanged') sessionToolFilter: string = '';
  @State showOtherTools: boolean = false;
  @Prop @Watch('sessionRowsChanged') sessionItems: WorkspaceItem[] = [];
  @Prop @Watch('mentionRowsChanged') appItems: WorkspaceItem[] = [];
  @Prop mentionedApp: WorkspaceItem = {};
  @Prop mentionLoading: boolean = false;
  @Prop mentionTruncated: boolean = false;
  @Prop @Watch('sessionChanged') selectedSessionId: string = '';
  @Prop selectedSessionTitle: string = '';
  @Prop sessionArchived: boolean = false;
  @Prop @Watch('sessionFilterChanged') showArchived: boolean = false;
  @Prop sessionListCursor: number = 0;
  @Prop historyReadOnly: boolean = false;
  @Prop historyCursor: number = 0;
  @Prop historyLoading: boolean = false;
  @Prop historyError: string = '';
  @Prop historyWindowShifted: boolean = false;
  @Prop hasNewMessages: boolean = false;
  @Prop @Watch('backRequested') backSignal: number = 0;
  @Prop sessionCreating: boolean = false;
  onDepthChanged: (depth: number) => void = () => {};
  @Prop connected: boolean = false;
  @Prop relayConnected: boolean = false;
  @Prop waiting: boolean = false;
  @Prop elapsed: number = 0;
  @Link draft: string;
  @State sessionTitle: string = '';
  @Prop @Watch('sessionFilterChanged') sessionQuery: string = '';
  @State menuSessionId: string = '';
  @StorageProp('courierFontScale') fontScale: number = 1;
  @State wideViewport: boolean = false;
  @State shortViewport: boolean = false;
  @State renaming: boolean = false;
  @State confirmingDelete: boolean = false;
  @State sessionSheet: boolean = false;
  @State mentionSheet: boolean = false;
  @State assistantSheet: boolean = false;
  @State attachmentSheet: boolean = false;
  @State conversationMenu: boolean = false;
  @State permissionSheet: boolean = false;
  @State permissionFocus: string = '';
  @State composerFocused: boolean = false;
  @State atLatest: boolean = false;
  @StorageProp('courierKeyboardVisible') keyboardVisible: boolean = false;
  @State menuItem: WorkspaceItem = {};
  @State @Watch('mentionRowsChanged') mentionQuery: string = '';
  private visibleStart: number = 0;
  private mentionIndex: number = -1;
  private readonly groups: string[] = ['置顶', '今天', '昨天', '最近 7 天', '更早或时间未知'];
  @Link @Watch('reportDepth') conversationOpen: boolean;
  scroller: Scroller = new Scroller();
  @Prop readingPosition: ConversationPosition = {anchor:'',index:0,itemY:0,atLatest:true};
  @Prop expandedCards: string[] = [];
  onReadingPosition: (sessionId: string, position: ConversationPosition) => void = () => {};
  onRestoringPosition: (restoring: boolean, atLatest: boolean) => void = () => {};
  onCardExpansion: (sessionId: string, id: string, expanded: boolean) => void = () => {};
  readPageOffset: (key: string) => number = () => 0;
  onPageOffset: (key: string, offset: number) => void = () => {};
  private sessionScroller: Scroller = new Scroller();
  private restoringSessions: boolean = false;
  private restoringPosition: boolean = false;
  private restoreGeneration: number = 0;
  private listReady: boolean = false;
  onMode: (discussion: boolean) => void = () => {};
  onMentionChanged: (app: WorkspaceItem) => void = () => {};
  onDraftChanged: (text: string) => void = () => {};
  onSession: (op: string, id: string, title: string) => void = () => {};
  onAssistantRefresh: () => void = () => {};
  onAssistantSelect: (toolId: string, model: string, profileId: string) => void = () => {};
  onAssistantNew: (toolId: string, model: string, profileId: string) => void = () => {};
  onSend: () => void = () => {};
  onReadReply: (taskId: string) => void = () => {};
  onReadRequest: (taskId: string) => void = () => {};
  onConnection: () => void = () => {};
  onModelManagement: () => void = () => {};
  onRetry: (requestId: string) => void = () => {};
  onCheckRequest: (requestId: string) => void = () => {};
  onResume: (taskId: string) => void = () => {};
  onImprove: (taskId: string) => void = () => {};
  onOperationTask: (taskId: string) => void = () => {};
  onConversationMove: () => void = () => {};
  onConversationBottom: () => void = () => {};
  onGoLatest: () => void = () => {};
  onCancelImprove: () => void = () => {};
  onNewApp: () => void = () => {};
  onPickApp: () => void = () => {};
  onTaskRecords: () => void = () => {};

  private backRequested(): void { this.openHistory(); }
  aboutToAppear(): void { this.agentItemsChanged(); this.sessionRowsChanged(); this.mentionRowsChanged(); this.reportDepth(); }
  aboutToDisappear(): void { this.rememberReadingPosition();this.restoreGeneration++;this.listReady=false;this.onRestoringPosition(false,this.readingPosition.atLatest); }
  private sessionChanged(): void {
    this.showOtherTools = false;
    this.mentionSheet = false; this.mentionIndex = -1; this.assistantSheet = false;
    this.conversationMenu = false; this.permissionSheet = false; this.attachmentSheet = false; this.atLatest = false;
    if(this.listReady)this.restoreReadingPosition();
  }
  private readingKeys(): string[] {
    return this.nativeMode?agentDisplayItems(this.agentItems).map((item: AgentItem)=>
      item.type==='tool'&&item.toolCallId?'tool:'+item.requestId.length+':'+item.requestId+':'+item.toolCallId:item.id):
      this.messages.map((item: ChatMessage)=>item.id);
  }
  private rememberReadingPosition(): void {
    if(!this.listReady||this.restoringPosition||!this.conversationOpen)return;
    const keys=this.readingKeys(),header=(this.historyCursor>0?1:0)+(this.historyReadOnly?1:0),index=Math.max(0,this.visibleStart-header);
    if(!keys[index])return;
    try {
      const rect=this.scroller.getItemRect(index+header);if(rect.height<=0)return;
      this.onReadingPosition(this.selectedSessionId,{anchor:keys[index],index,itemY:rect.y,atLatest:this.scroller.isAtEnd()});
    }catch{}
  }
  private restoreReadingPosition(): void {
    const generation=++this.restoreGeneration,session=this.selectedSessionId,p=this.readingPosition;
    this.restoringPosition=true;this.onRestoringPosition(true,p.atLatest);this.atLatest=p.atLatest;
    setTimeout(()=>{
      if(generation!==this.restoreGeneration||session!==this.selectedSessionId||!this.conversationOpen)return;
      const index=readingAnchorIndex(p,this.readingKeys())+((this.historyCursor>0?1:0)+(this.historyReadOnly?1:0));
      try {if(p.atLatest)this.scroller.scrollEdge(Edge.Bottom);else this.scroller.scrollToIndex(index,false,ScrollAlign.START);}catch{}
      setTimeout(()=>{
        if(generation!==this.restoreGeneration||session!==this.selectedSessionId||!this.conversationOpen)return;
        try {if(!p.atLatest){const rect=this.scroller.getItemRect(index);if(rect.height>0)this.scroller.scrollBy(0,rect.y-p.itemY);}}catch{}
        setTimeout(()=>{
          if(generation!==this.restoreGeneration||session!==this.selectedSessionId||!this.conversationOpen)return;
          this.restoringPosition=false;this.onRestoringPosition(false,p.atLatest);
        },40);
      },40);
    },30);
  }
  private sessionRows: UiDataSource<SessionWindowRow> = new UiDataSource<SessionWindowRow>();
  private mentionRows: UiDataSource<WorkspaceItem> = new UiDataSource<WorkspaceItem>();
  private sessionRowsChanged(): void {
    const rows: SessionWindowRow[] = [];
    for (const group of this.groups) {
      const items=this.sessionItems.filter((item:WorkspaceItem)=>sessionGroup(item)===group);
      if(items.length)rows.push({group,item:{},key:'group:'+group});
      for(const item of items)rows.push({group:'',item,key:'session:'+(item.sessionId||item.id||'')+':'+JSON.stringify([item.title,item.name,item.updatedAt,item.pinned,item.availability?.state,item.availability?.reason,item.availability?.canSend])});
    }
    this.sessionRows.replace(rows);
  }
  private mentionRowsChanged(): void {this.mentionRows.replace(this.appItems.filter((item:WorkspaceItem)=>appMentionMatches(item,this.mentionQuery)));}
  private nativeRows: UiDataSource<AgentItem> = new UiDataSource<AgentItem>();
  private agentItemsChanged(): void { this.nativeRows.replace(agentDisplayItems(this.agentItems)); }
  private sessionListKey(): string {return 'sessions:'+this.sessionToolFilter+':'+this.showArchived+':'+this.sessionQuery;}
  private sessionFilterChanged():void {if(!this.conversationOpen)this.restoreSessionList();}
  private restoreSessionList():void {
    const key=this.sessionListKey(),offset=this.readPageOffset(key);this.restoringSessions=true;
    setTimeout(()=>{
      if(this.conversationOpen||key!==this.sessionListKey())return;
      try{this.sessionScroller.scrollTo({xOffset:0,yOffset:offset});}catch{}
      setTimeout(()=>{if(key===this.sessionListKey())this.restoringSessions=false;},40);
    },30);
  }
  private expandedComposer(): boolean {
    return this.composerFocused || this.keyboardVisible || this.draft.length > 0 || this.imageDrafts.length > 0 ||
      !!this.mentionedApp.appId || this.fontScale >= 1.45;
  }
  private hasDraft(): boolean { return this.draft.trim().length > 0 || this.imageDrafts.length > 0; }
  private pendingPermissions(): AgentItem[] {
    return this.agentItems.filter((item: AgentItem) => item.type === 'permission' && item.options.length > 0 &&
      item.status !== 'resolved' && item.status !== 'ended');
  }
  private activePermission(): AgentItem | undefined {
    return this.pendingPermissions().find((item: AgentItem) => item.permissionId === this.permissionFocus) || this.pendingPermissions()[0];
  }
  private permissionLabel(option: AgentOption): string {
    if (option.kind === 'allow_once') return '仅本次允许';
    if (option.kind === 'allow_always') return '允许后续同类操作';
    if (option.kind === 'reject_once') return '拒绝本次操作';
    if (option.kind === 'reject_always') return '拒绝后续同类操作';
    return option.name;
  }
  private modeLabel():string {
    return this.permissionMode==='full'?'完全访问':this.permissionMode==='auto'?'自动批准':'每次询问';
  }

  @Builder
  permissionModeOption(mode:string,label:string,description:string) {
    Button() {
      Row({space:12}) {
        Image($r('app.media.chat_shield')).width(22).height(22).fillColor(mode==='full'?this.theme.amber:this.theme.secondary)
        Column({space:4}) {
          Text(label).fontSize(16).fontWeight(FontWeight.Medium).fontColor(mode==='full'?this.theme.amber:this.theme.ink).width('100%')
          Text(description).fontSize(12).lineHeight(19).fontColor(this.theme.secondary).width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Text(this.permissionMode===mode?'✓':'').fontSize(20).fontColor(this.theme.blue).width(24)
      }.width('100%')
    }.width('100%').constraintSize({minHeight:80}).padding(14).backgroundColor(this.theme.surface).borderRadius(18)
      .border({width:this.permissionMode===mode?1:0,color:this.theme.blue})
      .enabled(!this.permissionModeBusy && (!this.waiting || (mode==='full')===(this.permissionMode==='full')))
      .onClick(()=>this.onPermissionMode(mode)).id('permission-mode-'+mode)
      .accessibilityText(label+(this.permissionMode===mode?'，已选择':''))
  }
  private choosePermission(optionId: string): void {
    const item = this.activePermission();
    if (item) this.onPermission(item.permissionId, optionId);
    this.permissionSheet = false;
  }
  private openHistory(): void {
    this.rememberReadingPosition();
    this.getUIContext().getFocusController().clearFocus();
    this.conversationOpen = false; this.onSession('sessions.list', '', '');
  }
  private manageCurrent(): void {
    this.conversationMenu = false;
    if (this.selectedSessionId) this.showSessionActions(copySessionItem(
      this.sessionItems.find((item: WorkspaceItem) => item.sessionId === this.selectedSessionId) ||
        { sessionId: this.selectedSessionId }, this.sessionName()));
  }

  @Builder
  iconButton(icon: Resource, label: string, identifier: string, action: () => void) {
    Button({ type: ButtonType.Circle }) {
      Image(icon).width(22).height(22).fillColor(this.theme.ink).accessibilityLevel('no')
    }.width(48).height(48).padding(12).backgroundColor(Color.Transparent)
      .accessibilityText(label).id(identifier).onClick(action)
  }

  @Builder
  attachmentPicker() {
    Column({ space: 12 }) {
      Text('添加到消息').fontSize(19).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
      Button() {
        Row({ space: 14 }) {
          Image($r('app.media.chat_photo')).width(24).height(24).fillColor(this.theme.ink)
          Text(this.imagesBusy ? '正在处理图片…' : '选择图片').fontSize(16).fontColor(this.theme.ink).layoutWeight(1)
          Text('最多 3 张').fontSize(12).fontColor(this.theme.secondary)
        }.width('100%')
      }.constraintSize({ minHeight: UiLayout.row }).padding({ left: 12, right: 12, top: 6, bottom: 6 }).width('100%').backgroundColor(this.theme.surface).borderRadius(12).id('chat-add-images')
        .enabled(!this.imagesBusy && !this.sessionArchived && this.imageDrafts.length < 3)
        .onClick(() => { this.attachmentSheet = false; this.onAddImages(); })
      Button() {
        Row({ space: 14 }) {
          Text('@').fontSize(24).fontColor(this.theme.ink).width(24)
          Text('引用我的应用').fontSize(16).fontColor(this.theme.ink).layoutWeight(1)
          Text('›').fontSize(20).fontColor(this.theme.secondary)
        }.width('100%')
      }.constraintSize({ minHeight: UiLayout.row }).padding({ left: 12, right: 12, top: 6, bottom: 6 }).width('100%').backgroundColor(this.theme.surface).borderRadius(12).id('mention-open')
        .onClick(() => { this.attachmentSheet = false; this.mentionIndex = -1; this.mentionQuery = ''; this.mentionSheet = true; })
    }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
  }

  @Builder
  moreActions() {
    if (this.shortViewport) {
      Scroll() { this.moreActionsContent() }.width('100%').height('100%').align(Alignment.TopStart)
    } else { this.moreActionsContent() }
  }

  @Builder
  moreActionsContent() {
    Column({ space: 10 }) {
      Text('对话选项').fontSize(19).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
      Text(this.sessionName()).fontSize(13).fontColor(this.theme.secondary).width('100%').maxLines(2)
      Button('会话工程 · '+studioTargetLabel(this.studioProjects,this.studioSelectedIds)).height(48).width('100%').fontColor(this.theme.ink)
        .backgroundColor(this.theme.surface).id('chat-studio-projects').onClick(()=>{this.conversationMenu=false;this.studioSheet=true;this.onStudio('list','');})
      Button('管理当前对话').height(48).width('100%').fontSize(15).fontColor(this.theme.ink)
        .backgroundColor(this.theme.surface).id('chat-manage-current').onClick(() => this.manageCurrent()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Button('工具与模型 · ' + this.assistantLabel()).height(48).width('100%').fontSize(14).fontColor(this.theme.ink)
        .backgroundColor(this.theme.surface).id('chat-menu-model')
        .onClick(() => { this.conversationMenu = false; this.assistantSheet = true; this.onAssistantRefresh(); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Button('操作权限' + (this.pendingPermissions().length ? ' · 等待确认' : '')).height(48).width('100%').fontSize(15)
        .fontColor(this.theme.ink).backgroundColor(this.theme.surface).id('chat-menu-permissions')
        .onClick(() => { this.conversationMenu = false; this.permissionSheet = true; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Button('工作室连接 · ' + (this.connected ? '已连接' : '未连接')).height(48).width('100%').fontSize(15)
        .fontColor(this.theme.ink).backgroundColor(this.theme.surface)
        .onClick(() => { this.conversationMenu = false; this.onConnection(); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
  }

  @Builder
  permissionPicker() {
    Column({ space: 16 }) {
      Text('操作权限').fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
      Text(this.permissionModeBusy?'正在保存到工作室…':'当前：'+this.modeLabel()+' · 保存后新对话也沿用').fontSize(13).fontColor(this.theme.secondary).width('100%')
      Scroll() {
        Column({ space: 12 }) {
          this.permissionModeOption('ask','每次询问','需要授权的操作逐次确认后执行')
          this.permissionModeOption('auto','自动批准','在隔离工作区内自动处理工具授权，无需逐次确认')
          this.permissionModeOption('full','完全访问','自动处理授权，并访问工作室执行账号有权限访问的文件')
          if(this.waiting) {
            Text('切换完全访问范围前，请先停止当前执行。每次询问与自动批准可立即切换。')
              .fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
          }
          if (this.activePermission()) {
            Text(this.activePermission()?.title || 'AI 请求执行操作').fontSize(14).lineHeight(22).fontColor(this.theme.ink)
              .width('100%').copyOption(CopyOptions.LocalDevice)
            ForEach(this.activePermission()?.options || [], (option: AgentOption) => {
              Button(this.permissionLabel(option)).width('100%').constraintSize({ minHeight: 48 }).fontSize(15)
                .fontColor(option.kind.startsWith('reject') ? this.theme.secondary : this.theme.blue)
                .backgroundColor(option.kind.startsWith('reject') ? this.theme.surface : this.theme.blueTint)
                .onClick(() => this.choosePermission(option.optionId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }, (option: AgentOption) => option.optionId)
            Button('取消本次操作').height(48).width('100%').fontSize(14).fontColor(this.theme.secondary)
              .backgroundColor(Color.Transparent).onClick(() => this.choosePermission(''))
          }
        }.width('100%')
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto).align(Alignment.TopStart)
    }.width('100%').height('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
  }
  private assistantToolName(tool: AssistantTool): string {
    if (tool.name && tool.name !== tool.toolId) return tool.name;
    switch (tool.toolId.toLowerCase()) {
      case 'codebuddy': return 'CodeBuddy';
      case 'codearts': return '华为云码道 / CodeArts';
      case 'codex': return 'Codex';
      case 'claude': case 'claude-code': return 'Claude Code';
      case 'qwen': case 'qwen-code': return 'Qwen Code';
      case 'gemini': case 'gemini-cli': return 'Gemini CLI';
      case 'dsh': case 'deepseek_harness': case 'deepseek-harness': return 'DeepSeek Harness';
      default: return tool.toolId;
    }
  }
  private assistantModelName(model: AssistantModel): string {
    return model.model === 'default' && (!model.name || model.name === 'default') ? '自动选择' : (model.name || model.model);
  }
  private assistantModelLabel(tool: AssistantTool, model: AssistantModel): string {
    const ambiguous = tool.models.filter((item: AssistantModel) => item.name === model.name).length > 1;
    return this.assistantModelName(model) + (ambiguous ? ' · ' + model.model : '');
  }
  private assistantModelSelected(tool: AssistantTool, model: AssistantModel): boolean {
    return this.assistantSelection.toolId === tool.toolId && this.assistantSelection.model === model.model &&
      this.assistantSelection.profileId === model.profileId;
  }
  private assistantLabel(): string {
    const tool = this.assistantTools.find((item: AssistantTool) => item.toolId === this.assistantSelection.toolId);
    const model = tool?.models.find((item: AssistantModel) => item.model === this.assistantSelection.model && item.profileId === this.assistantSelection.profileId);
    if (!this.assistantSelection.toolId) return '选择工具与模型';
    return (tool ? this.assistantToolName(tool) : this.assistantSelection.toolId) + ' · ' +
      (model ? this.assistantModelName(model) : (this.assistantSelection.model === 'default' ? '自动选择' : this.assistantSelection.model));
  }
  private differentTool(toolId: string): boolean {
    return this.availability.action==='new_session' || this.toolBindingUnknown || !!this.boundToolId && this.boundToolId !== toolId;
  }
  private chooseAssistant(tool: AssistantTool, model: AssistantModel): void {
    if(this.waiting || this.assistantBusy || this.sessionCreating) return;
    if(!this.differentTool(tool.toolId)) { this.onAssistantSelect(tool.toolId,model.model,model.profileId); return; }
    AlertDialog.show({ title: '使用 ' + assistantToolLabel(tool.toolId) + ' 新建对话？',
      message: (this.availability.state==='context_missing' ? '原生会话资料缺失，不能恢复原执行上下文。' : this.toolBindingUnknown ? '原会话的 AI 工具无法确认。' : '当前会话固定使用 ' + assistantToolLabel(this.boundToolId) + '。') +
        '\n将打开独立的新会话，不带入原聊天记录、文件和执行状态。原会话及未发送草稿保留，可从对话列表返回；已安装应用不受影响。',
      autoCancel: true,
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '新建对话', action: () => { this.assistantSheet=false; this.onAssistantNew(tool.toolId,model.model,model.profileId); } }
    });
  }
  private pickerTools(): AssistantTool[] {
    return this.assistantTools.filter((tool: AssistantTool) => !this.boundToolId && !this.toolBindingUnknown || this.showOtherTools || tool.toolId === this.boundToolId);
  }
  private sessionCli(item: WorkspaceItem): string {
    return item.toolBindingUnknown ? '历史 AI 工具 待确认' : assistantToolLabel(item.boundToolId || item.selection?.toolId || '') + (item.boundToolId ? '' : ' · 待开始') + (item.availability && !item.availability.canSend ? ' · '+item.availability.label : '');
  }
  private historyTools(): string[] {
    const tools: string[] = [''];
    for(const tool of this.assistantTools) if(tools.indexOf(tool.toolId)<0)tools.push(tool.toolId);
    for(const item of this.sessionItems) { const tool=item.boundToolId||item.selection?.toolId||'';if(tool&&tools.indexOf(tool)<0)tools.push(tool); }
    if(this.sessionToolFilter&&tools.indexOf(this.sessionToolFilter)<0)tools.push(this.sessionToolFilter);
    return tools;
  }
  private historyToolOptions(): SelectOption[] {
    return this.historyTools().map((tool: string): SelectOption => ({value:tool ? assistantToolLabel(tool) : '全部 AI 工具'}));
  }

  @Builder
  assistantPicker() {
    Column({ space: 8 }) {
      Text('工具与模型').fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
      Text(this.toolBindingUnknown ? '历史 AI 工具 无法确认，请使用其他 AI 工具新建对话。' : this.boundToolId ?
        '此会话绑定 ' + assistantToolLabel(this.boundToolId) + '，可更换该工具的模型。' : '首次发送后固定使用所选工具；空会话可自由选择。')
        .fontSize(12).fontColor(this.theme.secondary).width('100%')
      if (this.waiting) { Text('正在执行，请等待本轮结束后再更换模型或新建对话。').fontSize(12).fontColor(this.theme.amber).width('100%') }
      if (this.boundToolId && !this.assistantBusy && !this.assistantTools.some((tool: AssistantTool)=>tool.toolId===this.boundToolId)) {
        Text('原 AI 工具暂不可用，请在环境设置恢复安装、授权或模型配置。原记录保留；也可使用其他 AI 工具新建对话。')
          .fontSize(13).fontColor(this.theme.amber).width('100%')
      }
      if (this.assistantStatus) { Text(this.assistantStatus).fontSize(12).fontColor(this.theme.secondary).width('100%') }
      Scroll() {
        Column({ space: 4 }) {
          ForEach(this.pickerTools(), (tool: AssistantTool) => {
            Text(this.assistantToolName(tool)).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
            Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
              ForEach(tool.models, (model: AssistantModel) => {
                Button({ type: ButtonType.Normal }) {
                  Text(this.assistantModelLabel(tool, model) + (this.differentTool(tool.toolId) ? ' · 新对话' : this.assistantModelSelected(tool, model) ? '  ✓' : ''))
                    .fontSize(13).fontColor(this.assistantModelSelected(tool, model) ? this.theme.canvas : this.theme.ink)
                    .textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_WORD).width('100%')
                }.width(this.fontScale >= 1.45 || tool.models.length === 1 ? '100%' : '48.5%')
                  .constraintSize({ minHeight: 48 }).padding({ left: 10, right: 10, top: 10, bottom: 10 }).margin({ bottom: 8 })
                  .borderRadius(12).border({ width: 1, color: this.assistantModelSelected(tool, model) ? this.theme.blue : this.theme.border })
                  .backgroundColor(this.assistantModelSelected(tool, model) ? this.theme.blue : this.theme.surface)
                  .attributeModifier(new ControlSurface(this.theme))
                  .enabled(!this.assistantBusy && !this.sessionArchived && !this.waiting && !this.sessionCreating)
                  .accessibilityText(this.assistantModelLabel(tool, model) + (this.differentTool(tool.toolId) ? '，使用此工具新建独立对话' : this.assistantModelSelected(tool, model) ? '，当前选择' : '，选择此模型'))
                  .onClick(() => this.chooseAssistant(tool, model))
              }, (model: AssistantModel) => model.profileId + ':' + model.model)
            }.width('100%')
          }, (tool: AssistantTool) => tool.toolId)
        }.width('100%')
      }.layoutWeight(1).width('100%').align(Alignment.TopStart)
      if ((this.boundToolId || this.toolBindingUnknown) && !this.showOtherTools) {
        Button('使用其他 AI 工具新建对话').height(48).width('100%').fontSize(14).fontColor(this.theme.blue)
          .backgroundColor(this.theme.surface).id('assistant-other-cli').enabled(!this.waiting && !this.sessionCreating)
          .onClick(() => { this.showOtherTools = true; })
      }
      Button() {
        Row({ space: 8 }) {
          if (this.assistantBusy) { LoadingProgress().width(18).height(18).color(this.theme.canvas) }
          else { Text('↻').fontSize(18).fontColor(this.theme.canvas) }
          Text(this.assistantBusy ? '请稍候…' : '刷新模型列表').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.canvas)
        }.justifyContent(FlexAlign.Center)
      }.width('100%').height(48).backgroundColor(this.theme.blue).borderRadius(12)
        .enabled(!this.assistantBusy).onClick(this.onAssistantRefresh).id('assistant-models-refresh').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Text('在工作室管理页配置并验证新模型后，可刷新此列表。')
        .fontSize(12).fontColor(this.theme.secondary).width('100%')
      Button('查看工作室配置').width('100%').height(48).fontSize(13)
        .fontColor(this.theme.blue).backgroundColor(Color.Transparent)
        .onClick(() => { this.assistantSheet = false; this.onModelManagement(); })
    }.width('100%').height('100%').padding(16)
  }

  private historyAnchor(): string {
    const offset = (this.historyCursor > 0 ? 1 : 0) + (this.historyReadOnly ? 1 : 0);
    const index = Math.max(0, Math.min(this.messages.length - 1, this.visibleStart - offset));
    const message = this.messages[index];
    return message ? message.requestId + '|' + message.role : '';
  }
  private reportDepth(): void { this.onDepthChanged(this.conversationOpen ? 1 : 0); }
  private sessionName(): string {
    return this.selectedSessionTitle || this.sessionItems.find((item: WorkspaceItem) => item.sessionId === this.selectedSessionId)?.title ||
      (this.sessionArchived ? '已归档会话' : this.selectedSessionId === 'default' ? '默认会话' : '当前会话');
  }
  private openTask(taskId: string): void {
    this.rememberReadingPosition();
    if (taskId) this.onOperationTask(taskId);
  }

  private updateDraft(text: string): void {
    const index = mentionTrigger(this.draft, text);
    this.draft = text;
    this.onDraftChanged(text);
    if (index >= 0) {
      this.mentionIndex = index;
      this.mentionQuery = '';
      this.mentionSheet = true;
    }
  }

  private chooseMention(item: WorkspaceItem): void {
    if (!item.appId) return;
    const text = removeMentionTrigger(this.draft, this.mentionIndex);
    this.mentionIndex = -1;
    this.draft = text;
    this.onDraftChanged(text);
    this.onMentionChanged(item);
    this.mentionSheet = false;
  }

  private showSessionActions(item: WorkspaceItem): void {
    this.menuItem = item;
    this.menuSessionId = item.sessionId || item.id || '';
    this.sessionTitle = Array.from(item.title || item.name || '').slice(0, 24).join('');
    this.renaming = false;
    this.confirmingDelete = false;
    this.sessionSheet = true;
  }

  @Builder
  sessionActions() {
    Scroll() {
      Column({ space: 10 }) {
        Text(this.menuItem.title || this.menuItem.name || '对话').fontSize(18).fontWeight(FontWeight.Bold)
          .fontColor(this.theme.ink).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        Text(this.sessionCli(this.menuItem)).fontSize(12).fontColor(this.theme.secondary).width('100%')
        if (this.confirmingDelete) {
          Text('删除后不能恢复。已创建的应用和业务操作不会被删除。').fontSize(13)
            .lineHeight(21).fontColor(this.theme.secondary).width('100%')
          Button('确认删除').width('100%').height(48).fontSize(14).fontColor(this.theme.red)
            .backgroundColor(this.theme.surface).id('chat-session-delete-confirm')
            .onClick(() => { this.onSession('sessions.delete', this.menuSessionId, ''); this.sessionSheet = false; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Button('取消').width('100%').height(48).fontSize(14).fontColor(this.theme.secondary)
            .backgroundColor(this.theme.surface).onClick(() => { this.confirmingDelete = false; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        } else if (this.renaming) {
          Text('会话名称最多 24 个字，保存后会同步到这个工作室。').fontSize(12).fontColor(this.theme.secondary)
          TextInput({ text: this.sessionTitle, placeholder: '输入对话名称' }).height(48).width('100%')
            .fontSize(14).fontColor(this.theme.ink).backgroundColor(this.theme.surface).maxLength(48)
            .onChange((value: string) => { this.sessionTitle = Array.from(value).slice(0, 24).join(''); }).id('chat-session-rename-input')
          Text(Array.from(this.sessionTitle).length + '/24').fontSize(12).fontColor(this.theme.secondary).alignSelf(ItemAlign.End)
          Button('保存名称').width('100%').height(48).fontSize(14).fontColor(this.theme.blue)
            .backgroundColor(this.theme.blueTint).enabled(this.sessionTitle.trim().length > 0)
            .id('chat-session-rename-save')
            .onClick(() => { this.onSession('sessions.rename', this.menuSessionId, this.sessionTitle.trim()); this.sessionSheet = false; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        } else {
          if (!this.showArchived) {
            Button(this.menuItem.pinned ? '取消置顶' : '置顶对话').width('100%').height(48).fontSize(14)
              .fontColor(this.theme.ink).backgroundColor(this.theme.surface).id('chat-session-pin')
              .onClick(() => { this.onSession(this.menuItem.pinned ? 'sessions.unpin' : 'sessions.pin', this.menuSessionId, ''); this.sessionSheet = false; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          }
          Button('重命名').width('100%').height(48).fontSize(14).fontColor(this.theme.ink)
            .backgroundColor(this.theme.surface).id('chat-session-rename')
            .onClick(() => { this.renaming = true; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Button(this.showArchived ? '恢复对话' : '归档对话').width('100%').height(48).fontSize(14)
            .fontColor(this.theme.ink).backgroundColor(this.theme.surface).id('chat-session-archive')
            .onClick(() => { this.onSession(this.showArchived ? 'sessions.restore' : 'sessions.archive', this.menuSessionId, ''); this.sessionSheet = false; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Button('删除对话').width('100%').height(48).fontSize(14).fontColor(this.theme.red)
            .backgroundColor(this.theme.surface).id('chat-session-delete').onClick(() => { this.confirmingDelete = true; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
      }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
    }.width('100%').height(this.renaming || this.shortViewport ? '100%' : undefined).align(Alignment.TopStart).scrollBar(BarState.Auto)
  }

  @Builder
  mentionPicker() {
    Column({ space: 12 }) {
      Text('引用我的应用').fontSize(19).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
      TextInput({ text: this.mentionQuery, placeholder: '搜索应用' }).height(48).width('100%')
        .fontSize(14).fontColor(this.theme.ink).placeholderColor(this.theme.faint).backgroundColor(this.theme.surface).maxLength(100)
        .onChange((value: string) => { this.mentionQuery = value; }).id('mention-search')
      List({space:8}) {
        if (!this.appItems.some((item: WorkspaceItem) => appMentionMatches(item, this.mentionQuery))) {
          ListItem() {Text(this.mentionLoading ? '正在读取应用…' : this.appItems.length ? '没有匹配的应用' : '暂无可引用的应用').fontSize(13).fontColor(this.theme.secondary).width('100%').padding(16)}
        }
        LazyForEach(this.mentionRows, (item: WorkspaceItem) => {
          ListItem() {
            Row({ space: 12 }) {
              if (item.iconDataUri) {
                Image(item.iconDataUri).width(42).height(42).borderRadius(10).objectFit(ImageFit.Cover)
              } else {
                Text((item.name || item.title || '应').slice(0, 1)).fontSize(18).fontWeight(FontWeight.Medium)
                  .fontColor(this.theme.blue).textAlign(TextAlign.Center).width(42).height(42)
                  .backgroundColor(this.theme.blueTint).borderRadius(10)
              }
              Column({ space: 3 }) {
                Text(item.name || item.title || '未命名应用').fontSize(14).fontColor(this.theme.ink).width('100%')
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(workspaceStateLabel(item.state || item.status || 'draft')).fontSize(11).fontColor(this.theme.secondary).width('100%')
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            }.width('100%').constraintSize({ minHeight: 56 }).padding({ left: 12, right: 12, top: 6, bottom: 6 }).backgroundColor(this.theme.surface).borderRadius(12)
              .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(() => this.chooseMention(item)).id('mention-app-' + (item.appId || ''))
          }
        }, (item:WorkspaceItem)=>(item.appId||'')+':'+JSON.stringify([item.name,item.title,item.state,item.status,item.iconKey]))
        if (this.mentionLoading || this.mentionTruncated) {
          ListItem() {Text(this.mentionLoading ? '正在读取更多应用…' : '已读取前 2000 个应用，其他应用暂未加载。').fontSize(11).fontColor(this.theme.secondary).width('100%').padding(8)}
        }
      }.width('100%').layoutWeight(1).cachedCount(4).scrollBar(BarState.Off)

    }.width('100%').height('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
  }

  @Builder
  sessionSwipeActions(item:WorkspaceItem) {
    Row() {
      if(!this.showArchived) {
        Button(item.pinned?'取消置顶':'置顶').width(64).height(UiLayout.controlSlot(this.fontScale)).fontSize(13).borderRadius(0)
          .fontColor(this.theme.ink).backgroundColor(this.theme.blueTint)
          .id('session-swipe-pin-'+(item.sessionId||''))
          .onClick(()=>this.onSession(item.pinned?'sessions.unpin':'sessions.pin',item.sessionId||'','')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
      Button(this.showArchived?'恢复':'归档').width(64).height(UiLayout.controlSlot(this.fontScale)).fontSize(13).borderRadius(0)
        .fontColor(this.theme.ink).backgroundColor(this.theme.amberTint)
        .id('session-swipe-archive-'+(item.sessionId||''))
        .onClick(()=>this.onSession(this.showArchived?'sessions.restore':'sessions.archive',item.sessionId||'','')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Button('删除').width(64).height(UiLayout.controlSlot(this.fontScale)).fontSize(13).borderRadius(0).fontColor(this.theme.canvas).backgroundColor(this.theme.red)
        .id('session-swipe-delete-'+(item.sessionId||''))
        .onClick(()=>{this.showSessionActions(item);this.confirmingDelete=true;}).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }.height(UiLayout.controlSlot(this.fontScale))
  }

  @Builder
  sessionListRow(item: WorkspaceItem) {
                    Row({ space: 8 }) {
                      Column({space:2}) {
                        Text(item.title || item.name || '新对话').fontSize(14).fontColor(this.theme.ink)
                          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                        Text(this.sessionCli(item)).fontSize(11).fontColor(this.theme.secondary).maxLines(1)
                          .textOverflow({overflow:TextOverflow.Ellipsis}).width('100%')
                      }.height('100%').justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start).layoutWeight(1)
                        .onClick(() => this.onSession('select', item.sessionId || item.id || '', ''))
                        .accessibilityText((item.title || item.name || '新对话') + '，打开对话')
                        .id('chat-session-open-' + (item.sessionId || item.id || ''))
                      Button('···').height(48).width(48).padding(0).fontSize(16).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
                        .accessibilityText('管理对话 ' + (item.title || item.name || '新对话'))
                        .id('chat-session-menu-' + (item.sessionId || item.id || ''))
                        .onClick(() => this.showSessionActions(item))
                    }.width('100%').height(UiLayout.controlSlot(this.fontScale)).constraintSize({ minHeight: 48 })
                      .padding({ left: 12, right: 2 }).backgroundColor(this.theme.surface).borderRadius(10)
                    .gesture(LongPressGesture({ repeat: false }).onAction(() => this.showSessionActions(item)))
  }

  @Builder
  sessionManager() {
    Column({ space: 8 }) {
      Row({ space: 12 }) {
        PrimaryPageHeader({ title: '工厂助手', titleId: 'assistant-home-title' }).layoutWeight(1)
        if (!this.showArchived) {
          Button(this.sessionCreating ? '正在新建…' : '新建对话').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .enabled(this.connected && !this.sessionCreating).accessibilityText('新建对话').id('creation-new-session')
            .onClick(() => this.onSession('sessions.new', '', '新对话')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
      }.width('100%').constraintSize({ minHeight: 48 })
      Row({space:8}) {
      TextInput({ text: this.sessionQuery, placeholder: '搜索对话' }).height(48).layoutWeight(1)
        .onTouch((event: TouchEvent) => event.stopPropagation())
        .fontSize(14).fontColor(this.theme.ink).placeholderColor(this.theme.faint).backgroundColor(this.theme.surface).maxLength(100)
        .onChange((value: string) => { this.sessionQuery = value; this.onSession('sessions.search', '', value); }).id('chat-session-search')
      Select(this.historyToolOptions()).selected(this.historyTools().indexOf(this.sessionToolFilter))
        .value(this.sessionToolFilter ? assistantToolLabel(this.sessionToolFilter) : '全部 AI 工具').font({size:12})
        .width(116).height(48).fontColor(this.theme.ink).backgroundColor(this.theme.surface).id('chat-cli-filter')
        .onSelect((index:number)=>this.onSession('sessions.tool',this.historyTools()[index]||'',''))
      }.width('100%')
      Row({ space: 8 }) {
        Button('对话').height(48).fontSize(13).fontWeight(!this.showArchived ? FontWeight.Bold : FontWeight.Regular)
          .fontColor(!this.showArchived ? this.theme.blue : this.theme.secondary).backgroundColor(Color.Transparent).id('chat-sessions-active')
          .onClick(() => { if (this.showArchived) this.onSession('sessions.toggle', '', ''); })
        Button('归档').height(48).fontSize(13).fontWeight(this.showArchived ? FontWeight.Bold : FontWeight.Regular)
          .fontColor(this.showArchived ? this.theme.blue : this.theme.secondary).backgroundColor(Color.Transparent).id('chat-sessions-archived')
          .onClick(() => { if (!this.showArchived) this.onSession('sessions.toggle', '', ''); })
        Blank().layoutWeight(1)
        Button('操作记录').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
          .id('assistant-task-records').onClick(this.onTaskRecords)
      }.width('100%')
      List({scroller:this.sessionScroller,space:4}) {
          LazyForEach(this.sessionRows, (row: SessionWindowRow) => {
            if (row.group) {
              ListItem() { Text(row.group).fontSize(12).fontColor(this.theme.secondary).width('100%').padding({top:6,bottom:2}) }
            } else {
              ListItem() { this.sessionListRow(row.item) }
                .swipeAction({end:{builder:()=>{this.sessionSwipeActions(row.item)}},edgeEffect:SwipeEdgeEffect.None})
            }
          }, (row: SessionWindowRow)=>row.key)
          if (this.sessionItems.length === 0) {
            ListItem() { Column({space:8}) {
            Text(!this.connected ? '工作室未连接，连接后可读取对话。' : this.sessionQuery.trim() ? '没有匹配的对话' :
              this.showArchived ? '暂未显示已归档的对话。' : '暂未显示最近的对话。')
              .fontSize(14).fontColor(this.theme.secondary).width('100%').padding({ top: 8 })
            if (!this.connected) {
              Button('查看连接').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(this.onConnection).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            } else if (!this.sessionQuery.trim()) {
              Button('刷新对话').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(() => this.onSession('sessions.list', '', '')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
            }.width('100%') }
          }
          if (this.sessionListCursor > 0) {
            ListItem() {
            Button('加载更多对话').width('100%').height(48).fontSize(12).fontColor(this.theme.blue)
              .backgroundColor(this.theme.surface).onClick(() => this.onSession('sessions.more', '', '')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          }
      }.width('100%').layoutWeight(1).cachedCount(4).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
        .onAppear(()=>this.restoreSessionList())
        .onDidScroll(()=>{if(!this.restoringSessions)this.onPageOffset(this.sessionListKey(),Math.max(0,this.sessionScroller.currentOffset().yOffset));})
    }.width('100%').height('100%').padding({ left: 16, right: 16, top: 12, bottom: 8 })
  }

  @Builder
  conversationControls() {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Column() {
          this.iconButton($r('app.media.chat_back'), '返回对话列表', 'creation-sessions', () => this.openHistory())
        }.backgroundColor(this.theme.glass).borderRadius(24)
          .border({ width: 0.5, color: this.theme.glassEdge }).attributeModifier(new FrostedSurface(this.theme))
        Column({ space: 3 }) {
          Text(this.sessionName()).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%').id('creation-session-title')
          Text('工厂助手 · ' + (this.connected ? this.assistantLabel() : '未连接'))
            .fontSize(11).fontColor(this.theme.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%').id('creation-title')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Row() {
          this.iconButton($r('app.media.chat_more'), '更多对话选项', 'chat-more', () => { this.conversationMenu = true; })
        }.backgroundColor(this.theme.glass).borderRadius(26).border({ width: 0.5, color: this.theme.glassEdge }).attributeModifier(new FrostedSurface(this.theme))
      }.width('100%').constraintSize({ minHeight: 48 })
      if (!this.connected) {
        Row({ space: 8 }) {
          Text((this.relayConnected ? '执行端暂未在线' : '工作室未连接') + '，可继续编辑草稿。').fontSize(13).fontColor(this.theme.secondary).layoutWeight(1)
          Button(this.relayConnected ? '查看连接' : '去连接').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .onClick(this.onConnection).id('create-connect').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }.width('100%').padding(10).backgroundColor(this.theme.blueTint).borderRadius(10)
      }
      if (this.connected && !this.availability.canSend) {
        Column({space:6}) {
          Text(this.availability.label).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.amber).width('100%').id('session-cli-state')
          Text(this.availability.reason || '正在核对原 AI 工具，历史和草稿保留。').fontSize(12).fontColor(this.theme.secondary).width('100%')
          Row({space:8}) {
            Button('重新检查').height(36).fontSize(12).fontColor(this.theme.blue).backgroundColor(this.theme.surface).onClick(this.onAvailabilityCheck).id('session-cli-recheck')
            Button(this.availability.action==='new_session'?'新建对话':this.availability.action==='choose_model'?'选择模型':'恢复原工具配置')
              .height(36).fontSize(12).fontColor(this.theme.blue).backgroundColor(this.theme.surface).id('session-cli-recover')
              .onClick(()=>{if(this.availability.action==='new_session'||this.availability.action==='choose_model'){this.showOtherTools=this.availability.action==='new_session';this.assistantSheet=true;this.onAssistantRefresh();}else this.onModelManagement();})
          }.width('100%')
        }.width('100%').padding(10).backgroundColor(this.theme.amberTint).borderRadius(10).alignItems(HorizontalAlign.Start)
      }
      if (this.blockedMessage) {
        Row({space:8}) {
          Text('有未发送消息，内容已保留。').fontSize(12).fontColor(this.theme.secondary).layoutWeight(1)
          Button('继续发送').height(36).fontSize(12).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .enabled(this.connected && this.availability.canSend && !this.sessionArchived).onClick(this.onBlockedResume).id('session-pending-resume')
        }.width('100%')
      }
      if (this.sessionArchived) {
        Text('会话已归档，恢复后可继续发送。').fontSize(12).fontColor(this.theme.amber)
          .width('100%').padding({ top: 8, bottom: 8 })
      }
      if (this.historyError) {
        Row({ space: 8 }) {
          Text('历史读取失败，已有记录保留。' + this.historyError)
            .fontSize(12).fontColor(this.theme.secondary).layoutWeight(1)
          Button('重试').height(48).fontSize(11).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .onClick(() => this.onSession('sessions.history.retry', this.selectedSessionId, '')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }.width('100%').padding(8).backgroundColor(this.theme.amberTint).borderRadius(10)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  conversationBody() {
    Column() {
      if (this.nativeMode ? this.agentItems.length === 0 : this.messages.length === 0) {
        Scroll() {
          Column({ space: 10 }) {
            Blank().layoutWeight(1)
            Text('从一个想法开始').fontSize(23).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').textAlign(TextAlign.Center)
            Text('与工作室上的 AI 直接交流').fontSize(14).fontColor(this.theme.secondary).width('100%').textAlign(TextAlign.Center)
            Blank().layoutWeight(1)
          }.width('100%').height('100%').alignItems(HorizontalAlign.Start)
        }.width('100%').layoutWeight(1).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true }).id('creation-empty-surface')
      } else {
        List({ scroller: this.scroller, space: 10 }) {
          if (this.historyReadOnly) {
            ListItem() { Column({space:8}) {
              Text('正在查看较早的历史片段，原执行和未发送草稿保持。').fontSize(12).fontColor(this.theme.secondary)
              Button('返回最新对话').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(() => this.onSession('sessions.history.latest', this.selectedSessionId, '')).id('chat-history-latest')
            }.width('100%') }
          }
          if (this.historyCursor > 0) {
            ListItem() {
              Button(this.historyLoading ? '正在读取…' : '加载更早的对话').width('100%').height(48).fontSize(12)
                .fontColor(this.theme.blue).backgroundColor(this.theme.surface).enabled(!this.historyLoading)
                .onClick(() => this.onSession('sessions.history.more', this.selectedSessionId, this.historyAnchor()))
                .id('chat-history-more').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          }
          if(this.nativeMode) {
            LazyForEach(this.nativeRows,(item: AgentItem)=>{
              ListItem() {AgentEventBubble({item:item,readOnly:this.historyReadOnly,onPermission:this.onPermission,onExecutionStop:(id:string)=>this.onStudio('stop',id),
                initiallyExpanded:this.expandedCards.indexOf(item.id)>=0,
                onExpansionChanged:(id:string,value:boolean)=>this.onCardExpansion(this.selectedSessionId,id,value),
                onDelivery:(id:string)=>{this.rememberReadingPosition();this.onDelivery(id);},
                onInstallationResult:(id:string)=>this.openTask(id),
                onReviewPermission:(id: string) => { this.permissionFocus = id; this.permissionSheet = true; }})}
            },(item: AgentItem)=>item.id+':'+item.revision.toString())
          } else { ForEach(this.messages, (item: ChatMessage) => {
            ListItem() {
              MessageBubble({ message: item, onRetry: this.onRetry, onReadReply: this.onReadReply, onReadRequest: this.onReadRequest,
                onCheckRequest: this.onCheckRequest, onResume: this.onResume, onImprove: this.onImprove,
                onConnection: this.onConnection, onOperationTask: (taskId: string) => this.openTask(taskId) })
            }
          }, (item: ChatMessage) => item.id + ':' + item.revision.toString()) }
        }.layoutWeight(1).width('100%').padding({ top: 12, bottom: 12 })
          .onAppear(()=>{this.listReady=true;this.restoreReadingPosition();})
          .onDisAppear(()=>{this.listReady=false;this.restoreGeneration++;})
          .onDidScroll(()=>this.rememberReadingPosition())
          .onScrollIndex((start: number) => { this.visibleStart = start; this.atLatest = this.scroller.isAtEnd(); })
          .onTouch((event: TouchEvent) => { if (event.type === TouchType.Move) {
            if(this.restoringPosition){this.restoreGeneration++;this.restoringPosition=false;this.onRestoringPosition(false,false);}
            this.atLatest = false; this.onConversationMove(); } })
          .onScrollStop(() => { if(this.restoringPosition)return;this.atLatest = this.scroller.isAtEnd();this.rememberReadingPosition();if (this.atLatest) this.onConversationBottom(); })
          .scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true }).id('conversation-list')
      }
      if (this.hasNewMessages || this.historyWindowShifted || (!this.atLatest && this.nativeMode && this.agentItems.length > 0)) {
        Button() {
          Row({ space: 6 }) {
            Image($r('app.media.chat_down')).width(18).height(18).fillColor(this.theme.ink)
            if (this.hasNewMessages || this.historyWindowShifted) {
              Text(this.hasNewMessages ? '新消息' : '最新对话').fontSize(12).fontColor(this.theme.ink)
            }
          }
        }.height(48).constraintSize({ minWidth: 48 }).padding({ left: 14, right: 14 }).borderRadius(24)
          .fontColor(this.theme.ink).backgroundColor(this.theme.glass).id('chat-go-latest')
          .accessibilityText('回到最新对话')
          .onClick(() => { this.restoreGeneration++;this.restoringPosition=false;this.onRestoringPosition(false,true);this.atLatest = true;
            if (this.historyWindowShifted) this.onSession('sessions.history.latest', this.selectedSessionId, '');
            else this.onGoLatest(); })
      }
      Column({ space: 6 }) {
        if (this.mentionedApp.appId) {
          Row({ space: 6 }) {
            Text('@ ' + (this.mentionedApp.name || this.mentionedApp.title || '应用')).fontSize(12)
              .fontColor(this.theme.blue).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            Button('×').width(48).height(48).padding(0).fontSize(18).fontColor(this.theme.secondary)
              .backgroundColor(Color.Transparent).accessibilityText('移除本条消息的应用引用')
              .onClick(() => this.onMentionChanged({})).id('mention-clear')
          }.padding({ left: 12, right: 4 }).constraintSize({ minHeight: 48 }).backgroundColor(this.theme.blueTint).borderRadius(16)
            .constraintSize({ maxWidth: '100%' }).id('mention-chip')
        }
        if (this.imageDrafts.length > 0) {
          Row({ space: 8 }) {
            ForEach(this.imageDrafts, (item: ChatImageDraft) => {
              Column({ space: 2 }) {
                Image(item.uri).width(64).height(64).objectFit(ImageFit.Cover).borderRadius(8)
                  .accessibilityText('待发送图片')
                Button('移除').height(48).constraintSize({ minWidth: 48 }).fontSize(13).fontColor(this.theme.red).backgroundColor(Color.Transparent)
                  .enabled(!this.imagesBusy).onClick(() => this.onRemoveImage(item.localId))
                  .accessibilityText('移除待发送图片')
              }
            }, (item: ChatImageDraft) => item.localId)
          }.width('100%')
        }
        Row({ space: 2 }) {
          if (!this.expandedComposer()) {
            this.iconButton($r('app.media.chat_plus'), '添加图片或引用应用', 'chat-attachments', () => { if(!this.historyReadOnly)this.attachmentSheet = true; })
          }
          TextArea({ text: this.draft, placeholder: this.connected ? '发消息给工作室 AI' : '连接后发送，草稿会保留' })
            .onTouch((event: TouchEvent) => event.stopPropagation())
            .fontSize(16).fontColor(this.theme.ink).placeholderColor(this.theme.faint).backgroundColor(Color.Transparent)
            .height(this.expandedComposer() ? 56 : 48).layoutWeight(1).padding({ left: 8, right: 8, top: 12, bottom: 8 })
            .maxLength(4000).enabled(!this.historyReadOnly).onChange((text: string) => this.updateDraft(text)).id('prompt-input')
            .onFocus(() => { this.composerFocused = true; }).onBlur(() => { this.composerFocused = false; })
          if (!this.expandedComposer()) { this.submitControl() }
        }.width('100%')
        if (this.expandedComposer()) {
          Row({ space: 8 }) {
            this.iconButton($r('app.media.chat_plus'), '添加图片或引用应用', 'chat-attachments', () => { if(!this.historyReadOnly)this.attachmentSheet = true; })
            Button({ type: ButtonType.Circle }) {
              Stack({ alignContent: Alignment.TopEnd }) {
                Image($r('app.media.chat_shield')).width(22).height(22)
                  .fillColor(this.pendingPermissions().length ? this.theme.amber : this.theme.secondary)
                if (this.pendingPermissions().length) {
                  Column().width(7).height(7).backgroundColor(this.theme.amber).borderRadius(4)
                }
              }.width(26).height(26)
            }.width(48).height(48).padding(10).backgroundColor(Color.Transparent).id('chat-permissions')
              .accessibilityText('操作权限，'+this.modeLabel() + (this.pendingPermissions().length ? '，等待确认' : ''))
              .onClick(() => { this.permissionSheet = true; })
            Button() {
              Text(this.assistantLabel() + ' ⌄').fontSize(12).fontColor(this.theme.secondary)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.layoutWeight(1).height(48).padding(0).backgroundColor(Color.Transparent).id('chat-assistant-selector')
              .accessibilityText('选择工具与模型，' + this.assistantLabel())
              .onClick(() => { this.assistantSheet = true; this.onAssistantRefresh(); })
            this.submitControl()
          }.width('100%')
        }
      }.width('100%').padding({ left: 6, right: 6, top: this.expandedComposer() ? 6 : 2, bottom: 2 })
        .backgroundColor(this.theme.glass).border({ width: 0.5, color: this.theme.glassEdge }).attributeModifier(new FrostedSurface(this.theme))
        .borderRadius(this.expandedComposer() ? 26 : 30)
        .shadow({ radius: 16, color: this.theme.shadow, offsetX: 0, offsetY: 3 })
        .margin({ top: 4, bottom: 4 })

    }.width('100%').height('100%')
  }

  @Builder
  submitControl() {
    Button({ type: ButtonType.Circle }) {
      Image(this.waiting && !this.hasDraft() ? $r('app.media.chat_stop') : $r('app.media.chat_arrow_up'))
        .width(22).height(22).fillColor(this.hasDraft() || this.waiting ? this.theme.canvas : this.theme.secondary)
    }.width(48).height(48).padding(12).backgroundColor(this.hasDraft() || this.waiting ? this.theme.blue : this.theme.surface)
      .enabled(!this.historyReadOnly && (this.waiting && !this.hasDraft() || this.connected && this.availability.canSend && !this.sessionArchived && !this.imagesBusy && !this.assistantBusy && this.hasDraft()))
      .accessibilityText(this.waiting && !this.hasDraft() ? '停止当前执行' : this.imagesBusy ? '正在处理图片' : this.waiting ? '发送补充消息' : '发送消息')
      .id(this.waiting && !this.hasDraft() ? 'chat-stop' : 'send-button')
      .onClick(() => { if (this.waiting && !this.hasDraft()) this.onStop(); else this.onSend(); })
  }

  @Builder
  conversation() {
    Column() {
      this.conversationControls()
      if(this.studioSelectedIds.length){
        Button('本条目标：'+studioTargetLabel(this.studioProjects,this.studioSelectedIds)).height(48).width('100%').fontSize(13)
          .fontColor(this.theme.blue).backgroundColor(this.theme.surface).onClick(()=>{this.studioSheet=true;this.onStudio('list','');}).id('studio-current-target')
      }
      Column() { this.conversationBody() }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').padding({ left: 16, right: 16, top: 8 })
  }

  build() {
    Stack() {
      Column() {
        if (!this.conversationOpen) { this.sessionManager() }
        else { this.conversation() }
      }.width('100%').height('100%').backgroundColor(Color.Transparent)
        .bindSheet($$this.sessionSheet, this.sessionActions(), { height: this.renaming || this.shortViewport ? '92%' : SheetSize.FIT_CONTENT, showClose: true,
          keyboardAvoidMode: SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE,
          backgroundColor: this.theme.frosted, blurStyle: BlurStyle.COMPONENT_REGULAR })
      Column().width(0).height(0)
        .bindSheet($$this.assistantSheet, this.assistantPicker(), { height: this.shortViewport || this.fontScale >= 1.45 ? '92%' : '65%', showClose: true,
          backgroundColor: this.theme.frosted, blurStyle: BlurStyle.COMPONENT_REGULAR })
      Column().width(0).height(0)
        .bindSheet($$this.mentionSheet, this.mentionPicker(), { height: this.shortViewport ? '92%' : '70%', showClose: true,
          keyboardAvoidMode: SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE,
          backgroundColor: this.theme.frosted, blurStyle: BlurStyle.COMPONENT_REGULAR })
      Column().width(0).height(0)
        .bindSheet($$this.attachmentSheet, this.attachmentPicker(), { height: SheetSize.FIT_CONTENT, showClose: true,
          backgroundColor: this.theme.frosted, blurStyle: BlurStyle.COMPONENT_REGULAR })
      Column().width(0).height(0)
        .bindSheet($$this.conversationMenu, this.moreActions(), { height: this.shortViewport ? '92%' : SheetSize.FIT_CONTENT, showClose: true,
          backgroundColor: this.theme.frosted, blurStyle: BlurStyle.COMPONENT_REGULAR })
      Column().width(0).height(0)
        .bindSheet($$this.studioSheet,this.studioPanel(),{height:'85%',showClose:true,backgroundColor:this.theme.canvas})
      Column().width(0).height(0)
        .bindSheet($$this.permissionSheet, this.permissionPicker(), { height: '75%', showClose: true,
          backgroundColor: this.theme.frosted, blurStyle: BlurStyle.COMPONENT_REGULAR })
    }.width('100%').height('100%')
      .onAreaChange((_previous: Area, area: Area) => { this.shortViewport = Number(area.height) < 440;
        this.wideViewport = Number(area.width) >= 600 && Number(area.width) > Number(area.height); })
  }
  @Builder
  studioPanel(){
    StudioProjectsPanel({projects:this.studioProjects,executions:this.studioExecutions,selectedIds:this.studioSelectedIds,
      feedback:this.studioFeedback,capacity:this.studioCapacity,parallel:this.studioParallel,hasMore:this.studioHasMore,onSelect:this.onStudioSelect,onMore:()=>this.onStudio('more',''),
      onCreate:(name:string)=>this.onStudio('create',name),onRefresh:()=>this.onStudio('list',''),
      onParallel:(enabled:boolean)=>this.onStudio('configure',enabled?'true':'false'),onStop:(id:string)=>this.onStudio('stop',id)})
  }
}
