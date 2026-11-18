import { Theme } from '../Theme';
import { marketActionIntent } from '../../model/LibraryModel';

@Component
export struct MarketAction {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop label: string = '';
  @Prop appName: string = '';
  @Prop itemId: string = '';
  @Prop controlId: string = '';
  @Prop actionEnabled: boolean = true;
  @Prop loading: boolean = false;
  @Prop alignToTitle: boolean = false;
  onActivate: () => void = () => {};

  private intent(): string { return marketActionIntent(this.label); }
  private symbol(): string { return this.intent() === 'open' ? '↗' : this.intent() === 'install' ? '↓' : this.intent() === 'update' ? '↑' : this.intent() === 'retry' ? '↻' : ''; }
  private filled(): boolean { return this.intent() === 'install' || this.intent() === 'update'; }

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 4 }) {
        if (this.loading) {
          LoadingProgress().width(20).height(20).color(this.theme.blue).enableLoading(true)
            .accessibilityLevel('no').id('market-action-progress-' + this.itemId)
        } else {
          if (this.symbol()) { Text(this.symbol()).fontSize(14).fontColor(this.filled() ? this.theme.canvas : this.intent() === 'retry' ? this.theme.amber : this.theme.blue).accessibilityLevel('no') }
          Text(this.label).fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.filled() ? this.theme.canvas : this.intent() === 'retry' ? this.theme.amber : this.theme.blue).textAlign(TextAlign.Center)
        }
      }.constraintSize({ minHeight: 28, minWidth: 64 }).padding({ left: 10, right: 10 })
        .justifyContent(FlexAlign.Center)
        .backgroundColor(this.intent() === 'install' ? this.theme.blue : this.intent() === 'update' ? this.theme.green : this.intent() === 'retry' ? this.theme.amberTint : Color.Transparent)
        .border({ width: this.intent() === 'open' ? 1 : 0, color: this.theme.blue }).borderRadius(this.intent() === 'open' ? 8 : 14)
        .margin({ bottom: this.alignToTitle ? 16 : 0 })
    }.constraintSize({ minHeight: 48, minWidth: 64 }).padding(0).backgroundColor(Color.Transparent)
      .enabled(this.actionEnabled && !this.loading).id(this.controlId || 'market-action-' + this.itemId)
      .accessibilityText(this.appName + '，' + (this.loading ? '正在检查安装状态' : this.label))
      .onClick(() => { if (!this.loading) this.onActivate(); })
  }
}
