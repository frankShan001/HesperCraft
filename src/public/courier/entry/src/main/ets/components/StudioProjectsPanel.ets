import { Theme } from './Theme';
import { StudioProject, StudioExecution, studioExecutionLabel, studioExecutionActive } from '../model/StudioProjects';
@Component
export struct StudioProjectsPanel {
  @StorageLink('courierTheme') theme:Theme=new Theme('anime');
  @Prop projects:StudioProject[]=[];
  @Prop executions:StudioExecution[]=[];
  @Prop selectedIds:string[]=[];
  @Prop feedback:string='';
  @Prop capacity:number=1;
  @Prop parallel:boolean=false;
  @Prop hasMore:boolean=false;
  @State name:string='';
  onSelect:(ids:string[])=>void=()=>{};
  onCreate:(name:string)=>void=()=>{};
  onRefresh:()=>void=()=>{};
  onMore:()=>void=()=>{};
  onParallel:(enabled:boolean)=>void=()=>{};
  onStop:(id:string)=>void=()=>{};
  private select(id:string):void {
    if(this.selectedIds.indexOf(id)>=0)this.onSelect(this.selectedIds.filter((v:string)=>v!==id));
    else if(this.selectedIds.length<4)this.onSelect(this.selectedIds.concat([id]));
  }
  build(){
    Column({space:12}){
      Row(){Text('会话工程').fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).layoutWeight(1)
        Button('刷新').height(48).fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(this.onRefresh).id('studio-refresh')}.padding({right:48})
      Text('选择本条消息的目标，最多4个。每个 App 独立保存源码、上下文和安装结果。').fontSize(13).fontColor(this.theme.secondary).width('100%')
      Button(this.selectedIds.length?'改为由助手安排':'✓ 由助手安排').height(48).width('100%').fontColor(this.theme.blue)
        .backgroundColor(this.theme.surface).onClick(()=>this.onSelect([])).id('studio-target-auto')
      if(this.feedback){Text(this.feedback).fontSize(13).fontColor(this.theme.secondary).width('100%')}
      Scroll(){Column({space:8}){
        ForEach(this.projects,(p:StudioProject)=>{
          Button(){Column({space:4}){
            Text((this.selectedIds.indexOf(p.projectId)>=0?'✓ ':'')+p.name).fontSize(15).fontColor(this.theme.ink).width('100%')
            Text(p.source?.kind==='imported'?'来自固定版本源码':'自制工程').fontSize(12).fontColor(this.theme.secondary).width('100%')
          }.padding(12)}.width('100%').constraintSize({minHeight:48}).backgroundColor(this.theme.surface).onClick(()=>this.select(p.projectId)).id('studio-project-'+p.projectId)
        },(p:StudioProject)=>p.projectId)
        if(this.hasMore){Button('更多工程').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.surface).onClick(this.onMore).id('studio-more')}
        if(!this.projects.length){Text('暂无工程，可以先创建，或在对话中说明需要制作的 App。').fontSize(14).fontColor(this.theme.secondary)}
        TextInput({text:this.name,placeholder:'新工程名称'}).maxLength(100).onChange((v:string)=>{this.name=v;}).id('studio-project-name')
        Button('创建独立工程').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
          .enabled(this.name.trim().length>0).onClick(()=>{this.onCreate(this.name.trim());this.name='';}).id('studio-project-create')
        Row(){Text('并行执行').fontSize(15).fontColor(this.theme.ink).layoutWeight(1)
          Toggle({type:ToggleType.Switch,isOn:this.parallel}).selectedColor(this.theme.blue).enabled(this.capacity>1).onChange(this.onParallel).id('studio-parallel')}
        Text(this.capacity>1?'关闭时按工程顺序执行；开启后，无依赖的工程可并行，资源不足时排队。':'当前资源一次执行一个工程，其余工程排队。').fontSize(12).fontColor(this.theme.secondary).width('100%')
        if(this.executions.length){Text('工程进度').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')}
        ForEach(this.executions,(e:StudioExecution)=>{
          Row({space:8}){Column({space:4}){
            Text(this.projects.find((p:StudioProject)=>p.projectId===e.projectId)?.name||'工程').fontSize(14).fontColor(this.theme.ink)
            Text(studioExecutionLabel(e.state)).fontSize(12).fontColor(this.theme.secondary)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            if(studioExecutionActive(e.state)){Button('停止').height(48).fontColor(this.theme.red).backgroundColor(Color.Transparent).onClick(()=>this.onStop(e.executionId))}
          }.width('100%').padding(8).backgroundColor(this.theme.surface).borderRadius(12)
        },(e:StudioExecution)=>e.executionId)
      }.width('100%')}.layoutWeight(1).width('100%')
    }.padding(16).width('100%').height('100%')
  }
}
