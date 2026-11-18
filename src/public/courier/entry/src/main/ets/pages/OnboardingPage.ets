import { UiLayout } from '../components/UiLayout';
import { ActionMaterial } from '../components/ControlMaterial';
import { Theme } from '../components/Theme';
import { common } from '@kit.AbilityKit';

@Component
export struct OnboardingPage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop paired: boolean = false;
  @Prop connected: boolean = false;
  @Prop foremanReady: boolean = false;
  @Prop environment: string = '';
  @State fromScratch: boolean = false;
  @Link step: number;
  @Link route: number;
  onConnection: () => void = () => {};
  onCheck: () => void = () => {};
  onFinish: (openAssistant: boolean) => void = () => {};

  build() {
    Scroll() {
      Column({ space: UiLayout.section }) {
        Text('连接你的工作室').fontSize(24).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
        Text('手机接入 · 第 ' + (this.step + 1) + ' 步，共 3 步').fontSize(14).fontColor(this.theme.secondary).width('100%')
        if (this.step === 0) {
          Button(this.fromScratch ? '我已有工作室，继续接入' : '我还没有工作室').height(48).width('100%')
            .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => { this.fromScratch = !this.fromScratch; })
          if (this.fromScratch) {
            Text('先准备自己的云节点或开发电脑、用于 AGC 的华为开发者账号，以及可用的 AI 工具账号。构建与签名在自己的工作室完成，手机三步接入不包含这些准备工作。')
              .fontSize(14).lineHeight(24).fontColor(this.theme.secondary).width('100%')
            Button('打开工作室准备指南').height(48).width('100%').fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
              .onClick(() => { (getContext(this) as common.UIAbilityContext).openLink('https://gitcode.com/shansjl/HesperCraft/blob/main/docs/user-guide.md').catch(() => {}); })
          }
          Text('选择接入方式').fontSize(20).fontColor(this.theme.ink).width('100%')
          Button((this.route === 0 ? '已选 · ' : '') + '自有云端工作室 · 扫码接入').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .width('100%').height(48).accessibilitySelected(this.route === 0).onClick(() => { this.route = 0; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Button((this.route === 1 ? '已选 · ' : '') + '同一局域网 · 使用自己的电脑').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .width('100%').height(48).accessibilitySelected(this.route === 1).onClick(() => { this.route = 1; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Button((this.route === 2 ? '已选 · ' : '') + '云中继 · 跨网络访问开发机').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .width('100%').height(48).accessibilitySelected(this.route === 2).onClick(() => { this.route = 2; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Text(this.route === 0 ? '在自己的工作室管理台打开手机接入页面，准备好二维码或接入码。' :
            this.route === 1 ? '手机和电脑使用同一网络。准备工作室信任配置和电脑的局域网地址。' :
              '中继负责连接和转发，开发与签名仍在你选择的工作室完成；云资源由你管理。')
            .fontSize(13).lineHeight(22).fontColor(this.theme.secondary).width('100%')
          Button('下一步：初始化设备').height(48).width('100%').fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
            .onClick(() => { this.step = 1; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        } else if (this.step === 1) {
          Text('建立你的设备身份').fontSize(20).fontColor(this.theme.ink).width('100%')
          Text(this.route === 0 ? '在“工作室”扫码或粘贴接入码。核对工作室地址与证书指纹，确认后打开工作室授权，在自己的管理台批准这台手机。' :
            '通过开发机初始化时，开启手机开发者模式和 USB 调试，连接自己的开发机，再运行设备初始化命令。返回工作室，填写工作室地址并连接。')
            .fontSize(14).lineHeight(24).fontColor(this.theme.secondary).width('100%')
          Text('设备身份：' + (this.paired ? '已就绪' : '待接入'))
            .fontSize(13).fontColor(this.paired ? this.theme.green : this.theme.amber).width('100%')
          Button('查看连接与初始化状态').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .onClick(this.onConnection).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Button('下一步：检查工作室').height(48).width('100%').fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
            .enabled(this.paired).onClick(() => { this.step = 2; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        } else {
          Text('检查开发与签名环境').fontSize(20).fontColor(this.theme.ink).width('100%')
          Text('设备连接：' + (this.connected ? '已连接' : '待连接') + '\n执行端：' +
            (this.foremanReady ? '已在线' : '待启动'))
            .fontSize(14).lineHeight(24).fontColor(this.theme.secondary).width('100%')
          Button('运行环境自检').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(this.onCheck).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          if (this.environment) { Text(this.environment).fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%') }
          Text('工作室就绪后，在“工厂助手”描述想做的应用，并在对话中查看制作进度和安装结果。“我的应用”可查看安装结果与版本记录，或打开已安装的应用。')
            .fontSize(14).lineHeight(24).fontColor(this.theme.secondary).width('100%')
          Text('连接成功只代表工作室可访问。AI 账号、构建和签名是否可用，请分别查看自检结果；尚未准备好也可以先浏览应用。')
            .fontSize(12).fontColor(this.theme.secondary).width('100%')
          Button('进入工厂助手').height(48).width('100%').fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
            .enabled(this.paired && this.connected && this.foremanReady).onClick(() => this.onFinish(true)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        if (this.step > 0) {
          Button('上一步').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => { this.step--; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        Button('先看看工作台').height(48).fontColor(this.theme.secondary).backgroundColor(this.theme.canvas).onClick(() => this.onFinish(false)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
  }
}
