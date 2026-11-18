import { ActionMaterial } from './ControlMaterial';
import { AgentItem, AgentOption, AgentPermissionRecord, agentMessage, agentToolTitle,
  agentPermissionPending, agentPermissionResult } from '../model/AgentConversation';
import { MessageBubble } from './MessageBubble';
import { studioExecutionLabel,studioExecutionActive } from '../model/StudioProjects';
import { Theme } from './Theme';
@Component
export struct AgentEventBubble {
  onExecutionStop:(id:string)=>void=()=>{};
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop item: AgentItem = {id:'',type:'',requestId:'',text:'',title:'',status:'',revision:0,at:'',permissionId:'',options:[]};
  @State expanded: boolean = false;
  @Prop initiallyExpanded: boolean = false;
  @Prop readOnly: boolean = false;
  onExpansionChanged: (id:string,value:boolean)=>void = ()=>{};
  aboutToAppear():void {this.expanded=this.initiallyExpanded;}
  private toggleDetails():void {this.expanded=!this.expanded;this.onExpansionChanged(this.item.id,this.expanded);}
  @State permissionSending: string = '';
  private permissionTimer: number = -1;
  onPermission: (permissionId: string, optionId: string) => void = () => {};
  onDelivery: (operationId: string) => void = () => {};
  onInstallationResult: (operationId: string) => void = () => {};
  onReviewPermission: (permissionId: string) => void = () => {};
  private toolTitle(): string {
    if(this.item.type === 'plan') return '执行计划';
    return this.item.toolLabel || agentToolTitle(this.item.title);
  }
  private status(): string {
    if(this.pendingPermissions().length) return '等待授权';
    if(this.item.status==='pending') return '准备执行';
    if(this.item.status==='in_progress') return '执行中';
    if(this.item.status==='completed'||this.item.status==='succeeded') return '已完成';
    if(this.item.status==='failed') return '未完成';
    return this.item.status || (this.item.permissions?.length ? '等待执行记录' : '');
  }
  private pendingPermissions(): AgentPermissionRecord[] {
    return (this.item.permissions || []).filter((permission: AgentPermissionRecord)=>agentPermissionPending(permission));
  }
  private processedPermissions(): AgentPermissionRecord[] {
    return (this.item.permissions || []).filter((permission: AgentPermissionRecord)=>!agentPermissionPending(permission));
  }
  private choosePermission(permissionId: string, optionId: string): void {
    if(this.readOnly||this.permissionSending)return;
    this.permissionSending=permissionId;this.onPermission(permissionId,optionId);
    this.permissionTimer=setTimeout(()=>{this.permissionSending='';this.permissionTimer=-1;},10000);
  }
  aboutToDisappear(): void {if(this.permissionTimer>=0)clearTimeout(this.permissionTimer);}
  private permissionLabel(option: AgentOption): string {
    if(option.kind==='allow_once')return '仅本次允许';
    if(option.kind==='allow_always')return '允许后续同类操作';
    if(option.kind==='reject_once')return '拒绝本次操作';
    if(option.kind==='reject_always')return '拒绝后续同类操作';
    return option.name;
  }
  @Builder
  permissionDetails() {
    if(this.processedPermissions().length) {
      Column({space:6}) {
        Text('授权记录').fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.theme.secondary).width('100%')
        ForEach(this.processedPermissions(),(permission: AgentPermissionRecord)=>{
          Column({space:4}) {
            if(this.item.type==='permissionHistory') {
              Text(agentToolTitle(permission.title)).fontSize(12).fontColor(this.theme.ink).width('100%')
            }
            Text(agentPermissionResult(permission)).fontSize(12).fontColor(this.theme.secondary).width('100%')
              .id('permission-record-'+permission.permissionId)
          }.width('100%').alignItems(HorizontalAlign.Start)
        },(permission: AgentPermissionRecord)=>permission.permissionId)
      }.width('100%').padding(8).alignItems(HorizontalAlign.Start)
    }
  }
  build() {
    if(this.item.type==='user'||this.item.type==='message') {
      Column({space:4}){
        if(this.item.projectName){Text(this.item.projectName).fontSize(12).fontColor(this.theme.secondary).width('100%')}
        MessageBubble({message:agentMessage(this.item),conversationStyle:true})
      }.width('100%')
    } else if(this.item.type==='execution') {
      Row({space:8}){
        Column({space:4}){Text(this.item.projectName||'工程').fontSize(14).fontColor(this.theme.ink)
          Text(studioExecutionLabel(this.item.status)).fontSize(12).fontColor(this.theme.secondary)}.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if(studioExecutionActive(this.item.status)&&this.item.executionId){
          Button('停止').height(48).fontColor(this.theme.red).backgroundColor(Color.Transparent).enabled(!this.readOnly).onClick(()=>this.onExecutionStop(this.item.executionId||''))
        }
      }.width('100%').padding(12).backgroundColor(this.theme.surface).borderRadius(12)
    } else if(this.item.type==='delivery') {
      Flex({direction:FlexDirection.Row,wrap:FlexWrap.Wrap,alignItems:ItemAlign.Center,justifyContent:FlexAlign.SpaceBetween}) {
        Text('安装包已就绪').fontSize(14).fontColor(this.theme.ink)
        if (this.item.operationId) {
          Row({space:8}) {
            Button('下载安装').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
              .enabled(!this.readOnly).onClick(()=>this.onDelivery(this.item.operationId||'')).id('chat-delivery-package')
              .attributeModifier(new ActionMaterial(this.theme, 10, this.fontScale))
            Button('安装详情').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
              .onClick(()=>this.onInstallationResult(this.item.operationId||'')).id('chat-delivery-result')
              .attributeModifier(new ActionMaterial(this.theme, 10, this.fontScale))
          }
        }
      }.width('100%').padding({left:12,right:12,top:6,bottom:6}).backgroundColor(this.theme.surface).borderRadius(12)
    } else if(this.item.type==='permissionHistory') {
      Column({space:4}) {
        Button('授权记录 · '+(this.item.permissions?.length || 0)+'项 '+(this.expanded?'⌃':'›'))
          .height(48).fontSize(12).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
          .onClick(()=>this.toggleDetails()).id('agent-legacy-permissions-'+this.item.id)
        if(this.expanded) {this.permissionDetails()}
      }.width('100%').alignItems(HorizontalAlign.Start)
    } else if(this.item.type==='tool'||this.item.type==='plan') {
      Column({space:6}) {
        if(this.item.projectName){Text(this.item.projectName).fontSize(12).fontColor(this.theme.secondary).width('100%')}
        Button() {
          Row({space:8}) {
            Column().width(6).height(6).backgroundColor(this.item.status==='failed'?this.theme.red:this.theme.blue).borderRadius(3)
            Text(this.toolTitle()).fontSize(13).fontColor(this.theme.ink).layoutWeight(1).maxLines(1)
              .textOverflow({overflow:TextOverflow.Ellipsis}).textAlign(TextAlign.Start)
            Text(this.status()).fontSize(11).fontColor(this.theme.secondary)
            Text(this.expanded?'⌃':'›').fontSize(17).fontColor(this.theme.secondary)
          }.width('100%')
        }.width('100%').constraintSize({minHeight:48}).padding({left:14,right:14})
          .backgroundColor(this.theme.surface).borderRadius(24).onClick(()=>this.toggleDetails())
          .id('agent-tool-'+this.item.id)
          .accessibilityText(this.toolTitle()+'，'+this.status()+'，'+(this.expanded?'收起详情':'展开详情'))
        ForEach(this.pendingPermissions(),(permission: AgentPermissionRecord)=>{
          Column({space:8}) {
            Text(this.permissionSending===permission.permissionId?'正在提交授权…':'请确认是否允许本次操作')
              .fontSize(12).fontColor(this.theme.amber).width('100%')
            ForEach(permission.options,(option: AgentOption)=>{
              Button(this.permissionLabel(option)).width('100%').constraintSize({minHeight:48}).fontSize(14)
                .fontColor(option.kind.startsWith('reject')?this.theme.secondary:this.theme.blue)
                .backgroundColor(option.kind.startsWith('reject')?this.theme.surface:this.theme.blueTint)
                .enabled(!this.permissionSending).onClick(()=>this.choosePermission(permission.permissionId,option.optionId))
                .id('tool-confirm-'+permission.permissionId+'-'+option.optionId)
                .attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            },(option: AgentOption)=>option.optionId)
            Button('取消本次操作').height(48).fontSize(13).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
              .enabled(!this.permissionSending).onClick(()=>this.choosePermission(permission.permissionId,''))
              .id('tool-confirm-'+permission.permissionId+'-cancel')
          }.width('100%').padding(12).alignItems(HorizontalAlign.Start)
        },(permission: AgentPermissionRecord)=>permission.permissionId)
        if(this.expanded&&this.item.text) {
          if(this.item.title) { Text(this.item.title).fontSize(12).fontColor(this.theme.ink).lineHeight(20).width('100%') }
          Text(this.item.text).fontSize(12).fontColor(this.theme.secondary).lineHeight(19).width('100%').copyOption(CopyOptions.LocalDevice)
        }
        if(this.expanded) {this.permissionDetails()}
      }.width('100%').padding(this.expanded||this.pendingPermissions().length>0?8:0)
        .backgroundColor(this.expanded||this.pendingPermissions().length>0?this.theme.surface:Color.Transparent).borderRadius(20)
    } else {
      Text(this.item.text||(this.item.type==='failure'?'执行未完成，工作区已保留，可继续交流。':''))
        .fontSize(12).fontColor(this.item.type==='failure'?this.theme.red:this.theme.secondary).lineHeight(19).width('100%')
    }
  }
}
