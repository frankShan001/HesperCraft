import { uiMaterial } from '@kit.ArkUI';
import { Theme } from './Theme';
import { UiLayout } from './UiLayout';

/** Render only inside a native bottom TabBar. The caller must guard API 26 support. */
@Component
export struct NativeTabBarItem {
  @StorageProp('courierKeyboardVisible') keyboardVisible: boolean = false;
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop label: string = '';
  @Prop icon: Resource = $r('app.media.nav_discover');
  @Prop selected: boolean = false;
  @Prop badgeCount: number = 0;
  @Prop identifier: string = '';
  @Prop immersive: boolean = false;
  @Prop supported: boolean = false;
  onSelect: () => void = () => {};

  @Builder
  content() {
    Stack({ alignContent: Alignment.TopEnd }) {
      Column({ space: 1 }) {
      if (this.fontScale < 1.45) {
        Image(this.icon).width(20).height(20)
      }
      Text(this.fontScale >= 1.45 ? this.label.slice(0, 2) + '\n' + this.label.slice(2) : this.label)
        .fontSize(11).fontColor(this.selected ? this.theme.blue : this.theme.secondary)
        .fontWeight(this.selected ? FontWeight.Bold : FontWeight.Normal).maxLines(2).textAlign(TextAlign.Center)
      if (this.selected) {
        Blank().width(12).height(2).borderRadius(1).backgroundColor(this.theme.blue)
      } else {
        Blank().width(12).height(2)
      }
      }.width('100%').height(UiLayout.navigationControl(this.fontScale)).justifyContent(FlexAlign.Center)
      if (this.badgeCount > 0) {
        Text(this.badgeCount > 99 ? '99+' : this.badgeCount.toString())
          .fontSize(10).fontWeight(FontWeight.Bold).fontColor(Color.White)
          .constraintSize({ minWidth: 17 }).height(17).padding({ left: 4, right: 4 })
          .textAlign(TextAlign.Center).backgroundColor('#D92D20').borderRadius(9)
          .margin({ top: 1, right: 7 }).id(this.identifier + '-update-count')
      }
    }.width('100%').height(UiLayout.navigationControl(this.fontScale))
  }

  build() {
    if (this.supported && this.immersive && this.selected) {
      Column() { this.content() }
        .width('100%').height(UiLayout.navigationControl(this.fontScale)).justifyContent(FlexAlign.Center).borderRadius(24)
        .systemMaterial(new uiMaterial.ImmersiveMaterial({
          style: uiMaterial.ImmersiveStyle.THIN, interactive: true, lightEffect: {}
        }))
        .onClick(this.onSelect)
        .id(this.identifier).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.label + (this.badgeCount > 0 ? '，' + this.badgeCount.toString() + ' 个应用可更新' : '')).accessibilitySelected(this.selected)
    } else if (this.supported) {
      Column() { this.content() }
        .width('100%').height(UiLayout.navigationControl(this.fontScale)).justifyContent(FlexAlign.Center).borderRadius(24)
        .backgroundColor(this.selected ? this.theme.blueTint : Color.Transparent)
        .systemMaterial(uiMaterial.Material.empty)
        .onClick(this.onSelect)
        .id(this.identifier).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.label + (this.badgeCount > 0 ? '，' + this.badgeCount.toString() + ' 个应用可更新' : '')).accessibilitySelected(this.selected)
    } else {
      Column() { this.content() }
        .width('100%').height(UiLayout.navigationControl(this.fontScale)).justifyContent(FlexAlign.Center).borderRadius(24)
        .backgroundColor(this.selected ? this.theme.blueTint : Color.Transparent)
        .onClick(this.onSelect)
        .id(this.identifier).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.label + (this.badgeCount > 0 ? '，' + this.badgeCount.toString() + ' 个应用可更新' : '')).accessibilitySelected(this.selected)
    }
  }
}
