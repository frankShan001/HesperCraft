import { Theme } from '../Theme';
import { WorkspaceItem, workspaceStateLabel } from '../../model/Workspace';
import { addedLabel, installedLabel, libraryAction, installationActionLoading, libraryBadge } from '../../model/LibraryModel';
import { MarketIcon } from './MarketIcon';
import { MarketAction } from './MarketAction';

@Component
export struct MarketRow {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop item: WorkspaceItem = {};
  @Prop section: number = 1;
  @Prop projectList: boolean = false;
  @Prop detailOnly: boolean = false;
  @Prop supportingText: string = '';
  @Prop actionLoading: boolean = false;
  onOpenDetail: (item: WorkspaceItem) => void = () => {};
  onPrimary: (item: WorkspaceItem) => void = () => {};
  onReady: () => void = () => {};

  build() {
    Row({ space: 10 }) {
      Row({ space: 10 }) {
        MarketIcon({ item: this.item, iconSize: 40 })
        Column({ space: 3 }) {
          Text(this.item.name || this.item.title || '未命名').fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.theme.ink).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          if (this.supportingText || this.section === 1 || this.section === 3 || this.projectList || this.item.summary) {
            Text(this.supportingText || (this.section === 1 ? installedLabel(this.item, this.actionLoading) : this.section === 3 ? workspaceStateLabel(this.item.stage || this.item.state || '') : this.projectList ? addedLabel(this.item) : (this.item.summary || '')))
              .fontSize(12).fontColor(this.theme.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      }.layoutWeight(1).constraintSize({ minHeight: 48 }).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText((this.item.name || this.item.title || '未命名') + '，' + (this.supportingText ||
          (this.section === 1 ? installedLabel(this.item, this.actionLoading) : this.section === 3 ? workspaceStateLabel(this.item.stage || this.item.state || '') : this.projectList ? addedLabel(this.item) : (this.item.summary || ''))) +
          (libraryBadge(this.item) ? '，' + libraryBadge(this.item) : '') + '，查看详情')
        .onClick(() => this.onOpenDetail(this.item)).id('market-detail-' + (this.item.appId || this.item.projectId || this.item.id || ''))
      if (this.section !== 3) {
        MarketAction({ label: this.detailOnly ? '查看' : libraryAction(this.item, this.section), appName: this.item.name || this.item.title || '应用',
          itemId: this.item.appId || this.item.projectId || this.item.id || '', loading: this.detailOnly ? this.actionLoading : installationActionLoading(this.item, this.actionLoading),
          onActivate: () => { if (this.detailOnly) this.onOpenDetail(this.item); else this.onPrimary(this.item); } })
      } else {
        Button('›').width(48).height(48).padding(0).fontSize(24).fontColor(this.theme.faint).backgroundColor(Color.Transparent)
          .accessibilityText('查看' + (this.item.name || this.item.title || '操作') + '详情').onClick(() => this.onOpenDetail(this.item))
      }
    }.width('100%').padding({ top: 4, bottom: 4 }).onAreaChange((old:Area,area:Area)=>{if(Number(area.width)>0&&Number(area.height)>0)this.onReady();})
  }
}
