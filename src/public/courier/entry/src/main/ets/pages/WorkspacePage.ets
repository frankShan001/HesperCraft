import { operationFeedback } from '../model/OperationFeedback';
import { LengthMetrics } from '@kit.ArkUI';
import { UiLayout, UiDataSource } from '../components/UiLayout';
import { ActionMaterial } from '../components/ControlMaterial';
import { TaskRecordDetail } from '../components/tasks/TaskRecordDetail';
import { CommunityPage } from '../components/repository/CommunityPage';
import { RepositoryStar } from '../components/repository/RepositoryStar';
import { RepositoryPage } from '../components/repository/RepositoryPage';
import { TaskRecordRow } from '../components/tasks/TaskRecordRow';
import { newestTasks, mergedInstallationRecords, InstallationRecord, taskKindLabel } from '../model/TaskRecords';
import { Theme } from '../components/Theme';
import { InstallPackageItem } from '../model/InstallPackage';
import { DownloadProgress } from '../components/DownloadProgress';
import { PrimaryPageHeader, SecondaryPageHeader } from '../components/PrimaryPageHeader';
import { MARKET_CATEGORIES, MarketCategory, categoryItems } from '../model/MarketCategories';
import { LibraryPaging } from '../model/LibraryPaging';
import { MarketIcon } from '../components/market/MarketIcon';
import { MarketCard } from '../components/market/MarketCard';
import { installedLabel, libraryAction, addedLabel, visibleLibrary, shortCommit, libraryRenderKey, installationActionLoading } from '../model/LibraryModel';
import { MarketRow } from '../components/market/MarketRow';
import { AppIdentityHeader } from '../components/market/AppIdentityHeader';
import { MarketSection, MarketDeveloper, ProjectSection, developerOf, marketDate, previewRow, projectContent, otherDeveloperApps } from '../model/MarketEditorial';
import { ProjectPresentation } from '../components/market/ProjectPresentation';
import { WorkspaceArgs, WorkspaceItem, WorkspacePayload, SourceChecks, sourceChecks, sourceInspectionSummary,
  sourceInspectionEvidence, sourceInspectionCode, canInstallSource, externalSource, workspaceStateLabel,
  canCancelWorkspaceTask, projectInputError, taskStatus, taskOutcome, taskNext, localEventTime,
  timelineSummary, rankingStatisticsTime, ExternalSourceRef, WorkspaceVersion } from '../model/Workspace';

interface MarketWindowRow { items: WorkspaceItem[]; }

// @Prop keeps asynchronously loaded task fields reactive after the detail page opens.
@Component
struct WorkspaceInfo {
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop title: string = '';
  @Prop value: string = '';
  build() {
    Column({ space: 6 }) {
      Text(this.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
      Text(this.value).fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%').copyOption(CopyOptions.LocalDevice)
    }.alignItems(HorizontalAlign.Start).width('100%').padding({ top: 8, bottom: 8 })
  }
}

@Component
export struct WorkspacePage {
  @Prop communityPending: number = -1;
  @Prop sourceExportBusy: boolean = false;
  @Prop sourceCleanupPending: boolean = false;
  onSourceCleanup:()=>void=()=>{};
  @Prop appPackage: InstallPackageItem | undefined = undefined;
  onDownloads: () => void = () => {};
  onCancelExport: () => void = () => {};
  @StorageProp('courierFontScale') @Watch('rowsChanged') fontScale: number = 1;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @Prop @Watch('sectionChanged') section: number = 1;
  @Prop @Watch('openFormChanged') openForm: string = '';
  @Prop @Watch('backRequested') backSignal: number = 0;
  @Prop @Watch('primaryRequested') primarySignal: number = 0;
  onDepthChanged: (depth: number) => void = () => {};
  onPageChanged: (page:string)=>void = ()=>{};
  readPageOffset: (key:string)=>number = ()=>-1;
  onPageOffset: (key:string,offset:number)=>void = ()=>{};
  @Prop connected: boolean = false;
  @Prop relayConnected: boolean = false;
  @Prop projectList: boolean = false;
  @Prop @Watch('rowsChanged') items: WorkspaceItem[] = [];
  @Prop @Watch('loadingChanged') listLoading: boolean = false;
  @Prop lastReadAt: number = 0;
  @Prop hasCachedList: boolean = false;
  @Prop result: string = '';
  @Prop @Watch('selectionChanged') selectedId: string = '';
  @Prop selectedTask: WorkspaceItem = {};
  @Prop @Watch('contentChanged') selectedItem: WorkspaceItem = {};
  @Prop @Watch('detailLoadingChanged') detailLoading: boolean = false;
  @Prop @Watch('rankingChanged') rankingItems: WorkspaceItem[] = [];
  @Prop @Watch('rankingChanged') rankingBusy: boolean = false;
  @Prop rankingActionsReady: boolean = false;
  @Prop rankingFeedback: string = '';
  @Prop rankingCursor: string = '';
  @Prop latestPreviewItems: WorkspaceItem[] = [];
  @Prop latestPreviewBusy: boolean = false;
  @Prop latestPreviewFeedback: string = '';
  onRefreshLatest: () => void = () => {};
  private latestScroller: Scroller = new Scroller();
  private latestOffset: number = 0;
  private categoryReturn: string = 'list';
  @State detailRefreshing: boolean = false;
  @State rankingMetric: string = 'stars';
  onContentReady: () => void = () => {};
  @Prop discoverySections: MarketSection[] = [];
  @Prop installationReadScopes: string[] = [];
  @Prop relatedApps: WorkspaceItem[] = [];
  @Prop favoriteDevelopers: MarketDeveloper[] = [];
  onFavoriteDeveloper: (developer: MarketDeveloper) => void = () => {};
  @Prop developerId: string = '';
  @Prop developerName: string = '';
  @Prop projectContentJson: string = '';
  @Prop projectContentStale: boolean = false;
  @Prop payload: WorkspacePayload = {};
  @Prop @Watch('contentChanged') sourceItems: WorkspaceItem[] = [];
  @Prop sourceCursor: string = '';
  @Prop @Watch('contentChanged') versionItems: WorkspaceItem[] = [];
  @Prop versionNotice: string = '';
  @Prop @Watch('contentChanged') installationItems: WorkspaceItem[] = [];
  @Prop installationNotice: string = '';
  onReadVersions: (project: boolean) => void = () => {};
  @Prop timelineItems: WorkspaceItem[] = [];
  @Prop taskRequestText: string = '';
  @Prop taskReplyText: string = '';
  @Prop taskRequestLoading: boolean = false;
  @Prop taskReplyLoading: boolean = false;
  @Prop taskLogsLoading: boolean = false;
  @Prop busy: string = '';
  @Prop externalUpdateItem: WorkspaceItem = {};
  @Prop externalUpdateBusy: boolean = false;
  @Prop externalUpdateFeedback: string = '';
  onExternalUpdate: (id: string, force: boolean) => void = () => {};
  @Prop repositoryBusy: boolean = false;
  @Prop repositoryOperation: string = '';
  @Prop repositoryResponse: string = '';
  @Prop repositoryContext: string = '';
  @State publicationRepository: boolean = false;
  @State communityMode: string = 'feedback';
  @State communityKey: string = '';
  @State communityArgs: WorkspaceArgs = {};
  @State communityRepository: string = '';
  @State repositoryAppId: string = '';
  @Prop cursor: string = '';
  @Prop timelineCursor: number = 0;
  @Prop timelineTaskId: string = '';
  @Prop @Watch('developAcceptedChanged') developAccepted: number = 0;
  @Prop applicationPending: boolean = false;
  @Prop applicationDraftText: string = '';
  @StorageLink('libraryGrid') @Watch('rowsChanged') gridMode: boolean = true;
  @State refreshing: boolean = false;
  @State query: string = '';
  @State searchType: string = '';
  @State submittedQuery: string = '';
  @State requestedListOp: string = '';
  @State @Watch('rowsChanged') taskFilter: string = '';
  @Prop savedLibraryFilter: string = 'all';
  @State @Watch('rowsChanged') libraryFilter: string = 'all';
  @State @Watch('rowsChanged') category: string = '';
  @State showOperationTechnical: boolean = false;
  @State name: string = '';
  @State repository: string = '';
  @State commit: string = '';
  @State path: string = '';
  @State formError: string = '';
  private errorToReveal: string = '';
  private errorPositionCode: string = '';
  private errorOffset: number = 0;
  @State developForm: boolean = false;
  @State developText: string = '';
  @State libraryActions: boolean = false;
  private submittedDevelopText: string = '';
  private libraryScroller: Scroller = new Scroller();
  private detailScroller: Scroller = new Scroller();
  private restoringPage: boolean = false;
  private pendingPageRestore: boolean = false;
  private pageRestoreGeneration: number = 0;
  private pageKey(page:string=this.page):string {
    return this.section+':'+page+':'+(['list','search','category','ranking','latest','categories'].includes(page)?
      [this.category,this.submittedQuery,this.searchType,this.taskFilter,this.libraryFilter,this.developerId,page==='ranking'?this.rankingMetric:''].join('|'):this.selectedId);
  }
  private savedOffset(page:string=this.page):number {
    const saved=this.readPageOffset(this.pageKey(page));if(saved>=0)return saved;
    return page==='list'?this.listScroll:page==='search'?this.searchScroll:page==='category'?this.categoryScroll.get(this.category)||0:0;
  }
  private recordOffset(page:string,scroller:Scroller):void {
    if(this.restoringPage||this.pendingPageRestore||this.page!==page)return;
    try{this.onPageOffset(this.pageKey(page),Math.max(0,scroller.currentOffset().yOffset));}catch{}
  }
  private contentChanged():void {if(this.pendingPageRestore)this.restorePageScroll();}
  private pageTouched(event:TouchEvent):void {
    if(event.type===TouchType.Move){this.pageRestoreGeneration++;this.restoringPage=false;this.pendingPageRestore=false;}
  }
  private restorePageScroll():void {
    const generation=++this.pageRestoreGeneration,page=this.page,id=this.selectedId,offset=this.savedOffset();
    const scroller=page==='detail'?this.detailScroller:this.libraryScroller;
    this.restoringPage=true;this.pendingPageRestore=offset>0;
    setTimeout(()=>{
      if(generation!==this.pageRestoreGeneration||page!==this.page||id!==this.selectedId)return;
      try{scroller.scrollTo({xOffset:0,yOffset:offset});}catch{}
      setTimeout(()=>{
        if(generation!==this.pageRestoreGeneration)return;
        this.restoringPage=false;
        try{if(Math.abs(scroller.currentOffset().yOffset-offset)<2)this.pendingPageRestore=false;}catch{}
      },40);
    },40);
  }
  private paging: LibraryPaging = new LibraryPaging();
  private previousPage: string = 'list';
  private listScroll: number = 0;
  private searchScroll: number = 0;
  private categoryScroll: Map<string, number> = new Map();
  private previousCategory: string = '';
  private searchReturn: string = 'list';
  @State projectSubPath: string = '';
  @State showProjectOptions: boolean = false;
  @State @Watch('reportDepth') page: string = 'list';
  @State detailReturn: string = 'list';
  @State chosen: WorkspaceItem = {};
  @State showTechnical: boolean = false;
  @State showSourceTechnical: boolean = false;
  @State showTimelineTechnical: boolean = false;
  onRequest: (op: string, args: WorkspaceArgs) => void = () => {};
  onRepositoryAccounts: (appId: string) => void = () => {};
  onRepositoryTask: (id: string) => void = () => {};
  onRepositoryRequest: (op: string, args: WorkspaceArgs, appId: string, retryId: string) => void = () => {};
  onPrimaryItem: (item: WorkspaceItem) => void = () => {};
  onLayoutChanged: (grid: boolean) => void = () => {};
  onSelect: (item: WorkspaceItem) => void = () => {};
  onConnection: () => void = () => {};
  onBack: () => void = () => {};
  onCreate: () => void = () => {};
  onDiscover: () => void = () => {};
  onRefreshDiscovery: () => void = () => {};
  onRefreshSection: (id: string) => void = () => {};
  onRefreshEditorial: () => void = () => {};
  onDeveloper: (developer: MarketDeveloper) => void = () => {};
  onLeaveDeveloper: () => void = () => {};
  onLeaveCategory: () => void = () => {};
  onCatalogApp: (item: WorkspaceItem) => void = () => {};
  onOpen: () => void = () => {};
  onOpenSource: (repository: string) => void = () => {};
  onImproveTask: (item: WorkspaceItem) => void = () => {};
  onDevelopCheck: () => void = () => {};
  onCloseDetail: () => void = () => {};
  onBuildProject: (id: string) => void = () => {};
  onRefreshTask: (id: string) => void = () => {};

  private backRequested(): void { if (this.page !== 'list') this.back(); }
  private loadingChanged(): void {
    if (!this.listLoading) { this.refreshing = false; this.continueVisibleList(); this.rowsChanged(); }
  }
  private detailLoadingChanged(): void { if (!this.detailLoading) this.detailRefreshing = false; }
  private refreshDetail(): void {
    this.onRequest(this.isManagedApp() ? 'apps.get' : this.projectList ? 'projects.refresh' : 'catalog.get',
      this.isManagedApp() ? { appId: this.selectedId, force: true } : { id: this.selectedId, force: true });
    if (!this.connected) this.detailRefreshing = false;
  }
  private openRanking(metric: string): void {
    this.rememberScroll();
    this.rankingMetric = metric;
    this.paging.reset();
    const destination = metric === 'recent' ? 'latest' : 'ranking';
    this.onPageOffset(this.pageKey(destination), 0);
    this.page = destination;
    try { this.libraryScroller.scrollTo({ xOffset: 0, yOffset: 0 }); } catch {}
    this.onRequest('catalog.ranking', { metric: metric, limit: 20 });
  }
  private rankingChanged(): void {
    this.rowsChanged();
    if (!this.rankingItems.length) this.paging.reset();
    const metric = this.rankingMetric;
    setTimeout(() => {
      if (this.page !== 'ranking' || metric === 'recent' || this.rankingMetric !== metric || this.rankingBusy || !this.rankingItems.length) return;
      try { if (this.libraryScroller.isAtEnd()) this.loadNextPage(); } catch (_) {}
    }, 80);
  }
  private pagingScope(): string {
    return [this.page, this.section.toString(), this.category, this.libraryFilter, this.submittedQuery, this.searchType, this.taskFilter, this.selectedId, this.listOp()].join('|');
  }
  private continueVisibleList(): void {
    const scope = this.pagingScope();
    setTimeout(() => {
      if (scope !== this.pagingScope() || this.listLoading || (this.page !== 'list' && this.page !== 'search' && this.page !== 'category')) return;
      // Fill the opening category rows without eagerly requesting the whole catalog.
      if (this.section === 2 && this.page === 'list' && !this.category && !this.developerId) return;
      const openingRows = false;
      try { if (openingRows || this.libraryScroller.isAtEnd()) this.loadNextPage(); } catch (_) {}
    }, 80);
  }
  private loadNextPage(): void {
    if (this.page === 'ranking' || this.page === 'latest') {
      if (this.paging.claim('ranking|' + this.rankingMetric, this.rankingCursor, this.rankingBusy, this.connected, !this.rankingItems.length))
        this.onRequest('catalog.ranking', { metric: this.rankingMetric, cursor: this.rankingCursor, limit: 20 });
      return;
    }
    if (this.section === 2 && this.page === 'list' && !this.category && !this.developerId) return;
    if (this.page === 'detail' && this.section === 3) {
      const cursor = this.timelineCursor > 0 && this.timelineTaskId === this.selectedId ? this.timelineCursor.toString() : '';
      if (this.paging.claim(this.pagingScope() + '|timeline', cursor, !!this.busy, this.connected, this.result.indexOf('E_') === 0))
        this.onRequest('tasks.timeline', { taskId: this.selectedId, beforeSeq: this.timelineCursor, order: 'desc', limit: 20 });
      return;
    }
    if ((this.page !== 'list' && this.page !== 'search' && this.page !== 'category') || this.query !== this.submittedQuery) return;
    if (!this.paging.claim(this.pagingScope(), this.cursor, this.listLoading, this.connected, this.result.indexOf('E_') === 0)) return;
    this.onRequest(this.listOp(), { query: this.submittedQuery, bundleType: this.page === 'search' ? this.searchType || undefined : undefined, cursor: this.section !== 3 ? this.cursor : undefined,
      beforeSeq: this.section === 3 ? Number(this.cursor) : undefined, order: this.section === 3 ? 'desc' : undefined,
      state: this.section === 3 ? this.taskFilter : undefined, filter: this.section === 1 ? this.libraryFilter : undefined,
      category: this.section === 2 ? this.category : undefined, limit: 20 });
  }
  private primaryRequested(): void { this.sectionChanged(); }
  private reportDepth(): void {
    this.rowsChanged();
    this.previousPage = this.page;
    this.previousCategory = this.category;
    this.onPageChanged(this.page);this.restorePageScroll();
    this.onDepthChanged(this.page === 'list' ? 0 : ['source','versions','repository','externalUpdates'].includes(this.page) ? 2 : 1);
  }
  aboutToAppear(): void { this.refreshing = false; this.sectionChanged(); this.selectionChanged(); this.reportDepth(); this.continueVisibleList(); this.rowsChanged(); }
  private selectionChanged(): void {
    this.showTimelineTechnical = false; this.showSourceTechnical = false; this.developForm = false; this.developText = '';
    if (this.selectedId && (this.section === 1 || this.section === 2 || this.section === 3)) this.page = 'detail';
    if (this.openForm.startsWith('community:')||this.openForm.startsWith('release:')||this.openForm.startsWith('repository:')||['versions','source'].includes(this.openForm)) this.openFormChanged();
    this.reportDepth();
  }
  private developAcceptedChanged(): void {
    if (this.developText === this.submittedDevelopText) this.developText = '';
    this.submittedDevelopText = '';
  }
  private openFormChanged(): void {
    if (this.openForm.startsWith('community:')) { this.openCommunity(this.openForm.split(':')[1]); }
    else if (this.openForm.startsWith('release:')) { this.publicationRepository = true; this.repositoryAppId = this.openForm.slice(8); this.page = 'repository'; }
    else if (this.openForm.startsWith('repository:') && this.section === 1) {
      this.publicationRepository = false;
      this.repositoryAppId = this.openForm.slice(11); this.page = 'repository';
    } else if (this.openForm === 'new-app' && this.section === 1) { this.name = ''; this.page = 'newApp'; }
    else if(['versions','source'].includes(this.openForm)&&this.selectedId)this.page=this.openForm;
    else if (this.openForm === 'sources') {
      this.page = 'list'; this.name = ''; this.repository = ''; this.commit = ''; this.projectSubPath = ''; this.formError = '';
    }
  }
  private sectionChanged(): void {
    this.paging.reset(); this.refreshing = false;
    this.previousPage = ''; this.listScroll = 0; this.searchScroll = 0; this.categoryScroll.clear(); this.searchReturn = 'list'; this.categoryReturn = 'list'; this.latestOffset = 0;
    this.page = 'list'; this.searchType = ''; this.query = ''; this.submittedQuery = ''; this.requestedListOp = ''; this.taskFilter = ''; this.libraryFilter = this.section === 1 ? this.savedLibraryFilter : 'all'; this.category = ''; this.name = ''; this.repository = ''; this.commit = ''; this.path = '';
    this.showTechnical = false; this.showSourceTechnical = false; this.chosen = {}; this.formError = ''; this.projectSubPath = '';
    this.showProjectOptions = false;
    if (this.openForm === 'new-app' && this.section === 1) this.page = 'newApp';
  }
  private listOp(): string {
    return this.section === 1 ? 'apps.library' : this.section === 2 ? 'catalog.list' : 'tasks.list';
  }
  private identifier(item: WorkspaceItem): string {
    return this.section === 3 ? (item.taskId || '') : this.section === 1 ? (item.appId || item.projectId || item.id || '') :
      (item.projectId || item.id || '');
  }
  private current(): WorkspaceItem {
    if (this.section === 3 && this.selectedTask.taskId) return this.selectedTask;
    return this.identifier(this.selectedItem) ? this.selectedItem : this.chosen;
  }
  private projectChecks(): SourceChecks | undefined { return sourceChecks(this.payload, this.current()); }
  private projectCommit(): string { return this.current().commit || this.payload.commit || ''; }
  private projectBuilt(): boolean { return this.payload.build?.built === true; }
  private isExternal(): boolean { return this.current().origin === 'external'; }
  private appSource(): ExternalSourceRef | undefined { return externalSource(this.current()); }
  private isManagedApp(): boolean { return this.section === 1 && this.current().itemType !== 'project'; }
  private detailActionLabel(): string {
    const item = this.current();
    if (item.library?.pending) return '查看进度';
    if (item.library?.installation.state === 'unknown') return '重试';
    if (!this.isManagedApp() && this.section === 2 && libraryAction(item, 2) === '更新') return '更新';
    if (item.library?.canOpen) return '打开';
    if (this.isManagedApp() && item.library?.canInstall) return '安装';
    if (this.isManagedApp() && !this.isExternal()) return item.status === 'draft' ? '开始制作' : '修改应用';
    return '安装';
  }
  private detailPrimary(): void {
    if (installationActionLoading(this.current(), this.detailLoading)) return;
    const item = this.current();
    if (item.library?.pending) { this.onPrimaryItem(item); return; }
    if (item.library?.installation.state === 'unknown') {
      this.onRequest(this.isManagedApp() ? 'apps.get' : this.projectList ? 'projects.get' : 'catalog.get',
        this.isManagedApp() ? { appId: this.selectedId, force: true } : { id: this.selectedId, force: true }); return;
    }
    if (item.library?.canOpen) { if (this.isManagedApp()) this.onOpen(); else this.onPrimaryItem(item); return; }
    if (this.isManagedApp() && item.library?.canInstall && item.library.installation.state === 'absent') { this.onPrimaryItem(item); return; }
    if (this.isManagedApp() && !this.isExternal()) { this.developForm = !this.developForm; return; }
    this.onPrimaryItem(item);
  }
  private back(): void {
    this.rememberScroll();
    if (this.page === 'community') { this.page = this.communityMode === 'all' ? 'list' : 'detail'; return; }
    if (this.page === 'repository') { if (this.publicationRepository) { this.openCommunity('publish'); return; } this.page = this.repositoryAppId ? 'detail' : 'addProject'; return; }
    if (this.page === 'source' || this.page === 'versions' || this.page === 'externalUpdates') { this.page = 'detail'; return; }
    if (this.page === 'category') { this.category = ''; this.query = ''; this.submittedQuery = ''; this.page = this.categoryReturn; this.onLeaveCategory(); return; }
    if (this.page === 'search') { this.searchType = ''; this.query = ''; this.submittedQuery = ''; this.page = this.searchReturn; this.searchList(); return; }
    if (this.page === 'ranking' || this.page === 'latest') { this.page = 'list'; return; }
    this.page = this.page === 'detail' ? this.detailReturn : 'list'; this.showTechnical = false; this.showSourceTechnical = false; this.onCloseDetail();
  }
  private choose(item: WorkspaceItem): void {
    this.rememberScroll();
    this.detailReturn = this.page;
    this.chosen = item; this.page = 'detail'; this.showTechnical = false; this.showSourceTechnical = false; this.onSelect(item);
  }
  private searchList(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.paging.reset();
    this.submittedQuery = this.query; this.requestedListOp = this.listOp();
    this.onRequest(this.requestedListOp, { query: this.query, bundleType: this.page === 'search' ? this.searchType || undefined : undefined, state: this.section === 3 ? this.taskFilter : undefined, filter: this.section === 1 ? this.libraryFilter : undefined, category: this.section === 2 ? this.category : undefined, limit: 20 });
  }
  private retryList(): void {
    this.paging.reset();
    if (this.section === 2 && this.page === 'list' && !this.developerId) this.onRefreshDiscovery();
    this.onRequest(this.requestedListOp || this.listOp(),
      { query: this.submittedQuery, bundleType: this.page === 'search' ? this.searchType || undefined : undefined, force: true, state: this.section === 3 ? this.taskFilter : undefined, filter: this.section === 1 ? this.libraryFilter : undefined, category: this.section === 2 ? this.category : undefined, limit: 20 });
  }
  private selectTaskFilter(filter: string): void {
    this.taskFilter = filter; this.searchList();
  }
  private collectionName(): string {
    return this.name.trim() || this.repository.trim().replace(/\/$/, '').replace(/\.git$/, '').split('/').pop() || '';
  }
  private validateProject(): string {
    if (!this.repository.trim()) return 'E_PROJECT_REPOSITORY：请输入完整的 HTTPS 仓库地址。';
    return projectInputError(this.collectionName(), this.repository, '0'.repeat(40), this.projectSubPath.trim());
  }
  private addProject(): void {
    this.formError = this.validateProject();
    if (this.formError) {
      const code = this.formError.split('：')[0].replace('E_PROJECT_', '');
      if (code !== 'REPOSITORY') this.showProjectOptions = true;
      this.getUIContext().getFocusController().clearFocus();
      this.errorToReveal = code;
      if (this.errorPositionCode === code) this.revealProjectError(code, this.errorOffset);
      return;
    }
    this.onRequest('projects.collect', { name: this.collectionName(), repository: this.repository.trim(),
      subPath: this.projectSubPath.trim() });
  }
  @Builder
  action(label: string, op: string, args: () => WorkspaceArgs) {
    Button(label).fontSize(14).height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
      .enabled(this.busy !== op).onClick(() => this.onRequest(op, args())).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
  }
  @Builder
  heading(title: string) {
    SecondaryPageHeader({ title: title, onBack: () => this.back() })
  }
  @Builder
  info(title: string, value: string) {
    Column({ space: 6 }) {
      Text(title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
      Text(value).fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%').copyOption(CopyOptions.LocalDevice)
    }.alignItems(HorizontalAlign.Start).width('100%').padding({ top: 8, bottom: 8 })
  }
  @Builder
  feedback() {
    if (this.busy) { Text('正在处理，请稍候…').fontSize(13).fontColor(this.theme.blue).width('100%') }
    if(this.sourceCleanupPending){Button('重试清理临时副本').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(this.onSourceCleanup).id('source-cleanup-retry')}
    if (this.sourceExportBusy) { Button('取消源码导出').height(48).fontColor(this.theme.secondary).backgroundColor(Color.Transparent).onClick(this.onCancelExport) }
    if (!!operationFeedback(this.result).code) {Button(this.showOperationTechnical?'收起错误详情':'错误详情与代码').height(48).fontColor(this.theme.secondary).backgroundColor(Color.Transparent).onClick(()=>{this.showOperationTechnical=!this.showOperationTechnical;});if(this.showOperationTechnical){Text(this.result).fontSize(12).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice)}}
    if (this.result) {
      Text(operationFeedback(this.result).message).fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
        .padding(14).backgroundColor(this.theme.surface).borderRadius(12).copyOption(CopyOptions.LocalDevice)
    }
  }
  private activate(item: WorkspaceItem): void {
    const action = libraryAction(item, this.section);
    if (action === '重试' || (this.section === 1 && (action === '查看' || action === '继续制作'))) {
      this.choose(item); this.developForm = action === '继续制作' && !this.isExternal(); return;
    }
    this.onPrimaryItem(item);
  }
  private windowRows: UiDataSource<MarketWindowRow> = new UiDataSource<MarketWindowRow>();
  private rowsChanged():void {
    const items=['ranking','latest'].includes(this.page)?this.rankingItems:this.visible(),columns=this.gridMode&&this.section!==3&&!['ranking','latest'].includes(this.page)?(this.fontScale>=1.45?2:3):1;
    const rows:MarketWindowRow[]=[];for(let index=0;index<items.length;index+=columns)rows.push({items:items.slice(index,index+columns)});
    this.windowRows.replace(rows);
  }
  @Builder
  windowedResults() {
    List({space:8,scroller:this.libraryScroller}) {
      LazyForEach(this.windowRows,(row:MarketWindowRow)=>{
        ListItem() {
          if(this.page==='ranking' || this.page==='latest') {
            Row({space:8}) {
              if (this.page === 'ranking') { Text(String(row.items[0].rank || 0)).fontSize(18).fontColor(this.theme.blue).width(30) }
              Column() {
                MarketRow({item:row.items[0],section:2,detailOnly:!this.connected || !this.rankingActionsReady || !row.items[0].library,actionLoading:this.rankingBusy,
                  supportingText:this.rankingMetric==='recent' ? marketDate(row.items[0].publishedAt)+' 收录' :
                    this.rankingMetric==='stars' ? 'Star '+row.items[0].repositoryMetrics?.stars : '下载 '+row.items[0].repositoryMetrics?.downloads,
                  onReady:()=>this.onContentReady(),onOpenDetail:(item:WorkspaceItem)=>this.choose(item),onPrimary:(item:WorkspaceItem)=>this.activate(item)})
              }.layoutWeight(1)
            }.width('100%').id((this.page === 'latest' ? 'latest-row-' : 'ranking-row-') + row.items[0].rank)
          }
          else if(this.section===3) { TaskRecordRow({task:row.items[0],onSelect:(item:WorkspaceItem)=>this.choose(item)}) }
          else if(this.gridMode) {
            Row({space:8}) {
              ForEach(row.items,(item:WorkspaceItem)=>{Column(){MarketCard({onReady:()=>this.onContentReady(),item,section:this.section,actionLoading:this.listLoading,
                onOpenDetail:(v:WorkspaceItem)=>this.choose(v),onPrimary:(v:WorkspaceItem)=>this.activate(v)})}.layoutWeight(1)},(item:WorkspaceItem)=>item.appId||item.id||'')
              if(row.items.length<(this.fontScale>=1.45?2:3)) {ForEach(new Array<number>((this.fontScale>=1.45?2:3)-row.items.length).fill(0),(v:number,index:number)=>{Blank().layoutWeight(1)},(v:number,index:number)=>String(index))}
            }.width('100%').alignItems(VerticalAlign.Top)
          } else {Column(){MarketRow({onReady:()=>this.onContentReady(),item:row.items[0],section:this.section,projectList:this.projectList,actionLoading:this.listLoading,
            onOpenDetail:(v:WorkspaceItem)=>this.choose(v),onPrimary:(v:WorkspaceItem)=>this.activate(v)})}.padding({left:14,right:14}).backgroundColor(this.theme.surface).borderRadius(16)}
        }
      },(row:MarketWindowRow)=>this.rankingMetric+'|'+(row.items[0].rank||'')+'|'+(row.items[0].publishedAt||'')+'|'+row.items.map((item:WorkspaceItem,index:number)=>libraryRenderKey(item,index)).join('|'))
      if(['ranking','latest'].includes(this.page) && !this.rankingBusy) {
        ListItem() {
          Column({space:8}) {
            if (!this.rankingItems.length && !this.rankingFeedback) { Text('暂无记录').fontColor(this.theme.secondary) }
            if (this.rankingCursor) {
              Button('查看更多').height(44).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(()=>this.onRequest('catalog.ranking',{metric:this.rankingMetric,cursor:this.rankingCursor,limit:20}))
            }
            Button('刷新列表').height(44).fontColor(this.theme.secondary).backgroundColor(this.theme.surface)
              .onClick(()=>this.onRequest('catalog.ranking',{metric:this.rankingMetric,force:true,limit:20}))
          }.width('100%')
        }
      }
      if(!['ranking','latest'].includes(this.page) && this.listLoading){ListItem(){Text('正在读取…').fontSize(12).fontColor(this.theme.secondary).height(48)}}
      if(!['ranking','latest'].includes(this.page) && this.result.startsWith('E_')){ListItem(){Column(){Text('更新未完成，已有内容仍保留。').fontSize(13).fontColor(this.theme.secondary);Button('重试').height(48).onClick(()=>this.retryList())}}}
    }.width('100%').height('100%').cachedCount(4).padding({left:16,right:16,bottom:16}).scrollBar(BarState.Off)
      .onAppear(()=>{const page=this.page;setTimeout(()=>{if(this.page===page)this.libraryScroller.scrollTo({xOffset:0,yOffset:this.page==='list'?this.listScroll:this.page==='category'?this.categoryScroll.get(this.category)||0:this.savedOffset()});},30);})
      .onDidScroll(()=>this.recordOffset(this.page,this.libraryScroller)).onReachEnd(()=>{ if(this.page!=='latest') this.loadNextPage(); })
      .onTouch((event:TouchEvent)=>this.pageTouched(event)).edgeEffect(EdgeEffect.Spring,{alwaysEnabled:true})
  }
  private visible(): WorkspaceItem[] {
    const items = visibleLibrary(this.items, this.section, this.libraryFilter);
    return this.section === 3 ? newestTasks(items) : this.section === 2 && this.category ? categoryItems(items, this.category) : items;
  }
  @Builder
  primaryActions() {
    Row({ space: 8 }) {
      if (this.section === 1) {
        Button('建议与投稿'+(this.communityPending>=0?' ('+this.communityPending+')':'')).fontSize(12).height(48).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
          .accessibilityText('我的建议与投稿').id('community-all-open').onClick(() => this.openCommunity('all'))
        Button('＋').fontSize(24).width(48).height(48).padding(0).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
          .accessibilityText('添加应用').id('library-add-open').onClick(() => { this.libraryActions = true; })
          .bindSheet($$this.libraryActions, this.addActions(), { height: SheetSize.FIT_CONTENT, showClose: true, backgroundColor: this.theme.surface })
      }
      Button({ type: ButtonType.Circle }) {
        Image($r('app.media.icon_search')).width(22).height(22)
      }.width(48).height(48).padding(0)
        .backgroundColor(this.theme.surface).border({ width: 1, color: this.theme.border })
        .onClick(() => { this.rememberScroll(); this.searchReturn = this.page; this.page = 'search'; this.query = ''; this.searchType = ''; this.searchList(); }).accessibilityText('搜索应用').id('library-search-open')
    }
  }
  @Builder
  addActions() {
    Column({ space: 10 }) {
      Text('添加到我的应用').fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
      Button('添加开源仓库').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
        .onClick(() => { this.libraryActions = false; this.formError = ''; this.page = 'addProject'; }).id('library-collect-open').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Button('让工厂助手创作应用').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
        .onClick(() => { this.libraryActions = false; this.onCreate(); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }.width('100%').padding(UiLayout.page)
  }
  private selectCategory(id: string): void {
    this.rememberScroll();
    this.paging.reset();
    this.categoryReturn = this.page === 'categories' ? 'categories' : 'list';
    this.category = id; this.query = ''; this.submittedQuery = '';
    this.categoryScroll.set(id, 0);
    this.onPageOffset(this.pageKey('category'), 0);
    this.page = 'category';
    this.onRequest('catalog.list', { category: id, limit: 20 });
  }
  private rememberScroll(): void {
    try {
      const offset = Math.max(0, (this.page==='detail'?this.detailScroller:this.libraryScroller).currentOffset().yOffset);
      if(!this.restoringPage&&!this.pendingPageRestore)this.onPageOffset(this.pageKey(),offset);
      if (this.page === 'list') this.listScroll = offset;
      else if (this.page === 'category') this.categoryScroll.set(this.category, offset);
      else if (this.page === 'search') this.searchScroll = offset;
    } catch (_) {}
    this.previousPage = '';
  }
  @Builder
  personalFilter(label: string, value: string) {
    Button(label).fontSize(14).fontWeight(this.libraryFilter === value ? FontWeight.Bold : FontWeight.Medium)
      .height(48).width('100%').padding(0).borderRadius(24)
      .fontColor(this.libraryFilter === value ? this.theme.blue : this.theme.secondary)
      .backgroundColor(this.libraryFilter === value ? this.theme.blueTint : Color.Transparent)
      .accessibilitySelected(this.libraryFilter === value)
      .onClick(() => { this.libraryFilter = value; this.query = ''; this.submittedQuery = ''; this.searchList(); })
      .id('library-filter-' + value).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
  }
  @Builder
  discoveryBanner() {
    if (!this.category && !this.developerId) {
      Swiper() {
        Stack({ alignContent: Alignment.Start }) {
          Image($r('app.media.banner_project')).width('100%').sourceSize({width:960,height:320}).height(120).objectFit(ImageFit.Cover)
          Column({ space: 5 }) {
            Text('长庚开物').fontSize(this.fontScale >= 1.45 ? 18 : 22).fontWeight(FontWeight.Bold).fontColor('#172B35')
            if (this.fontScale < 1.45) { Text('把想法，做成应用').fontSize(12).fontColor('#526872') }
            Text('了解开源项目  ›').fontSize(12).fontColor('#006E67')
          }.width(this.fontScale >= 1.45 ? '66%' : '58%').padding(12).alignItems(HorizontalAlign.Start)
        }.width('100%').height(120).borderRadius(16).clip(true).onClick(() => { this.rememberScroll(); this.page = 'about'; this.onRefreshEditorial(); }).id('banner-project')
        Stack({ alignContent: Alignment.Start }) {
          Image($r('app.media.banner_cases')).width('100%').sourceSize({width:960,height:320}).height(120).objectFit(ImageFit.Cover)
          Column({ space: 5 }) {
            Text('70+ 开源案例').fontSize(this.fontScale >= 1.45 ? 16 : 21).fontWeight(FontWeight.Bold).fontColor('#172B35')
            if (this.fontScale < 1.45) { Text('鸿蒙开发实践中心').fontSize(12).fontColor('#526872') }
            Text('探索全部作品  ›').fontSize(12).fontColor('#006E67')
          }.width(this.fontScale >= 1.45 ? '66%' : '58%').padding(12).alignItems(HorizontalAlign.Start)
        }.width('100%').height(120).borderRadius(16).clip(true)
          .onClick(() => this.onDeveloper({ id: 'https://gitcode.com/harmony-practice-center', name: '鸿蒙开发实践中心', url: 'https://gitcode.com/harmony-practice-center' })).id('banner-cases')
      }.height(132).loop(true).autoPlay(false).indicator(true).id('discovery-banner')
    }
  }
  @Builder
  savedDevelopers() {
    if (!this.developerId && this.favoriteDevelopers.length > 0) {
      Scroll() {
        Row({space: 8}) {
          Text('收藏的开发者').fontSize(13).fontColor(this.theme.secondary)
          ForEach(this.favoriteDevelopers, (developer: MarketDeveloper) => {
            Button(developer.name).fontSize(13).height(44).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
              .onClick(() => this.onDeveloper(developer))
          }, (developer: MarketDeveloper) => developer.id)
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
    }
  }
  @Builder
  discoveryNavigation() {
    if (!this.developerId) {
      Row() {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Image($r('app.media.nav_apps')).width(20).height(20).fillColor(this.theme.blue)
            Text('应用类型').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
            Text('›').fontSize(18).fontColor(this.theme.blue)
          }.justifyContent(FlexAlign.Center).width('100%')
        }.layoutWeight(1).height(48 * UiLayout.scale(this.fontScale)).backgroundColor(Color.Transparent)
          .onClick(() => { this.rememberScroll(); this.page = 'categories'; }).id('market-types-open')
        Divider().vertical(true).height(20).color(this.theme.border)
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Image($r('app.media.icon_rankings')).width(20).height(20).fillColor(this.theme.blue)
            Text('应用榜单').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
            Text('›').fontSize(18).fontColor(this.theme.blue)
          }.justifyContent(FlexAlign.Center).width('100%')
        }.layoutWeight(1).height(48 * UiLayout.scale(this.fontScale)).backgroundColor(Color.Transparent)
          .onClick(() => this.openRanking('stars')).id('market-rankings-open')
      }.width('100%').backgroundColor(this.theme.surface).borderRadius(18).clip(true).id('discovery-navigation')
    }
  }
  @Builder
  latestPreview() {
    if (!this.developerId) {
      Column({ space: 6 }) {
        Row() {
          Text('最新应用').fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.theme.ink)
          Blank()
          Button('全部 ›').height(48).fontSize(12).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
            .onClick(() => this.openRanking('recent')).id('market-latest-open').accessibilityText('查看全部最新应用')
        }.width('100%')
        Scroll(this.latestScroller) {
          Row({ space: 8 }) {
            ForEach(this.latestPreviewItems.slice(0, 10), (item: WorkspaceItem) => {
              Button({ type: ButtonType.Normal }) {
                Column({ space: 6 }) {
                  MarketIcon({ item: item, iconSize: 48 })
                  Text(item.name || '未命名').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
                    .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).textAlign(TextAlign.Center)
                    .height(34 * UiLayout.scale(this.fontScale)).width('100%')
                  Text(item.bundleType === 'atomicService' ? '元服务' : '应用').fontSize(10).fontColor(this.theme.secondary)
                }.width('100%').padding(10)
              }.width(100 * UiLayout.scale(this.fontScale)).padding(0).backgroundColor(this.theme.surface).borderRadius(18)
                .onClick(() => this.choose(item)).id('latest-preview-' + (item.id || item.projectId || ''))
                .accessibilityText((item.name || '应用') + '，查看详情')
            }, (item: WorkspaceItem, index: number) => libraryRenderKey(item, index))
          }.alignItems(VerticalAlign.Top)
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
          .initialOffset({ xOffset: this.latestOffset, yOffset: 0 })
          .onDidScroll(() => { this.latestOffset = this.latestScroller.currentOffset().xOffset; }).id('latest-preview-strip')
        if (this.latestPreviewBusy && !this.latestPreviewItems.length) {
          Text('正在读取最新应用…').fontSize(12).fontColor(this.theme.secondary)
        } else if (this.latestPreviewFeedback) {
          Row() {
            Text(this.latestPreviewFeedback).fontSize(12).fontColor(this.theme.secondary).layoutWeight(1)
            Button('重试').height(48).fontColor(this.theme.blue).backgroundColor(Color.Transparent).onClick(this.onRefreshLatest)
          }.width('100%')
        } else if (!this.latestPreviewItems.length) {
          Text('暂无收录记录').fontSize(12).fontColor(this.theme.secondary)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }
  @Builder
  rankingTab(label: string, metric: string) {
    Button((this.rankingMetric === metric ? '✓ ' : '') + label, { type: ButtonType.Normal })
      .layoutWeight(1).height(32 * UiLayout.scale(this.fontScale) + 8).fontSize(14).fontWeight(FontWeight.Medium)
      .fontColor(this.rankingMetric === metric ? this.theme.canvas : this.theme.secondary)
      .backgroundColor(this.rankingMetric === metric ? this.theme.blue : Color.Transparent).borderRadius(10)
      .accessibilityText('按' + label + '排序').accessibilitySelected(this.rankingMetric === metric)
      .id('ranking-tab-' + metric).onClick(() => { if (this.rankingMetric !== metric) this.openRanking(metric); })
  }
  @Builder
  rankingHeading() {
    SecondaryPageHeader({title:this.page === 'latest' ? '最新应用' : '应用榜单',showRefresh:true,busy:this.rankingBusy,refreshId:this.page === 'latest' ? 'latest-refresh' : 'ranking-refresh',titleId:'ranking-title',
      onBack:()=>this.back(),onRefresh:()=>this.onRequest('catalog.ranking',{metric:this.rankingMetric,force:true,limit:20})})
    if (this.page === 'ranking') {
      Row({ space: 4 }) { this.rankingTab('Star', 'stars'); this.rankingTab('下载', 'downloads') }
        .width('100%').padding(4).backgroundColor(this.theme.surface).borderRadius(14)
    }
    if (this.rankingBusy) { Row({ space: 10 }) { LoadingProgress().width(22).height(22).color(this.theme.blue); Text(this.rankingMetric === 'recent' ? '正在读取收录记录…' : '正在读取仓库数据…').fontSize(13).fontColor(this.theme.secondary) } }
    if (this.rankingItems.length) {
      Text(this.rankingMetric === 'recent' ? '按首次收录时间排序' : (this.rankingMetric === 'stars' ? '按仓库 Star 总数排序' : '按仓库下载总数排序') + ' · ' + rankingStatisticsTime(this.rankingItems, this.rankingMetric))
        .fontSize(12).fontColor(this.theme.secondary).width('100%').id('ranking-statistics')
    }
    if (this.rankingFeedback) { Text(this.rankingFeedback).fontSize(12).fontColor(this.theme.secondary).width('100%') }
  }
  private categoryArtwork(id: string): Resource {
    switch (id) {
      case 'productivity': return $r('app.media.category_productivity');
      case 'lifestyle': return $r('app.media.category_lifestyle');
      case 'education': return $r('app.media.category_education');
      case 'games': return $r('app.media.category_games');
      case 'creativity': return $r('app.media.category_creativity');
      default: return $r('app.media.category_utilities');
    }
  }
  @Builder
  categoryIndex() {
    SecondaryPageHeader({ title: '应用类型', titleId: 'category-index-title', onBack: () => this.back() })
    Grid() {
      ForEach(MARKET_CATEGORIES, (category: MarketCategory) => {
        GridItem() {
          Button({ type: ButtonType.Normal }) {
            Column({ space: 0 }) {
              Image(this.categoryArtwork(category.id)).width('100%').height(116).objectFit(ImageFit.Cover)
                .sourceSize({ width: 320, height: 320 }).accessibilityLevel('no')
              Row() {
                Text(category.name).fontSize(16).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).layoutWeight(1)
                Text('›').fontSize(22).fontColor(this.theme.blue)
              }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 12 })
            }.width('100%')
          }.width('100%').padding(0).backgroundColor(this.theme.surface).borderRadius(20).clip(true)
            .onClick(() => this.selectCategory(category.id)).id('market-category-' + category.id)
            .accessibilityText('浏览' + category.name)
        }
      }, (category: MarketCategory) => category.id)
    }.columnsTemplate(this.fontScale >= 1.45 ? '1fr' : '1fr 1fr').columnsGap(12).rowsGap(12)
      .height((this.fontScale >= 1.45 ? 6 : 3) * (116 + 48 * UiLayout.scale(this.fontScale)) + (this.fontScale >= 1.45 ? 5 : 2) * 12)
      .width('100%').enableScrollInteraction(false).id('category-index-grid')
  }
  private categoryPreview(id: string): WorkspaceItem[] {
    const section = this.discoverySections.find((entry: MarketSection) => entry.id === id);
    return previewRow(section ? section.items : categoryItems(this.visible(), id));
  }
  private sectionError(id: string): string { return this.discoverySections.find((section: MarketSection) => section.id === id)?.error || ''; }
  private sectionTime(id: string): string {
    const value=this.discoverySections.find((section: MarketSection)=>section.id===id)?.updatedAt;
    return value ? '内容更新于 ' + new Date(value).toLocaleString() : '尚无成功刷新记录';
  }
  @Builder
  categoryGroups() {
    ForEach(MARKET_CATEGORIES, (category: MarketCategory) => {
      if (this.categoryPreview(category.id).length > 0 || this.sectionError(category.id)) {
        Column({ space: 6 }) {
          Row() {
            Text(category.name).fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.theme.ink)
            Blank()
            if (this.sectionError(category.id)) { Button('重试').height(48).fontSize(12).fontColor(this.theme.amber).backgroundColor(Color.Transparent).onClick(() => this.onRefreshSection(category.id)) }
            Button('全部 ›').fontSize(12).height(48).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
              .id('category-all-' + category.id).accessibilityText('查看全部' + category.name + '应用').onClick(() => this.selectCategory(category.id))
          }.width('100%')
          Text(this.installationReadScopes.includes('home-' + category.id) ? '正在核对更新，已有内容可浏览' : this.sectionTime(category.id)).fontSize(10).fontColor(this.theme.secondary).width('100%')
          if (this.sectionError(category.id)) { Text(this.sectionError(category.id)).fontSize(12).fontColor(this.theme.amber).width('100%') }
          Grid() {
            ForEach(this.categoryPreview(category.id), (item: WorkspaceItem, index: number) => {
              GridItem() {
                MarketCard({ onReady:()=>this.onContentReady(), item: item, section: 2, actionLoading: this.installationReadScopes.includes('home-' + category.id),
                  onOpenDetail: (selected: WorkspaceItem) => this.choose(selected), onPrimary: (selected: WorkspaceItem) => this.activate(selected) })
              }
            }, (item: WorkspaceItem, index: number) => libraryRenderKey(item, index))
          }.columnsTemplate(this.fontScale >= 1.45 ? '1fr 1fr' : '1fr 1fr 1fr').columnsGap(8).rowsGap(4)
            .height(this.gridHeight(this.categoryPreview(category.id).length))
            .width('100%').enableScrollInteraction(false).scrollBar(BarState.Off)
            .padding({ left: 8, right: 8 }).backgroundColor(this.theme.surface).borderRadius(20)
        }.width('100%').alignItems(HorizontalAlign.Start).margin({ bottom: 4 })
      }
    }, (category: MarketCategory) => category.id)
  }
  private gridHeight(count: number): number {
    const rows = Math.ceil(count / (this.fontScale >= 1.45 ? 2 : 3));
    return rows * (120 + 32 * Math.min(this.fontScale, 2)) + Math.max(0, rows - 1) * 4;
  }
  @Builder
  searchTypeButton(label: string, value: string) {
    Button(label).layoutWeight(1).height(40).fontSize(14)
      .fontColor(this.searchType === value ? this.theme.blue : this.theme.secondary)
      .backgroundColor(this.searchType === value ? this.theme.blueTint : this.theme.surface)
      .accessibilitySelected(this.searchType === value).id('search-type-' + (value || 'all'))
      .onClick(() => { this.searchType = value; this.searchList(); })
  }
  @Builder
  searchPage() {
    this.heading('搜索应用')
    Row({ space: 8 }) {
      TextInput({ text: this.query, placeholder: this.section === 1 ? '搜索我的应用' : '搜索应用名称或功能' })
        .layoutWeight(1).fontColor(this.theme.ink).placeholderColor(this.theme.faint).backgroundColor(this.theme.surface)
        .onTouch((event: TouchEvent) => event.stopPropagation()).onChange((value: string) => { this.query = value; }).onSubmit(() => this.searchList()).id('library-search-input')
      Button('搜索').fontSize(14).height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.searchList()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }.width('100%')
    Row({ space: 6 }) {
      this.searchTypeButton('全部','')
      this.searchTypeButton('应用','app')
      this.searchTypeButton('元服务','atomicService')
    }.width('100%')
    Text('搜索范围：' + (this.section === 1 ? '我的应用' : '应用发现'))
      .fontSize(12).fontColor(this.theme.secondary).width('100%')
    this.results()
  }
  private emptyListTitle(): string {
    if (this.submittedQuery) return this.section === 3 ? '没有匹配的操作' : '没有匹配的应用';
    if (this.section === 3) return this.taskFilter ? '当前状态下没有操作' : '还没有操作记录';
    if (this.section === 1) return this.libraryFilter === 'installed' ? '暂无已安装的应用' :
      this.libraryFilter === 'collected' ? '还没有收藏的应用' : '我的应用还是空的';
    return this.developerId ? '暂无这位开发者的作品' : this.page === 'category' && this.category ? '此分类暂无应用' : '开源中心暂无应用';
  }

  @Builder
  emptyList() {
    Column({ space: 8 }) {
      Text(this.emptyListTitle()).fontSize(17).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
      if (this.submittedQuery || (this.section === 3 && this.taskFilter)) {
        Button(this.submittedQuery ? '清除搜索' : '查看全部操作').height(48).fontSize(14)
          .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => {
            if (this.submittedQuery) this.query = '';
            else this.taskFilter = '';
            this.searchList();
          }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      } else if (this.section === 1 || this.section === 3) {
        Button(this.section === 1 ? '去发现应用' : '打开工厂助手').height(48).fontSize(14)
          .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => { if (this.section === 1) this.onDiscover(); else this.onCreate(); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
    }.width('100%').padding(24).backgroundColor(this.theme.surface).borderRadius(16)
  }
  @Builder
  results() {
    if (this.visible().length > 0 || (this.section === 2 && this.page === 'list' && !this.category && !this.developerId &&
      this.discoverySections.some((section: MarketSection) => section.items.length > 0 || !!section.error))) {
      if (this.section === 2 && this.page === 'list' && !this.category && !this.developerId) {
        this.categoryGroups()
      } else if (this.section === 3) {
        Column({ space: 10 }) {
          ForEach(this.visible(), (item: WorkspaceItem) => { TaskRecordRow({ task: item, onSelect: (selected: WorkspaceItem) => this.choose(selected) }) },
            (item: WorkspaceItem) => item.taskId || '')
        }.width('100%')
      } else if (this.gridMode) {
        Grid() {
          ForEach(this.visible(), (item: WorkspaceItem, index: number) => {
            GridItem() {
              MarketCard({ onReady:()=>this.onContentReady(), item: item, section: this.section, actionLoading: this.listLoading,
                onOpenDetail: (selected: WorkspaceItem) => this.choose(selected), onPrimary: (selected: WorkspaceItem) => this.activate(selected) })
            }
          }, (item: WorkspaceItem, index: number) => libraryRenderKey(item, index))
        }.columnsTemplate(this.fontScale >= 1.45 ? '1fr 1fr' : '1fr 1fr 1fr').columnsGap(8).rowsGap(4)
          .height(this.gridHeight(this.visible().length)).width('100%').scrollBar(BarState.Off).enableScrollInteraction(false)
          .padding({ left: 8, right: 8 }).backgroundColor(this.theme.surface).borderRadius(20)
      } else {
        Column() {
          ForEach(this.visible(), (item: WorkspaceItem, index: number) => {
            MarketRow({ onReady:()=>this.onContentReady(), item: item, section: this.section, projectList: this.projectList, actionLoading: this.listLoading,
              onOpenDetail: (selected: WorkspaceItem) => this.choose(selected), onPrimary: (selected: WorkspaceItem) => this.activate(selected) })
          }, (item: WorkspaceItem, index: number) => libraryRenderKey(item, index))
        }.width('100%').padding({ left: 14, right: 14 }).backgroundColor(this.theme.surface).borderRadius(20)
      }
    } else if (this.listLoading && !this.hasCachedList) {
      Column({ space: 8 }) {
        Text(this.submittedQuery ? '正在搜索…' : '正在读取列表…').fontSize(14).fontColor(this.theme.secondary)
        ForEach([0, 1, 2], (index: number) => {
          Row({ space: 12 }) {
            Blank().width(48).height(48).backgroundColor(this.theme.border).borderRadius(12)
            Column({ space: 8 }) {
              Blank().width('54%').height(12).backgroundColor(this.theme.border).borderRadius(6)
              Blank().width('76%').height(8).backgroundColor(this.theme.border).borderRadius(4)
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }.width('100%').height(64).accessibilityLevel('no-hide-descendants')
        }, (index: number) => index.toString())
      }.width('100%').alignItems(HorizontalAlign.Start).padding(16).backgroundColor(this.theme.surface).borderRadius(16)
    } else if (this.connected && !this.result.startsWith('E_') && this.hasCachedList) {
      this.emptyList()
    }
    if (!this.connected && this.page === 'search') {
      this.offlineNotice()
    } else if (this.connected && this.result.startsWith('E_')) {
      Text(this.hasCachedList ? '更新未完成。' + this.cachedListNotice() : '列表读取失败，请检查工作室连接后重试。')
        .fontSize(14).fontColor(this.theme.secondary).width('100%')
      Button('重试').fontSize(14).height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
        .onClick(() => this.retryList()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }
    if (this.listLoading && this.visible().length > 0 && !this.refreshing) {
      Text('正在加载…').fontSize(11).fontColor(this.theme.secondary).width('100%').textAlign(TextAlign.Center).padding(8)
    }
    if (this.busy) { Text('正在处理…').fontSize(12).fontColor(this.theme.blue).width('100%') }
  }
  private cachedListNotice(): string {
    if (!this.lastReadAt) return '正在显示上次读取的结果。';
    const at = new Date(this.lastReadAt);
    return '列表读取于 ' + (at.getMonth() + 1) + '月' + at.getDate() + '日 ' +
      at.getHours().toString().padStart(2, '0') + ':' + at.getMinutes().toString().padStart(2, '0') + '。';
  }
  @Builder
  offlineNotice() {
    Row({ space: 8 }) {
      Text((this.relayConnected ? '执行端暂未在线。' : '工作室未连接。') + (this.hasCachedList ? this.cachedListNotice() : '连接后可读取列表。'))
        .fontSize(13).fontColor(this.theme.ink).layoutWeight(1)
      Button(this.relayConnected ? '查看连接' : '连接工作室').fontSize(13).height(48)
        .fontColor(this.theme.blue).backgroundColor(this.theme.surface).onClick(this.onConnection).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }.width('100%').padding(8).backgroundColor(this.theme.amberTint).borderRadius(12)
  }
  @Builder
  taskFilterButton(label: string, value: string) {
    Button(label).fontSize(14).height(48).width('100%').padding(0)
      .fontColor(this.taskFilter === value ? this.theme.blue : this.theme.secondary)
      .backgroundColor(this.taskFilter === value ? this.theme.blueTint : Color.Transparent)
      .fontWeight(this.taskFilter === value ? FontWeight.Bold : FontWeight.Normal)
      .accessibilitySelected(this.taskFilter === value).id('task-filter-' + (value || 'all'))
      .onClick(() => this.selectTaskFilter(value)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
  }
  @Builder
  listHeader() {
    if (this.section === 3) {
      SecondaryPageHeader({ title: '操作记录', titleId: 'workspace-title', backId: 'task-center-back', onBack: this.onBack })
    } else if (this.page === 'category') {
      Row({ space: 10 }) {
        Button('‹').fontSize(26).width(48).height(48).backgroundColor(Color.Transparent).fontColor(this.theme.blue)
          .onClick(() => this.back()).accessibilityText(this.categoryReturn === 'categories' ? '返回应用类型' : '返回应用发现').id('category-back')
        Text(MARKET_CATEGORIES.find((entry: MarketCategory) => entry.id === this.category)?.name || '全部应用')
          .fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).layoutWeight(1).id('category-title')
        this.primaryActions()
      }.width('100%')
    } else if (this.developerId) {
      Row({ space: 12 }) {
        Button('‹').fontSize(23).width(48).height(48).backgroundColor(Color.Transparent).fontColor(this.theme.blue).onClick(this.onLeaveDeveloper).accessibilityText('返回应用发现').id('developer-back')
        Text(this.developerName || '开发者作品').fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).maxLines(1).layoutWeight(1).id('workspace-title')
        Button(this.favoriteDevelopers.some((d:MarketDeveloper)=>d.id===this.developerId) ? '已收藏' : '收藏开发者')
          .height(44).fontSize(13).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(()=>this.onFavoriteDeveloper({id:this.developerId,name:this.developerName,url:this.developerId}))
      }.width('100%')
    } else {
      PrimaryPageHeader({ title: this.section === 1 ? '我的应用' : '应用发现', titleId: 'workspace-title', actions: (): void => this.primaryActions() })
    }
    if (this.section === 1) {
      Grid() {
        GridItem() { this.personalFilter('全部', 'all') }
        GridItem() { this.personalFilter('已安装', 'installed') }
        GridItem() { this.personalFilter('已收藏', 'collected') }
        GridItem() {
          Button(this.gridMode ? '列表' : '图标').fontSize(13).height(48).width('100%').padding(0)
          .fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
          .accessibilityText(this.gridMode ? '切换到列表布局' : '切换到图标布局')
          .onClick(() => { this.gridMode = !this.gridMode; this.onLayoutChanged(this.gridMode); }).id('library-layout-toggle')
        }
      }.columnsTemplate(this.fontScale >= 1.45 ? '1fr 1fr' : '1fr 1fr 1fr 1fr').columnsGap(8).rowsGap(8)
        .height((this.fontScale >= 1.45 ? 2 : 1) * UiLayout.controlSlot(this.fontScale) + (this.fontScale >= 1.45 ? 8 : 0)).width('100%').enableScrollInteraction(false)
    }
    if (this.section === 3) {
      Row({ space: 8 }) {
        TextInput({ text: this.query, placeholder: '搜索操作' }).layoutWeight(1).fontColor(this.theme.ink)
          .onTouch((event: TouchEvent) => event.stopPropagation())
          .backgroundColor(this.theme.surface).onChange((value: string) => { this.query = value; }).onSubmit(() => this.searchList())
        Button('搜索').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.searchList()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }.width('100%')
      Grid() {
        GridItem() { this.taskFilterButton('全部', '') }
        GridItem() { this.taskFilterButton('执行中', 'running') }
        GridItem() { this.taskFilterButton('已完成', 'succeeded') }
        GridItem() { this.taskFilterButton('失败', 'failed') }
      }.columnsTemplate(this.fontScale >= 1.45 ? '1fr 1fr' : '1fr 1fr 1fr 1fr').columnsGap(8).rowsGap(8)
        .height((this.fontScale >= 1.45 ? 2 : 1) * UiLayout.controlSlot(this.fontScale) + (this.fontScale >= 1.45 ? 8 : 0)).width('100%').enableScrollInteraction(false)
    }
    if (!this.connected) { this.offlineNotice() }
  }
  @Builder
  fieldError(code: string) {
    if (this.formError.startsWith('E_PROJECT_' + code + '：')) {
      Text(this.formError.split('：')[1]).id('project-error-' + code)
        .fontSize(13).fontColor(this.theme.red).width('100%')
        .onAreaChange((_old: Area, area: Area) => this.revealProjectError(code, Number(area.position.y)))
        .onDisAppear(() => { if (this.errorPositionCode === code) this.errorPositionCode = ''; })
    }
  }
  private revealProjectError(code: string, offset: number): void {
    if (this.page !== 'addProject' || !Number.isFinite(offset)) return;
    this.errorPositionCode = code; this.errorOffset = offset;
    if (this.errorToReveal === code) {
      this.errorToReveal = '';
      this.libraryScroller.scrollTo({ xOffset: 0, yOffset: Math.max(0, offset - 144) });
    }
  }
  @Builder
  projectOptions() {
    Text('显示名称').fontSize(14).fontColor(this.theme.ink)
    TextInput({ text: this.name, placeholder: '默认使用仓库名' }).id('project-name-input').maxLength(100)
      .onTouch((event: TouchEvent) => event.stopPropagation()).fontColor(this.theme.ink)
      .backgroundColor(this.theme.surface).onChange((value: string) => {
        this.name = value; if (this.formError) this.formError = this.validateProject();
      })
    this.fieldError('NAME')
    Text('工程子目录').fontSize(14).fontColor(this.theme.ink)
    TextInput({ text: this.projectSubPath, placeholder: '例如 examples/app' }).id('project-path')
      .onTouch((event: TouchEvent) => event.stopPropagation()).fontColor(this.theme.ink)
      .backgroundColor(this.theme.surface).onChange((value: string) => {
        this.projectSubPath = value; if (this.formError) this.formError = this.validateProject();
      }).onSubmit(() => this.addProject())
    this.fieldError('PATH')
  }
  @Builder
  formPage() {
    this.heading(this.page === 'newApp' ? '新建应用' : '收藏仓库')
    Text(this.page === 'newApp' ? '先创建草稿，再描述你想要的应用。' : '从账号选择仓库，或输入公开仓库地址。收藏后可检查源码、构建和安装。')
      .fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')
    if (this.page === 'addProject') {
      Button('从代码托管账号选择仓库 ›').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
        .onClick(() => { this.publicationRepository = false; this.repositoryAppId = ''; this.page = 'repository'; }).id('repository-import-open').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Text('仓库地址').fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
      TextInput({ text: this.repository, placeholder: 'https://gitcode.com/用户名/仓库名' }).fontColor(this.theme.ink).id('project-url')
        .onTouch((event: TouchEvent) => event.stopPropagation())
        .placeholderColor(this.theme.faint).backgroundColor(this.theme.surface).onChange((value: string) => {
          this.repository = value; if (this.formError) this.formError = this.validateProject();
        })
      this.fieldError('REPOSITORY')
      Button(this.showProjectOptions ? '收起版本与目录选项' : '名称、版本与目录选项').fontSize(14).height(48)
        .fontColor(this.theme.blue).backgroundColor(this.theme.surface).id('project-options')
        .onClick(() => { this.showProjectOptions = !this.showProjectOptions; }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      if (this.showProjectOptions) { this.projectOptions() }
      Text('收藏项目，资料随更新同步 · ' + (this.projectSubPath.trim() || '仓库根目录')).fontSize(13)
        .lineHeight(20).fontColor(this.theme.secondary).width('100%')
      Button('加入收藏').width('100%').fontSize(15).height(48).fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
        .enabled(this.busy !== 'projects.add' && this.busy !== 'projects.collect').onClick(() => this.addProject()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    } else {
      TextInput({ text: this.name, placeholder: '应用名称' }).id('app-name-input').maxLength(100)
        .onTouch((event: TouchEvent) => event.stopPropagation()).fontColor(this.theme.ink)
        .backgroundColor(this.theme.surface).onChange((value: string) => { this.name = value; })
      Button('创建草稿').fontSize(14).height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
        .enabled(this.busy !== 'apps.new' && !!this.name.trim()).onClick(() => this.onRequest('apps.new', { name: this.name.trim() }))
        .id('app-create-draft').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }
    this.feedback()
  }
  @Builder
  developRequest(appId: string) {
    Column({ space: 8 }) {
      Text('描述应用需求').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      Text('交给 AI 连续处理，保留当前应用的引用、源码和执行过程。').fontSize(12).fontColor(this.theme.secondary).width('100%')
      TextArea({ text: this.developText, placeholder: '描述要制作或修改的功能…' }).height(110).width('100%')
        .onTouch((event: TouchEvent) => event.stopPropagation()).maxLength(4000)
        .fontSize(14).fontColor(this.theme.ink).placeholderColor(this.theme.faint).backgroundColor(this.theme.surface)
        .onChange((value: string) => { this.developText = value; }).id('app-develop-input')
      Button('交给 AI 继续').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
        .enabled(!!appId && this.developText.trim().length > 0 && !this.applicationPending)
        .onClick(() => { this.submittedDevelopText = this.developText; this.onRequest('apps.develop', { appId: appId, text: this.developText.trim() }); })
        .id('app-develop-submit').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      if (this.applicationPending) {
        Text('上次开发请求尚待确认；核对时沿用原请求编号。').fontSize(12).fontColor(this.theme.secondary).width('100%')
        Button('核对上次操作').width('100%').height(48).fontSize(13).fontColor(this.theme.blue)
          .backgroundColor(this.theme.surface).onClick(this.onDevelopCheck).id('app-develop-check').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
    }.width('100%').padding(12).backgroundColor(this.theme.glass).borderRadius(16)
  }

  @Builder
  sourceTechnical(commit: string, subPath: string) {
    Text(this.showSourceTechnical ? '收起技术信息  ⌃' : '技术信息  ⌄').fontSize(13)
      .fontColor(this.theme.blue).width('100%').padding({ top: 10, bottom: 10 })
      .onClick(() => { this.showSourceTechnical = !this.showSourceTechnical; }).id('source-technical-toggle')
    if (this.showSourceTechnical) {
      Column() {
        this.info('固定提交', commit || '等待获取详情')
        if (subPath) { this.info('工程子目录', subPath) }
      }.width('100%').alignItems(HorizontalAlign.Start).id('source-technical-details')
    }
  }
  @Builder
  appDetail() {
    if (this.current().library?.pending || this.appPackage && !this.appPackage.installed) {
      Column({ space: 8 }) {
        Text('制作与交付').fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
        if (this.appPackage && !this.appPackage.installed) {
          Text(this.appPackage.versionName + ' · ' + (this.appPackage.state === 'verified' ? '下载与校验完成，等待安装' : this.appPackage.state === 'failed' ? '下载未完成，可重试' : this.appPackage.state === 'paused' ? '下载已暂停，可继续' : '正在下载或校验'))
            .fontSize(13).fontColor(this.theme.secondary).width('100%')
          DownloadProgress({ received:this.appPackage.received,total:this.appPackage.bytes,state:this.appPackage.state })
          Button('查看下载与安装 ›').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(this.onDownloads).id('app-delivery-downloads')
        } else {
          Text(workspaceStateLabel(this.current().library?.stage || this.current().library?.taskState || 'queued') + '。可离开此页，稍后查看结果；不要重复提交。')
            .fontSize(13).fontColor(this.theme.secondary).width('100%')
          Button('查看制作进度 ›').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .onClick(() => this.onRequest('library.task',{taskId:this.current().library?.taskId})).id('app-delivery-task')
        }
      }.width('100%').padding(14).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(14)
    }
    if (this.current().library?.updateAvailable) {
      Button(this.current().library?.updateKind === 'source' ? '查看新源码' : '查看可用更新').width('100%').height(48)
        .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => {
          if (this.current().library?.sourceProjectId) this.onRequest('library.source', { id: this.current().library?.sourceProjectId });
          else this.onRequest('library.task', { taskId: this.current().lastTaskId });
        }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }
    Button('安装记录 ›').height(48).width('100%').fontSize(14).fontColor(this.theme.blue)
      .backgroundColor(this.theme.surface).id('app-installation-results')
      .onClick(() => { this.page = 'versions'; this.onReadVersions(false); })
      .attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    ProjectPresentation({ item: this.current(), loading: this.detailLoading, onGeometryHeight:(delta:number)=>{this.detailScroller.scrollTo({xOffset:0,yOffset:Math.max(0,this.detailScroller.currentOffset().yOffset+delta)});} })
    if (!this.isExternal()) {
      if (this.developForm) { this.developRequest(this.current().appId || this.selectedId) }
    }
  }
  @Builder
  projectDetail() {
    if (this.current().update?.status === 'available') {
      Column({ space: 10 }) {
        Text('发现新源码 ' + shortCommit(this.current().update?.commit)).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
        Text('收藏会跟随项目更新；安装前会检查当次使用的源码，已有安装保持不变。')
          .fontSize(12).lineHeight(20).fontColor(this.theme.secondary)
        Button('刷新资料').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .enabled(!this.busy).onClick(() => this.refreshDetail()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }.alignItems(HorizontalAlign.Start).width('100%').padding(14).backgroundColor(this.theme.blueTint).borderRadius(16)
    }
    ProjectPresentation({ item: this.current(), loading: this.detailLoading, onGeometryHeight:(delta:number)=>{this.detailScroller.scrollTo({xOffset:0,yOffset:Math.max(0,this.detailScroller.currentOffset().yOffset+delta)});} })
  }
  private openCommunity(mode: string): void {
    this.communityMode = mode;
    this.communityRepository = this.current().sourceRef?.repository || this.current().repository || '';
    this.communityArgs = mode === 'all' ? {} : this.isManagedApp() ? { appId: this.selectedId } : this.projectList ? { projectId: this.selectedId } : { id: this.selectedId };
    this.communityKey = 'community:' + mode + ':' + (mode === 'all' ? 'all' : this.selectedId);
    this.page = 'community';
  }
  @Builder
  externalUpdates() {
    this.heading('源码与更新')
    Text(this.current().name || '开源应用').fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
    Text('此应用来自其他开发者，更新使用原来源的固定源码，不需要重新选仓或建仓。').fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')
    this.info(this.current().library?.installation.state === 'installed' ? '已安装的源码' : '最近交付源码', shortCommit(this.appSource()?.commit || this.current().library?.sourceCommit))
    this.info('原仓库', this.appSource()?.repository || this.current().repository || '来源信息待核对')
    if (this.externalUpdateItem.id) {
      this.info('当前可用源码', shortCommit(this.externalUpdateItem.commit) + (this.externalUpdateItem.versionName ? ' · ' + this.externalUpdateItem.versionName : ''))
      Text(this.externalUpdateItem.commit === (this.appSource()?.commit || this.current().library?.sourceCommit) ? '所选源码与最近交付版本一致。' : '有不同的源码版本可检查，安装成功前当前应用保持不变。').fontSize(13).fontColor(this.theme.secondary)
    }
    Button(this.externalUpdateBusy ? '正在核对来源…' : '检查来源更新').height(48).width('100%').fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
      .enabled(!this.externalUpdateBusy).onClick(() => this.onExternalUpdate(this.appSource()?.id || this.current().library?.sourceProjectId || '', true)).id('external-source-check')
      .attributeModifier(new ActionMaterial(this.theme,14,this.fontScale))
    if (this.externalUpdateItem.id && this.externalUpdateItem.commit !== (this.appSource()?.commit || this.current().library?.sourceCommit)) {
      Button('从此源码构建安装更新').height(48).width('100%').fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
        .enabled(!this.externalUpdateBusy && !this.busy && !this.current().library?.pending).onClick(() => this.onRequest('projects.install', {id:this.externalUpdateItem.id,commit:this.externalUpdateItem.commit,prepare:true})).id('external-source-install')
        .attributeModifier(new ActionMaterial(this.theme,14,this.fontScale))
    }
    if (this.externalUpdateFeedback) { Text(this.externalUpdateFeedback).fontSize(13).lineHeight(21).fontColor(this.theme.secondary) }
    Button('查看原仓库 ↗').height(48).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
      .onClick(() => this.onOpenSource(this.appSource()?.repository || this.current().repository || ''))
    Button('浏览或导出交付版本源码 ›').height(48).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
      .onClick(() => { this.page = 'source'; this.onRequest('source.list', {appId:this.selectedId,limit:20}); })
    Button('保存到我自己的仓库 ›').height(48).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
      .onClick(() => { this.publicationRepository=false;this.repositoryAppId=this.selectedId;this.page='repository'; })
  }
  @Builder
  repositoryActions() {
    Flex({ wrap:FlexWrap.Wrap, space:{main:LengthMetrics.vp(8),cross:LengthMetrics.vp(8)} }) {
      if (this.isManagedApp()) {
        Button('源码与更新 ›').height(48).fontSize(14).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => {
            if (this.isExternal()) { this.page = 'externalUpdates'; this.onExternalUpdate(this.appSource()?.id || this.current().library?.sourceProjectId || '', false); }
            else { this.publicationRepository=false;this.repositoryAppId=this.selectedId;this.page='repository'; }
          }).id('repository-app-open').attributeModifier(new ActionMaterial(this.theme,14,this.fontScale))
        if (!this.isExternal()) {
          Button('发布与收录 ›').height(48).fontSize(14).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .onClick(() => this.openCommunity('publish')).id('publication-open').attributeModifier(new ActionMaterial(this.theme,14,this.fontScale))
        }
      }
      if (this.current().repository || this.current().sourceRef?.repository) {
        Button('提建议 ›').height(48).fontSize(14).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => this.openCommunity('feedback')).id('community-app-open').attributeModifier(new ActionMaterial(this.theme,14,this.fontScale))
      }
    }.width('100%')
  }
  @Builder
  detailMore() {
    Column({ space: 8 }) {
      if (this.current().license) { this.info('开源许可', this.current().license || '') }
      if (this.current().permissions?.length) { this.info('声明权限', this.current().permissions?.join('、') || '') }
      if (this.isManagedApp()) {
        Button('浏览与导出源码 ›').height(48).fontSize(13).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => { this.page = 'source'; this.onRequest('source.list', { appId: this.selectedId, limit: 20 }); }).id('app-source-open').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      } else {
        if (this.projectList) {
          WorkspaceInfo({ title: '源码检查', value: sourceInspectionSummary(this.projectChecks(), this.projectCommit()) })
          this.action('重新检查源码', 'projects.inspect', () => ({ id: this.selectedId }))
          Button('只做隔离构建').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .enabled(!this.busy).onClick(() => this.onBuildProject(this.selectedId)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
          Button('源码与构建记录 ›').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
            .onClick(() => { this.page = 'versions'; this.onReadVersions(true); }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }
        Button('查看源码仓库 ↗').width('100%').height(48).fontSize(14).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => this.onOpenSource(this.current().repository || '')).id('app-source-open').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
    }.width('100%').padding(14).alignItems(HorizontalAlign.Start).backgroundColor(this.theme.surface).borderRadius(14)
  }
  @Builder
  detailsPage() {
    Row({ space: 8 }) {
      Button('‹').width(48).height(48).padding(0).fontSize(28).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
        .onClick(() => this.back()).accessibilityText('返回').id('app-detail-back')
      Text('应用详情').fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).layoutWeight(1)
      if (!this.isManagedApp() && !this.projectList) {
        Button(this.current().isCollected ? '♥ 已收藏' : '♡ 收藏').height(42).fontSize(13).padding({left:10,right:10})
          .backgroundColor(this.theme.blueTint).fontColor(this.theme.blue).enabled(!this.busy)
          .accessibilityText(this.current().isCollected ? '取消收藏此应用' : '收藏此应用')
          .onClick(() => this.onRequest('catalog.favorite', {id:this.selectedId, enabled:!this.current().isCollected})).id('app-collect-top')
      }
      if (this.current().repository || this.current().sourceRef?.repository) {
        RepositoryStar({repository:this.current().repository || this.current().sourceRef?.repository || '',
          busy:this.repositoryBusy, response:this.repositoryResponse, responseContext:this.repositoryContext,
          onAccounts:()=>this.onRepositoryAccounts((this.projectList?'star-project:':'star:')+this.selectedId),
          onWeb:(url:string)=>this.onOpenSource(url),
          onRequest:(op:string,args:WorkspaceArgs,key:string)=>this.onRepositoryRequest(op,args,key,'')})
      }
    }.width('100%').padding({ top: 8 })
    AppIdentityHeader({ item: this.current(), source: !this.isManagedApp(), actionLabel: this.detailActionLabel(), actionEnabled: !this.busy,
      actionLoading: installationActionLoading(this.current(), this.detailLoading),
      onPrimary: () => this.detailPrimary(), onDeveloper: (developer: MarketDeveloper) => this.onDeveloper(developer) })
    if (!this.detailLoading && !this.current().library?.pending && this.current().library?.installation.state === 'unknown') {
      Text('无法获取安装状态，请重试').fontSize(12).fontColor(this.theme.secondary).width('100%').id('app-installation-status-error')
    }
    this.repositoryActions()
    if (this.section === 1 && this.current().itemType !== 'project') { this.appDetail() }
    else if (this.section === 2 || this.current().itemType === 'project') { this.projectDetail() }
    if (this.current().changelog || this.current().versionHistory?.length) {
      Text('更新记录').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      if (this.current().versionName && this.current().changelog) {
        Column({ space: 6 }) {
          Text('v' + this.current().versionName).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink)
          if (this.current().changelog) { Text(this.current().changelog!).fontSize(13).lineHeight(20).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice) }
        }.alignItems(HorizontalAlign.Start).width('100%').padding(14).backgroundColor(this.theme.surface).borderRadius(12)
      }
      ForEach((this.current().versionHistory || []).filter((version: WorkspaceVersion) => version.name !== this.current().versionName || !this.current().changelog), (version: WorkspaceVersion) => {
        Column({ space: 6 }) {
          Row() {
            Text('v' + version.name).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).layoutWeight(1)
            if (version.date) { Text(marketDate(version.date)).fontSize(11).fontColor(this.theme.secondary) }
          }.width('100%')
          if (version.notes) { Text(version.notes).fontSize(13).lineHeight(20).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice) }
        }.width('100%').padding(14).backgroundColor(this.theme.surface).borderRadius(12)
      })
    }
    if (this.current().publishedAt || this.current().updatedAt) {
      Row({ space: 14 }) {
        if (this.current().publishedAt) { Text('收录 ' + marketDate(this.current().publishedAt)).fontSize(11).fontColor(this.theme.secondary) }
        if (this.current().updatedAt) { Text('更新 ' + marketDate(this.current().updatedAt)).fontSize(11).fontColor(this.theme.secondary) }
      }.width('100%').padding({ left: 4, right: 4 })
    }
    if (developerOf(this.current()).id) {
      if (otherDeveloperApps(this.relatedApps, this.current()).length) {
      Row() {
        Text('开发者的更多应用').fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).layoutWeight(1)
        Button('全部 ›').height(48).fontSize(12).backgroundColor(Color.Transparent).fontColor(this.theme.blue)
          .onClick(() => this.onDeveloper(developerOf(this.current()))).id('developer-more-open')
      }.width('100%')
        Grid() {
          ForEach(otherDeveloperApps(this.relatedApps, this.current()), (item: WorkspaceItem) => {
            GridItem() { MarketCard({ onReady:()=>this.onContentReady(), item: item, section: 2, detailOnly: true, onOpenDetail: (selected: WorkspaceItem) => this.onCatalogApp(selected),
              onPrimary: (selected: WorkspaceItem) => this.onCatalogApp(selected) }) }
          }, (item: WorkspaceItem) => item.id || '')
        }.columnsTemplate(this.fontScale >= 1.45 ? '1fr 1fr' : '1fr 1fr 1fr').columnsGap(8).rowsGap(4)
          .height(this.gridHeight(otherDeveloperApps(this.relatedApps, this.current()).length)).enableScrollInteraction(false).scrollBar(BarState.Off)
      } else {
        Text('查看开发者的全部应用  ›').fontSize(14).fontColor(this.theme.blue).width('100%').padding(14)
          .backgroundColor(this.theme.surface).borderRadius(14)
          .onClick(() => this.onDeveloper(developerOf(this.current()))).id('developer-more-open')
      }
    }
    this.detailMore()
    this.feedback()
  }
  @Builder
  aboutPage() {
    this.heading('关于长庚开物')
    Image($r('app.media.banner_project')).sourceSize({width:960,height:320}).width('100%').height(118).objectFit(ImageFit.Cover).borderRadius(16)
    Text(projectContent(this.projectContentJson).title).fontSize(23).fontWeight(FontWeight.Bold).fontColor(this.theme.ink).width('100%')
    Text(projectContent(this.projectContentJson).subtitle).fontSize(14).fontColor(this.theme.secondary).width('100%')
    ForEach(projectContent(this.projectContentJson).sections, (section: ProjectSection) => {
      Column({ space: 8 }) {
        Text(section.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
        Text(section.body).fontSize(14).lineHeight(23).fontColor(this.theme.secondary).width('100%').copyOption(CopyOptions.LocalDevice)
      }.width('100%').padding(16).backgroundColor(this.theme.surface).borderRadius(14)
    })
    Row({ space: 8 }) {
      Button('访问开源仓库').fontSize(13).height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
        .onClick(() => this.onOpenSource(projectContent(this.projectContentJson).repository)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      Button('刷新内容').fontSize(13).height(48).fontColor(this.theme.blue).backgroundColor(this.theme.surface).onClick(this.onRefreshEditorial).id('project-content-refresh').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }.width('100%')
    Text(this.projectContentStale ? '当前为已保存的内容，联网后可刷新。' : '内容来自项目公开仓库，可随时刷新。').fontSize(11).fontColor(this.theme.faint).width('100%')
  }
  @Builder
  sourcePage() {
    this.heading('源码与分享')
    Text(this.isExternal() ? '查看或导出安装时的固定源码版本，需保有该仓库的读取授权。' : '浏览或导出当前应用的源码。')
      .fontSize(13).fontColor(this.theme.secondary).width('100%')
    Row({ space: 8 }) {
      Button('导出源码').height(48).layoutWeight(1).fontColor(this.theme.canvas).backgroundColor(this.theme.blue)
        .enabled(!this.sourceExportBusy && !this.sourceCleanupPending && this.busy !== 'source.export').onClick(() => this.onRequest('source.export', { appId: this.selectedId })).id('source-export')
      Button('分享源码').height(48).layoutWeight(1).fontColor(this.theme.blue).backgroundColor(Color.Transparent)
        .enabled(!this.sourceExportBusy && !this.sourceCleanupPending && this.busy !== 'source.share').onClick(() => this.onRequest('source.share', { appId: this.selectedId })).id('source-share')
    }.width('100%')
    this.feedback()
    TextInput({ text: this.path, placeholder: '源码相对路径' }).fontColor(this.theme.ink)
      .onTouch((event: TouchEvent) => event.stopPropagation())
      .placeholderColor(this.theme.faint).backgroundColor(this.theme.surface).onChange((value: string) => { this.path = value; })
    this.action('浏览目录', 'source.list', () => ({ appId: this.selectedId, path: this.path, limit: 20 }))
    ForEach(this.sourceItems, (item: WorkspaceItem, index: number) => {
      Text(item.path || item.name || '文件').fontSize(13).fontColor(this.theme.blue).width('100%').padding(8)
        .onClick(() => { this.path = item.path || item.name || ''; this.onRequest('source.read', { appId: this.selectedId, path: this.path }); })
    }, (item: WorkspaceItem, index: number) => (item.path || item.name || '') + index)
    if (this.sourceCursor) {
      Button('继续查看文件').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
        .onClick(() => this.onRequest('source.list', { appId: this.selectedId, cursor: this.sourceCursor, limit: 20 })).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    }
    this.action('查看源码', 'source.read', () => ({ appId: this.selectedId, path: this.path }))
  }
  @Builder
  installationRecord(record: InstallationRecord) {
    Column({ space: 8 }) {
      Text((record.item.kind ? taskKindLabel(record.item.kind) + ' · ' : '') +
        (record.verification ? '安装成功' : taskStatus(record.item)))
        .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      if (record.verification?.versionName || record.item.versionName) {
        Text('版本 ' + (record.verification?.versionName || record.item.versionName) +
          ((record.verification?.versionCode || record.item.versionCode) ? ' · 版本码 ' +
            (record.verification?.versionCode || record.item.versionCode) : ''))
          .fontSize(13).fontColor(this.theme.ink).width('100%').id('installation-version-' + record.key)
      }
      if (!record.verification) {
        Text(taskOutcome(record.item)).fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')
      }
      if (record.verification || localEventTime(record.item.updatedAt)) {
        Text((record.verification ? '完成时间' : '更新时间') +
          (localEventTime(record.verification?.at || record.item.updatedAt) ? ' · ' + localEventTime(record.verification?.at || record.item.updatedAt) : ''))
          .fontSize(12).fontColor(this.theme.secondary)
      }
      if (externalSource(record.verification || record.item)) {
        Text('源码版本：' + shortCommit(externalSource(record.verification || record.item)!.commit)).fontSize(12).fontColor(this.theme.secondary)
        Text(externalSource(record.verification || record.item)!.repository).fontSize(12).fontColor(this.theme.secondary).width('100%')
        Button('原仓库 ↗').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => this.onOpenSource(externalSource(record.verification || record.item)!.repository))
          .attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
      if (record.item.taskId) {
        Button('安装详情').height(48).fontSize(14).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
          .onClick(() => this.onRequest('library.task', { taskId: record.item.taskId })).id('app-installation-result-' + record.item.taskId)
          .attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding(14).backgroundColor(this.theme.surface).borderRadius(14)
      .id('installation-record-' + record.key)
  }
  @Builder
  versionsPage() {
    this.heading(this.section === 2 || this.projectList ? '旧源码与构建记录' : '安装记录')
    if (this.versionNotice) { Text(this.versionNotice).fontSize(14).fontColor(this.theme.secondary).width('100%') }
    Button('刷新记录').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
      .onClick(() => this.onReadVersions(!this.isManagedApp())).id('version-records-refresh').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
    if (this.isManagedApp()) {
      Text('最近安装记录').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
      if (this.installationNotice && (this.installationNotice !== '暂无近期安装记录' || !mergedInstallationRecords(this.installationItems, this.versionItems).length)) {
        Text(this.installationNotice).fontSize(13).fontColor(this.theme.secondary).width('100%')
      }
      ForEach(mergedInstallationRecords(this.installationItems, this.versionItems), (record: InstallationRecord) => {
        this.installationRecord(record)
      }, (record: InstallationRecord) => record.key + ':' + JSON.stringify([record.item, record.verification]))
    }
    if (!this.isManagedApp()) {
    ForEach(this.versionItems, (item: WorkspaceItem, index: number) => {
      Column({ space: 8 }) {
      if (this.section === 2 || this.projectList) { this.info('源码 ' + shortCommit(item.commit), (item.inspected ? '曾完成初检' : '无初检记录') + ' · ' + (item.built ? '构建通过 ' + (item.batchId || '') : '无成功构建') + (localEventTime(item.at) ? '\n' + localEventTime(item.at) : '')) }
      else { this.info(item.versionName || item.name || '版本记录', '安装成功' + (localEventTime(item.at) ? ' · ' + localEventTime(item.at) : '') +
        (item.versionCode ? ' · 版本码 ' + item.versionCode : '')) }
      if (externalSource(item)) {
        Row({ space: 8 }) {
          Text('开源项目来源').fontSize(14).fontColor(this.theme.ink).layoutWeight(1)
          Button('原仓库 ↗').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
            .onClick(() => this.onOpenSource(externalSource(item)!.repository)).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
        }.width('100%')
        Text(externalSource(item)!.repository + '\n源码版本：' + shortCommit(externalSource(item)!.commit)).fontSize(12).fontColor(this.theme.secondary).width('100%')
      } else if (item.origin === 'external') { this.info('开源项目来源', '来源信息待核对。') }
      }.alignItems(HorizontalAlign.Start).width('100%').padding(14).backgroundColor(this.theme.surface).borderRadius(14)
    }, (item: WorkspaceItem, index: number) => (item.taskId || item.commit || String(item.versionCode || index)))
    }
  }
  @Builder
  pullRefreshHint() {
    Row() {
      Text(this.refreshing || this.detailRefreshing ? '正在刷新…' : '下拉刷新').fontSize(11).fontColor(this.theme.secondary)
        .id('library-pull-refresh-hint')
    }.width('100%').height(36).justifyContent(FlexAlign.Center)
  }
  build() {
    if (this.page === 'community') {
      CommunityPage({ mode:this.communityMode,contextKey:this.communityKey,appName:this.communityMode === 'all' ? '' : this.current().name || '',
        repositoryUrl:this.communityRepository,sourceArgs:this.communityArgs,busy:this.repositoryContext === this.communityKey && this.repositoryBusy,
        operation:this.repositoryOperation,response:this.repositoryResponse,responseContext:this.repositoryContext,
        onBack:() => this.back(),onAccounts:() => this.onRepositoryAccounts(this.communityKey),
        onPublishSource:() => { this.publicationRepository = true; this.repositoryAppId = this.selectedId; this.page = 'repository'; },
        onRequest:(op:string,args:WorkspaceArgs,retryId:string) => this.onRepositoryRequest(op,args,this.communityKey,retryId) })
    } else if (this.page === 'repository') {
      RepositoryPage({ appId: this.repositoryAppId, publication:this.publicationRepository, contextKey:this.publicationRepository ? 'release:' + this.repositoryAppId : this.repositoryAppId,
        onPublication:() => this.openCommunity('publish'), appName: this.repositoryAppId ? this.current().name || '' : '',
        busy: this.repositoryContext === (this.publicationRepository ? 'release:' + this.repositoryAppId : this.repositoryAppId) && this.repositoryBusy, operation: this.publicationRepository ? this.repositoryOperation.replace(/repositories\.release([A-Z])/, (match: string, letter: string): string => 'repositories.' + letter.toLowerCase()) : this.repositoryOperation,
        response: this.repositoryResponse, responseContext: this.repositoryContext === (this.publicationRepository ? 'release:' + this.repositoryAppId : this.repositoryAppId) ? this.repositoryAppId : 'other',
        onBack: () => this.back(), onAccounts: () => this.onRepositoryAccounts(this.publicationRepository ? 'release:' + this.repositoryAppId : this.repositoryAppId),
        onRequest: (op: string, args: WorkspaceArgs, retryId: string) => this.onRepositoryRequest(op, args, this.publicationRepository ? 'release:' + this.repositoryAppId : this.repositoryAppId, retryId),
        onImported: (id: string) => { this.page = 'list'; this.onRequest('apps.library', { limit: 20, force: true }); },
        onTask: (id: string) => this.onRepositoryTask(id) })
    } else if (this.page === 'detail' && this.section === 3) {
      TaskRecordDetail({ task: this.selectedTask, recordId:this.selectedId,
        readScrollOffset:(key:string)=>Math.max(0,this.readPageOffset('task:'+key)),
        onScrollOffset:(key:string,value:number)=>this.onPageOffset('task:'+key,value),
        requestText: this.taskRequestText, replyText: this.taskReplyText,
        requestLoading: this.taskRequestLoading, replyLoading: this.taskReplyLoading, timelineLoading: this.taskLogsLoading, timeline: this.timelineItems,
        hasMoreLogs: this.timelineCursor > 0, connected: this.connected, feedback: this.result, busy: this.busy,
        onBack: () => this.back(), onRefresh: () => this.onRefreshTask(this.selectedId),
        onLoadMoreLogs: () => this.onRequest('tasks.timeline', { taskId: this.selectedId, beforeSeq: this.timelineCursor, order: 'desc', limit: 20 }),
        onRequest: (op: string, args: WorkspaceArgs) => this.onRequest(op, args) })
    } else if (this.page === 'ranking' || this.page === 'latest') {
      Column({ space: 8 }) {
        Column() { this.rankingHeading() }.padding(16).width('100%')
        Column() { this.windowedResults() }.layoutWeight(1).width('100%')
      }.width('100%').height('100%')
    }
    else if (this.page === 'list' || this.page === 'category') {
      ForEach([this.page + ':' + this.section.toString() + ':' + this.category], (route: string) => {
      Column() {
        Column({ space: 8 }) { this.listHeader() }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 8 })
        Refresh({ refreshing: $$this.refreshing, builder: this.pullRefreshHint }) {
          if((this.section===1||this.section===3||this.page==='category')&&this.visible().length>0) {this.windowedResults()} else {
          Scroll(this.libraryScroller) {
            Column({ space: 10 }) {
              if (this.section === 2 && this.page === 'list') { this.discoveryBanner(); this.discoveryNavigation(); this.latestPreview(); this.savedDevelopers() }
              this.results()
            }.width('100%').constraintSize({ minHeight: 360 })
              .padding({ left: 16, right: 16, bottom: 16 }).alignItems(HorizontalAlign.Start)
          }.width('100%').height('100%').align(Alignment.TopStart).scrollBar(BarState.Off)
            .initialOffset({ xOffset: 0, yOffset: this.page === 'list' ? this.listScroll : this.categoryScroll.get(this.category) || 0 })
            .onDidScroll(()=>this.recordOffset(this.page,this.libraryScroller))
            .onTouch((event:TouchEvent)=>this.pageTouched(event))
            .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true }).onReachEnd(() => this.loadNextPage())
          }
        }.refreshOffset(48).layoutWeight(1).width('100%').onRefreshing(() => {
          this.retryList();
          if (!this.connected) this.refreshing = false;
        }).id('library-refresh')
      }.width('100%').height('100%')
      }, (route: string) => route)
    } else if (this.page === 'detail') {
      Refresh({ refreshing: $$this.detailRefreshing, builder: this.pullRefreshHint }) {
        Scroll(this.detailScroller) {
          Column({ space: 10 }) { this.detailsPage() }.width('100%').padding({ left: 16, right: 16, bottom: 16 }).alignItems(HorizontalAlign.Start)
        }.width('100%').height('100%').initialOffset({xOffset:0,yOffset:this.savedOffset('detail')})
          .onDidScroll(()=>this.recordOffset('detail',this.detailScroller)).align(Alignment.TopStart).scrollBar(BarState.Off)
          .onTouch((event:TouchEvent)=>this.pageTouched(event))
      }.width('100%').height('100%').refreshOffset(48).onRefreshing(() => this.refreshDetail()).id('app-detail-refresh')
    } else {
    Scroll(this.libraryScroller) {
      Column({ space: UiLayout.section }) {
        if (this.page === 'list') { this.listHeader(); this.results() }
        else if (this.page === 'search') { this.searchPage() }
        else if (this.page === 'newApp' || this.page === 'addProject') { this.formPage() }
        else if (this.page === 'detail') { this.detailsPage() }
        else if (this.page === 'externalUpdates') { this.externalUpdates() }
        else if (this.page === 'source') { this.sourcePage() }
        else if (this.page === 'about') { this.aboutPage() }
        else if (this.page === 'categories') { this.categoryIndex() }

        else { this.versionsPage() }
      }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').initialOffset({xOffset:0,yOffset:this.savedOffset()})
      .onDidScroll(()=>this.recordOffset(this.page,this.libraryScroller)).align(Alignment.TopStart).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true }).backgroundColor(Color.Transparent).onReachEnd(() => this.loadNextPage())
      .onTouch((event:TouchEvent)=>this.pageTouched(event))
    }
  }
}
