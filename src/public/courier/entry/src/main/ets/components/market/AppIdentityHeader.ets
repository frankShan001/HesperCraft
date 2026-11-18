import { UiLayout } from '../UiLayout';
import { ActionMaterial, FrostedSurface } from '../ControlMaterial';
import { Theme } from '../Theme';
import { MarketIcon } from './MarketIcon';
import { MarketAction } from './MarketAction';
import { WorkspaceItem } from '../../model/Workspace';
import { MarketDeveloper, developerOf } from '../../model/MarketEditorial';
import { libraryBadge } from '../../model/LibraryModel';

@Component
export struct AppIdentityHeader {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop item: WorkspaceItem = {};
  @Prop source: boolean = false;
  @Prop actionLabel: string = '';
  @Prop actionEnabled: boolean = true;
  @Prop actionLoading: boolean = false;
  onPrimary: () => void = () => {};
  onDeveloper: (developer: MarketDeveloper) => void = () => {};

  private title(): string { return this.item.name || this.item.title || '未命名应用'; }

  build() {
    Column({ space: 4 }) {
      Row({ space: 12 }) {
        MarketIcon({ item: this.item, iconSize: 56 })
        Column({ space: 5 }) {
          Text(this.title()).fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.theme.ink)
            .accessibilityText(this.title() + (libraryBadge(this.item) ? '，' + libraryBadge(this.item) : ''))
            .width('100%').maxLines(2).id('app-identity-title')
            .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_ALL)
          if (developerOf(this.item).id) {
            Text(developerOf(this.item).name + '  ›').fontSize(14).fontColor(this.theme.blue).height(28 * UiLayout.scale(this.fontScale))
              .responseRegion([{ x: 0, y: -10, width: '100%', height: '100%' }, { x: 0, y: 10, width: '100%', height: '100%' }])
              .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText('查看开发者' + developerOf(this.item).name + '的应用')
              .onClick(() => this.onDeveloper(developerOf(this.item))).id('app-developer-open')
          } else {
            Text(developerOf(this.item).name).fontSize(14).fontColor(this.theme.secondary)
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').alignItems(VerticalAlign.Top)
      Row({ space: 8 }) {
        if (!this.actionLoading && this.item.library?.installation.state === 'installed' && this.item.library?.installation.versionName) {
          Text('已安装 ' + this.item.library.installation.versionName).fontSize(13).fontColor(this.theme.secondary).layoutWeight(1)
        } else if (this.item.versionName) {
          Text('版本 ' + this.item.versionName).fontSize(13).fontColor(this.theme.secondary).layoutWeight(1)
        } else { Blank().layoutWeight(1) }
        if (this.actionLabel || this.actionLoading) {
          MarketAction({ label:this.actionLabel, appName:this.item.name || '应用', controlId:'app-detail-primary',
            itemId:this.item.appId || this.item.id || '', actionEnabled:this.actionEnabled, loading:this.actionLoading, onActivate:this.onPrimary })
        }
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor(this.theme.surface).borderRadius(16).attributeModifier(new FrostedSurface(this.theme, 16))
  }
}
