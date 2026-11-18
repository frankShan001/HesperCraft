import { UiLayout } from '../../components/UiLayout';
import { SecondaryPageHeader } from '../../components/PrimaryPageHeader';
import { ActionMaterial } from '../../components/ControlMaterial';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { Theme } from '../../components/Theme';
import { DeviceRequest, NodeAuthorization, NodeJob, NodePlan, NodeSnapshot, NodeTool, ProfileTestResult,
  NODE_CONSOLE_URL, officialCodeBuddyUrl, nodeAiLabel, nodeAiNext, nodeAuthorizationLabel, nodeDeviceLabel,
  nodeInstallLabel, nodeJobLabel, nodeToolAuthorized, nodeToolState, nodeServiceLabel, nodeAgcLabel } from '../../model/NodeManagement';
import { NodeManagementService } from '../../service/NodeManagementService';
import { CourierCredential } from '../../service/TunnelService';

@Component
export struct NodeManagementPage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @State authorized: boolean = false;
  @State busy: boolean = false;
  @State message: string = '';
  @State pending: DeviceRequest | undefined = undefined;
  @State snapshot: NodeSnapshot | undefined = undefined;
  @State tool: NodeTool | undefined = undefined;
  @State plan: NodePlan | undefined = undefined;
  @State job: NodeJob | undefined = undefined;
  @State authorization: NodeAuthorization | undefined = undefined;
  @State testResult: ProfileTestResult | undefined = undefined;
  @State verifyingModel: boolean = false;
  @State showDiagnostics: boolean = false;
  @State nodeAddress: string = '';
  private scroller: Scroller = new Scroller();
  private service: NodeManagementService | undefined;
  private installKey: string = '';
  private pollTimer: number = -1;
  private alive: boolean = false;
  onBack: () => void = () => {};
  onPaired: (credential: CourierCredential) => void = () => {};

  aboutToAppear(): void { this.alive = true; void this.initialize(); }
  aboutToDisappear(): void {
    this.alive = false; this.stopPoll(); this.service?.cancel();
  }

  private context(): common.UIAbilityContext {
    const context = this.getUIContext().getHostContext();
    if (!context) throw new Error('E_NODE_CONTEXT：无法打开手机存储，请重试。');
    return context as common.UIAbilityContext;
  }

  private async initialize(): Promise<void> {
    try {
      const pref = await preferences.getPreferences(this.context(), 'factory');
      this.service = new NodeManagementService(pref);
      this.authorized = await this.service.load();
      this.nodeAddress = (this.service.consoleUrl() || NODE_CONSOLE_URL).split('/')[2] || '';
      this.pending=this.service.pendingRequest();
      if (this.authorized) await this.refresh();
    } catch { this.message = 'E_NODE_STORAGE：无法读取管理授权，请检查本机存储。'; }
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy || !this.service || !this.alive) return;
    this.busy = true;
    this.message = '';
    try { await action(); }
    catch (error) { if (this.alive) this.message = error instanceof Error ? error.message :
      'E_NODE_UNKNOWN：请在工作室管理台检查后重试。'; }
    finally { this.busy = false; }
  }

  private async requestAccess(): Promise<void> {
    await this.run(async (): Promise<void> => {
      this.pending = await this.service!.createDeviceRequest();
      this.authorized = false;
      this.snapshot = undefined;
      this.message = '申请已发送。打开网页管理台，在“待授权手机”中批准这部手机，再返回检查结果。';
    });
  }

  private async claimAccess(): Promise<void> {
    await this.run(async (): Promise<void> => {
      this.authorized = await this.service!.claim();
      if (this.authorized) this.pending = this.service!.pendingRequest();
      else this.message = '还未获批准。请在网页管理台的“待授权手机”中批准，再点“检查授权结果”。';
    });
    if (this.authorized) await this.refresh();
    else this.revealFeedback();
  }

  private revealFeedback(): void {
    if (!this.message) return;
    setTimeout(() => {
      if (this.alive && this.message) this.scroller.scrollEdge(Edge.Bottom);
    }, 100);
  }

  private async claimConnection(): Promise<void> {
    await this.run(async (): Promise<void> => {
      const credential=await this.service!.claimRelay();
      if (!credential) { this.message='仍在等待工作室管理台批准。';return; }
      this.pending=undefined;this.onPaired(credential);
      this.message='开发连接凭据已保存，请返回连接页面连接工作室。';
    });
  }

  private async readNodeStatus(): Promise<void> {
    const value = await this.service!.snapshot();
    if (!this.alive) return;
    this.snapshot = value;
    const selectedId = this.tool?.id || value.activeToolId;
    this.tool = value.tools.find((item: NodeTool) => item.id === selectedId);
  }

  private async refresh(): Promise<void> {
    await this.run(async (): Promise<void> => {
      await this.readNodeStatus();
      if (this.job) this.job = await this.service!.job(this.job.id);
    });
  }

  private toolOptions(): SelectOption[] {
    const options: SelectOption[] = [{ value: '选择 AI 工具' }];
    (this.snapshot?.tools || []).forEach((item: NodeTool) => {
      options.push({ value: item.name + (item.nodeInstalled === true ? ' · 已安装' : '') });
    });
    return options;
  }

  private selectedToolIndex(): number {
    return (this.snapshot?.tools || []).findIndex((item: NodeTool) => item.id === this.tool?.id) + 1;
  }

  private selectTool(index: number): void {
    const selected = index > 0 ? this.snapshot?.tools[index - 1] : undefined;
    if (selected?.id === this.tool?.id) return;
    this.stopPoll();this.tool = selected;this.plan = undefined;this.installKey = '';
    this.job = undefined;this.authorization = undefined;this.testResult = undefined;this.message = '';
  }

  private async makePlan(): Promise<void> {
    if (this.job && ['queued', 'running', 'succeeded'].includes(this.job.state)) {
      this.message = 'E_NODE_JOB_PENDING：请先核对已有安装作业和工作室实际状态。';
      return;
    }
    if (this.tool?.supportTier !== 'installed_recipe') {
      this.message = 'E_NODE_RECIPE：CodeBuddy 当前无可执行安装配方，请在 Web 管理台检查。';
      return;
    }
    await this.run(async (): Promise<void> => {
      if (!this.tool) return;
      this.plan = await this.service!.plan(this.tool.id);
      this.installKey = new util.Base64Helper().encodeToStringSync(cryptoFramework.createRandom().generateRandomSync(24).data)
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    });
  }

  private async install(): Promise<void> {
    if (!this.plan || !this.installKey || this.tool?.supportTier !== 'installed_recipe' ||
        this.snapshot?.toolInstallationAvailable !== true) return;
    await this.run(async (): Promise<void> => {
      this.job = await this.service!.install(this.plan!.planId, this.installKey);
      this.plan = undefined;
      this.message = '安装作业已提交；完成后仍需核对工作室实际版本。';
    });
  }

  private async refreshJob(): Promise<void> {
    if (!this.job) return;
    await this.run(async (): Promise<void> => { this.job = await this.service!.job(this.job!.id); });
    if (this.job?.state === 'succeeded') await this.refresh();
  }

  private stopPoll(): void {
    if (this.pollTimer >= 0) clearTimeout(this.pollTimer);
    this.pollTimer = -1;
  }

  private revealOfficialLogin(): void {
    setTimeout(() => {
      if (this.alive) this.scroller.scrollEdge(Edge.Bottom);
    }, 100);
  }

  private schedulePoll(): void {
    this.stopPoll();
    if (!this.alive || !this.authorization || !['starting', 'waiting'].includes(this.authorization.state)) return;
    if (Date.parse(this.authorization.expiresAt) <= Date.now()) {
      const expired: NodeAuthorization = { id: this.authorization.id, toolId: this.authorization.toolId,
        state: 'expired', expiresAt: this.authorization.expiresAt };
      this.authorization = expired;
      this.message = 'E_NODE_AUTH_EXPIRED：官方授权窗口已结束，请重新开始。';
      return;
    }
    this.pollTimer = setTimeout(() => { this.pollTimer = -1; void this.poll(); }, 3000);
  }

  private async poll(): Promise<void> {
    if (!this.alive || !this.service || !this.authorization) return;
    if (this.busy) { this.schedulePoll(); return; }
    const id = this.authorization.id;
    try {
      const value = await this.service.authorization(id);
      if (!this.alive || this.authorization?.id !== id) return;
      const priorUrl = this.authorization.authorizationUrl;
      this.authorization = value;
      if (value.authorizationUrl && value.authorizationUrl !== priorUrl &&
          officialCodeBuddyUrl(value.authorizationUrl)) this.revealOfficialLogin();
      if (value.state === 'authorized') {
        this.stopPoll();
        await this.refresh();
        this.message = value.profileId ? '官方账号已授权。请明确点击“验证模型”。' :
          '官方账号已授权，默认配置尚未生成，请在 Web 管理台检查。';
      } else if (['failed', 'cancelled', 'expired'].includes(value.state)) {
        this.stopPoll();
        this.message = value.error ? value.error.code + '：' + value.error.next : '授权已结束，请检查后重试。';
      } else this.schedulePoll();
    } catch (error) {
      if (this.alive) this.message = error instanceof Error ? error.message : 'E_NODE_AUTH_POLL：请检查网络。';
      this.schedulePoll();
    }
  }

  private async startAuthorization(): Promise<void> {
    if (nodeToolAuthorized(this.snapshot, this.tool)) { this.message = '该工具已授权，无需重新登录。'; this.revealFeedback(); return; }
    await this.run(async (): Promise<void> => {
      this.authorization = await this.service!.startCodeBuddyAuthorization();
      this.message = '请在 CodeBuddy 官方页面完成登录；手机会自动检查结果。';
      this.schedulePoll();
      if (this.authorization.authorizationUrl && officialCodeBuddyUrl(this.authorization.authorizationUrl)) {
        this.revealOfficialLogin();
      }
    });
  }

  private async cancelAuthorization(): Promise<void> {
    if (!this.authorization) return;
    this.stopPoll();
    await this.run(async (): Promise<void> => {
      this.authorization = await this.service!.cancelAuthorization(this.authorization!.id);
      this.message = '已取消官方授权。';
    });
  }

  private async verify(): Promise<void> {
    const profileId = this.authorization?.profileId ||
      (this.snapshot?.activeToolId === this.tool?.id ? this.snapshot?.activeProfileId : '');
    if (!profileId) return;
    await this.run(async (): Promise<void> => {
      this.verifyingModel = true;
      this.testResult = undefined;
      try { this.testResult = await this.service!.testProfile(profileId); }
      finally { this.verifyingModel = false; }
      this.message = this.testResult.ready ? '模型调用已验证；签名、设备与交付仍需单独检查。' :
        (this.testResult.code || 'E_NODE_AI_NOT_READY') + '：验证未通过，请在工作室管理台检查。';
      try { await this.readNodeStatus(); }
      catch { this.message += ' 工作室状态更新失败，请点击“刷新状态”。'; }
    });
  }

  private confirmVerify(): void {
    AlertDialog.show({ title: '验证模型调用', message: '将实际调用已授权的模型，可能产生用量或费用。确认继续吗？',
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '确认验证', action: () => { void this.verify(); } } });
  }

  private async openConsole(toolId?: string): Promise<void> {
    const url = this.service?.consoleUrl() || NODE_CONSOLE_URL;
    try { await this.context().openLink(toolId ? url + '?tool=' + encodeURIComponent(toolId) : url); }
    catch { this.message = 'E_NODE_BROWSER：无法打开工作室管理台，请在浏览器访问控制台。'; }
  }

  private async openLogin(): Promise<void> {
    const url = this.authorization?.authorizationUrl;
    if (!url || !officialCodeBuddyUrl(url)) return;
    try { await this.context().openLink(url); }
    catch { this.message = 'E_NODE_BROWSER：无法打开官方授权页，请使用另一台设备扫码。'; }
  }

  @Builder
  accessStep(number: string, title: string, description: string) {
    Row({ space: 10 }) {
      Text(number).fontSize(13).fontColor(this.theme.blue).width(28).height(28)
        .textAlign(TextAlign.Center).backgroundColor(this.theme.blueTint).borderRadius(14)
      Column({ space: 3 }) {
        Text(title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
        Text(description).fontSize(12).lineHeight(19).fontColor(this.theme.secondary).width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Top)
  }

  build() {
    Scroll(this.scroller) {
      Column({ space: UiLayout.section }) {
        SecondaryPageHeader({ title: '环境设置', onBack: this.onBack })
        if (!this.authorized) {
          Column({ space: 12 }) {
            Text('用手机配置你的云端工厂').fontSize(19).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').id('node-purpose')
            Text('安装和登录官方 AI、检查创作环境、查看应用签名配置。')
              .fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')
            Text('当前工作室  ' + this.nodeAddress).fontSize(12).fontColor(this.theme.secondary).width('100%')
              .copyOption(CopyOptions.LocalDevice).id('node-address')
            Text('按需开启。日常聊天、创作和安装应用可继续使用现有连接。')
              .fontSize(12).lineHeight(19).fontColor(this.theme.secondary).width('100%')
          }.width('100%').padding(UiLayout.card).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(16)
          Column({ space: 10 }) {
            Text(this.pending ? '等待管理员确认这部手机' : '开启手机管理，只需 3 步')
              .fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').id('node-access-heading')
            this.accessStep('1', '发送手机申请', this.pending ? '申请已发送，接下来前往网页管理台。' : '点击下方按钮，向自己的工作室发送管理申请。')
            if (!this.pending) {
              Button('开启手机管理').width('100%').height(48).enabled(!this.busy)
                .fontColor(this.theme.canvas).backgroundColor(this.theme.blue).onClick(() => this.requestAccess()).id('node-request').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
            this.accessStep('2', '在网页批准', '用初始化时的管理员凭据登录，在“待授权手机”核对本机指纹并批准。')
            this.accessStep('3', '回到这里检查结果', '批准后即可在手机查看工作室状态、配置官方 AI。')
            if (this.pending) {
              Text('本机核对指纹').fontSize(12).fontColor(this.theme.secondary).width('100%')
              Text(this.pending.fingerprint).fontSize(11).fontColor(this.theme.ink).width('100%')
                .copyOption(CopyOptions.LocalDevice)
              Button('去网页批准这部手机').width('100%').height(48).enabled(!this.busy)
                .fontColor(this.theme.canvas).backgroundColor(this.theme.blue).onClick(() => this.openConsole()).id('node-open-console').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              Button('检查授权结果').width('100%').height(48).enabled(!this.busy)
                .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.claimAccess()).id('node-claim').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              if (this.service?.isNodeEnrollment()) {
                Button('领取开发连接').width('100%').height(48).enabled(!this.busy)
                  .onClick(() => { void this.claimConnection(); }).id('node-relay-claim-pending').backgroundColor(this.theme.blueTint).fontColor(this.theme.blue).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              }
            }
            if (this.pending && !this.service?.isNodeEnrollment()) {
              Button('重新发送申请').width('100%').height(48).fontSize(12).enabled(!this.busy)
                .fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(() => this.requestAccess()).id('node-request')
            }
            Text('批准后长期有效，无需反复授权。管理员可随时在网页管理台撤销手机管理权限。')
              .fontSize(11).lineHeight(18).fontColor(this.theme.secondary).width('100%')
            if (!this.pending) { Button('直接使用网页管理台').width('100%').height(48).fontSize(12).fontColor(this.theme.blue)
              .backgroundColor(this.theme.surface).onClick(() => this.openConsole()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          }.width('100%').padding(UiLayout.card).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(16)
        } else {
          if (this.pending && this.service?.isNodeEnrollment()) {
            Column({ space: 8 }) {
              Text('管理授权已领取，开发连接还需单独领取。').fontSize(13).fontColor(this.theme.secondary).width('100%')
              Button('领取开发连接').width('100%').height(48).enabled(!this.busy)
                .onClick(() => { void this.claimConnection(); }).id('node-relay-claim').backgroundColor(this.theme.blueTint).fontColor(this.theme.blue).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(16)
          }
          Column({ space: 7 }) {
            Row({ space: 8 }) {
              Text('工作室状态').fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).layoutWeight(1)
              Button('刷新').height(48).enabled(!this.busy).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(() => this.refresh()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale)).id('node-status-refresh')
            }.width('100%')
            if (this.snapshot) {
              Text('管理服务：' + nodeServiceLabel(this.snapshot.health) +
                ' · 开发执行：' + nodeServiceLabel(this.snapshot.foreman))
                .fontSize(12).fontColor(this.theme.secondary).width('100%')
              Row({ space: 8 }) {
                Text('当前 AI：' + nodeAiLabel(this.snapshot, this.authorization?.state || ''))
                  .fontSize(13).fontColor(this.theme.ink).layoutWeight(1)
                Button(this.showDiagnostics ? '收起' : '诊断').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
                  .onClick(() => { this.showDiagnostics = !this.showDiagnostics; }).id('node-diagnostics-toggle')
              }.width('100%')
              Text('下一步：' + nodeAiNext(this.snapshot, this.authorization?.state || ''))
                .fontSize(12).lineHeight(19).fontColor(this.theme.secondary).width('100%')
              if (this.showDiagnostics) {
                Text('中继：' + nodeServiceLabel(this.snapshot.relay) +
                  ' · 设备：' + nodeDeviceLabel(this.snapshot.device))
                  .fontSize(12).fontColor(this.theme.secondary).width('100%')
                Text('状态码：' + this.snapshot.setupState + ' · ' + this.snapshot.aiStatus)
                  .fontSize(11).fontColor(this.theme.faint).width('100%')
                if (this.snapshot.checkedAt) Text('最近核验：' + this.snapshot.checkedAt)
                  .fontSize(11).fontColor(this.theme.faint).width('100%')
              }
            }
          }.width('100%').padding(UiLayout.card).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(16)

          Column({ space: 12 }) {
            Text('配置官方 AI').fontSize(19).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
            Text('从工作室的 AI 工具列表中选择。便捷官网授权可在手机完成，其他配置请前往网页管理台。')
              .fontSize(13).lineHeight(20).fontColor(this.theme.secondary).width('100%')
            Select(this.toolOptions()).selected(this.selectedToolIndex()).value(this.tool?.name || '选择 AI 工具')
              .enabled(!this.busy).width('100%').onSelect((index: number) => { this.selectTool(index); }).id('node-tool-picker')
            if (!this.tool) {
              Text('请选择要查看或配置的 AI 工具。').fontSize(13).fontColor(this.theme.secondary).width('100%')
            } else if (this.tool.id !== 'codebuddy') {
              Text(this.tool.name + ' · ' + nodeToolState(this.tool, this.snapshot))
                .fontSize(14).fontColor(this.theme.ink).width('100%').id('node-tool-status')
              Text('此工具的安装、账号或 API Key 配置在网页管理台完成；手机继续使用已有开发连接。')
                .fontSize(12).lineHeight(19).fontColor(this.theme.secondary).width('100%')
              Button('前往网页配置 ' + this.tool.name).width('100%').height(48).enabled(!this.busy)
                .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.openConsole(this.tool?.id)).id('node-tool-web').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            } else {
              Text(this.tool.name + ' · ' + nodeToolState(this.tool, this.snapshot)).fontSize(15)
                .fontColor(this.theme.ink).width('100%').id('node-tool-status')
              if (this.tool.nodeInstalled !== true) {
                Text('第 1 步：核对版本和来源，确认后安装。').fontSize(13)
                  .fontColor(this.theme.secondary).width('100%')
                if (this.plan) {
                  Column({ space: 7 }) {
                    Text('安装计划：' + this.plan.packageName + ' · ' + this.plan.version)
                      .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
                    Text('有效期：' + this.plan.expiresAt).fontSize(12).fontColor(this.theme.secondary).width('100%')
                    Button('确认安装到工作室').width('100%').height(48).enabled(!this.busy)
                      .fontColor(this.theme.canvas).backgroundColor(this.theme.blue).onClick(() => this.install()).id('node-install').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                    Button('取消计划').width('100%').height(48).enabled(!this.busy)
                      .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                      .onClick(() => { this.plan = undefined; this.installKey = ''; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                  }.width('100%').padding(13).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.blueTint).borderRadius(12)
                } else {
                  Button('查看 CodeBuddy 安装计划').width('100%').height(48)
                    .enabled(!this.busy && this.snapshot?.toolInstallationAvailable === true &&
                      this.tool.supportTier === 'installed_recipe' &&
                      (!this.job || ['failed', 'interrupted'].includes(this.job.state)))
                    .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                    .onClick(() => this.makePlan()).id('node-plan-codebuddy').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }
                if (this.job) {
                  Text('安装作业：' + nodeJobLabel(this.job)).fontSize(13).fontColor(this.theme.ink).width('100%')
                  if (this.job.error) Text(this.job.error.code + '：' + this.job.error.next)
                    .fontSize(12).fontColor(this.theme.red).width('100%')
                  Button('刷新安装作业').width('100%').height(48).enabled(!this.busy)
                    .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.refreshJob()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                }
              } else {
                if (nodeToolAuthorized(this.snapshot, this.tool)) {
                  Text(this.snapshot?.setupState === 'ready' ? '账号已授权，模型已验证，无需重新登录。' : '账号已授权，可按需验证模型，无需重新登录。')
                    .fontSize(13).lineHeight(20).fontColor(this.theme.green).width('100%').id('node-tool-authorized')
                } else if (!this.authorization || ['expired', 'cancelled', 'failed'].includes(this.authorization.state)) {
                  Text(this.tool.readiness === 'ready' || this.tool.authorizationStatus === 'authorized' ?
                    '工作室已记录这个工具的账号。当前配置的授权尚待确认，可刷新工作室状态或重新登录。' :
                    '在 CodeBuddy 官方页面登录。手机不收集账号或 API Key。')
                    .fontSize(13).lineHeight(20).fontColor(this.theme.secondary).width('100%')
                  Button(this.tool.readiness === 'ready' || this.tool.authorizationStatus === 'authorized' ? '为当前配置重新授权' : '开始官方授权').width('100%').height(48).enabled(!this.busy)
                    .fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
                    .onClick(() => this.startAuthorization()).id('node-official-auth').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                } else {
                  Text('授权状态：' + nodeAuthorizationLabel(this.authorization.state))
                    .fontSize(13).fontColor(this.theme.ink).width('100%')
                  if (this.authorization.next) Text(this.authorization.next)
                    .fontSize(12).fontColor(this.theme.secondary).width('100%')
                  if (this.authorization.authorizationUrl && officialCodeBuddyUrl(this.authorization.authorizationUrl)) {
                    if (this.authorization.authorizationUrl.length <= 512) {
                      QRCode(this.authorization.authorizationUrl).width(180).height(180).alignSelf(ItemAlign.Center)
                    }
                    Button('打开 CodeBuddy 官方登录').width('100%').height(48).fontColor(this.theme.blue)
                      .backgroundColor(this.theme.blueTint).onClick(() => this.openLogin()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                    Text(this.authorization.authorizationUrl).fontSize(11).fontColor(this.theme.secondary)
                      .maxLines(2).width('100%').copyOption(CopyOptions.LocalDevice)
                  } else if (['starting', 'waiting'].includes(this.authorization.state)) {
                    Text('正在等待官方授权链接；链接返回后才会显示二维码。')
                      .fontSize(12).fontColor(this.theme.secondary).width('100%')
                  }
                  if (['starting', 'waiting'].includes(this.authorization.state)) {
                    Button('取消授权').width('100%').height(48).enabled(!this.busy)
                      .fontColor(this.theme.red).backgroundColor(this.theme.surface)
                      .onClick(() => this.cancelAuthorization()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                  }
                }
                if ((this.authorization?.state === 'authorized' && this.authorization.profileId) ||
                    (nodeToolAuthorized(this.snapshot, this.tool) && this.snapshot?.activeProfileId)) {
                  Text('第 3 步：验证模型调用。此步可能产生用量。')
                    .fontSize(13).fontColor(this.theme.secondary).width('100%')
                  Button(this.verifyingModel ? '正在验证模型…' : '验证模型').width('100%').height(48).enabled(!this.busy)
                    .fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
                    .onClick(() => this.confirmVerify()).id('node-verify-model').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
                  if (this.testResult) Text(this.testResult.ready ? '本次验证通过' :
                    '本次验证未通过：' + (this.testResult.code || 'E_NOT_READY'))
                    .fontSize(13).fontColor(this.testResult.ready ? this.theme.green : this.theme.red).width('100%')
                }
              }
            }
          }.width('100%').padding(UiLayout.card).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(16)
          Column({ space: 10 }) {
            Row({ space: 8 }) {
              Text('应用签名').fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).layoutWeight(1)
              Button('配置 ↗').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(() => this.openConsole()).id('node-agc-web').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }.width('100%')
            Text(nodeAgcLabel(this.snapshot?.agc))
              .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').id('node-agc-status')
            Text('在工作室管理台配置 AGC 并选择项目。项目访问检查通过后，新应用仍须逐一准备签名并验签。')
              .fontSize(13).lineHeight(20).fontColor(this.theme.secondary).width('100%')
            if (this.snapshot?.agc?.code) {
              Text(this.snapshot.agc.code).fontSize(12).fontColor(this.theme.secondary).width('100%')
            }
            Text('长庚开物不收集 AGC 密钥或签名口令，也不需要登录 DevEco。')
              .fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
          }.width('100%').padding(UiLayout.card).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(16)
          Button('更多工具与自定义配置，在 Web 管理台').width('100%').height(48)
            .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.openConsole()).id('node-more-web').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        if (this.message) Text(this.message).fontSize(13).lineHeight(21).fontColor(this.theme.secondary)
          .width('100%').padding(14).backgroundColor(this.theme.surface).borderRadius(12).id('node-operation-feedback')
      }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).backgroundColor(Color.Transparent).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
  }
}
