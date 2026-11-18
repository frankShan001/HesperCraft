import { Theme } from '../Theme';
import { WorkspaceItem, safeSourceMediaUrl } from '../../model/Workspace';
import { libraryBadge } from '../../model/LibraryModel';

@Component
export struct MarketIcon {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop item: WorkspaceItem = {};
  @Prop iconSize: number = 60;
  @Builder
  icon() {
    Stack({ alignContent: Alignment.TopEnd }) {
      if (this.item.iconKind === 'template') {
        Text(Array.from(this.item.name || '应用').slice(0,2).join('')).fontSize(this.iconSize * 0.29).fontWeight(FontWeight.Bold)
          .fontColor(this.theme.blue).width(this.iconSize).height(this.iconSize).textAlign(TextAlign.Center)
          .backgroundColor(this.theme.blueTint).borderRadius(14)
      } else if (this.item.iconDataUri || this.item.presentation?.iconDataUri) {
        Image(this.item.iconDataUri || this.item.presentation?.iconDataUri || '').width(this.iconSize).height(this.iconSize).borderRadius(14)
      } else if (safeSourceMediaUrl(this.item.presentation?.iconUrl || '')) {
        Image(safeSourceMediaUrl(this.item.presentation?.iconUrl || '')).width(this.iconSize).height(this.iconSize)
          .objectFit(ImageFit.Contain).borderRadius(14).alt($r('app.media.icon_list'))
      } else {
        Text(Array.from(this.item.name || '应用')[0]).fontSize(this.iconSize * 0.4).fontWeight(FontWeight.Bold)
          .fontColor(this.theme.blue).width(this.iconSize).height(this.iconSize).textAlign(TextAlign.Center)
          .backgroundColor(this.theme.blueTint).borderRadius(14).accessibilityText('暂无图标，显示应用名称首字')
      }
      if (libraryBadge(this.item)) {
        Text('↑').fontSize(this.iconSize < 48 ? 11 : 12).minFontScale(1).maxFontScale(1).fontWeight(FontWeight.Bold)
          .fontColor('#FFFFFF').textAlign(TextAlign.Center)
          .width(this.iconSize < 48 ? 16 : 18).height(this.iconSize < 48 ? 16 : 18)
          .backgroundColor('#C33432').borderRadius(12).border({width:1.5,color:this.theme.surface})
          .translate({x:3,y:-3}).accessibilityLevel('no')
          .id('market-update-badge-' + (this.item.appId || this.item.projectId || this.item.id || ''))
      }
    }.width(this.iconSize).height(this.iconSize).accessibilityLevel('no-hide-descendants')
  }
  build() {
    Column({ space: 2 }) {
      this.icon()

    }
  }
}
