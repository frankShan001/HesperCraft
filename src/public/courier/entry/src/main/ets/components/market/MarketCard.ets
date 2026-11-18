import { Theme } from '../Theme';
import { MarketIcon } from './MarketIcon';
import { MarketAction } from './MarketAction';
import { WorkspaceItem } from '../../model/Workspace';
import { libraryAction, libraryBadge, installationActionLoading } from '../../model/LibraryModel';

@Component
export struct MarketCard {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop item: WorkspaceItem = {};
  @Prop section: number = 2;
  @Prop detailOnly: boolean = false;
  @Prop actionLoading: boolean = false;
  onOpenDetail: (item: WorkspaceItem) => void = () => {};
  onPrimary: (item: WorkspaceItem) => void = () => {};
  onReady: () => void = () => {};
  build() {
    Column({ space: 0 }) {
      Column({ space: 4 }) {
        MarketIcon({ item: this.item, iconSize: 48 })
        Text(this.item.name || this.item.title || '未命名').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          .height(32 * Math.min(this.fontScale, 2)).align(Alignment.Center).width('100%').textAlign(TextAlign.Center)
      }.width('100%').accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText((this.item.name || this.item.title || '未命名') + '，' +
        (libraryBadge(this.item) ? libraryBadge(this.item) + '，' : '') + '查看详情')
        .onClick(() => this.onOpenDetail(this.item)).id('market-detail-' + (this.item.appId || this.item.projectId || this.item.id || ''))
      MarketAction({ label: this.detailOnly ? '查看详情' : libraryAction(this.item, this.section), appName: this.item.name || this.item.title || '应用',
        alignToTitle: true,
        itemId: this.item.appId || this.item.projectId || this.item.id || '', loading: !this.detailOnly && installationActionLoading(this.item, this.actionLoading),
        onActivate: () => this.onPrimary(this.item) })
    }.width('100%').padding({ top: 12, bottom: 8 }).alignItems(HorizontalAlign.Center).onAreaChange((old:Area,area:Area)=>{if(Number(area.width)>0&&Number(area.height)>0)this.onReady();})
  }
}
