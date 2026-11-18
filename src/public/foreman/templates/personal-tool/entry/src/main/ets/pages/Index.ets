@Entry
@Component
struct Index {
  build() {
    Column() {
      Text('个人工厂实验室').fontSize(24).fontWeight(FontWeight.Bold)
      Text('应用页面等待创建').fontSize(16).margin({ top: 12 })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
  }
}
