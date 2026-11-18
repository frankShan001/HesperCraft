import { ActionMaterial } from '../ControlMaterial';
import { UiLayout } from '../UiLayout';
import { Theme } from '../Theme';
import { WorkspaceItem, AppDetailPoint } from '../../model/Workspace';

@Component
struct AppDetailPoints {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop items: AppDetailPoint[] = [];
  @Prop prefix: string = '';
  build() {
    Column({ space: 12 }) {
      ForEach(this.items, (point: AppDetailPoint, index: number) => {
        Row({ space: 8 }) {
          Text((index + 1).toString() + '.').fontSize(13).fontColor(this.theme.blue).width(18)
          Column({ space: 4 }) {
            if (point.title) { Text(point.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%') }
            Text(point.body).fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%').copyOption(CopyOptions.LocalDevice)
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%').alignItems(VerticalAlign.Top).id('app-' + this.prefix + '-point-' + index.toString())
      }, (point: AppDetailPoint) => point.title + ':' + point.body)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}

@Component
export struct AppIntroduction {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop item: WorkspaceItem = {};
  @Prop loading: boolean = false;
  @State expandedFeatures: boolean = false;
  @State expandedTechnologies: boolean = false;

  private features(): AppDetailPoint[] {
    if (this.item.details?.features?.length) return this.item.details.features;
    return (this.item.presentation?.features || []).map((body: string): AppDetailPoint => ({ title: '', body: body }));
  }
  private technologies(): AppDetailPoint[] {
    if (this.item.details?.technologies?.length) return this.item.details.technologies;
    return (this.item.presentation?.technologies || []).map((body: string): AppDetailPoint => ({ title: '', body: body }));
  }
  build() {
    Column({ space: UiLayout.section }) {
      if (this.features().length || this.item.presentation?.description || this.item.summary || this.loading) {
        Column({ space: 12 }) {
          Text('功能介绍').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').id('app-feature-heading')
          if (this.features().length) { AppDetailPoints({ items: this.features().slice(0, this.expandedFeatures ? 8 : 3), prefix: 'feature' }) }
          else if (!this.item.presentation?.description && !this.item.summary && this.loading) {
            this.placeholder('正在加载功能介绍')
          } else {
            Text(this.item.presentation?.description || this.item.summary || '').fontSize(14).lineHeight(22)
              .fontColor(this.theme.secondary).maxLines(this.expandedFeatures ? 1000 : 4).width('100%').copyOption(CopyOptions.LocalDevice)
          }
          if (this.expandedFeatures && this.item.presentation?.notes?.length && !this.item.details) {
            ForEach(this.item.presentation?.notes || [], (note: string) => {
              Text('提示：' + note).fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
            })
          }
          if (this.features().length > 3 || (!this.item.details && ((this.item.presentation?.description || this.item.summary || '').length > 140 || this.item.presentation?.notes?.length))) {
            Button(this.expandedFeatures ? '收起' : '展开全部功能').fontSize(12).fontColor(this.theme.blue).backgroundColor(Color.Transparent).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              .onClick(() => { this.expandedFeatures = !this.expandedFeatures; }).id('app-description-expand')
          }
        }.width('100%').padding(UiLayout.card).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(14)
      }
      if (this.technologies().length || this.loading) {
        Column({ space: 12 }) {
          Text('技术能力').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%').id('app-technology-heading')
          if (this.technologies().length) { AppDetailPoints({ items: this.technologies().slice(0, this.expandedTechnologies ? 8 : 2), prefix: 'technology' }) }
          else { this.placeholder('正在加载技术能力') }
          if (this.technologies().length > 2) {
            Button(this.expandedTechnologies ? '收起' : '展开全部技术能力').fontSize(12).fontColor(this.theme.blue).backgroundColor(Color.Transparent).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              .onClick(() => { this.expandedTechnologies = !this.expandedTechnologies; }).id('app-technology-expand')
          }
        }.width('100%').padding(UiLayout.card).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(14)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
  @Builder
  placeholder(label: string) {
    Column({ space: 10 }) {
      Row({ space: 8 }) { LoadingProgress().width(20).height(20).color(this.theme.blue); Text(label).fontSize(12).fontColor(this.theme.secondary) }
      Blank().width('94%').height(10).backgroundColor(this.theme.border).borderRadius(5)
      Blank().width('72%').height(10).backgroundColor(this.theme.border).borderRadius(5)
    }.width('100%').height(76).justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Start).accessibilityText(label)
  }
}
