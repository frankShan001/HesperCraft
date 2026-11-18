import { DownloadProgress } from './DownloadProgress';
import { UiLayout, UiDataSource } from './UiLayout';
import { ActionMaterial } from './ControlMaterial';
import { RefreshablePageHeader } from './PrimaryPageHeader';
import { Theme } from './Theme';
import { InstallPackageItem, canInstallPackage, obsoleteClientUpdate, newestPackages, packageVersionStatus, downloadedPackageBytes, oldInstalledPackages } from '../model/InstallPackage';

@Observed
class PackageRowState {
  item: InstallPackageItem;
  groupLabel: string = '';
  constructor(item: InstallPackageItem) {this.item=item;}
}
@Component
struct InstallPackageRow {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @ObjectLink row: PackageRowState;
  @Prop busyId: string = '';
  @Prop cleanupBusy: boolean = false;
  @Prop ownBundle: string = '';
  @Prop ownVersion: number = 0;
  @Prop highlighted: boolean = false;
  onPause: (id: string) => void = () => {};
  onResume: (id: string) => void = () => {};
  onRetry: (id: string) => void = () => {};
  onRemove: (id: string) => void = () => {};
  onInstall: (id: string) => void = () => {};
  private status(item: InstallPackageItem): string {
    if(item.installed===true)return packageVersionStatus(item, this.ownBundle, this.ownVersion);
    if(item.state==='verified' && obsoleteClientUpdate(item,this.ownBundle,this.ownVersion)) return item.versionCode===this.ownVersion?'已是当前版本':'旧版本 · 无需安装';
    if(item.state==='queued')return '等待下载';
    if(item.state==='downloading')return '正在下载';
    if(item.state==='paused')return '已暂停';
    if(item.state==='verifying')return '正在校验';
    if(item.state==='verified')return '待安装';
    return '下载失败';
  }

  private showProgress(item: InstallPackageItem): boolean {
    return item.state!=='verified';
  }

  private compactSize(bytes: number): string {
    if(bytes<1024)return bytes+' B';
    if(bytes<1024*1024)return (bytes/1024).toFixed(1)+' KB';
    if(bytes<1024*1024*1024)return (bytes/(1024*1024)).toFixed(1)+' MB';
    return (bytes/(1024*1024*1024)).toFixed(2)+' GB';
  }

  private time(value: number): string {
    const date=new Date(value);
    return date.getFullYear()+'/'+(date.getMonth()+1).toString().padStart(2,'0')+'/'+
      date.getDate().toString().padStart(2,'0')+' '+date.getHours().toString().padStart(2,'0')+':'+
      date.getMinutes().toString().padStart(2,'0');
  }

  private dateLine(item: InstallPackageItem): string {
    if(item.downloadedAt)return '下载完成  '+this.time(item.downloadedAt);
    if(item.fileSavedAt)return '文件保存  '+this.time(item.fileSavedAt);
    if(item.createdAt)return '开始下载  '+this.time(item.createdAt);
    return '下载时间未记录';
  }
  build() {
            Row({space: 8}) {
              Column({space: 4}) {
                  Text(this.row.item.name).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
                    .wordBreak(WordBreak.BREAK_ALL).width('100%')
                Text(this.status(this.row.item)+' · '+this.row.item.versionName+(this.showProgress(this.row.item)?'':' · '+this.compactSize(this.row.item.bytes)))
                  .fontSize(12).fontColor(this.row.item.state==='failed'?this.theme.red:this.theme.secondary).width('100%')
                Text(this.dateLine(this.row.item)).fontSize(12).fontColor(this.theme.secondary).width('100%')
                if(this.showProgress(this.row.item)) {
                  Row() {
                    Text(this.compactSize(this.row.item.received)+' / '+this.compactSize(this.row.item.bytes)).layoutWeight(1).fontSize(12).fontColor(this.theme.secondary)
                    Text(Math.floor(this.row.item.bytes>0?Math.min(100,this.row.item.received/this.row.item.bytes*100):0)+'%').fontSize(12).fontColor(this.theme.secondary)
                  }.width('100%').margin({top:0})
                  DownloadProgress({received:this.row.item.received,total:this.row.item.bytes,state:this.row.item.state})
                }
                if(this.row.item.state==='failed') {
                  Text(this.row.item.errorCode==='E_DOWNLOAD_REAUTHORIZE'?'下载授权已过期，点重试重新获取。':'下载或校验未完成，点重试继续。')
                    .fontSize(12).fontColor(this.theme.red).width('100%')
                }
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Row({space: 8}) {
                if(this.row.item.state==='downloading'||this.row.item.state==='queued') {
                  Button('暂停').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(()=>this.onPause(this.row.item.packageId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }
                if(this.row.item.state==='paused') {
                  Button('继续').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(()=>this.onResume(this.row.item.packageId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }
                if(this.row.item.state==='failed') {
                  Button('重试').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(()=>this.onRetry(this.row.item.packageId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }
                if(canInstallPackage(this.row.item,this.ownBundle,this.ownVersion)) {
                  Button(this.busyId===this.row.item.packageId?'正在提交':'安装').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                    .enabled(!this.cleanupBusy && !this.busyId).onClick(()=>this.onInstall(this.row.item.packageId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }

                Button('⋯').height(48).width(48).padding(0).fontSize(20).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
                  .enabled(!this.cleanupBusy && this.row.item.state!=='verifying').accessibilityText('安装包操作：'+this.row.item.name)
                  .bindMenu([{ value: '删除安装包', action: () => this.onRemove(this.row.item.packageId) }])
              }
            }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14)
              .border({width:this.highlighted?1:0,color:this.theme.blue}).alignItems(VerticalAlign.Center)

  }
}

@Component
export struct InstallPackagesPage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop @Watch('syncRows') items: InstallPackageItem[] = [];
  @Prop @Watch('locateFocusedPackage') focusTaskId: string = '';
  @Prop @Watch('locateFocusedPackage') focusRequest: number = 0;
  @State rows: PackageRowState[] = [];
  @State focusedPackageId: string = '';
  @State focusedName: string = '';
  private packageScroller: Scroller = new Scroller();
  private listReady: boolean = false;
  private focusTimer: number = -1;
  private lastLocated: string = '';
  @Prop feedback: string = '';
  @Prop busyId: string = '';
  @Prop cleanupBusy: boolean = false;
  @Prop ownBundle: string = '';
  @Prop ownVersion: number = 0;
  onPause: (id: string) => void = () => {};
  onResume: (id: string) => void = () => {};
  onRetry: (id: string) => void = () => {};
  onRemove: (id: string) => void = () => {};
  onInstall: (id: string) => void = () => {};
  onBack: () => void = () => {};
  onRefresh: () => void = () => {};

  @Prop cleanupStatus: string = '';
  @Prop cleanupFailed: number = 0;
  onCleanup: (ids:string[])=>void = ()=>{};
  onRetryCleanup: ()=>void = ()=>{};

  private spaceLabel(bytes: number): string { return (bytes / (1024 * 1024)).toFixed(1) + ' MB'; }
  private cleanOld(): void {
    const candidates = oldInstalledPackages(this.items, this.ownBundle, this.ownVersion);
    if (!candidates.length) return;
    const ids = candidates.map((item: InstallPackageItem) => item.packageId);
    AlertDialog.show({ title:'清理旧安装包', message:'可清理 ' + ids.length + ' 份，约 ' + this.spaceLabel(downloadedPackageBytes(candidates)) +
      '。每个应用保留最近两个曾安装版本和当前 Courier。只删除本机 HAP 文件，不卸载应用，不删除源码、账号或签名材料。',
      primaryButton:{ value:'保留', action:()=>{} }, secondaryButton:{ value:'清理旧包', action:()=>{
        this.onCleanup(oldInstalledPackages(this.items, this.ownBundle, this.ownVersion).filter((item: InstallPackageItem)=>ids.includes(item.packageId)).map((item:InstallPackageItem)=>item.packageId));
      } } });
  }

  private rowSource: UiDataSource<PackageRowState> = new UiDataSource<PackageRowState>();
  aboutToAppear():void {this.syncRows();}
  aboutToDisappear():void {this.listReady=false;if(this.focusTimer>=0)clearTimeout(this.focusTimer);this.focusTimer=-1;}
  private locateFocusedPackage():void {
    if(this.focusTimer>=0)clearTimeout(this.focusTimer);
    this.focusTimer=-1;
    const row=this.rows.find((r:PackageRowState)=>r.item.taskId===this.focusTaskId);
    this.focusedPackageId=row?.item.packageId||'';this.focusedName=row?.item.name||'';
    if(!row||!this.listReady)return;
    const key=this.focusRequest+':'+row.item.packageId;
    if(this.lastLocated===key)return;
    this.focusTimer=setTimeout(()=>{
      this.focusTimer=-1;if(!this.listReady||key!==this.focusRequest+':'+this.focusedPackageId)return;
      const index=this.rows.findIndex((r:PackageRowState)=>r.item.packageId===this.focusedPackageId);
      if(index<0)return;
      try {this.packageScroller.scrollToIndex(index,false,ScrollAlign.START);this.lastLocated=key;}catch{}
    },32);
  }
  private syncRows():void {
    this.rows=newestPackages(this.items).sort((a: InstallPackageItem,b: InstallPackageItem)=>a.bundleName.localeCompare(b.bundleName)).map((item:InstallPackageItem,index:number,items:InstallPackageItem[]):PackageRowState=>{
      const current=this.rows.find((row:PackageRowState)=>row.item.packageId===item.packageId);
      const row=current||new PackageRowState(item);row.item=item;row.groupLabel=index===0||items[index-1].bundleName!==item.bundleName?item.name:'';return row;
    });
    this.rowSource.replace(this.rows);
    this.locateFocusedPackage();
  }
  build() {
    Column({space: 12}) {
      RefreshablePageHeader({ title: '安装包管理', onBack: this.onBack, onRefresh: this.onRefresh })
      if(this.focusTaskId) {
        Text(this.focusedName?'当前安装包：'+this.focusedName:'正在定位当前安装包…')
          .fontSize(13).fontColor(this.theme.blue).width('100%').id('package-focus-status')
      }
      if (this.items.length) {
        Text(this.items.length + ' 份 · 已下载约 ' + this.spaceLabel(downloadedPackageBytes(this.items)) + '（不含系统安装占用）')
          .fontSize(12).fontColor(this.theme.secondary).width('100%')
        Button('清理旧包 · 约 ' + this.spaceLabel(downloadedPackageBytes(oldInstalledPackages(this.items, this.ownBundle, this.ownVersion))))
          .height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .enabled(!this.cleanupBusy && oldInstalledPackages(this.items, this.ownBundle, this.ownVersion).length > 0).onClick(()=>this.cleanOld())
      }
      if(this.cleanupStatus) {Text(this.cleanupStatus).fontSize(13).fontColor(this.theme.ink).width('100%').id('package-cleanup-status')}
      if(this.cleanupFailed>0) {Button('重试未完成的清理').height(48).enabled(!this.cleanupBusy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(this.onRetryCleanup)}
      if(this.feedback) {Text(this.feedback).fontSize(12).fontColor(this.theme.secondary).width('100%')}
      if(!this.items.length && !this.feedback) {
        Text('本机暂无安装包。应用构建并签名后，可在这里查看下载进度并安装。')
          .fontSize(14).fontColor(this.theme.secondary).width('100%').padding(16).backgroundColor(this.theme.surface).borderRadius(14)
      }
      List({space:10,scroller:this.packageScroller}) {
          LazyForEach(this.rowSource,(row:PackageRowState,index:number)=>{
            ListItem(){Column({space:8}){
            if (row.groupLabel) {
              Text(row.groupLabel).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').margin({top:8})
            }
            InstallPackageRow({highlighted:row.item.packageId===this.focusedPackageId,cleanupBusy:this.cleanupBusy,row:row,busyId:this.busyId,ownBundle:this.ownBundle,ownVersion:this.ownVersion,onPause:this.onPause,onResume:this.onResume,onRetry:this.onRetry,onRemove:this.onRemove,onInstall:this.onInstall})
            }.width('100%')}
          },(row:PackageRowState)=>row.item.packageId)
      }.width('100%').layoutWeight(1).cachedCount(3).scrollBar(BarState.Off)
        .onAppear(()=>{this.listReady=true;this.locateFocusedPackage();})
    }.width('100%').height('100%').padding(UiLayout.page)
  }
}
