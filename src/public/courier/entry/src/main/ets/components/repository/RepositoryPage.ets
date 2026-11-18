import { UiLayout } from '../UiLayout';
import { SecondaryPageHeader } from '../PrimaryPageHeader';
import { ActionMaterial } from '../ControlMaterial';
import { LengthMetrics } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { Theme } from '../Theme';
import { NodeManagementService } from '../../service/NodeManagementService';
import { WorkspaceArgs, workspaceStateLabel } from '../../model/Workspace';
import { GitPlatform, GitProvider, GitAccount, GitRepositoryInfo, GitBinding, GitRepositoryReply,
  GitPreviewFile, GitRepositoryTask, repositoryLookupError, gitPlatformLabel } from '../../model/GitRepository';

interface RepositoryAccountChoice { platform: GitPlatform; account: GitAccount; }
interface RepositoryIntent { op: string; args: WorkspaceArgs; appId: string; requestId: string; }
interface RepositoryDraft { fullName: string; newName: string; branch: string; subPath: string; ref: string; message: string; targetBranch: string; private: boolean; }

@Component
export struct RepositoryPage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop appId: string = '';
  @Prop appName: string = '';
  @Prop publication: boolean = false;
  @Prop contextKey: string = '';
  onPublication: () => void = () => {};
  @Prop busy: boolean = false;
  @Prop operation: string = '';
  @Prop responseContext: string = '';
  @Prop @Watch('receive') response: string = '';
  @State providers: GitProvider[] = [];
  @State choices: RepositoryAccountChoice[] = [];
  @State accountIndex: number = 0;
  @State repositories: GitRepositoryInfo[] = [];
  @State repository: GitRepositoryInfo | undefined = undefined;
  @State binding: GitBinding | undefined = undefined;
  @State preview: GitRepositoryReply | undefined = undefined;
  @State job: GitRepositoryTask | undefined = undefined;
  @State feedback: string = '';
  @State loadingAccounts: boolean = true;
  @State fullName: string = '';
  @State lookupError: string = '';
  @State newName: string = '';
  @State branch: string = 'main';
  @State subPath: string = '';
  @State ref: string = '';
  @State commitMessage: string = '更新应用源码';
  @State targetBranch: string = '';
  @State createPrivate: boolean = true;
  @State separateRelease: boolean = false;
  @State showCreate: boolean = false;
  @State showSettings: boolean = false;
  @State remoteCommit: string = '';
  @State hasMore: boolean = false;
  @State pendingIntent: RepositoryIntent | undefined = undefined;
  @State nextPage: number = 1;
  onBack: () => void = () => {};
  onAccounts: () => void = () => {};
  onRequest: (op: string, args: WorkspaceArgs, retryId: string) => void = () => {};
  onImported: (id: string) => void = () => {};
  onTask: (id: string) => void = () => {};
  private pref?: preferences.Preferences;
  private timer: number = -1;
  private createThenBind: boolean = false;
  private previewAfterBind: boolean = false;
  private alive: boolean = false;

  aboutToAppear(): void { this.alive = true; void this.initialize(); }
  aboutToDisappear(): void { this.alive = false; if (this.timer >= 0) clearInterval(this.timer); }
  private async initialize(): Promise<void> {
    try {
      this.newName = 'app-' + this.appId.replace(/[^A-Za-z0-9-]/g, '').slice(-20);
      if (this.publication) { this.createPrivate = false; this.showCreate = true; }
      this.pref = await preferences.getPreferences(this.getUIContext().getHostContext() as common.UIAbilityContext, 'factory');
      const draft = await this.pref.get('repositoryDraftV1:' + (this.contextKey || this.appId || 'import'), '');
      if (typeof draft === 'string' && draft) {
        const d = JSON.parse(draft) as RepositoryDraft;
        if ([d.fullName,d.newName,d.branch,d.subPath,d.ref,d.message,d.targetBranch].every((v: string) => typeof v === 'string' && v.length <= 500)) {
          this.fullName=d.fullName;this.newName=d.newName;this.branch=d.branch;this.subPath=d.subPath;
          this.ref=d.ref;this.commitMessage=d.message;this.targetBranch=d.targetBranch;this.createPrivate=this.publication ? false : d.private===true;
        }
      }
      const service = new NodeManagementService(this.pref);
      if (!(await service.load())) { this.feedback = '请先完成手机管理授权，再连接代码托管账号。'; return; }
      this.providers = (await service.gitStatus()).providers;
      const choices: RepositoryAccountChoice[] = [];
      this.providers.forEach((p: GitProvider) => p.accounts.forEach((a: GitAccount) => {
        if ((!this.publication || p.platform === 'gitcode') && !a.reauthorizationRequired) choices.push({ platform: p.platform, account: a });
      }));
      this.choices = choices;
      await this.loadIntent();
      const saved = await this.pref.get('repositoryJobV1:' + (this.contextKey || this.appId || 'import'), '');
      if (typeof saved === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(saved)) this.send('task', { requestId: saved });
      else if (this.appId) this.send('binding', { appId: this.appId });
      else if (this.choices.length) this.list();
      this.timer = setInterval(() => {
        const id = this.job?.requestId;
        if (!this.busy && id && ['queued','running','checking'].includes(this.job?.state || '')) this.send('task', { requestId: id });
      }, 4000);
    } catch { this.feedback = '无法读取代码托管账号，请到环境设置中检查授权或连接账号。'; }
    finally { this.loadingAccounts = false; }
  }
  private send(op: string, args: WorkspaceArgs): void {
    if (this.busy) return;
    if (['create','push','setVisibility'].includes(op) && (this.pendingIntent || this.job && ['queued','running','checking'].includes(this.job.state))) {
      this.feedback = '请先核对上一次仓库操作的结果。'; return;
    }
    this.feedback = ''; this.onRequest(this.wireOp(op), args, '');
  }
  private wireOp(op: string): string { return 'repositories.' + (this.publication ? 'release' + op.charAt(0).toUpperCase() + op.slice(1) : op); }
  private afterIdle(action: () => void): void {
    let attempts = 0;
    const run = (): void => {
      if (!this.alive) return;
      if (this.busy && attempts++ < 20) { setTimeout(run, 100); return; }
      if (!this.busy) action();
    };
    setTimeout(run, 0);
  }
  private accountArgs(): WorkspaceArgs {
    const choice = this.choices[this.accountIndex];
    return { platform: choice?.platform, accountId: choice?.account.id };
  }
  private list(page: number = 1): void {
    if (!this.choices.length) return;
    const args = this.accountArgs(); args.page = page;
    if (page === 1) this.repositories = [];
    this.send('list', args);
  }
  private choose(repo: GitRepositoryInfo): void {
    this.repository = repo; this.fullName = repo.fullName; this.branch = repo.defaultBranch || 'main';
    this.ref = repo.defaultBranch || 'HEAD'; this.preview = undefined;
  }
  private receive(): void {
    if (!this.response || this.responseContext !== this.appId) return;
    try {
      const value = JSON.parse(this.response) as GitRepositoryReply;
      if (this.operation === 'repositories.error') {
        this.feedback = value.message || '仓库操作未完成。';
        void this.recoverError(value);
        return;
      }
      if (value.binding) {
        this.separateRelease = value.separateRelease === true;
        this.binding = value.binding; this.fullName = value.binding.fullName; this.branch = value.binding.branch;
        this.subPath = value.binding.subPath;
        const index = this.choices.findIndex((c: RepositoryAccountChoice) => c.platform === value.binding!.platform && c.account.id === value.binding!.accountId);
        if (index >= 0) this.accountIndex = index;
        if (this.previewAfterBind && this.operation === 'repositories.bind') { this.previewAfterBind = false; this.afterIdle(() => this.pushPreview()); }
      }
      if (this.operation === 'repositories.list' && value.items) {
        const merged = this.repositories.slice();
        value.items.forEach((repo: GitRepositoryInfo) => { if (!merged.some((r: GitRepositoryInfo) => r.id === repo.id)) merged.push(repo); });
        this.repositories = merged; this.hasMore = value.hasMore === true; this.nextPage = value.nextPage || 1;
        if (!merged.length) this.feedback = '未找到可访问的仓库。可查找完整仓库名，或到代码托管账号调整授权范围。';
      }
      if (value.repository) this.choose(value.repository);
      if (value.previewId) {
        if (this.operation === 'repositories.preview' && value.previewId === this.preview?.previewId) {
          const changes = (this.preview?.changes || []).slice();
          (value.changes || []).forEach((file: GitPreviewFile) => { if (!changes.some((old: GitPreviewFile) => old.path === file.path)) changes.push(file); });
          value.changes = changes;
        }
        this.preview = value;
      }
      if (this.operation === 'repositories.checkUpdates') {
        this.remoteCommit = value.changed ? value.remoteCommit || '' : '';
        this.feedback = !value.remoteCommit ? '远端分支尚无提交。' : value.changed ? '发现远端新提交，选择后将先检查再构建安装。' : '远端版本与同步基线一致。';
      }
      if (value.project) this.onImported(value.project.id);
      if (value.taskId) this.onTask(value.taskId);
      if (value.task) {
        this.job = value.task;
        this.pendingIntent = undefined;
        void this.clearIntent();
        const id = value.task.requestId;
        if (id) void this.rememberJob(id);
        if (this.appId && !this.binding && !this.createThenBind && this.operation === 'repositories.task')
          this.afterIdle(() => this.send('binding', { appId: this.appId }));
        if (value.task.state === 'succeeded') {
          this.feedback = '操作完成，结果已由服务端核对。'; this.preview = undefined;
          const repo = value.task.result?.repository;
          if (repo) {
            this.choose(repo); this.showCreate = false;
            if (this.createThenBind && this.appId) {
              this.createThenBind = false; this.previewAfterBind = true; this.afterIdle(() => this.bind());
            }
          }
          if (this.operation === 'repositories.task' && this.appId && !this.createThenBind && !repo)
            this.afterIdle(() => this.send('binding', { appId: this.appId }));
        } else if (value.task.state === 'failed') this.feedback = '操作未完成，请查看操作记录；不会自动重复提交远端变更。';
        else if (value.task.state === 'checking') this.feedback = '远端结果待核对，请刷新操作状态，暂不重复提交。';
      }
    } catch { this.feedback = '仓库响应格式异常，请刷新后重试。'; }
  }
  private async rememberJob(id: string): Promise<void> {
    await this.pref?.put('repositoryJobV1:' + (this.contextKey || this.appId || 'import'), id); await this.pref?.flush();
  }
  private async clearIntent(clearJob: boolean = false): Promise<void> {
    await this.pref?.delete('repositoryIntentV1:' + (this.contextKey || this.appId || 'import')); await this.pref?.flush();
    if (clearJob) { await this.pref?.delete('repositoryJobV1:' + (this.contextKey || this.appId || 'import')); await this.pref?.flush(); }
  }
  private async recoverError(value: GitRepositoryReply): Promise<void> {
    await this.loadIntent();
    if (this.alive && this.pendingIntent?.op === value.operation &&
        ['create','push','setVisibility'].some((op: string) => this.wireOp(op) === value.operation) &&
        ['E_REPOSITORY_INPUT','E_REPOSITORY_PREVIEW','E_REPOSITORY_IDENTITY','E_REPOSITORY_BINDING','E_REPOSITORY_ACCOUNT'].includes(value.errorCode || '')) {
      this.pendingIntent = undefined; await this.clearIntent(true);
    }
  }
  private async loadIntent(): Promise<void> {
    const raw = await this.pref?.get('repositoryIntentV1:' + (this.contextKey || this.appId || 'import'), '');
    if (typeof raw !== 'string' || !raw) return;
    try {
      const value = JSON.parse(raw) as RepositoryIntent;
      if (this.alive && value.appId === (this.contextKey || this.appId) && ['create','push','setVisibility'].some((op: string) => this.wireOp(op) === value.op) &&
          /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.requestId)) this.pendingIntent = value;
    } catch {}
  }
  private async openAccounts(): Promise<void> {
    const draft: RepositoryDraft = { fullName:this.fullName,newName:this.newName,branch:this.branch,subPath:this.subPath,
      ref:this.ref,message:this.commitMessage,targetBranch:this.targetBranch,private:this.createPrivate };
    await this.pref?.put('repositoryDraftV1:' + (this.contextKey || this.appId || 'import'), JSON.stringify(draft)); await this.pref?.flush();
    this.onAccounts();
  }
  private resumeIntent(): void {
    const intent = this.pendingIntent;
    if (intent && !this.busy) this.onRequest(intent.op, intent.args, intent.requestId);
  }
  private relocate(): void {
    const b = this.binding; if (!b) return;
    this.send('bind', { appId: this.appId, platform: b.platform, accountId: b.accountId, repositoryId: b.repositoryId,
      fullName: this.fullName.trim(), branch: b.branch, subPath: b.subPath });
  }
  private lookup(): void {
    this.lookupError = repositoryLookupError(this.fullName);
    if (this.lookupError) return;
    const args = this.accountArgs(); args.fullName = this.fullName.trim(); this.send('get', args);
  }
  private bind(): void {
    const repo = this.repository; if (!repo) return;
    const args = this.accountArgs(); args.appId = this.appId; args.repositoryId = repo.id; args.fullName = repo.fullName;
    args.branch = this.branch.trim(); args.subPath = this.subPath.trim(); this.send('bind', args);
  }
  private createRepository(): void {
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(this.newName.trim())) { this.feedback = '请输入仓库名，可用字母、数字、短横线、下划线和点。'; return; }
    const args = this.accountArgs(); args.name = this.newName.trim(); args.private = this.createPrivate;
    this.createThenBind = !!this.appId; this.send('create', args);
  }
  private pushPreview(): void {
    const args: WorkspaceArgs = { appId: this.appId, message: this.commitMessage.trim() };
    if (this.targetBranch.trim()) args.newBranch = this.targetBranch.trim();
    this.preview = undefined; this.send('pushPreview', args);
  }
  private visibilityPreview(): void {
    if (!this.binding) return;
    const args = this.accountArgs(); args.repositoryId = this.binding.repositoryId; args.fullName = this.binding.fullName;
    args.private = !(this.repository?.private === true); this.send('visibilityPreview', args);
  }
  private importRepository(): void {
    if (!this.repository) return;
    const args = this.accountArgs(); args.repositoryId = this.repository.id; args.fullName = this.repository.fullName;
    args.ref = this.ref.trim() || this.repository.defaultBranch || 'HEAD'; args.subPath = this.subPath.trim();
    this.send('import', args);
  }
  private installUpdate(): void {
    const commit = this.remoteCommit; if (!commit) return;
    this.getUIContext().getPromptAction().showDialog({ title: '使用远端版本更新应用？',
      message: '固定源码 ' + commit.slice(0,12) + ' 将经过检查、构建与签名，再安装到本机。沿用现有应用身份，不自动合并未推送的改动。',
      buttons: [{ text: '取消', color: this.theme.secondary }, { text: '检查并构建', color: this.theme.blue }]
    }).then(r => { if (r.index === 1) this.send('installUpdate', { appId: this.appId, commit }); }).catch(() => {});
  }
  private async openSubmission(): Promise<void> {
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      await context.openLink('https://gitcode.com/shansjl/HesperCraft/issues');
    } catch { this.feedback = '无法打开投稿入口，请在 GitCode 的 HesperCraft 仓库中选择投稿表单。'; }
  }
  private changedFiles(): GitPreviewFile[] {
    return (this.preview?.changes || this.preview?.files || []).filter((file: GitPreviewFile) => file.status !== 'unchanged');
  }
  private changeLabel(status?: string): string {
    if (status === 'added') return '新增';
    if (status === 'modified') return '修改';
    if (status === 'deleted') return '删除';
    return '';
  }
  @Builder
  input(value: string, hint: string, change: (value: string) => void, id: string = '') {
    TextInput({ text: value, placeholder: hint }).height(48).fontSize(14).backgroundColor(this.theme.canvas)
      .accessibilityText(hint).onTouch((event: TouchEvent) => event.stopPropagation())
      .fontColor(this.theme.ink).onChange(change).id(id)
  }
  @Builder
  previewCard() {
    Column({ space: 8 }) {
      Text(this.preview?.files ? '推送预览' : '可见性变更预览').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
      Text(this.preview?.fullName || this.preview?.repository?.fullName || this.binding?.fullName || '').fontSize(13).fontColor(this.theme.secondary)
      if (this.preview?.files) {
        Text('分支 ' + (this.preview?.branch || this.binding?.branch || '') + ' · 基线 ' + (this.preview?.baseCommit?.slice(0,12) || '空仓库'))
          .fontSize(12).fontColor(this.theme.secondary)
        if (!this.changedFiles().length) { Text('没有需要推送的源码改动。').fontSize(13).fontColor(this.theme.secondary) }
        Text('共 ' + (this.preview?.changeCount || 0) + ' 项改动，已显示 ' + this.changedFiles().length + ' 项')
          .fontSize(12).fontColor(this.theme.secondary)
        ForEach(this.changedFiles(), (file: GitPreviewFile) => {
          Text(this.changeLabel(file.status) + '  ' + file.path).fontSize(12).fontColor(this.theme.ink).width('100%').copyOption(CopyOptions.LocalDevice)
        }, (file: GitPreviewFile) => file.path)
        if (this.preview?.hasMore && this.changedFiles().length < (this.preview?.changeCount || 0)) {
          Button('继续查看改动').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .onClick(() => this.send('preview', { previewId: this.preview?.previewId, cursor: this.preview?.nextCursor || 0, limit: 20 })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        Button('确认推送源码').height(48).fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
          .enabled(!this.busy && (this.changedFiles().length > 0 || this.preview?.branch !== this.preview?.baseBranch))
          .onClick(() => { this.send('push', { previewId: this.preview?.previewId }); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      } else {
        Text(this.preview?.toPrivate ? '整个仓库将变为私有，已获取的副本仍可能存在。如已收录，请另行更新或撤回目录条目。' : '整个仓库及历史提交将公开，包括同仓其他工程。')
          .fontSize(13).fontColor(this.theme.ink)
        Button('确认变更可见性').height(48).fontColor(this.theme.canvas).backgroundColor(this.theme.blue).enabled(!this.busy)
          .onClick(() => { this.send('setVisibility', { previewId: this.preview?.previewId }); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
    }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.blueTint).borderRadius(14).alignItems(HorizontalAlign.Start)
  }
  build() {
    Column({ space: 10 }) {
      SecondaryPageHeader({ title: this.publication ? '公开发布仓' : this.appId ? '源码与更新' : '从账号选择仓库', onBack: this.onBack })
      if (this.feedback) { Text(this.feedback).fontSize(13).fontColor(this.theme.secondary).width('100%') }
      Scroll() {
        Column({ space: UiLayout.section }) {
          if (this.appName) { Text(this.appName).fontSize(16).fontColor(this.theme.ink).width('100%') }
          if (this.loadingAccounts) {
            Text('正在读取代码托管账号…').fontSize(14).fontColor(this.theme.secondary)
          } else if (!this.choices.length) {
            if (!this.feedback) {
              Text(this.publication ? '连接 GitCode 账号后，创建或选择公开发布仓。' : '连接代码托管账号后，即可选择仓库。').fontSize(14).fontColor(this.theme.secondary)
            }
            Button(this.feedback ? '查看账号与授权' : '连接代码托管账号').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
              .onClick(() => this.openAccounts()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          } else {
            if (this.choices.length > 1) { Select(this.choices.map((c: RepositoryAccountChoice): SelectOption => ({ value: (gitPlatformLabel(c.platform) + ' · ') + c.account.login })))
              .selected(this.accountIndex).value(this.choices[this.accountIndex]?.account.login || '选择账号').width('100%').enabled(!this.binding && !this.busy)
              .onSelect((index: number) => { this.accountIndex = index; this.repository = undefined; this.list(); }) } else { Text(gitPlatformLabel(this.choices[0].platform) + ' · ' + this.choices[0].account.login).fontSize(13).fontColor(this.theme.secondary) }
            Button('管理代码托管账号 ›').height(48).fontSize(12).fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(() => this.openAccounts())
            if (this.binding) {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  Text(this.binding.fullName).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).layoutWeight(1)
                  Button('设置 ›').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
                    .onClick(() => { this.showSettings = !this.showSettings; if (this.showSettings) this.lookup(); })
                }.width('100%')
                Text('分支 ' + this.binding.branch + ' · 工程 ' + (this.binding.subPath || '仓库根目录')).fontSize(12).fontColor(this.theme.secondary)
                Text('同步基线 ' + (this.binding.syncCommit?.slice(0,12) || '尚未推送')).fontSize(12).fontColor(this.theme.secondary)
                this.input(this.commitMessage, '提交说明', (v: string) => { this.commitMessage = v; this.preview = undefined; })
                if (this.showSettings) { this.input(this.targetBranch, '可选：推送到新分支', (v: string) => { this.targetBranch = v; this.preview = undefined; }) }
                Button(this.publication ? '保存公开源码…' : '保存源码…').height(48).enabled(!this.busy).fontColor(this.theme.canvas).backgroundColor(this.theme.blue).onClick(() => this.pushPreview()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                if (this.publication && !this.separateRelease) {
                  Button('另建公开仓，保留开发仓').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).enabled(!this.busy)
                    .onClick(() => { this.binding=undefined; this.repository=undefined; this.showCreate=true; this.newName += '-public'; this.fullName=''; })
                }
                if (this.publication) {
                  Button('继续提交收录 ›').height(48).enabled(!this.busy && !!this.binding.syncCommit).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(this.onPublication)
                }
                if (!this.publication) { Button('检查远端更新').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                  .onClick(() => this.send('checkUpdates', { appId: this.appId })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale)) }
                if (this.remoteCommit) {
                  Text('远端提交 ' + this.remoteCommit.slice(0,12)).fontSize(13).fontColor(this.theme.ink)
                  Button('检查并构建此版本').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.installUpdate()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }
                if (this.showSettings) {
                  this.input(this.fullName, '仓库改名后的新全名', (v: string) => { this.fullName = v; })
                  Button('核对并更新仓库地址').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.relocate()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }
                if (this.showSettings && this.repository) {
                  Text(this.repository.private ? '当前为私有仓库' : '当前为公开仓库').fontSize(13).fontColor(this.theme.ink)
                  Button(this.repository.private ? '设为公开…' : '设为私有…').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                    .onClick(() => this.visibilityPreview()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                  if (!this.repository.private && this.binding.platform === 'gitcode') {
                    Text('仓库公开后仍需单独投稿，不会自动进入应用中心。').fontSize(12).fontColor(this.theme.secondary)
                    Text('https://gitcode.com/' + this.binding.fullName + '\n版本 ' + (this.binding.syncCommit || '尚无同步提交') +
                      '\n工程 ' + (this.binding.subPath || '.')).fontSize(12).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice)
                    Button('申请应用中心收录 ↗').height(48).enabled(!!this.binding.syncCommit).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                      .onClick(this.onPublication).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                  }
                }
              }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14).alignItems(HorizontalAlign.Start)
            } else {
              this.input(this.fullName, '仓库全名，例如 owner/repository', (v: string) => { this.fullName = v; this.repository = undefined; this.lookupError = ''; }, 'repository-full-name')
              if (this.lookupError) { Text(this.lookupError).fontSize(12).fontColor(this.theme.red).width('100%').id('repository-lookup-error') }
              Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
                Button('查找仓库').height(48).enabled(!this.busy && !!this.fullName.trim()).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                  .id('repository-lookup').onClick(() => this.lookup()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                Button('我的仓库').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(() => this.list())
                Button('新建仓库').height(48).fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(() => { this.showCreate = !this.showCreate; })
              }.width('100%')
              if (this.showCreate) {
                Column({ space: 10 }) {
                  this.input(this.newName, '新仓库名称', (v: string) => { this.newName = v; }, 'repository-new-name')
                  Row() {
                    Text('私有仓库').fontSize(14).fontColor(this.theme.ink).layoutWeight(1)
                    Toggle({ type: ToggleType.Switch, isOn: this.createPrivate }).enabled(!this.publication).selectedColor(this.theme.blue).accessibilityText('私有仓库').onChange((v: boolean) => { this.createPrivate = v; })
                  }.width('100%')
                  Text(this.createPrivate ? '仅授权成员可访问。' : '创建后源码及历史将向所有人公开。').fontSize(12).fontColor(this.theme.secondary)
                  Button(this.appId ? '建仓并预览源码' : '创建空仓库').height(48).enabled(!this.busy).fontColor(this.theme.canvas).backgroundColor(this.theme.blue).onClick(() => this.createRepository()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14)
              }
              ForEach(this.repositories, (repo: GitRepositoryInfo) => {
                Row() {
                  Text(repo.fullName).fontSize(14).fontColor(this.theme.ink).layoutWeight(1).maxLines(2)
                  Text(repo.private ? '私有' : '公开').fontSize(12).fontColor(this.theme.secondary)
                }.width('100%').padding(12).backgroundColor(this.theme.surface).borderRadius(10).onClick(() => this.choose(repo))
              }, (repo: GitRepositoryInfo) => repo.id)
              if (this.hasMore) { Button('下一页仓库').height(48).enabled(!this.busy).onClick(() => this.list(this.nextPage)).backgroundColor(this.theme.blueTint).fontColor(this.theme.blue).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale)) }
              if (this.repository) {
                Column({ space: 10 }) {
                  Text(this.repository.fullName + (this.repository.private ? ' · 私有' : ' · 公开')).fontSize(15).fontColor(this.theme.ink)
                  Text(this.repository.permissions ? '可读取' + (this.repository.permissions.push ? ' · 可写入' : '') +
                    (this.repository.permissions.admin ? ' · 可管理' : '') : '已可读取；写入权限由平台在执行时核验。').fontSize(12).fontColor(this.theme.secondary)
                  Button(this.showSettings ? '收起分支与工程目录' : '分支与工程目录（可选）').height(48).fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(() => { this.showSettings = !this.showSettings; })
                  if (this.showSettings) { this.input(this.appId ? this.branch : this.ref, this.appId ? '目标分支' : '分支、标签或提交', (v: string) => { if (this.appId) this.branch = v; else this.ref = v; })
                  this.input(this.subPath, '工程子目录，根目录留空', (v: string) => { this.subPath = v; }) }
                  Button(this.appId ? '关联此工程' : '加入我的应用').height(48).enabled(!this.busy).fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
                    .onClick(() => { if (this.appId) this.bind(); else this.importRepository(); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(14).alignItems(HorizontalAlign.Start)
              }
            }
          }
          if (this.preview) { this.previewCard() }
          if (this.pendingIntent && !this.job) {
            Text('有一次仓库操作尚未确认。继续会沿用原请求编号，避免重复执行。').fontSize(13).fontColor(this.theme.secondary)
            Button('继续核对上次操作').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.resumeIntent()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          }
          if (this.job) {
            Row({ space: 10 }) {
              Text(this.job.state === 'checking' ? '远端结果待核对' : '仓库操作 · ' + workspaceStateLabel(this.job.state)).fontSize(13).fontColor(this.theme.secondary).layoutWeight(1)
              Button('查看操作').height(48).fontSize(12).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
                .onClick(() => { if (this.job?.taskId) this.onTask(this.job.taskId); else if (this.job?.requestId) this.send('task', { requestId: this.job.requestId }); })
            }.width('100%')
            if (this.job.state === 'checking' && this.job.retryAvailable) {
              Button('核对并重试建仓').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(() => this.send('retry', { requestId: this.job?.requestId })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
            if (this.job.state === 'checking' && this.job.foundRepository) {
              Text('发现同名仓库 ' + this.job.foundRepository.fullName + '，无法确认是否由上次操作创建。').fontSize(13).fontColor(this.theme.secondary)
              Button('使用已发现的仓库').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(() => this.send('adoptExisting', { requestId: this.job?.requestId, repositoryId: this.job?.foundRepository?.id })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          }
        }.width('100%').alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.TopStart).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
    }.width('100%').height('100%').padding(UiLayout.page)
  }
}
