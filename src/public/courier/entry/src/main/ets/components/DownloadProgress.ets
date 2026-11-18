import { Theme } from './Theme';

/** Native animation follows received bytes; it never invents download progress. */
@Component
export struct DownloadProgress {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop received: number = 0;
  @Prop total: number = 0;
  @Prop state: string = 'queued';
  private percent(): number {
    return this.total > 0 ? Math.max(0, Math.min(100, this.received / this.total * 100)) : 0;
  }
  build() {
    Row({space:8}) {
      Progress({value:this.percent(),total:100,type:ProgressType.Linear})
        .style({strokeWidth:6,enableSmoothEffect:this.state==='downloading',enableScanEffect:this.state==='downloading'})
        .color(this.state==='failed'?this.theme.red:this.state==='paused'?this.theme.secondary:this.theme.blue)
        .backgroundColor(this.theme.blueTint).layoutWeight(1).accessibilityText('下载进度 '+Math.floor(this.percent())+'%')
      if(this.state==='verifying') { LoadingProgress().width(18).height(18).color(this.theme.blue).accessibilityText('正在校验安装包') }
    }.width('100%').height(18)
  }
}
