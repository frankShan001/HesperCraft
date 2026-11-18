import { ActionMaterial } from './ControlMaterial';
import { ChatImageDraft } from '../model/ChatAttachments';
import { ChatMessage, ApplicationOperation, stageLabel } from '../model/Conversation';
import { Theme } from './Theme';
import { pasteboard } from '@kit.BasicServicesKit';
import { assistantMarkdown, MarkdownBlock, MarkdownSpan } from '../model/AssistantMarkdown';

@Component
export struct MessageBubble {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop message: ChatMessage = { id: '', requestId: '', role: '', text: '', time: '', status: '', revision: 0 };
  @Prop conversationStyle: boolean = false;
  @State expanded: boolean = true;
  @State imagePreview: boolean = false;
  @State previewUri: string = '';
  @State copyFeedback: string = '';
  @State copiedRevision: string = '';
  onRetry: (requestId: string) => void = () => {};
  onCheckRequest: (requestId: string) => void = () => {};
  onResume: (taskId: string) => void = () => {};
  onImprove: (taskId: string) => void = () => {};
  onConnection: () => void = () => {};
  onReadReply: (taskId: string) => void = () => {};
  onReadRequest: (taskId: string) => void = () => {};
  onOperationTask: (taskId: string) => void = () => {};

  private isLong(): boolean {
    return this.message.text.length > 400 || this.message.text.split('\n').length > 10;
  }
  private displayTime(): string {
    const date = new Date(this.message.time);
    if (Number.isNaN(date.getTime())) return '';
    return date.getHours().toString().padStart(2, '0') + ':' + date.getMinutes().toString().padStart(2, '0');
  }

  private async copyAnswer(): Promise<void> {
    const revision = this.message.requestId + ':' + this.message.revision.toString();
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.message.text);
      await pasteboard.getSystemPasteboard().setData(data);
      this.copiedRevision = revision; this.copyFeedback = '已复制';
    } catch { this.copiedRevision = revision; this.copyFeedback = '复制失败，请重试'; }
  }

  @Builder
  markdownBody() {
    Column({ space: 3 }) {
      ForEach(assistantMarkdown(this.message.text), (block: MarkdownBlock, blockIndex: number) => {
        if (block.kind === 'code') {
          Scroll() {
            Text(block.text).fontFamily('monospace').fontSize(12).lineHeight(18)
              .fontColor(this.theme.ink).copyOption(CopyOptions.LocalDevice).width('100%')
          }.width('100%').height(block.text.length > 600 || block.text.split('\n').length > 10 ? 180 : undefined)
            .padding(10).backgroundColor(this.theme.surface).borderRadius(10).align(Alignment.TopStart).scrollBar(BarState.Auto)
        } else {
          Text() {
            ForEach(block.spans, (span: MarkdownSpan, spanIndex: number) => {
              Span(span.text).fontWeight(span.style === 'bold' || block.kind === 'heading' ? FontWeight.Bold : FontWeight.Regular)
                .fontFamily(span.style === 'code' ? 'monospace' : 'sans-serif')
                .fontColor(span.style === 'code' ? this.theme.blue : this.theme.ink)
            }, (span: MarkdownSpan, spanIndex: number) => spanIndex.toString())
          }.fontSize(block.kind === 'heading' ? (block.level === 1 ? 18 : block.level === 2 ? 16 : 15) : 14)
            .fontWeight(block.kind === 'heading' ? FontWeight.Bold : FontWeight.Regular)
            .lineHeight(22).wordBreak(WordBreak.BREAK_WORD).copyOption(CopyOptions.LocalDevice).width('100%')
        }
      }, (block: MarkdownBlock, blockIndex: number) => blockIndex.toString())
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  previewImage() {
    Column() {
      Image(this.previewUri).width('100%').height('85%').objectFit(ImageFit.Contain)
      Button('关闭').height(48).onClick(() => { this.imagePreview = false; }).backgroundColor(this.theme.blueTint).fontColor(this.theme.blue).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }.width('100%').height('100%').padding(12)
  }

  build() {
    Row() {
      if (this.message.role === 'user') { Blank().layoutWeight(1) }
      Column({ space: 6 }) {
        if (this.message.role !== 'user' && !this.conversationStyle) {
          Text('助手').fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.theme.secondary)
        }
        if (this.message.role === 'user' && this.message.appId) {
          Text('@' + (this.message.referenceName || '引用的应用')).fontSize(12)
            .fontColor(this.theme.blue).padding({ left: 10, right: 10, top: 5, bottom: 5 })
            .backgroundColor(this.theme.blueTint).borderRadius(10)
        }
        if (this.message.images && this.message.images.length > 0) {
          Row({ space: 6 }) {
            ForEach(this.message.images, (item: ChatImageDraft, index: number) => {
              if (item.uri) {
                Image(item.uri).width(72).height(72).objectFit(ImageFit.Cover).borderRadius(8)
                  .accessibilityText('图片 ' + (index + 1).toString() + '，点击预览')
                  .onClick(() => { this.previewUri = item.uri; this.imagePreview = true; })
              } else {
                Text('图片 ' + (index + 1).toString() + '\n暂无本机预览').fontSize(11)
                  .fontColor(this.theme.secondary).width(72).height(72).textAlign(TextAlign.Center)
                  .backgroundColor(this.theme.surface).borderRadius(8)
              }
            }, (item: ChatImageDraft) => item.localId)
          }.width('100%')
        }
        if (this.message.status === 'waiting' || this.message.status === 'working' || this.message.status === 'timeout') {
          Row({ space: 10 }) {
            if (this.message.status !== 'timeout') {
              LoadingProgress().width(18).height(18).color(this.theme.blue)
            }
            Text(this.message.text)
              .fontSize(14).fontColor(this.theme.secondary).wordBreak(WordBreak.BREAK_WORD).layoutWeight(1)
          }.width('100%')
        } else {
          if (this.message.role === 'assistant' && this.message.status === 'received' && this.expanded) {
            this.markdownBody()
          } else {
          Text(this.expanded || !this.isLong() ? this.message.text : this.message.text.slice(0, 400) + '…')
            .fontSize(14).lineHeight(22).wordBreak(WordBreak.BREAK_WORD)
            .maxLines(this.expanded || !this.isLong() ? 100000 : 10)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .fontColor(this.theme.ink)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
          }
          if (this.isLong() && !this.conversationStyle) {
            Button(this.expanded ? '收起' : '展开完整内容')
              .fontSize(12).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
              .height(48).onClick(() => { this.expanded = !this.expanded; })
          }
        }
        if (this.message.role === 'assistant' && !this.message.summaryTruncated && ['received', 'failed', 'interrupted', 'cancelled'].indexOf(this.message.status) >= 0 && this.message.text) {
          if (this.conversationStyle) {
            Row({ space: 8 }) {
              Button({ type: ButtonType.Circle }) {
                Image($r('app.media.chat_copy')).width(19).height(19).fillColor(this.theme.secondary)
              }.width(48).height(48).padding(12).backgroundColor(Color.Transparent)
                .accessibilityText('复制答复').onClick(() => { void this.copyAnswer(); }).id('copy-answer-' + (this.message.id || this.message.requestId))
              Text(this.copiedRevision === this.message.requestId + ':' + this.message.revision.toString() && this.copyFeedback ?
                this.copyFeedback : this.displayTime()).fontSize(11).fontColor(this.theme.secondary)
            }.width('100%')
          } else {
            Button(this.copiedRevision === this.message.requestId + ':' + this.message.revision.toString() && this.copyFeedback ? this.copyFeedback : '复制答复')
              .height(48).fontSize(12).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
              .onClick(() => { void this.copyAnswer(); }).id('copy-answer-' + (this.message.id || this.message.requestId))
          }
        }
        if (this.message.role === 'user' && this.message.requestTruncated && this.message.taskId) {
          Button('展开完整需求').height(48).fontSize(12).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .onClick(() => this.onReadRequest(this.message.taskId || '')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        if (this.message.role === 'assistant' && this.message.summaryTruncated && this.message.taskId) {
          Button('读取完整回复').height(48).fontSize(12).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .onClick(() => this.onReadReply(this.message.taskId || '')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        if (this.message.role === 'assistant' && this.message.operations && this.message.operations.length > 0) {
          ForEach(this.message.operations, (operation: ApplicationOperation) => {
            Column({ space: 7 }) {
              Text((operation.kind === 'improve' ? '应用修改' : '应用制作') + ' · ' +
                stageLabel(operation.stage || operation.state || 'queued'))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
              if (operation.errorCode) {
                Text(operation.errorCode).fontSize(11).fontColor(this.theme.red).width('100%')
              }
              if (operation.state === 'waiting_configuration') {
                Text('完成配置后，可在操作详情继续。').fontSize(11).fontColor(this.theme.secondary).width('100%')
              }
              Button('查看应用操作').height(48).fontSize(12).fontColor(this.theme.blue)
                .backgroundColor(this.theme.blueTint).onClick(() => this.onOperationTask(operation.taskId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.theme.surface)
              .border({ width: 1, color: this.theme.border })
          }, (operation: ApplicationOperation) => operation.taskId + ':' + (operation.seq || 0).toString())
        }
        if (this.message.role === 'assistant' && this.message.status === 'received' &&
            this.message.taskId && this.message.canImprove === true) {
          Button('继续修改这个应用').height(48).fontSize(12).fontColor(this.theme.blue)
            .backgroundColor(this.theme.blueTint)
            .onClick(() => this.onImprove(this.message.taskId || '')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        if (this.message.role === 'assistant' && this.message.superseded === true) {
          Text('已有更新版本，请从最新的成功结果继续修改。')
            .fontSize(11).lineHeight(18).fontColor(this.theme.secondary).width('100%')
        }
        if (this.message.status === 'timeout' || this.message.status === 'failed' || this.message.status === 'interrupted') {
          Row({ space: 8 }) {
            Button('检查连接').height(48).fontSize(12).fontColor(this.theme.blue)
              .backgroundColor(this.theme.blueTint).onClick(() => this.onConnection()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            if (this.message.taskId && this.message.deliveryResumable === true) {
              Button(this.message.resumePending ? '等待工厂确认' : '继续交付').height(48).fontSize(12)
                .fontColor(this.theme.amber).backgroundColor(this.theme.amberTint)
                .enabled(this.message.resumePending !== true)
                .onClick(() => this.onResume(this.message.taskId || '')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            } else if (!this.message.taskId && this.message.status === 'timeout') {
              Button('核对并重试同一请求').height(48).fontSize(12).fontColor(this.theme.amber)
                .backgroundColor(this.theme.amberTint).onClick(() => this.onCheckRequest(this.message.requestId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            } else if (!this.message.taskId) {
              Button('填回需求').height(48).fontSize(12).fontColor(this.theme.amber)
                .backgroundColor(this.theme.amberTint).onClick(() => this.onRetry(this.message.requestId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          }
          if (this.message.actionError) {
            Text(this.message.actionError).fontSize(11).lineHeight(18).fontColor(this.theme.red)
              .width('100%')
          }
        }
      }
      .padding(this.message.role === 'user' ? 14 : 4)
      .width(this.message.role === 'user' ? '88%' : '100%')
      .alignItems(HorizontalAlign.Start)
      .backgroundColor(this.message.role === 'user' ? this.conversationStyle ? this.theme.surface : this.theme.blueTint : Color.Transparent)
      .borderRadius(this.message.role === 'user' ?
        { topLeft: 18, topRight: 18, bottomLeft: 18, bottomRight: 4 } :
        { topLeft: 4, topRight: 18, bottomLeft: 18, bottomRight: 18 })
    }.width('100%')
      .bindSheet($$this.imagePreview, this.previewImage(), { height: '90%', showClose: true,
        backgroundColor: this.theme.frosted, blurStyle: BlurStyle.COMPONENT_REGULAR })
  }
}

