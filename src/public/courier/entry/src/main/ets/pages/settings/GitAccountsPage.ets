import { UiLayout } from '../../components/UiLayout';
import { ActionMaterial } from '../../components/ControlMaterial';
import { RefreshablePageHeader } from '../../components/PrimaryPageHeader';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { Theme } from '../../components/Theme';
import { NodeManagementService } from '../../service/NodeManagementService';
import { GitProvider, GitAccount, GitAuthorization, GitPlatform, officialGitUrl, validGitAuthorization, readSavedGitAuthorization, SavedGitAuthorization, gitPlatformLabel } from '../../model/GitRepository';

@Component
export struct GitAccountsPage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageProp('courierGitAuthorizationRecheck') @Watch('authorizationReturned') returnRevision: number = 0;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @State providers: GitProvider[] = [];
  @State authorization: GitAuthorization | undefined = undefined;
  @State message: string = '';
  @State scopeText: string = '';
  @State busy: boolean = false;
  @State authorized: boolean = false;
  @State showGithubGuide: boolean = false;
  @State githubPrivateRepositories: boolean = false;
  onBack: () => void = () => {};
  onNode: () => void = () => {};
  private service?: NodeManagementService;
  private pref?: preferences.Preferences;
  private pollTimer: number = -1;
  private alive: boolean = true;

  aboutToAppear(): void { this.alive = true; void this.initialize(); }
  aboutToDisappear(): void {
    this.alive = false; this.service?.cancel();
    if (this.pollTimer >= 0) clearInterval(this.pollTimer);
  }
  private authorizationReturned(): void { if(this.alive && this.service && this.authorization && !this.busy)void this.check(); }
  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }
  private async initialize(): Promise<void> {
    try {
      this.pref = await preferences.getPreferences(this.context(), 'factory');
      this.service = new NodeManagementService(this.pref);
      this.authorized = await this.service.load();
      if (!this.authorized) { this.message = '请先在环境设置中完成这部手机的管理授权。'; return; }
      await this.refresh();
      const saved = await this.pref.get('gitAuthorizationV2', '');
      if (!this.alive) return;
      if (typeof saved === 'string' && saved) {
        const value = readSavedGitAuthorization(saved, this.service.gitAuthorizationScope());
        if (value && value.platform !== 'github') { this.authorization = value; await this.check(); }
        else if (value?.platform === 'github') { await this.pref.delete('gitAuthorizationV2'); await this.pref.flush(); }
      }
    } catch { this.message = '无法恢复代码托管账号，请刷新或检查管理授权。'; }
    this.pollTimer = setInterval(() => {
      if (!this.busy && this.authorization && ['pending','processing'].includes(this.authorization.status)) void this.check();
    }, 5000);
  }
  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy || !this.service || !this.alive) return;
    this.busy = true; this.message = '';
    try { await action(); }
    catch (error) { if (this.alive) this.message = error instanceof Error ? error.message : '账号操作未完成，请重试。'; }
    finally { if (this.alive) this.busy = false; }
  }
  private async refresh(): Promise<void> {
    await this.run(async (): Promise<void> => { this.providers = (await this.service!.gitStatus()).providers; });
  }
  private async remember(value: GitAuthorization): Promise<void> {
    this.authorization = value;
    const saved: SavedGitAuthorization = { version: 2, scope: this.service!.gitAuthorizationScope(), authorization: value };
    await this.pref?.put('gitAuthorizationV2', JSON.stringify(saved)); await this.pref?.flush();
  }
  private async start(platform: GitPlatform, accountId?: string): Promise<void> {
    await this.run(async (): Promise<void> => {
      const current = this.authorization;
      if (current?.platform === platform && ['pending','processing'].includes(current.status)) {
        this.message = '已有待完成的授权，请继续官方授权页或检查结果。'; return;
      }
      const value = await this.service!.startGitAuthorization(platform, util.generateRandomUUID(), accountId);
      if (!this.alive) return;
      await this.remember(value);
      if (value.authorizationUrl) await this.open(value.authorizationUrl, platform);
    });
  }
  private async check(): Promise<void> {
    const current = this.authorization; if (!current) return;
    await this.run(async (): Promise<void> => {
      const value = await this.service!.gitAuthorization(current.id);
      if (!this.alive || this.authorization?.id !== current.id) return;
      await this.remember(value);
      if (value.status === 'authorized') {
        this.providers = (await this.service!.gitStatus()).providers;
        this.message = '账号已连接。仓库读写范围以实际授权及分支规则为准。';
      } else if (value.status === 'expired') this.message = '授权已过期，请重新连接。';
      else if (value.status === 'cancelled') this.message = '连接已取消，原账号和源码保留。';
      else if (value.status === 'failed') this.message = value.errorCode === 'E_GIT_IDENTITY_CHANGED' ? '官网登录账号与原账号不一致，请选择原账号重新授权。' : '官网授权未完成，原账号和源码保留；可重新连接。';
      else this.message = '正在等待 GitHub 官网授权，完成后将自动返回。';
    });
  }
  private async cancelAuthorization(): Promise<void> {
    const current=this.authorization;if(!current)return;
    await this.run(async ():Promise<void>=>{
      const value=await this.service!.cancelGitAuthorization(current.id);
      if(!this.alive||this.authorization?.id!==current.id)return;
      await this.remember(value);this.message=value.status==='cancelled'?'连接已取消，原账号和源码保留。':'授权状态已更新，请核对当前账号。';
    });
  }
  private async open(value: string, platform: GitPlatform): Promise<void> {
    if (!officialGitUrl(value, platform)) { this.message = '官方链接校验未通过。'; return; }
    try { await this.context().openLink(value); }
    catch { this.message = '无法打开官方页面，请稍后重试。'; }
  }
  private async openGithubPat(): Promise<void> {
    try { await this.context().openLink('https://github.com/settings/tokens/new?scopes=' +
      (this.githubPrivateRepositories ? 'repo' : 'public_repo')); }
    catch { this.message = '无法打开 GitHub 创建页，请稍后重试。'; }
  }
  private async openGitConsole(): Promise<void> {
    const base = this.service?.consoleUrl();
    if (!base) { this.message = '请先完成工作室连接。'; return; }
    try { await this.context().openLink(base.split('#')[0].split('?')[0] + '?settings=git#settings'); }
    catch { this.message = '无法打开工作室管理台，请检查连接后重试。'; }
  }
  @Builder
  githubPatGuide() {
    Column({ space: 8 }) {
      Text('1. 创建访问令牌').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      Text('完整创作与协作流程选择 Tokens (classic)。只操作公开仓选 public_repo；需要私有仓时选 repo，权限会覆盖账号有权访问的相应仓库。').fontSize(13).fontColor(this.theme.secondary).width('100%')
      Row({ space: 8 }) {
        Text('需要操作私有仓库').fontSize(13).fontColor(this.theme.ink).layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.githubPrivateRepositories })
          .onChange((value: boolean) => { this.githubPrivateRepositories = value; }).id('github-pat-private')
      }.width('100%')
      Button('前往 GitHub 创建令牌 ↗').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
        .onClick(() => this.openGithubPat()).id('github-pat-create').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Text('若使用细粒度令牌，仓库 Metadata 需允许读取；在 Account permissions 中，Starring 选 Read 可查看状态，选 Read and write 可添加或取消 Star。').fontSize(13).fontColor(this.theme.secondary).width('100%')
      Text('2. 名称与有效期').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      Text('Note 建议填“长庚开物”；Expiration 日常使用建议 90 days，临时测试建议 7 days。这是使用建议，不是 GitHub 强制要求。核对 public_repo 或 repo，无需勾选 delete_repo、workflow 或账号管理权限。').fontSize(13).fontColor(this.theme.secondary).width('100%')
      Text('3. 复制后连接工作室').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      Text('点击 Generate token 后复制令牌，在工作室“代码托管 → GitHub”粘贴并连接。完整令牌只显示一次；有效期以官网和组织策略为准。到期后点“更换令牌”，保留原应用和仓库关联。').fontSize(13).fontColor(this.theme.secondary).width('100%')
      Button('在工作室粘贴并连接 ↗').height(48).width('100%').fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
        .onClick(() => this.openGitConsole()).id('github-pat-connect').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Text('只操作自己的指定仓库时，也可按管理台指引创建 Fine-grained token，缩小授权范围。').fontSize(12).fontColor(this.theme.secondary).width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  private unlink(account: GitAccount): void {
    this.getUIContext().getPromptAction().showDialog({ title: '解除账号连接？',
      message: account.login + ' 的后续仓库操作将停止，已安装应用和源码保留。若需撤销平台授权，还请到平台官网操作。',
      buttons: [{ text: '取消', color: this.theme.secondary }, { text: '解除连接', color: this.theme.red }]
    }).then(result => {
      if (result.index !== 1) return;
      void this.run(async (): Promise<void> => {
        await this.service!.unlinkGitAccount(account.id);
        this.providers = (await this.service!.gitStatus()).providers; this.scopeText = '';
      });
    }).catch(() => {});
  }
  private async installations(account: GitAccount): Promise<void> {
    await this.run(async (): Promise<void> => {
      const result = await this.service!.gitInstallations(account.id);
      this.scopeText = result.installations.length ? result.installations.map(item => item.account + ' · ' +
        (item.suspended ? '已暂停' : item.repositorySelection === 'all' ? '全部仓库' : '指定仓库')).join('\n') :
        '尚未安装此 GitHub App，请点“选择授权仓库”，在官网完成后刷新。';
    });
  }
  @Builder
  accountMenu(account: GitAccount, provider: GitProvider) {
    Menu() {
      if (provider.platform === 'github' && account.authType !== 'token' && provider.authorizationKind !== 'oauth-app') {
        MenuItem({ content: '授权范围' }).onClick(() => this.installations(account))
      }
      if (provider.oauthConfigured === true && provider.platform !== 'github') {
        MenuItem({ content: '重新授权' }).onClick(() => this.start(provider.platform, account.id))
      }
    }
  }
  build() {
    Column({ space: 12 }) {
      RefreshablePageHeader({ title: '代码托管账号', onBack: this.onBack, onRefresh: () => this.refresh(), busy: this.busy })
      if (this.message) { Text(this.message).fontSize(13).fontColor(this.theme.secondary).width('100%') }
      if (!this.authorized) {
        Button('前往环境设置').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(this.onNode).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
      Scroll() {
        Column({ space: 12 }) {
          ForEach(this.providers, (provider: GitProvider) => {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                Text(gitPlatformLabel(provider.platform)).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).layoutWeight(1)
                Button(provider.configured ? '管理 ›' : '配置 ›').height(48).fontSize(13).fontColor(provider.configured ? this.theme.green : this.theme.secondary).backgroundColor(provider.configured ? this.theme.greenTint : this.theme.surface)
                  .onClick(() => { if (provider.platform === 'github') void this.openGitConsole(); else this.onNode(); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              }.width('100%')
              Text(provider.configured ? (provider.accounts.length ? '已连接 ' + provider.accounts.length + ' 个账号' : '未连接账号') : '工作室未配置').fontSize(12).fontColor(provider.accounts.length ? this.theme.green : this.theme.secondary)
              if (provider.platform === 'github') {
                Text('使用个人访问令牌（PAT）连接，凭据仅保存在自己的工作室。').fontSize(13).fontColor(this.theme.secondary)
                if (!provider.accounts.length || this.showGithubGuide) { this.githubPatGuide() }
                if (provider.accounts.length) {
                  Button(this.showGithubGuide ? '收起指引' : '创建或更换令牌：查看指引').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                    .onClick(() => { this.showGithubGuide = !this.showGithubGuide; }).id('github-pat-guide')
                }
              }
              if (!provider.configured && provider.platform !== 'github') {
                Text('在 Web 管理台的“环境设置 → 代码托管”中填写个人访问令牌，连接后在这里选择账号和仓库。').fontSize(13).fontColor(this.theme.secondary)
              } else {
                ForEach(provider.accounts, (account: GitAccount) => {
                  Row({ space: 8 }) {
                    Column({ space: 4 }) {
                      Text(account.login).fontSize(15).fontColor(this.theme.ink).width('100%')
                      if (account.authType === 'token') { Text('通过个人访问令牌连接，可在 Web 管理台更换。').fontSize(12).fontColor(this.theme.secondary).width('100%') }
                      if (account.reauthorizationRequired) { Text('平台应用已变更，请重新授权。').fontSize(12).fontColor(this.theme.amber).width('100%') }
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    if (account.authType !== 'token' && provider.platform !== 'github') {
                      Button('⋯').width(48).height(48).padding(0).fontSize(20).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
                        .accessibilityText('账号操作：' + account.login).enabled(!this.busy)
                        .bindMenu(this.accountMenu(account, provider))
                    }
                    Button('解除').height(48).constraintSize({ minWidth: 48 }).fontSize(13).backgroundColor(Color.Transparent)
                      .fontColor(this.theme.secondary).enabled(!this.busy).onClick(() => this.unlink(account))
                  }.width('100%')
                }, (account: GitAccount) => account.id)
                if (provider.authorizationKind !== 'oauth-app' && provider.installUrl && provider.accounts.some((account: GitAccount) => account.authType !== 'token')) {
                  Button('选择授权仓库 ↗').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
                    .onClick(() => this.open(provider.installUrl || '', provider.platform))
                }
              }
            }.width('100%').padding(UiLayout.card).borderRadius(14).backgroundColor(this.theme.surface).alignItems(HorizontalAlign.Start)
          }, (provider: GitProvider) => provider.platform + JSON.stringify(provider.accounts))
          if (this.authorization && ['pending','processing'].includes(this.authorization.status)) {
            Column({ space: 8 }) {
              Text('官网确认完成后将自动返回；也可直接回到此页核对结果。').fontSize(13).fontColor(this.theme.ink)
              if (this.authorization.authorizationUrl) {
                Button('继续官方授权 ↗').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                  .onClick(() => this.open(this.authorization?.authorizationUrl || '', this.authorization!.platform)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              }
              Button('检查授权结果').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(() => this.check())
              Button('取消连接').height(48).enabled(!this.busy).fontColor(this.theme.secondary).backgroundColor(Color.Transparent).onClick(() => this.cancelAuthorization()).id('github-cancel')
            }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14)
          }
          if (this.scopeText) { Text(this.scopeText).fontSize(13).fontColor(this.theme.secondary).width('100%') }
        }.width('100%')
      }.width('100%').layoutWeight(1).align(Alignment.TopStart).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
    }.width('100%').height('100%').padding(UiLayout.page)
  }
}
