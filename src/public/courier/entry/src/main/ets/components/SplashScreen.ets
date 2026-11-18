/** Local artwork only. Initialization runs behind this short, skippable screen. */
@Component
export struct SplashScreen {
  onFinish: () => void = () => {};
  onReady: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Image($r('app.media.courier_mascot_v1')).width('100%').height('100%')
        .objectFit(ImageFit.Cover).accessibilityText('长庚开物原创角色，薄荷色长发与黑白花饰裙，站在阳光工作室中')
        .onComplete(this.onReady).onError(this.onFinish)
      Column({ space: 10 }) {
        Text('长庚开物').fontSize(36).fontWeight(FontWeight.Bold).fontColor($r('app.color.anime_ink')).id('splash-title')
        Text('让灵感，成为你的应用').fontSize(15).fontColor($r('app.color.anime_secondary')).id('splash-subtitle')
        Blank().layoutWeight(1)
        Button('进入应用').height(48).padding({ left: 28, right: 28 }).margin({ top: 8 })
          .backgroundColor($r('app.color.anime_blue')).fontColor(Color.White).onClick(this.onFinish).id('splash-enter')
        Text('开源发现 · AI 创作 · 应用交付').fontSize(11).fontColor($r('app.color.anime_secondary'))
      }.width('100%').height('100%').padding({ left: 24, right: 24, top: 72, bottom: 30 })
      Button('跳过').width(72).height(48).fontSize(12).fontColor($r('app.color.anime_ink')).backgroundColor($r('app.color.anime_surface'))
        .position({ top: 16, right: 20 }).onClick(this.onFinish).id('splash-skip').accessibilityText('跳过开屏')
    }.width('100%').height('100%').backgroundColor($r('app.color.anime_canvas')).id('courier-splash')
  }
}
