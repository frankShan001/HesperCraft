import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { Theme } from '../Theme';
import { SecondaryPageHeader } from '../PrimaryPageHeader';
import { ActionMaterial } from '../ControlMaterial';
import { NodeManagementService } from '../../service/NodeManagementService';
import { WorkspaceArgs } from '../../model/Workspace';
import { GitPlatform, GitAccount, GitProvider, GitPreviewFile, gitPlatformLabel } from '../../model/GitRepository';
import { CommunityPreview, CommunityReply, CommunityRecord, CommunityComment, PublicationStatus,
  communityState, communityError } from '../../model/RepositoryCommunity';

interface CommunityAccount { platform: GitPlatform; account: GitAccount; }
interface CommunityDraft { title:string; body:string; listingAction:string; }
interface CommunityIntent { op: string; args: WorkspaceArgs; appId: string; requestId: string; }

@Component
export struct CommunityPage {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @StorageProp('courierFontScale') fontScale: number = 1;
  @Prop mode: string = 'feedback';
  @Prop contextKey: string = '';
  @Prop appName: string = '';
  @Prop repositoryUrl: string = '';
  @Prop sourceArgs: WorkspaceArgs = {};
  @Prop busy: boolean = false;
  @Prop operation: string = '';
  @Prop responseContext: string = '';
  @Prop @Watch('receive') response: string = '';
  @State followUpSummary: string = '';
  @State accounts: CommunityAccount[] = [];
  @State accountIndex: number = 0;
  @State title: string = '';
  @State body: string = '';
  @State replyText: string = '';
  @State listingAction: string = 'create';
  @State publication: PublicationStatus | undefined = undefined;
  @State preview: CommunityPreview | undefined = undefined;
  @State records: CommunityRecord[] = [];
  @State selected: CommunityRecord | undefined = undefined;
  @State comments: CommunityComment[] = [];
  @State commentsUnavailable: boolean = false;
  @State feedback: string = '';
  @State hasMore: boolean = false;
  @State nextOffset: number = 0;
  @State pending: CommunityIntent | undefined = undefined;
  onBack: () => void = () => {};
  onAccounts: () => void = () => {};
  onPublishSource: () => void = () => {};
  onRequest: (op: string, args: WorkspaceArgs, retryId: string) => void = () => {};
  private pref?: preferences.Preferences;
  private alive: boolean = false;

  aboutToAppear(): void { this.alive = true; void this.initialize(); }
  aboutToDisappear(): void { this.alive = false; void this.saveDraft(); }
  private afterIdle(fn: () => void): void {
    let attempts = 0;
    const run = (): void => { if (!this.alive) return; if (this.busy && attempts++ < 30) { setTimeout(run, 100); return; } if (!this.busy) fn(); };
    setTimeout(run, 0);
  }
  private async initialize(): Promise<void> {
    try {
      this.pref = await preferences.getPreferences(this.getUIContext().getHostContext() as common.UIAbilityContext, 'factory');
      const draft = await this.pref.get('communityDraftV1:' + this.contextKey, '');
      if (typeof draft === 'string' && draft) { const d=JSON.parse(draft) as CommunityDraft; if ([d.title,d.body,d.listingAction].every((v:string) => typeof v === 'string' && v.length <= 5000)) { this.title=d.title;this.body=d.body;this.listingAction=d.listingAction; } }
      const raw = await this.pref.get('repositoryIntentV1:' + this.contextKey, '');
      if (typeof raw === 'string' && raw) {
        const value = JSON.parse(raw) as CommunityIntent;
        if (value.appId === this.contextKey && value.op === 'repositories.communitySubmit') this.pending = value;
      }
      const service = new NodeManagementService(this.pref);
      if (this.mode === 'feedback' && await service.load()) {
        const status = await service.gitStatus(); const choices: CommunityAccount[] = [];
        status.providers.forEach((p: GitProvider) => {
          if (!this.repositoryUrl.startsWith('https://' + (p.platform === 'gitcode' ? 'gitcode.com' : p.platform === 'gitee' ? 'gitee.com' : 'github.com') + '/')) return;
          p.accounts.forEach((a: GitAccount) => { if (!a.reauthorizationRequired) choices.push({ platform: p.platform, account: a }); });
        });
        this.accounts = choices;
      }
      if (!this.alive) return;
      if (this.pending) this.send('communityStatus', { requestId: this.pending.requestId });
      else if (this.mode === 'publish') this.send('publicationStatus', this.sourceArgs);
      else if (this.mode === 'feedback') this.send('communityInfo', this.sourceArgs);
      else this.loadRecords();
    } catch { this.feedback = '无法读取账号或操作记录，请检查工作室连接。'; }
  }
  private async saveDraft(): Promise<void> {
    const draft:CommunityDraft={title:this.title,body:this.body,listingAction:this.listingAction};
    try { await this.pref?.put('communityDraftV1:' + this.contextKey,JSON.stringify(draft)); await this.pref?.flush(); } catch {}
  }
  private send(op: string, args: WorkspaceArgs): void { if (!this.busy) { this.feedback = ''; this.onRequest('repositories.' + op, args, ''); } }
  private async receive(): Promise<void> {
    if (!this.response || this.responseContext !== this.contextKey) return;
    try {
      const r = JSON.parse(this.response) as CommunityReply;
      if (this.operation === 'repositories.error') {
        this.feedback = communityError(r.errorCode || '') || r.message || '操作未完成，请稍后核对。';
        const raw = await this.pref?.get('repositoryIntentV1:' + this.contextKey, '');
        if (typeof raw === 'string' && raw) this.pending = JSON.parse(raw) as CommunityIntent;
        if (r.operation === 'repositories.communitySubmit' && ['E_COMMUNITY_PREVIEW','E_COMMUNITY_CHANGED','E_COMMUNITY_INPUT','E_COMMUNITY_PERMISSION','E_PUBLICATION_UNSAVED','E_PUBLICATION_PUBLIC_SOURCE','E_PUBLICATION_REPOSITORY'].includes(r.errorCode || '')) {
          this.pending = undefined; await this.pref?.delete('repositoryIntentV1:' + this.contextKey); await this.pref?.flush();
        }
        return;
      }
      if (this.operation === 'repositories.communityInfo') {
        if (r.binding) { const index=this.accounts.findIndex((a: CommunityAccount) => a.platform === r.binding!.platform && a.account.id === r.binding!.accountId); if(index>=0)this.accountIndex=index; }
        this.afterIdle(() => this.loadRecords());
      }
      if (r.publication) {
        this.publication = r.publication; this.listingAction = r.publication.listed ? 'update' : 'create';
        this.afterIdle(() => this.loadRecords());
      }
      if (r.communityPreview) this.preview = r.communityPreview;
      if (r.communitySummary) this.followUpSummary='本工作室已保存 '+r.communitySummary.total+' 条 · 待跟进 '+r.communitySummary.pending+' 条（按最近核对状态）';
      if (r.records) {
        const merged = this.nextOffset === 0 ? [] : this.records.slice();
        r.records.forEach((record: CommunityRecord) => { if (!merged.some((v: CommunityRecord) => v.id === record.id)) merged.push(record); });
        this.records = merged; this.hasMore = r.hasMore === true; this.nextOffset = r.nextOffset || 0;
      }
      if (r.record) {
        this.selected = r.record; this.preview = undefined; this.comments = r.comments || []; this.commentsUnavailable = r.commentsUnavailable === true;
        this.pending = undefined; await this.pref?.delete('repositoryIntentV1:' + this.contextKey); await this.pref?.flush();
        this.feedback = r.record.state === 'checking' || r.record.state === 'running' ? '远端结果待核对，请刷新记录；系统不会重复发送。' : r.record.state === 'failed' ? '提交未完成，请核对账号权限后重新预览。' : '记录已保存，可继续查询或回复。';
        if (r.record.state === 'succeeded' && r.record.parentId) { const parentId=r.record.parentId; this.afterIdle(() => this.send('communityStatus',{id:parentId})); }
      }
    } catch { this.feedback = '响应格式异常，请刷新操作记录。'; }
  }
  private loadRecords(more: boolean = false): void {
    if (!more) this.nextOffset = 0;
    this.send('communityList', { appId: this.mode === 'all' ? undefined : this.sourceArgs.appId,
      repository: this.mode === 'feedback' && !this.sourceArgs.appId ? this.repositoryUrl : undefined, offset: this.nextOffset });
  }
  private makePreview(action: string): void {
    if (this.pending || this.selected && ['running','checking'].includes(this.selected.state)) { this.feedback = '请先核对上一次提交结果。'; return; }
    const account = this.accounts[this.accountIndex];
    const args: WorkspaceArgs = { appId:this.sourceArgs.appId,projectId:this.sourceArgs.projectId,id:this.sourceArgs.id,
      platform:account?.platform,accountId:account?.account.id,action,title:this.title.trim(),text:this.body.trim(),
      state:this.listingAction };
    if (action === 'comment' || action === 'close') { args.id = this.selected?.id; args.text = this.replyText.trim(); }
    this.preview = undefined; this.send('communityPreview', args);
  }
  private confirm(): void { if (this.preview && !this.pending) this.send('communitySubmit', { previewId: this.preview.previewId }); }
  private refreshRecord(record: CommunityRecord): void { this.send('communityStatus', { id: record.id }); }
  private resume(): void { if (this.pending && !this.busy) this.onRequest(this.pending.op, this.pending.args, this.pending.requestId); }
  private async openRecord(): Promise<void> {
    const r = this.selected, url = r?.result?.url;
    if (!r || !url || !/^https:\/\/(github\.com|gitcode\.com|gitee\.com)\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(issues|pull|pulls)\/[A-Za-z0-9_-]+$/.test(url)) return;
    try { await (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(url); } catch { this.feedback = '无法打开官网，可复制记录中的仓库和编号。'; }
  }
  @Builder
  field(value: string, hint: string, change: (v: string) => void, id: string = '') {
    TextInput({ text: value, placeholder: hint }).maxLength(this.mode === 'publish' ? 3000 : 500).height(48).fontSize(14).fontColor(this.theme.ink).backgroundColor(this.theme.surface)
      .onChange(change).accessibilityText(hint).id(id)
  }
  @Builder
  button(label: string, action: () => void, id: string = '') {
    Button(label).height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
      .enabled(!this.busy).onClick(action).id(id).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
  }
  private progress(record: CommunityRecord): string {
    if (record.action !== 'listing') return communityState(record);
    if (record.state !== 'succeeded') return communityState(record);
    if (record.stale) return '申请状态待刷新 · 已有记录保留';
    if (record.result?.reviewState === 'needs_information') return '需补充 · 请查看回复并补充';
    if (this.publication?.stale) return '申请已提交 · 目录状态待刷新';
    if (record.listingAction === 'withdraw') return this.publication?.listed ? '撤回已提交 · 当前仍收录' : '撤回已提交 · 当前未收录';
    if (this.publication?.listed) return '已收录 · 请核对源码版本';
    return record.result?.state === 'closed' ? '申请已结束 · 请查看回复' : '已提交 · 待处理';
  }
  build() {
    Column({ space: 10 }) {
      SecondaryPageHeader({ title: this.mode === 'publish' ? '发布与收录' : this.mode === 'all' ? '我的建议与投稿' : '提建议', onBack: this.onBack })
      if (this.followUpSummary || this.feedback) {
        Column({ space: 10 }) {
          if (this.followUpSummary) {
            Text(this.followUpSummary).fontSize(12).fontColor(this.theme.secondary).width('100%').id('community-summary')
          }
          if (this.feedback) {
            Text(this.feedback).fontSize(13).fontColor(this.theme.secondary).width('100%').id('community-feedback')
          }
        }.width('100%').padding({ left: 16, right: 16 }).alignItems(HorizontalAlign.Start)
      }
      Scroll() {
        Column({ space: 12 }) {
          if (this.appName && this.mode !== 'all') { Text(this.appName).fontSize(18).fontColor(this.theme.ink).width('100%') }
          if (this.pending) {
            Text('上次请求已保存在本机，使用同一请求核对和继续，避免重复提交。').fontSize(13).fontColor(this.theme.secondary)
            this.button('核对上次提交', () => this.send('communityStatus', { requestId: this.pending?.requestId }))
            this.button('使用原请求继续', () => this.resume())
          } else if (!this.preview && !this.selected && this.mode === 'publish') {
            this.button('1. 保存到公开发布仓 ›', this.onPublishSource, 'publication-source-open')
            if (this.publication) {
              Text(this.publication.fullName + ' · ' + (this.publication.commit.slice(0,12) || '尚未保存源码')).fontSize(13).fontColor(this.theme.secondary)
              Text(this.publication.stale ? '目录暂时离线，当前显示缓存结果。' : this.publication.listed ? '已收录 · ' + this.publication.listedCommit.slice(0,12) : '尚未在公开目录中收录')
                .fontSize(13).fontColor(this.theme.ink).id('publication-state')
            }
            Select([{ value:'首次收录' },{ value:'更新收录' },{ value:'撤回收录' }]).selected(this.listingAction === 'update' ? 1 : this.listingAction === 'withdraw' ? 2 : 0)
              .value(this.listingAction === 'update' ? '更新收录' : this.listingAction === 'withdraw' ? '撤回收录' : '首次收录')
              .onSelect((index: number) => { this.listingAction = ['create','update','withdraw'][index]; this.preview = undefined; }).width('100%')
            this.field(this.body, '补充说明（可选）', (v: string) => { this.body = v; this.preview = undefined; }, 'publication-note')
            this.button('2. 预览收录申请', () => this.makePreview('listing'), 'publication-preview')
            Text('仓库、工程目录和固定版本会自动填写。提交申请后，可在下方查询进度；公开目录收录后才会显示“已收录”。').fontSize(12).fontColor(this.theme.secondary)
            this.button('刷新收录状态', () => this.send('publicationStatus', this.sourceArgs))
          } else if (!this.preview && this.mode === 'feedback' && !this.selected) {
            if (!this.accounts.length) {
              Text('连接源码所在平台的账号后，即可提交建议。').fontSize(14).fontColor(this.theme.secondary)
              this.button('连接代码托管账号 ›', () => { void this.saveDraft().then(() => this.onAccounts()); })
            } else {
              if (this.accounts.length > 1) {
                Select(this.accounts.map((c: CommunityAccount): SelectOption => ({ value:gitPlatformLabel(c.platform) + ' · ' + c.account.login })))
                  .selected(this.accountIndex).value(this.accounts[this.accountIndex]?.account.login || '').onSelect((index: number) => { this.accountIndex=index; this.preview=undefined; }).width('100%')
              }
              this.field(this.title, '建议或问题的标题', (v: string) => { this.title=v; this.preview=undefined; }, 'community-title')
              TextArea({ text: this.body, placeholder: '描述现象、操作步骤或希望增加的功能' }).maxLength(4000).height(140).fontSize(14)
                .fontColor(this.theme.ink).backgroundColor(this.theme.surface).onChange((v: string) => { this.body=v; this.preview=undefined; }).id('community-body')
              this.button('预览建议（Issue）', () => this.makePreview('issue'), 'community-preview')
            }
          }
          if (this.preview) {
            Column({ space: 10 }) {
              Text((this.preview.action === 'close' ? '关闭预览 · ' : this.preview.action === 'comment' ? '回复预览 · ' : '提交预览 · ') + this.preview.login).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
              Text(gitPlatformLabel(this.preview.platform) + ' · ' + this.preview.fullName).fontSize(13).fontColor(this.theme.secondary)
              Text(this.preview.title).fontSize(15).fontColor(this.theme.ink).width('100%')
              if (this.preview.action === 'close') { Text('确认后关闭 #' + (this.preview.number || '') + '，已有讨论会保留。').fontSize(13).fontColor(this.theme.secondary) }
              Text(this.preview.action === 'listing' ? this.preview.body.replace(/^### /gm, '') : this.preview.body).fontSize(13).fontColor(this.theme.ink).width('100%').copyOption(CopyOptions.LocalDevice)
              if (this.preview.headCommit) {
                Text((this.preview.headFullName || '') + ':' + (this.preview.headBranch || '') + ' → ' + (this.preview.baseBranch || '') + '\n' + this.preview.headCommit.slice(0,12))
                  .fontSize(12).fontColor(this.theme.secondary)
                Text('共 ' + (this.preview.fileCount || 0) + ' 个改动文件，展示前 10 项').fontSize(12).fontColor(this.theme.secondary)
                ForEach(this.preview.files || [], (f: GitPreviewFile) => { Text(f.path).fontSize(12).fontColor(this.theme.ink) }, (f: GitPreviewFile) => f.path)
              }
              this.button('返回修改', () => { this.preview=undefined; })
              this.button('确认提交', () => this.confirm(), 'community-confirm')
            }.padding(14).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(14)
          }
          if (this.selected && !this.preview) {
            Column({ space: 10 }) {
              Text(this.progress(this.selected) + ' · ' + this.selected.title).fontSize(16).fontColor(this.theme.ink).width('100%')
              Text('记录更新于 ' + new Date(this.selected.updatedAt).toLocaleString()).fontSize(12).fontColor(this.theme.secondary).width('100%')
              if (this.selected.action === 'listing') {
                Text(this.publication?.listed ? '已收录 · ' + (this.publication?.listedCommit || '').slice(0,12) : '尚未在公开目录中收录').fontSize(13).fontColor(this.theme.secondary)
                this.button('刷新收录状态', () => this.send('publicationStatus', {appId:this.selected?.appId}))
              }
              Text(this.selected.fullName + (this.selected.result?.number ? ' #' + this.selected.result.number : '')).fontSize(12).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice)
              if (this.selected.result?.body) { Text(this.selected.result.body).fontSize(13).fontColor(this.theme.ink).copyOption(CopyOptions.LocalDevice) }
              if (this.selected.stale) { Text('刷新失败，当前显示上次结果。').fontSize(12).fontColor(this.theme.amber) }
              this.button('刷新进度', () => { if (this.selected) this.refreshRecord(this.selected); }, 'community-status-refresh')
              if (this.selected.result?.url) { this.button('官网查看完整讨论 ↗', () => this.openRecord()) }
              if (this.commentsUnavailable) { Text('暂时无法读取回复，请稍后刷新。').fontSize(12).fontColor(this.theme.secondary) }
              ForEach(this.comments, (c: CommunityComment, index: number) => {
                Text(c.author + '\n' + c.body).fontSize(13).fontColor(this.theme.ink).width('100%')
              }, (c: CommunityComment, index: number) => c.createdAt + String(index))
              if (this.selected.kind !== 'pr' && this.selected.state === 'succeeded' && this.selected.result?.number && !['comment','close'].includes(this.selected.action)) {
                this.field(this.replyText, '继续补充或回复', (v: string) => { this.replyText=v; this.preview=undefined; })
                this.button('预览回复', () => this.makePreview('comment'))
                if (this.selected.result.state === 'open') { this.button('关闭我的建议…', () => this.makePreview('close')) }
              }
              this.button(this.mode === 'publish' ? '返回申请页面' : '返回列表 / 继续创作建议', () => { this.selected=undefined; this.preview=undefined; this.loadRecords(); })
            }.padding(14).width('100%').alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(14)
          }
          if (!this.preview && !this.selected) { Text('我的建议与投稿记录').fontSize(16).fontColor(this.theme.ink).width('100%').id('community-records-title')
          this.button('刷新记录', () => this.loadRecords())
          if (!this.records.length) { Text('还没有提交记录。').fontSize(13).fontColor(this.theme.secondary) }
          ForEach(this.records, (r: CommunityRecord) => {
            Column({ space: 5 }) {
              Text(r.title).fontSize(15).fontColor(this.theme.ink).width('100%').maxLines(2)
              Text(communityState(r) + ' · ' + r.fullName).fontSize(12).fontColor(this.theme.secondary).width('100%')
            }.width('100%').padding(14).backgroundColor(this.theme.surface).borderRadius(14).onClick(() => this.refreshRecord(r))
          }, (r: CommunityRecord) => r.id)
          if (this.hasMore) { this.button('更多记录', () => this.loadRecords(true)) } }
        }.padding(16).width('100%').alignItems(HorizontalAlign.Start)
      }.layoutWeight(1).width('100%').align(Alignment.TopStart)
    }.width('100%').height('100%')
  }
}
