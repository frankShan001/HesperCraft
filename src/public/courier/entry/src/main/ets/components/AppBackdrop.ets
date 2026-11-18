import { uiMaterial } from '@kit.ArkUI';
import { Theme } from './Theme';

/** Fixed, decorative backdrop. Place behind page content, outside any Scroll. */
@Component
export struct AppBackdrop {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @StorageLink('courierImmersiveAvailable') materialAvailable: boolean = false;
  @StorageProp('courierImmersiveEnabled') materialEnabled: boolean = true;

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column().width('100%').height('100%').linearGradient({ angle: 155,
        colors: [[this.theme.glowTop, 0], [this.theme.canvas, 0.45], [this.theme.glowBottom, 1]] })
      if (this.theme.mode === 'anime' || this.theme.mode === 'starry') {
        Image($r('app.media.courier_mascot_v1')).sourceSize({width:444,height:888})
          .width('100%').height('100%').objectFit(ImageFit.Cover).opacity(0.055)
          .hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
      }
      if (this.materialAvailable && this.materialEnabled) {
        Column().width('100%').height('100%')
          .systemMaterial(new uiMaterial.ImmersiveMaterial({ style: uiMaterial.ImmersiveStyle.THIN, interactive: false }))
          .opacity(0.28)
          .hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
      }
    }
    .width('100%').height('100%').backgroundColor(this.theme.canvas).clip(true)
    .hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
  }
}
