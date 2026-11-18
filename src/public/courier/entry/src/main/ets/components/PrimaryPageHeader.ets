import { ActionMaterial } from './ControlMaterial';
import { Theme } from './Theme';

@Builder
function EmptyPageActions() {}

/** Shared geometry for the four primary destinations. Page padding belongs to the page. */
@Component
export struct PrimaryPageHeader {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop titleId: string = '';
  @BuilderParam actions: () => void = EmptyPageActions;

  build() {
    Column({ space: 8 }) {
      if (this.fontScale >= 1.45) {
        Text(this.title).fontSize(24).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%').id(this.titleId)
        Row() { this.actions() }.width('100%').justifyContent(FlexAlign.End).constraintSize({ minHeight: 48 })
      } else {
        Row({ space: 12 }) {
          Text(this.title).fontSize(24).fontWeight(FontWeight.Bold).fontColor(this.theme.ink)
            .layoutWeight(1).id(this.titleId)
          this.actions()
        }.width('100%').constraintSize({ minHeight: 48 })
      }
      if (this.subtitle) {
        Text(this.subtitle).fontSize(13).lineHeight(20).fontColor(this.theme.secondary).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start).id(this.titleId + '-header')
  }
}

/** At larger type sizes the title gets the full width between navigation and content. */
@Component
export struct RefreshablePageHeader {
  @Prop title: string = '';
  @Prop busy: boolean = false;
  onBack: () => void = () => {};
  onRefresh: () => void = () => {};

  build() {
    SecondaryPageHeader({ title: this.title, busy: this.busy, showRefresh: true,
      onBack: this.onBack, onRefresh: this.onRefresh })
  }
}

/** One navigation row for every secondary destination; large type gets its own title line. */
@Component
export struct SecondaryPageHeader {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop title: string = '';
  @Prop busy: boolean = false;
  @Prop showRefresh: boolean = false;
  @Prop titleId: string = '';
  @Prop backId: string = 'page-back';
  @Prop refreshId: string = 'page-refresh';
  onBack: () => void = () => {};
  onRefresh: () => void = () => {};

  build() {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Button('‹').width(48).height(48).padding(0).fontSize(28).fontColor(this.theme.blue)
          .backgroundColor(Color.Transparent).onClick(this.onBack).accessibilityText('返回').id(this.backId)
        if (this.fontScale < 1.45) {
          Text(this.title).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).layoutWeight(1).id(this.titleId)
        } else { Blank().layoutWeight(1) }
        if (this.showRefresh) {
          Button('刷新').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .enabled(!this.busy).onClick(this.onRefresh).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale)).id(this.refreshId)
        }
      }.width('100%')
      if (this.fontScale >= 1.45) {
        Text(this.title).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%').id(this.titleId)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
