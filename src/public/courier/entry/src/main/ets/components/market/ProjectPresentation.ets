import { MediaGallery } from './MediaGallery';
import { PreviewGeometry, PreviewBox } from '../../model/MarketEditorial';
import { Theme } from '../Theme';
import { AppIntroduction } from './AppIntroduction';
import { WorkspaceItem, WorkspacePreview, safeSourceMediaUrl } from '../../model/Workspace';

@Component
export struct ProjectPresentation {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop @Watch('presentationChanged') item: WorkspaceItem = {};
  @Prop loading: boolean = false;
  @State failedUrls: string[] = [];
  @StorageLink('courierPreviewGeometry') geometryRaw: string = '[]';
  private geometry: PreviewGeometry = new PreviewGeometry();
  onGeometryHeight: (delta:number)=>void = ()=>{};
  private displayBoxes: Map<string,PreviewBox> = new Map<string,PreviewBox>();
  private shape(preview:WorkspacePreview):PreviewBox {
    const existing=this.displayBoxes.get(preview.url);if(existing)return existing;
    this.geometry.restore(this.geometryRaw);
    const box=this.geometry.box(preview.url,preview.width,preview.height);
    this.displayBoxes.set(preview.url,box);return box;
  }

  private previews(): WorkspacePreview[] {
    return (this.item.presentation?.previews || []).filter((p: WorkspacePreview) => !!safeSourceMediaUrl(p.url));
  }
  private previewController: CustomDialogController | undefined = undefined;
  private openPreview(index: number): void {
    this.previewController = new CustomDialogController({ builder: MediaGallery({ previews: this.previews(), startIndex: index }),
      customStyle: true, autoCancel: true, alignment: DialogAlignment.Center, maskColor: '#66000000' });
    this.previewController.open();
  }
  private displayKey: string = '';
  aboutToAppear(): void { this.presentationChanged(); }
  private presentationChanged(): void {
    const key=(this.item.appId||this.item.id||'')+'|'+(this.item.commit||this.item.sourceRef?.commit||'');
    if(key!==this.displayKey){this.displayKey=key;this.displayBoxes.clear();this.failedUrls=[];}
  }
  build() {
    Column({ space: 16 }) {
      if (this.previews().length > 0) {
        Scroll() {
          Row({ space: 10 }) {
          ForEach(this.previews(), (preview: WorkspacePreview, index: number) => {
            Column({ space: 6 }) {
              if (preview.kind === 'video') {
                Text('▶ 视频').fontSize(15).fontColor(this.theme.blue).textAlign(TextAlign.Center).width(220).height(156)
                  .backgroundColor(this.theme.surface).borderRadius(10).onClick(() => this.openPreview(index)).id('project-preview-video')
              } else if (this.failedUrls.indexOf(preview.url) >= 0) {
                Text('预览暂不可用').fontSize(12).fontColor(this.theme.secondary).textAlign(TextAlign.Center)
                  .width(Math.max(96,this.shape(preview).width)).height(this.shape(preview).height).backgroundColor(this.theme.surface).borderRadius(10)
                  .onClick(() => { this.failedUrls = this.failedUrls.filter((url: string) => url !== preview.url); })
              } else {
                Image(preview.url).width(Math.max(96,this.shape(preview).width)).height(this.shape(preview).height).objectFit(ImageFit.Contain).backgroundColor(this.theme.surface)
                  .borderRadius(10).onClick(() => this.openPreview(index))
                  .onComplete((event) => {
                    this.geometry.restore(this.geometryRaw);
                    if (event && this.geometry.learn(preview.url,event.width,event.height)) this.geometryRaw=this.geometry.serialize();
                  })
                  .onError(() => { this.failedUrls = [...this.failedUrls, preview.url]; })
                  .id('project-preview-image')
              }
              if (preview.caption) {
                Text(preview.caption).fontSize(11).fontColor(this.theme.secondary).maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis }).width(Math.max(96,this.shape(preview).width))
              }
            }.width(preview.kind === 'video' ? 220 : Math.max(96,this.shape(preview).width))
          }, (preview: WorkspacePreview) => preview.url)
          }.alignItems(VerticalAlign.Top)
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
          .edgeEffect(EdgeEffect.Spring).id('app-preview-strip')
          .onAreaChange((old:Area,area:Area)=>{const delta=Number(area.height)-Number(old.height);if(Number(old.height)>0&&Math.abs(delta)>1&&Number(area.globalPosition.y)<0)this.onGeometryHeight(delta);})
      }
      AppIntroduction({ item: this.item, loading: this.loading })
      if (this.item.presentation?.status === 'unavailable' || this.item.presentation?.lastError) {
        Text('介绍和预览暂时未能更新，已有内容仍保留，可稍后刷新。').fontSize(12).fontColor(this.theme.amber).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)

  }
}
