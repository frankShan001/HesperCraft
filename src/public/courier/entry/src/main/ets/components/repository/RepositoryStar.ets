import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { Theme } from '../Theme';
import { NodeManagementService } from '../../service/NodeManagementService';
import { GitAccount, GitPlatform } from '../../model/GitRepository';
import { WorkspaceArgs } from '../../model/Workspace';

interface StarReply { starred?: boolean; web?: boolean; message?: string; errorCode?: string; }

@Component
export struct RepositoryStar {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop @Watch('reset') repository: string = '';
  @Prop busy: boolean = false;
  @Prop responseContext: string = '';
  @Prop @Watch('received') response: string = '';
  onAccounts: () => void = () => {};
  onWeb: (url: string) => void = () => {};
  onRequest: (op: string,args: WorkspaceArgs,key: string) => void = () => {};
  @State activeStar: boolean = false;
  @State known: boolean = false;
  @State checking: boolean = false;
  private account: string = '';
  private platform: GitPlatform = 'github';
  private name: string = '';
  private phase: string = '';
  private generation: number = 0;
  private contextKey(): string { return 'star|' + this.repository + '|' + this.account; }
  private reset(): void { this.generation++; this.phase=''; this.checking=false; this.activeStar=false; this.known=false; }
  aboutToDisappear(): void { this.reset(); }

  private async choose(): Promise<void> {
    if (this.checking || this.busy) return;
    const parts = /^https:\/\/(github|gitcode|gitee)\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/?$/.exec(this.repository);
    if (!parts) { this.getUIContext().getPromptAction().showToast({message:'当前仓库地址暂不支持 Star。'}); return; }
    const generation = ++this.generation;
    this.checking = true;
    this.platform = parts[1] as GitPlatform;
    this.name = parts[2].replace(/\.git$/,'');
    const prompt = this.getUIContext().getPromptAction();
    try {
      const pref = await preferences.getPreferences(this.getUIContext().getHostContext() as common.UIAbilityContext,'factory');
      const service = new NodeManagementService(pref);
      const status = await service.load() ? await service.gitStatus() : undefined;
      if (generation !== this.generation) return;
      const accounts = status?.providers.find(p=>p.platform===this.platform)?.accounts.filter((a:GitAccount)=>!a.reauthorizationRequired) || [];
      if (!accounts.length) {
        const choice = await prompt.showDialog({title:'先配置代码托管账号',message:'连接 '+parts[1]+' 账号后即可为这个仓库 Star。',
          buttons:[{text:'稍后',color:this.theme.secondary},{text:'去配置',color:this.theme.blue}]});
        if (generation===this.generation && choice.index===1) this.onAccounts();
        return;
      }
      const select = (index:number):void => {
        if (generation!==this.generation || !accounts[index]) return;
        this.account=accounts[index].id;
        if (this.platform!=='github') void this.openPlatform(accounts[index].login,generation);
        else this.send('status');
      };
      if (accounts.length===1) select(0);
      else this.getUIContext().showTextPickerDialog({range:accounts.map((a:GitAccount)=>a.login),
        onAccept:(choice:TextPickerResult)=>select(Number(choice.index))});
    } catch { if (generation===this.generation) prompt.showToast({message:'未能读取账号，请检查工作室连接后重试。'}); }
    finally { if (generation===this.generation) this.checking=false; }
  }
  private async openPlatform(login:string,generation:number):Promise<void> {
    try {
      const choice=await this.getUIContext().getPromptAction().showDialog({title:'在仓库页面管理 Star',
        message:'请在仓库页面使用 '+login+' 登录，点击 Star 或取消 Star。',
        buttons:[{text:'返回',color:this.theme.secondary},{text:'打开仓库',color:this.theme.blue}]});
      if (choice.index===1 && generation===this.generation) this.onWeb(this.repository);
    } catch {}
  }
  private send(phase:string,enabled?:boolean):void {
    this.phase=phase;
    this.onRequest(phase==='status'?'repositories.starStatus':'repositories.setStar',
      {platform:this.platform,accountId:this.account,fullName:this.name,enabled},this.contextKey());
  }
  private async received(): Promise<void> {
    if (!this.response || !this.phase || this.responseContext!==this.contextKey()) return;
    const generation=this.generation,phase=this.phase;
    this.phase='';
    const prompt=this.getUIContext().getPromptAction();
    try {
      const result=JSON.parse(this.response) as StarReply;
      if (!result.web && typeof result.starred!=='boolean') {
        const access=result.errorCode==='E_REPOSITORY_FORBIDDEN' || result.errorCode==='E_REPOSITORY_AUTH' || result.errorCode==='E_GIT_REAUTH';
        if (access) {
          const choice=await prompt.showDialog({title:'检查 GitHub 授权',
            message:'请检查令牌是否有效。细粒度令牌需有 Metadata 读取权限和账户 Starring 权限；添加或取消 Star 需将 Starring 设为 Read and write。',
            buttons:[{text:'返回',color:this.theme.secondary},{text:'去配置',color:this.theme.blue}]});
          if (choice.index===1 && generation===this.generation) this.onAccounts();
        } else {
          prompt.showToast({message:result.errorCode==='E_REPOSITORY_NETWORK'?'未能连接 GitHub，请检查网络后重试。':result.message || '无法确认 Star 状态，请稍后重试。'});
        }
        return;
      }
      if (result.web) {
        const choice=await prompt.showDialog({title:'前往仓库管理 Star',message:result.message || '可在仓库页面查看或更改 Star。',
          buttons:[{text:'返回',color:this.theme.secondary},{text:'打开仓库',color:this.theme.blue}]});
        if (choice.index===1 && generation===this.generation) this.onWeb(this.repository);
        return;
      }
      this.known=true; this.activeStar=result.starred===true;
      if (phase==='set') { prompt.showToast({message:result.starred?'已为仓库 Star':'已取消 Star'}); return; }
      const action=result.starred?'取消 Star':'确认 Star';
      const choice=await prompt.showDialog({title:this.name,message:result.starred?'当前账号已为此仓库 Star。':'为此应用的源码仓库 Star？',
        buttons:[{text:'返回',color:this.theme.secondary},{text:action,color:this.theme.blue}]});
      if (generation===this.generation && choice.index===1) this.send('set',!result.starred);
    } catch {}
  }
  build() {
    Button(this.activeStar?'★ Star':this.known?'☆ Star':'Star').height(42).fontSize(13).padding({left:10,right:10})
      .fontColor(this.theme.amber).backgroundColor(this.theme.surface).border({width:1,color:this.theme.amber})
      .enabled(!this.busy && !this.checking).accessibilityText('仓库 Star').id('app-repository-star')
      .onClick(()=>{void this.choose();})
  }
}
