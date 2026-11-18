import { UiLayout } from '../components/UiLayout';
import { ActionMaterial } from '../components/ControlMaterial';
import { Theme } from '../components/Theme';
import { common } from '@kit.AbilityKit';
import { scanBarcode, scanCore } from '@kit.ScanKit';
import { NodeDescriptor } from '../model/NodeDescriptor';
import { fetchNodeDescriptor } from '../service/NodeDescriptorService';

export interface ConnectionLog {
  id: number;
  time: string;
  text: string;
  ok: boolean;
}

@Component
export struct ConnectionPage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop connected: boolean = false;
  @Prop foremanReady: boolean = false;
  @Prop paired: boolean = false;
  @Prop running: boolean = false;
  @Prop saving: boolean = false;
  @Prop sessions: number = 0;
  @Prop feedback: string = '';
  @Prop issue: string = '';
  @Prop phase: string = '';
  @Prop backgroundStatus: string = '';
  @Prop backgroundHistory: string[] = [];
  @Prop backgroundDiagnosticBytes: number = 0;
  @Prop feedbackError: boolean = false;
  @Prop logs: ConnectionLog[] = [];
  @Link host: string;
  @Link port: string;
  @Link debugPort: string;
  @State advanced: boolean = false;
  @State diagnostics: boolean = false;
  @State showNodeImport: boolean = false;
  @State nodeCode: string = '';
  @State nodePreview: NodeDescriptor | undefined = undefined;
  @State nodeImportBusy: boolean = false;
  @State nodeImportError: string = '';
  onConnect: () => void = () => {};
  onDisconnect: () => void = () => {};
  onConfirmNode: (descriptor: NodeDescriptor) => void = () => {};
  onNodeManagement: () => void = () => {};

  private async scanNode(): Promise<void> {
    try {
      const context=this.getUIContext().getHostContext() as common.UIAbilityContext;
      const result=await scanBarcode.startScanForResult(context,{scanTypes:[scanCore.ScanType.QR_CODE]});
      this.nodeCode=result.originalValue;await this.previewNode();
    } catch { this.nodeImportError='扫码未完成；可粘贴工作室接入码重试。'; }
  }
  private async previewNode(): Promise<void> {
    if (this.nodeImportBusy) return;
    this.nodeImportBusy=true;this.nodePreview=undefined;this.nodeImportError='';
    const code = this.nodeCode.trim();
    try {
      const preview = await fetchNodeDescriptor(code);
      if (this.nodeCode.trim() === code) this.nodePreview = preview;
    } catch {
      if (this.nodeCode.trim() === code) this.nodeImportError = '无法核对工作室。请检查接入码是否完整，以及手机能否访问工作室的 HTTPS 地址。';
    }
    finally { this.nodeImportBusy=false; }
  }

  build() {
    Scroll() {
      Column({ space: UiLayout.section }) {
        Column({ space: 10 }) {
          Row({ space: 10 }) {
            Blank().width(10).height(10).borderRadius(5).backgroundColor(this.connected ? this.theme.green : (this.running ? this.theme.amber : this.theme.faint))
            Column({ space: 5 }) {
              Text(this.connected ? '设备通道已连接' : (this.issue ? '连接遇到问题' : (this.running ? '正在连接工厂…' : '设备尚未连接')))
                .fontSize(18).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
              Text(this.connected ? (this.foremanReady ? '执行端在线，可以提交应用操作。' : '设备已连通，执行端暂未在线。') :
                (this.running ? '正在验证服务器和设备身份。' : '设备初始化后可安全连接工厂。'))
                .fontSize(12).fontColor(this.theme.secondary)
            }.alignItems(HorizontalAlign.Start)
          }.width('100%')
          if (this.issue) {
            Text(this.issue).fontSize(12).lineHeight(19).fontColor(this.theme.red)
              .width('100%').id('connection-issue')
          }
          if (this.running && !this.connected && this.phase) {
            Text(this.phase).fontSize(10).fontColor(this.theme.faint).id('connection-phase')
          }
          Divider().color(this.theme.border)
          Row() {
            Text('应用交付通道').fontSize(12).fontColor(this.theme.secondary)
            Blank()
            Text(this.sessions > 0 ? '有连接活动' : '等待工厂操作').fontSize(12)
              .fontColor(this.sessions > 0 ? this.theme.green : this.theme.faint)
          }.width('100%')
          Text(this.backgroundStatus).fontSize(11).lineHeight(18)
            .fontColor(this.theme.secondary).width('100%').id('background-status')
        }.width('100%').padding(UiLayout.card).borderRadius(14).backgroundColor(this.theme.surface)
          .border({ width: 1, color: this.theme.border })

        Column({ space: 10 }) {
          if (this.paired) {
            Button(this.showNodeImport ? '收起工作室接入选项' : '工作室接入与授权').width('100%').height(48).fontSize(15)
              .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
              .onClick(() => { this.showNodeImport = !this.showNodeImport; }).id('node-import-toggle').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          } else {
            Text('接入自有云端工作室').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
          }
          if (!this.paired || this.showNodeImport) {
            Text('扫描工作室管理页面的接入码，或粘贴完整接入码。').fontSize(12).fontColor(this.theme.secondary).width('100%')
            Button('扫描工作室接入码').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).enabled(!this.nodeImportBusy)
              .onClick(() => { void this.scanNode(); }).id('node-scan').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            TextInput({ text:this.nodeCode, placeholder:'粘贴工作室接入码' }).maxLength(4096)
              .onTouch((event: TouchEvent) => event.stopPropagation())
              .onChange((value: string) => { this.nodeCode=value;this.nodePreview=undefined;this.nodeImportError=''; }).id('node-import-code')
            Button(this.nodeImportBusy ? '正在核对工作室…' : '核对工作室').width('100%').height(48)
              .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).enabled(!this.nodeImportBusy && !!this.nodeCode.trim())
              .onClick(() => { void this.previewNode(); }).id('node-import-preview').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            if (this.nodePreview) {
              Text('工作室：' + this.nodePreview.name + '\n工作室 ID：' + this.nodePreview.nodeId + '\n管理地址：' + this.nodePreview.apiBase +
                '\n连接地址：' + this.nodePreview.relay.host + ':' + this.nodePreview.relay.port.toString() +
                '\n连接证书 SHA-256：' + this.nodePreview.relay.certSha256)
                .fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%').copyOption(CopyOptions.LocalDevice)
                .id('node-import-fingerprint')
              Text('请与可信的工作室管理页面核对以上信息，再确认接入。').fontSize(12).fontColor(this.theme.secondary).width('100%')
              Button('确认接入此工作室').width('100%').height(48).backgroundColor(this.theme.blue).fontColor(this.theme.canvas).onClick(() => {
                if (this.nodePreview) this.onConfirmNode(this.nodePreview);
              }).id('node-import-confirm').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
            if (this.nodeImportError) Text(this.nodeImportError).fontSize(12).fontColor(this.theme.red).width('100%')
            if (this.feedback.startsWith('E_NODE_') || this.feedback.startsWith('工作室已核对') || this.feedback.startsWith('此工作室已确认')) {
              Text(this.feedback).fontSize(12).lineHeight(19).fontColor(this.feedbackError ? this.theme.red : this.theme.green)
                .width('100%').id('node-import-feedback')
            }
            Button('打开工作室授权').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
              .onClick(this.onNodeManagement).id('node-open-authorization').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          }
        }.width('100%').padding(UiLayout.card).borderRadius(14).backgroundColor(this.theme.surface)

        Column({ space: 10 }) {
          Text('工厂地址').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
          TextInput({ text: this.host, placeholder: '服务器 IP 或域名' })
            .onTouch((event: TouchEvent) => event.stopPropagation())
            .fontSize(15).height(48).padding({ left: 14, right: 14 }).borderRadius(12)
            .backgroundColor(this.theme.canvas).fontColor(this.theme.ink).maxLength(253)
            .onChange((value: string) => { this.host = value; }).id('connection-host')
          Text('端口').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').margin({ top: 5 })
          TextInput({ text: this.port, placeholder: '9100' }).type(InputType.Number)
            .onTouch((event: TouchEvent) => event.stopPropagation())
            .fontSize(15).height(48).padding({ left: 14, right: 14 }).borderRadius(12)
            .backgroundColor(this.theme.canvas).fontColor(this.theme.ink).maxLength(5)
            .onChange((value: string) => { this.port = value; }).id('connection-port')
          Text('同一局域网可填写电脑 IP；跨网络使用自己的服务器地址。')
            .fontSize(11).lineHeight(18).fontColor(this.theme.secondary).width('100%')
          Row() {
            Text('高级设置').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.secondary)
            Blank()
            Text(this.advanced ? '收起' : '展开').fontSize(12).fontColor(this.theme.blue)
          }.width('100%').height(36).onClick(() => { this.advanced = !this.advanced; }).id('connection-advanced-toggle')
          if (this.advanced) {
            Text('本机无线调试端口').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
            TextInput({ text: this.debugPort, placeholder: '50001' }).type(InputType.Number)
              .onTouch((event: TouchEvent) => event.stopPropagation())
              .fontSize(15).height(48).padding({ left: 14, right: 14 }).borderRadius(12)
              .backgroundColor(this.theme.canvas).fontColor(this.theme.ink).maxLength(5)
              .onChange((value: string) => { this.debugPort = value; }).id('connection-debug-port')
            Text('在系统开发者选项中开启无线调试，填写系统显示的端口；保存并重新连接后生效。')
              .fontSize(11).lineHeight(18).fontColor(this.theme.secondary).width('100%')
          }
          if (!this.paired) {
            Text('等待开发机初始化设备。初始化完成后可在此检查并连接。')
              .fontSize(11).lineHeight(18).fontColor(this.theme.secondary).width('100%')
          } else {
            Text('这台手机已完成设备初始化。重连时使用本机保存的凭证。')
              .fontSize(11).lineHeight(18).fontColor(this.theme.green).width('100%')
          }
          if (this.feedback) {
            Text(this.feedback).fontSize(12).lineHeight(19)
              .fontColor(this.feedbackError ? this.theme.red : this.theme.green)
              .width('100%').id('connection-feedback')
          }
          Button(this.saving ? '正在保存…' : (this.connected ? '保存并重新连接' :
            (this.paired ? '保存并连接' : '检查初始化并连接')))
            .width('100%').height(48).fontSize(15).fontWeight(FontWeight.Medium)
            .backgroundColor(this.theme.blue).fontColor(this.theme.canvas).enabled(!this.saving)
            .margin({ top: 7 }).onClick(() => this.onConnect()).id('connect-button').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          if (this.running) {
            Button('断开连接').width('100%').height(48).fontSize(13).fontColor(this.theme.secondary)
              .backgroundColor(this.theme.canvas).onClick(() => this.onDisconnect()).id('disconnect-button').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          }
        }.width('100%').padding(UiLayout.card).borderRadius(14).backgroundColor(this.theme.surface)
          .border({ width: 1, color: this.theme.border })

        Column({ space: 12 }) {
          Row() {
            Text('连接诊断').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.secondary)
            Blank()
            Text(this.diagnostics ? '收起' : '展开').fontSize(12).fontColor(this.theme.blue)
          }.width('100%').height(36).onClick(() => { this.diagnostics = !this.diagnostics; }).id('diagnostics-toggle')
          if (this.diagnostics) {
            Text('设备连接与执行端在线分别显示。操作受理后断线不会取消操作，重连会同步状态。')
              .fontSize(11).lineHeight(18).fontColor(this.theme.secondary).width('100%')
            Text('后台诊断记录：' + this.backgroundDiagnosticBytes + ' 字节（最多40条）')
              .fontSize(10).fontColor(this.theme.faint).width('100%').id('background-diagnostic-size')
            ForEach(this.backgroundHistory, (item: string, index: number) => {
              Text(item).fontSize(10).lineHeight(16).fontColor(this.theme.faint).width('100%')
            }, (item: string, index: number) => index.toString() + ':' + item)
            if (this.logs.length === 0) {
              Text('连接后会在这里记录状态。').fontSize(11).fontColor(this.theme.faint).width('100%')
            }
            ForEach(this.logs, (item: ConnectionLog) => {
              Row({ space: 8 }) {
                Text(item.time).fontSize(10).fontColor(this.theme.faint)
                Text(item.text).fontSize(11).lineHeight(17).fontColor(item.ok ? this.theme.secondary : this.theme.red).layoutWeight(1)
              }.width('100%').alignItems(VerticalAlign.Top)
            }, (item: ConnectionLog) => item.id.toString())
          }
        }.width('100%').padding({ left: 4, right: 4 })
      }.padding(UiLayout.page).width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
  }
}

