import { Theme } from '../components/Theme';
import { UiLayout, CompactRow } from '../components/UiLayout';
import { PrimaryPageHeader } from '../components/PrimaryPageHeader';

@Component
export struct SettingsPage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop paired: boolean = false;
  @Prop connected: boolean = false;
  @Prop foremanReady: boolean = false;
  @Prop running: boolean = false;
  @Prop issue: string = '';
  @Prop version: string = '';
  @Prop appearance: string = 'anime';
  @Link scrollOffset: number;
  private scroller: Scroller = new Scroller();
  onNavigate: (section: string) => void = () => {};

  @Builder
  item(title: string, value: string, section: string, id: string) {
    Row({ space: 12 }) {
      if (this.fontScale >= 1.45 && value) {
        Column({ space: 4 }) {
          Text(title).fontSize(14).fontColor(this.theme.ink)
          Text(value).fontSize(12).fontColor(this.theme.secondary)
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      } else {
        Text(title).fontSize(14).fontColor(this.theme.ink).layoutWeight(1)
        if (value) { Text(value).fontSize(12).fontColor(this.theme.secondary) }
      }
      Text('›').fontSize(22).fontColor(this.theme.faint)
    }.width('100%').attributeModifier(new CompactRow())
      .onClick(() => this.onNavigate(section)).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText(value ? title + '，' + value : title).id(id)
  }

  build() {
    Scroll(this.scroller) {
      Column({ space: UiLayout.section }) {
        PrimaryPageHeader({ title: '配置管理', titleId: 'settings-title' })
        Column({ space: 8 }) {
          Text('工作室').fontSize(12).fontColor(this.theme.secondary).width('100%')
          Column() {
            this.item('工作室', this.connected && this.foremanReady ? '已连接' :
              this.connected ? '执行端未在线' : this.running ? (this.issue ? '重连中' : '连接中') :
              this.issue ? '连接中断' : '未连接', 'connection', 'settings-connection')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('接入设备管理', '', 'devices', 'settings-devices')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('环境设置', '', 'node', 'settings-node')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('代码托管账号', 'GitCode · GitHub · Gitee', 'git-accounts', 'settings-git-accounts')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('环境自检', '', 'environment', 'settings-environment')
          }.width('100%').backgroundColor(this.theme.surface).borderRadius(16)
        }.width('100%')
        Column({ space: 8 }) {
          Text('下载与更新').fontSize(12).fontColor(this.theme.secondary).width('100%')
          Column() {
            this.item('安装包管理', '', 'packages', 'settings-packages')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('应用更新', this.version || '', 'updates', 'settings-updates')
          }.width('100%').backgroundColor(this.theme.surface).borderRadius(16)
        }.width('100%')
        Column({ space: 8 }) {
          Text('偏好与帮助').fontSize(12).fontColor(this.theme.secondary).width('100%')
          Column() {
            this.item('外观', this.appearance === 'starry' ? '星夜青蓝' : this.appearance === 'dark' ? '暗色' : this.appearance === 'light' ? '明色' : '二次元', 'appearance', 'settings-appearance')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('消息与操作通知', '', 'notifications', 'settings-notifications')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('使用指南', '', 'guide', 'settings-guide')
            Divider().color(this.theme.border).margin({ left: 16, right: 16 })
            this.item('数据与设备', '', 'data', 'settings-data')
          }.width('100%').backgroundColor(this.theme.surface).borderRadius(16)
        }.width('100%')
      }.width('100%').padding({ left: UiLayout.page, right: UiLayout.page, top: 12, bottom: 16 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').initialOffset({ xOffset: 0, yOffset: this.scrollOffset })
      .onDidScroll(() => { this.scrollOffset = Math.max(0, this.scroller.currentOffset().yOffset); })
      .align(Alignment.TopStart).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
  }
}
