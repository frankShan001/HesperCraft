import { Theme } from '../Theme';
import { WorkspacePreview } from '../../model/Workspace';

@CustomDialog
export struct MediaGallery {
  controller: CustomDialogController;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  previews: WorkspacePreview[] = [];
  startIndex: number = 0;
  @State index: number = 0;
  @State active: boolean = true;
  @State failed: string[] = [];
  @State loaded: string[] = [];
  @State retry: number = 0;
  aboutToAppear(): void { this.index = this.startIndex; }
  aboutToDisappear(): void { this.active = false; }
  build() {
    Column({ space: 8 }) {
      Row() {
        Text((this.index + 1).toString() + ' / ' + this.previews.length).fontSize(13).fontColor(this.theme.secondary).layoutWeight(1)
        Button('×').width(48).height(48).padding(0).fontSize(26).backgroundColor(Color.Transparent).fontColor(this.theme.ink)
          .accessibilityText('关闭预览').onClick(() => { this.active = false; this.controller.close(); }).id('media-preview-close')
      }.width('100%')
      Swiper() {
        ForEach(this.previews, (preview: WorkspacePreview, index: number) => {
          Column({ space: 8 }) {
            if (preview.kind === 'video') {
              if (this.active && this.index === index) {
                Video({ src: preview.url }).controls(true).autoPlay(false).objectFit(ImageFit.Contain).width('100%').layoutWeight(1)
              } else { Blank().layoutWeight(1) }
            } else {
              Stack() {
                if (this.failed.includes(preview.url)) {
                  Column({ space: 12 }) {
                    Text('图片加载失败，检查网络后重试').fontColor(this.theme.secondary).fontSize(14)
                    Button('重新加载').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                      .onClick(() => { this.failed = this.failed.filter((url: string) => url !== preview.url); this.loaded = this.loaded.filter((url: string) => url !== preview.url); this.retry++; })
                  }
                } else {
                  ForEach([this.retry], (attempt: number) => {
                    Image(preview.url).width('100%').height('100%').objectFit(ImageFit.Contain)
                      .onComplete(() => { if (!this.loaded.includes(preview.url)) this.loaded = [...this.loaded, preview.url]; })
                      .onError(() => { this.failed = [...this.failed, preview.url]; })
                  }, (attempt: number) => preview.url + ':' + attempt)
                  if (!this.loaded.includes(preview.url)) { LoadingProgress().width(32).height(32).color(this.theme.blue) }
                }
              }.width('100%').layoutWeight(1)
            }
            if (preview.caption) { Text(preview.caption).fontSize(12).fontColor(this.theme.secondary).maxLines(2).width('100%') }
          }.width('100%').height('100%')
        }, (preview: WorkspacePreview) => preview.url)
      }.index(this.index).onChange((index: number) => { this.index = index; }).loop(false).indicator(this.previews.length > 1)
        .width('100%').layoutWeight(1).id('media-preview-swiper')
    }.width('92%').height('76%').padding(12).backgroundColor(this.theme.canvas).borderRadius(20).clip(true)
  }
}
