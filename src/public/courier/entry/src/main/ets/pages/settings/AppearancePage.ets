import { LengthMetrics } from '@kit.ArkUI';
import { UiLayout } from '../../components/UiLayout';
import { SecondaryPageHeader } from '../../components/PrimaryPageHeader';
import { ActionMaterial } from '../../components/ControlMaterial';
import { Theme } from '../../components/Theme';
import { AppearanceMode } from '../../service/AppearanceService';

@Component
export struct AppearancePage {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @StorageProp('courierAppearance') mode: string = 'anime';
  @StorageProp('courierImmersiveEnabled') immersiveEnabled: boolean = true;
  @StorageProp('courierImmersiveAvailable') immersiveAvailable: boolean = false;
  onBack: () => void = () => {};
  onModeChanged: (mode: AppearanceMode) => void = () => {};
  onPreview: () => void = () => {};
  onImmersive: (value: boolean) => void = () => {};

  build() {
    Scroll() {
      Column({ space: UiLayout.section }) {
        SecondaryPageHeader({ title: '外观', onBack: this.onBack })

        Row({ space: 12 }) {
          Column({ space: 5 }) {
            Text('底栏光感').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
            Text(this.immersiveAvailable ? '为底部导航使用系统沉浸材质。' : '当前设备不支持，底栏使用兼容外观。')
              .fontSize(12).lineHeight(18).fontColor(this.theme.secondary)
          }.alignItems(HorizontalAlign.Start).layoutWeight(1)
          Toggle({ type: ToggleType.Switch, isOn: this.immersiveEnabled }).selectedColor(this.theme.blue)
            .enabled(this.immersiveAvailable).onChange((value: boolean) => this.onImmersive(value))
            .id('immersive-toggle')
        }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(16)
          .border({ width: 1, color: this.theme.border })

        Button('预览开屏').width('100%').height(48).fontColor(this.theme.blue)
          .backgroundColor(this.theme.blueTint).onClick(this.onPreview).id('appearance-preview').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))

        Text('选择你喜欢的显示方式。设置会保存在这台手机，下次打开继续使用。')
          .fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')

        Column({ space: 12 }) {
          Row({ space: 14 }) {
            Column({ space: 4 }) {
              Text('二次元').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
              Text('薄荷瓷白，默认使用').fontSize(12).fontColor(this.theme.secondary)
            }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            Text(this.mode === 'anime' ? '已选择' : '选择')
              .fontSize(12).fontColor(this.theme.blue)
          }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(16)
            .border({ width: 1, color: this.mode === 'anime' ? this.theme.blue : this.theme.border })
            .onClick(() => this.onModeChanged('anime')).id('appearance-anime')

          Row({ space: 14 }) {
            Column({ space: 4 }) {
              Text('星夜青蓝').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
              Text('深蓝夜色与薄荷青光').fontSize(12).fontColor(this.theme.secondary)
            }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            Text(this.mode === 'starry' ? '已选择' : '选择')
              .fontSize(12).fontColor(this.theme.blue)
          }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(16)
            .border({ width: 1, color: this.mode === 'starry' ? this.theme.blue : this.theme.border })
            .onClick(() => this.onModeChanged('starry')).id('appearance-starry')

          Row({ space: 14 }) {
            Column({ space: 4 }) {
              Text('明亮').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
              Text('清爽的浅色背景').fontSize(12).fontColor(this.theme.secondary)
            }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            Text(this.mode === 'light' ? '已选择' : '选择')
              .fontSize(12).fontColor(this.theme.blue)
          }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(16)
            .border({ width: 1, color: this.mode === 'light' ? this.theme.blue : this.theme.border })
            .onClick(() => this.onModeChanged('light')).id('appearance-light')

          Row({ space: 14 }) {
            Column({ space: 4 }) {
              Text('深色').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
              Text('柔和的深色背景').fontSize(12).fontColor(this.theme.secondary)
            }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            Text(this.mode === 'dark' ? '已选择' : '选择')
              .fontSize(12).fontColor(this.theme.blue)
          }.width('100%').padding(UiLayout.card).backgroundColor(this.theme.surface).borderRadius(16)
            .border({ width: 1, color: this.mode === 'dark' ? this.theme.blue : this.theme.border })
            .onClick(() => this.onModeChanged('dark')).id('appearance-dark')
        }.width('100%')

        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(12), cross: LengthMetrics.vp(12) } }) {
          Column({ space: 6 }) {
            Text('二次元预览').fontSize(13).fontColor($r('app.color.anime_ink'))
            Text('应用卡片').fontSize(11).fontColor($r('app.color.anime_secondary'))
          }.padding(10).backgroundColor($r('app.color.anime_canvas')).borderRadius(12).width('47%')
          Column({ space: 6 }) {
            Text('明亮预览').fontSize(13).fontColor('#172B35')
            Text('应用卡片').fontSize(11).fontColor('#526872')
          }.padding(10).backgroundColor('#FFFFFF').borderRadius(12).width('47%')
          Column({ space: 6 }) {
            Text('深色预览').fontSize(13).fontColor('#EAF0F4')
            Text('应用卡片').fontSize(11).fontColor('#AFBFC8')
          }.padding(10).backgroundColor('#19232D').borderRadius(12).width('47%')
          Column({ space: 6 }) {
            Text('星夜青蓝').fontSize(13).fontColor($r('app.color.starry_blue'))
            Text('应用卡片').fontSize(11).fontColor($r('app.color.starry_secondary'))
          }.padding(10).backgroundColor($r('app.color.starry_surface')).borderRadius(12).width('47%')
        }.width('100%')
      }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').backgroundColor(Color.Transparent).align(Alignment.TopStart).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
  }
}
