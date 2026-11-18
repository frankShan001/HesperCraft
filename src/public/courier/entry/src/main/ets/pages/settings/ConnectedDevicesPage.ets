import { Theme } from '../../components/Theme';
import { UiLayout } from '../../components/UiLayout';
import { SecondaryPageHeader } from '../../components/PrimaryPageHeader';
import { ConnectedDevice, removableDevice, deviceStatus, deviceName, deviceDescription } from '../../model/ConnectedDevices';

@Component
export struct ConnectedDevicesPage {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop devices: ConnectedDevice[] = [];
  @Prop feedback: string = '';
  @Prop busy: boolean = false;
  @Prop connected: boolean = false;
  @Prop checkedAt: string = '';
  onBack: () => void = () => {};
  onRefresh: () => void = () => {};
  onRemove: (id: string) => void = () => {};

  private confirmRemove(item: ConnectedDevice): void {
    if (!removableDevice(item) || this.busy) return;
    this.getUIContext().getPromptAction().showDialog({ title: '移除设备？',
      message: deviceName(item) + ' 将无法继续访问工厂。账号中的应用、收藏和制作记录会保留；此设备已安装的应用不会被卸载。',
      buttons: [{ text: '取消', color: this.theme.secondary }, { text: '移除设备', color: this.theme.red }]
    }).then(result => { if (result.index === 1) this.onRemove(item.deviceId); }).catch(() => {});
  }

  build() {
    Column({ space: UiLayout.section }) {
      SecondaryPageHeader({ title: '接入设备管理', showRefresh: true, busy: this.busy,
        onBack: this.onBack, onRefresh: this.onRefresh, refreshId: 'devices-refresh' })
      if (this.feedback) { Text(this.feedback).fontSize(14).fontColor(this.theme.secondary).width('100%') }
      if (this.checkedAt) { Text('上次核对：' + this.checkedAt).fontSize(12).fontColor(this.theme.secondary).width('100%') }
      Scroll() {
        Column({ space: 8 }) {
          ForEach(this.devices, (item: ConnectedDevice) => {
            Row({ space: 8 }) {
              Column({ space: 4 }) {
                Text(deviceName(item)).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
                Text(deviceDescription(item) + ' · ' + (this.connected ? deviceStatus(item) : '连接状态待确认')).fontSize(12).fontColor(this.theme.secondary).width('100%')
                if (item.lastSeenAt) {
                  Text('最近使用：' + new Date(item.lastSeenAt).toLocaleString()).fontSize(11).fontColor(this.theme.secondary).width('100%')
                }
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              if (removableDevice(item)) {
                Button('移除').height(48).fontSize(13).constraintSize({ minWidth: 48 }).fontColor(this.theme.red).backgroundColor(Color.Transparent)
                  .accessibilityText('移除设备' + deviceName(item))
                  .enabled(this.connected && !this.busy).onClick(() => this.confirmRemove(item)).id('device-remove-' + item.deviceId)
              }
            }.width('100%').constraintSize({ minHeight: UiLayout.richRow }).padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(12)
              .id('device-card-' + item.deviceId)
          }, (item: ConnectedDevice) => JSON.stringify(item))
          if (!this.devices.length && !this.busy) { Text('连接工厂后可查看已接入设备。').fontSize(14).fontColor(this.theme.secondary) }
        }.width('100%')
      }.layoutWeight(1).width('100%').align(Alignment.TopStart).scrollBar(BarState.Auto).id('device-list')
    }.width('100%').height('100%').padding(UiLayout.page)
  }
}
