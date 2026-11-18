import { NodeManagementService } from '../service/NodeManagementService';
import { readSavedGitAuthorization } from '../model/GitRepository';
import { ExperienceTrace } from '../service/ExperienceTrace';
import { operationFeedback } from '../model/OperationFeedback';
import { HistoryPartitions, HISTORY_PARTITIONS } from '../model/HistoryPartitions';
import { FrameCallback } from '@ohos.arkui.UIContext';
import { ExperienceMetrics } from '../model/ExperienceMetrics';
import { DownloadProgress } from '../components/DownloadProgress';
import { UiLayout } from '../components/UiLayout';
import { SecondaryPageHeader } from '../components/PrimaryPageHeader';
import { ActionMaterial } from '../components/ControlMaterial';
import { ConnectedDevice, ConnectedDevicesPayload } from '../model/ConnectedDevices';
import { ConnectedDevicesPage } from './settings/ConnectedDevicesPage';
import { common, bundleManager } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { ChatImageDraft, ChatImageReference, validImageDraft, validImageReference } from '../model/ChatAttachments';
import { ImageDrafts } from '../model/ImageDrafts';
import { ChatImagePicker } from '../service/ChatImagePicker';
import { AgentConversation, AgentItem, AgentPage, AgentSubmission } from '../model/AgentConversation';
import { StudioProject,StudioExecution,StudioPage } from '../model/StudioProjects';
import { preferences } from '@kit.ArkData';
import { CommonModifier, KeyboardAvoidMode, uiMaterial } from '@kit.ArkUI';
import { TaskNotifications } from '../service/TaskNotifications';
import { RemotePushService } from '../service/RemotePushService';
import { SourceDownload, SourceExport, SourceChunk } from '../service/SourceDownload';
import { InstallPackageService } from '../service/InstallPackageService';
import { InstallPackageItem, InstallPackageDescriptor, selectClientUpdate, compatibleCourierVersion, courierUpdateMessage, oldInstalledPackages } from '../model/InstallPackage';
import { InstallPackagesPage } from '../components/InstallPackagesPage';
import { NODE_API_BASE } from '../model/NodeManagement';
import { TunnelService, CourierCredential } from '../service/TunnelService';
import { Conversation, ChatMessage, TaskSnapshot } from '../model/Conversation';
import { AssistantSelection, AssistantTool, mergeAssistantTools } from '../model/Workspace';
import { SessionDrafts } from '../model/SessionDrafts';
import { SessionCreationGuard } from '../model/SessionCreationGuard';
import { SessionHistory } from '../model/SessionHistory';
import { compareSessions } from '../model/ChatPresentation';
import { ConversationScroll, ConversationPosition, ReadingMemory } from '../model/ConversationScroll';
import { RequestOutbox, MAX_AUTO_ATTEMPTS, MIN_RETRY_INTERVAL_MS } from '../model/RequestOutbox';
import { ApplicationOutbox } from '../model/ApplicationOutbox';
import { NotificationTarget, validNotificationTarget, normalizeNotificationTarget } from '../model/NotificationInbox';
import { notificationStatus, notificationQueueSummary, NotificationQueueStatus } from '../model/NotificationStatus';
import { NodeDescriptor, LegacyNodeData, canImportFirstNode, parseNodeDescriptor } from '../model/NodeDescriptor';
import { sendAfterPersist } from '../model/RequestOutbox';
import { parseEndpoint } from '../model/Endpoint';
import { DEFAULT_DEBUG_PORT, parseDebugPort } from '../model/DebugPort';
import { resumeSyncIsCurrent } from '../model/ConnectionPolicy';
import { Theme } from '../components/Theme';
import { LibraryCache } from '../model/LibraryCache';
import { WORKSPACE_READ_TIMEOUT_MS, readRequestSignature } from '../model/RequestPolicy';
import { MARKET_CATEGORIES } from '../model/MarketCategories';
import { MarketSection, MarketDeveloper, ContentResponse, developerOf, projectContent } from '../model/MarketEditorial';
import { LibraryRefresh, retainUnknownInstallations } from '../model/LibraryRefresh';
import { AppearanceService, AppearanceMode } from '../service/AppearanceService';
import { NativeMaterialService } from '../service/NativeMaterialService';
import { NativeTabBarItem } from '../components/NativeTabBarItem';
import { AppBackdrop } from '../components/AppBackdrop';
import { routeForNativeTab, nativeIndexForRoute, shouldOpenPrimaryTab } from '../model/TabNavigation';
import { AppearancePage } from './settings/AppearancePage';
import { NodeManagementPage } from './settings/NodeManagementPage';
import { GitAccountsPage } from './settings/GitAccountsPage';
import { CreationPage } from './CreationPage';
import { ConnectionPage, ConnectionLog } from './ConnectionPage';
import { SettingsPage } from './SettingsPage';
import { WorkspacePage } from './WorkspacePage';
import { OnboardingPage } from './OnboardingPage';
import { SplashScreen } from '../components/SplashScreen';
import { ConversationAvailability, WorkspaceModel, WorkspaceArgs, WorkspaceItem, WorkspaceResult, WorkspacePayload, PagedTaskText, workspaceStateLabel, workspaceErrorAdvice, sourceChecks, sourceInspectionSummary, canBuildSource, safeRepositoryUrl, copySessionItem } from '../model/Workspace';
import { EnrollmentResult, loadBootstrapCredential, readBootstrapTicket, removeBootstrapTicket } from '../service/BootstrapCredential';

interface RemotePushRegistrationStatus extends NotificationQueueStatus { canAttemptRemotePush?: boolean; code?: string; }
interface HistoryRequest { requestId: string; generation: number; }

class ExperienceFrame extends FrameCallback {
  private completed:()=>void;
  constructor(completed:()=>void){super();this.completed=completed;}
  onFrame(time:number):void {this.completed();}
}

@Entry
@Component
struct Index {
  @StorageProp('courierFontScale') fontScale: number = 1;
  @StorageProp('courierForeground') @Watch('foregroundChanged') appForeground: boolean = true;
  private wakeScheduled: boolean = false;
  private backgroundRevision: number = -1;
  @StorageProp('courierKeyboardVisible') keyboardVisible: boolean = false;
  private installPackages: InstallPackageService = new InstallPackageService();
  @State packageItems: InstallPackageItem[] = [];
  @State packageFocusTaskId: string = '';
  @State packageFocusRequest: number = 0;
  @StorageLink('courierPreviewGeometry') @Watch('savePreviewGeometry') previewGeometryRaw: string = '[]';
  private previewGeometryTimer:number = -1;
  private savePreviewGeometry():void {if(!this.ready)return;if(this.previewGeometryTimer>=0)clearTimeout(this.previewGeometryTimer);this.previewGeometryTimer=setTimeout(()=>{this.previewGeometryTimer=-1;void this.savePreference('previewGeometry',this.previewGeometryRaw);},300);}
  @State operationNotice: string = '';
  @State operationCode: string = '';
  @State operationDetails: boolean = false;
  @State packageFeedback: string = '';
  @State communityPending: number = -1;
  private communityPendingScope:string = '';
  @State packageCleaning: boolean = false;
  private packageCleanupOldOnly: boolean = true;
  @State packageCleanupStatus: string = '';
  @State packageCleanupFailed: string[] = [];
  private packagesInitialized: boolean = false;
  private packagePollAt: number = 0;
  private packagePollRequest: string = '';
  @State packageInstallPending: string = '';
  private packageInstallGeneration: number = 0;
  private packageInstallRequest: string = '';
  private packageAckTimer: number = -1;
  private nodeDescriptor: NodeDescriptor | undefined;
  private nodeTrustBlocked: boolean = false;
  @StorageLink('courierTheme') theme: Theme = new Theme('anime');
  @StorageLink('courierImmersiveAvailable') immersiveAvailable: boolean = false;
  @StorageLink('courierImmersiveEnabled') immersiveEnabled: boolean = true;
  @State @Watch('syncNativeTabs') currentTab: number = 2;
  private tabsController: TabsController = new TabsController();
  @State showSplash: boolean = !AppStorage.get<boolean>('courierSplashShown') && !AppStorage.get<string>('courierLaunchTask');
  private splashTimer: number = -1;
  private readonly splashMinimumDuration: number = 3000;
  private readonly splashImageLoadTimeout: number = 8000;
  private materialRefreshTimer: number = -1;
  @StorageLink('courierAppearance') appearanceMode: string = 'anime';
  @State settingsSection: string = '';
  @State connectedDevices: ConnectedDevice[] = [];
  @State deviceFeedback: string = '';
  @State deviceBusy: boolean = false;
  @State deviceCheckedAt: string = '';
  private deviceScope: string = '';
  private deviceRequest: string = '';
  private deviceTimer: number = -1;
  @State repositoryBusy: boolean = false;
  @State repositoryOperation: string = '';
  @State repositoryResponse: string = '';
  @State repositoryContext: string = '';
  private repositoryRequest: string = '';
  private repositoryTimer: number = -1;
  private gitReturnTab: number = -1;
  private gitReturnAppId: string = '';
  private settingsParents: string[] = [];
  @State settingsScroll: number = 0;
  @State settingsResult: string = '';
  @State settingsPayload: WorkspacePayload = {};
  @State environmentBusy: boolean = false;
  @State environmentElapsed: number = 0;
  @State showEnvironmentTechnical: boolean = false;
  private environmentStarted: number = 0;
  private environmentRequest: string = '';
  private readDeadlines: Map<string, number> = new Map();
  private refreshExperienceTimings():void {if(this.showEnvironmentTechnical&&this.settingsSection==='environment')this.recentReadTimings=this.experienceMetrics.summary();}
  private experienceMetrics: ExperienceMetrics = new ExperienceMetrics();
  private nativeTrace: ExperienceTrace = new ExperienceTrace();
  private requestTraces: Map<string,number> = new Map<string,number>();
  private pageBegan: number = 0;
  private pageTrace: number = 0;
  private pageOperation: string = '';
  private contentReady():void {
    if(!this.pageBegan)return;
    this.experienceMetrics.record(this.pageOperation,'layoutReady',Date.now()-this.pageBegan);
    this.pageBegan=0;this.nativeTrace.finish(this.pageTrace);
  }
  private readStarted: Map<string, number> = new Map();
  @State recentReadTimings: string[] = [];
  @State externalUpdateItem: WorkspaceItem = {};
  @State externalUpdateBusy: boolean = false;
  @State externalUpdateFeedback: string = '';
  private externalUpdateRequest: string = '';
  private externalUpdateTarget: string = '';
  @State updateCheckRequest: string = '';
  @State updateDownloadRequest: string = '';
  private updateDownloadTimer: number = -1;
  private ownBundleName: string = '';
  private updateCheckTimer: number = -1;
  private updateCheckStarted: number = 0;
  @State detailPayload: WorkspacePayload = {};
  @State selectedItem: WorkspaceItem = {};
  @State sourceItems: WorkspaceItem[] = [];
  @State sourceCursor: string = '';
  @State versionItems: WorkspaceItem[] = [];
  @State installationItems: WorkspaceItem[] = [];
  @State installationNotice: string = '';
  private installationRequest: string = '';
  private installationTarget: string = '';
  @State versionNotice: string = '';
  private versionRequest: string = '';
  private versionTarget: string = '';
  @State taskRequestText: string = '';
  @State taskReplyText: string = '';
  @State operationInFlight: string = '';
  @State sourceExportBusy: boolean = false;
  private sourceInstallExplained: boolean = false;
  @State openWorkspaceForm: string = '';
  @State childBackSignal: number = 0;
  @State primaryPageSignal: number = 0;
  @State assistantConversationOpen: boolean = false;
  @State childDepth: number = 0;
  private tasksReturnTab: number = 2;
  private tasksReturnConversation: boolean = false;
  private tasksReturnItem: WorkspaceItem = {};
  private tasksReturnProject: boolean = false;
  private taskDirectReturn: boolean = false;
  private workspacePage: string = 'list';
  private tasksReturnPage: string = 'detail';
  private settingsReturnTab: number = -1;
  private settingsReturnConversation: boolean = false;
  private settingsReturnId: string = '';
  private settingsReturnItem: WorkspaceItem = {};
  private settingsReturnProject: boolean = false;
  private settingsReturnPage: string = 'detail';
  private settingsReturnDirect: boolean = false;
  private pendingProjectBuild: string = '';
  private expectedListOperation: string = '';
  private taskListQuery: string = '';
  @State workspaceListLoading: boolean = false;
  @State workspaceReadAt: number = 0;
  @State workspaceHasCache: boolean = false;
  private workspaceListRequest: string = '';
  private appListQuery: string = '';
  private librarySearchQuery: string = '';
  @State appLibraryFilter: string = 'all';
  @State installedUpdateCount: number = 0;
  private installedUpdateScope: string = '';
  private installedUpdateRequest: string = '';
  private installedUpdateAt: number = 0;
  private catalogCategory: string = '';
  private centerInstallRequest: string = '';
  private libraryRefreshAt: number = 0;
  private libraryCache: LibraryCache = new LibraryCache();
  @State detailLoading: boolean = false;
  private detailLoadingRequest: string = '';
  @State favoriteDevelopers: MarketDeveloper[] = [];
  private savingDeveloper: boolean = false;
  @State latestPreviewItems: WorkspaceItem[] = [];
  @State latestPreviewBusy: boolean = false;
  @State latestPreviewFeedback: string = '';
  private latestPreviewRequest: string = '';
  private latestPreviewStaging: WorkspaceItem[] = [];
  @State rankingActionsReady: boolean = false;
  @State rankingItems: WorkspaceItem[] = [];
  @State rankingBusy: boolean = false;
  @State rankingFeedback: string = '';
  private rankingRequest: string = '';
  private rankingPageKey: string = '';
  private rankingKey: string = '';
  private listBundleType: string = '';
  @State rankingCursor: string = '';
  private libraryRefresh: LibraryRefresh = new LibraryRefresh();
  private libraryViewSignature: string = '';
  private libraryRefreshDeviceAvailable: boolean = true;
  private libraryCacheLoaded: boolean = false;
  private libraryCacheWrite: Promise<void> = Promise.resolve();
  private libraryCacheQueued: string | undefined;
  private libraryCacheSaved: string = '';
  private libraryCacheWriting: boolean = false;
  private libraryCacheTimer: number = -1;
  private discoveryScope: string = '';
  private libraryListTimer: number = -1;
  private libraryDisplayScope: string = '';
  private taskListState: string = '';
  @State onboardingStep: number = 0;
  @State onboardingRoute: number = 0;
  private returnToGuide: boolean = false;
  private appVersionCode: number = 0;
  @State showConnection: boolean = false;
  @State workspaceItems: WorkspaceItem[] = [];
  @State sourceCleanupPending: boolean = false;
  @State workspaceResult: string = '';
  @State workspaceCursor: string = '';
  @State selectedId: string = '';
  @State projectList: boolean = false;
  @State imageDrafts: ChatImageDraft[] = [];
  @State imagesBusy: boolean = false;
  private imageDraftStore: ImageDrafts = new ImageDrafts();
  private imageRequestId: string = '';
  private imageRequestTimer: number = -1;
  private imageResolve?: (payload: WorkspacePayload) => void;
  private imageReject?: (message: string) => void;
  @State discoverySections: MarketSection[] = [];
  @State catalogDeveloper: string = '';
  @State catalogDeveloperName: string = '';
  @State relatedApps: WorkspaceItem[] = [];
  @State installationReads: string[] = [];
  @State projectContentJson: string = '';
  @State projectContentStale: boolean = false;
  private homeStaging: Map<string, WorkspaceItem[]> = new Map();
  private relatedDeveloperId: string = '';
  @State selectedTask: WorkspaceItem = {};
  @State taskRequestLoading: boolean = false;
  @State taskReplyLoading: boolean = false;
  @State taskLogsLoading: boolean = false;
  private taskDetailContentId: string = '';
  private taskDetailReplySeq: number = 0;
  @State assistantTools: AssistantTool[] = [];
  @State assistantSelection: AssistantSelection = { toolId: '', model: '' };
  @State selectedSessionToolId: string = '';
  @State selectedSessionToolUnknown: boolean = false;
  @State sessionAvailability: ConversationAvailability = {state:'checking',label:'正在检查 AI 工具',reason:'',action:'recheck',canSend:false};
  @State blockedAgentMessage: boolean = false;
  private agentSubmissionRequests: Map<string,string> = new Map();
  @State sessionToolFilter: string = '';
  @State assistantDefaultSelection: AssistantSelection = { toolId: '', model: '' };
  @State assistantStatus: string = '';
  @State assistantBusy: boolean = false;
  @State agentPermissionMode: string = 'ask';
  @State agentPermissionBusy: boolean = false;
  private permissionModeRequest: string = '';
  private permissionModeTimer: number = -1;
  @State assistantUncertain: boolean = false;
  private assistantTimer: number = -1;
  private assistantRequest: string = '';
  private assistantStaged: AssistantTool[] = [];
  private assistantCursor: number = 0;
  @State selectedSessionId: string = 'default';
  @State selectedSessionTitle: string = '';
  private selectedSessionSeq: number = 0;
  @State selectedSessionArchived: boolean = false;
  @State showArchivedSessions: boolean = false;
  @State sessionListCursor: number = 0;
  @State sessionCreationPending: boolean = false;
  @State mentionedApp: WorkspaceItem = {};
  private mentionGeneration: number = 0;
  @State mentionApps: WorkspaceItem[] = [];
  @State mentionLoading: boolean = false;
  @State mentionTruncated: boolean = false;
  private mentionRefreshTimer: number = -1;
  private mentionCursor: number = 0;
  @State applicationPending: boolean = false;
  @State developAccepted: number = 0;
  private applicationRequestInFlight: boolean = false;
  private applicationRequestTimer: number = -1;
  private applicationOutboxReadable: boolean = true;
  private applicationOutbox: ApplicationOutbox = new ApplicationOutbox();
  @State pinnedSessionItems: WorkspaceItem[] = [];
  @State recentSessionItems: WorkspaceItem[] = [];
  @State sessionQuery: string = '';
  private sessionSearchTimer: number = -1;
  @State notificationsEnabled: boolean = false;
  @State showNotificationDetails: boolean = false;
  @State remotePushCode: string = 'PUSH_NOT_INITIALIZED';
  @State remotePushQueue: string = '';
  @State remoteUnregisterPending: boolean = false;
  private remotePush: RemotePushService = RemotePushService.getShared();
  private pendingPushToken: string = '';
  private sentPushToken: string = '';
  private pushRequestInFlight: boolean = false;
  private pushRequestTimer: number = -1;
  @State showOnboarding: boolean = false;
  private upgradeTimer: number = -1;
  @State upgradeMonitoring: boolean = false;
  private upgradeStatusPending: boolean = false;
  private upgradeInFlight: boolean = false;
  private taskNotifications: TaskNotifications = new TaskNotifications();
  private sourceDownload: SourceDownload = new SourceDownload();
  private sourceRequests: Map<string, number> = new Map();
  private sourceChunks: Map<number, SourceChunk> = new Map();
  private sourceNext: number = 0;
  private sourceTotal: number = 0;
  private sourceGeneration: number = 0;
  private sourceWriting: boolean = false;
  private sourceExportRequest: string = '';
  private requestReader: PagedTaskText = new PagedTaskText();
  private taskReadTimer: number = -1;
  private replyTaskId: string = '';
  private replyText: string = '';
  private shareExport: boolean = false;
  private sourceText: string = '';
  private sourceReadAppId: string = '';
  @State sessionItems: WorkspaceItem[] = [];
  @State sessionResult: string = '';
  @State timelineCursor: number = 0;
  @State timelineTaskId: string = '';
  @State timelineItems: WorkspaceItem[] = [];
  private workspace: WorkspaceModel = new WorkspaceModel();
  private agentConversation: AgentConversation = new AgentConversation();
  @State agentItems: AgentItem[] = [];
  @State studioProjects:StudioProject[]=[];
  @State studioExecutions:StudioExecution[]=[];
  @State studioSelectedIds:string[]=[];
  @State studioFeedback:string='';
  @State studioCapacity:number=1;
  @State studioNextCursor:string='';
  @State studioParallel:boolean=false;
  private studioDisplayScope:string='';
  private studioRequestSession:string='';
  private studioRequestId:string='';
  @State agentRunning: boolean = false;
  private agentPollId: string = '';
  private agentPollAt: number = 0;
  private agentSendAt: number = 0;
  private appAgentDraft: WorkspaceArgs | undefined;
  private appAgentTimer: number = -1;
  @State running: boolean = false;
  @State connected: boolean = false;
  @State foremanReady: boolean = false;
  @State paired: boolean = false;
  @State sessions: number = 0;
  @State @Watch('refreshVisibleMessages') messages: ChatMessage[] = [];
  @State visibleMessages: ChatMessage[] = [];
  @State historyCursor: number = 0;
  @State historyLoading: boolean = false;
  @State historyError: string = '';
  @State historyWindowShifted: boolean = false;
  @State hasNewMessages: boolean = false;
  private sessionHistory: SessionHistory = new SessionHistory();
  private conversationScroll: ConversationScroll = new ConversationScroll();
  private readingMemory: ReadingMemory = new ReadingMemory();
  private conversationRestoring: boolean = false;
  private readingKey(sessionId:string):string {return this.service.libraryScope()+'|'+sessionId;}
  private historyAnchor: string = '';
  private historyRequests: HistoryRequest[] = [];
  private historyPendingId: string = '';
  private historyTimer: number = -1;
  @State logs: ConnectionLog[] = [];
  @State @Watch('draftChanged') draft: string = '';
  private sessionDrafts: SessionDrafts = new SessionDrafts();
  private draftSessionId: string = 'default';
  private draftSaveTimer: number = -1;
  private draftLimitNotified: boolean = false;
  private sessionCreation: SessionCreationGuard = new SessionCreationGuard();
  private draftStorageReadable: boolean = false;
  @State host: string = TunnelService.CLOUD_HOST;
  @State port: string = '';
  @State debugPort: string = DEFAULT_DEBUG_PORT.toString();
  @State feedback: string = '';
  @State connectionIssue: string = '';
  @State connectionPhase: string = '';
  @State backgroundStatus: string = '';
  @State backgroundHistory: string[] = [];
  @State backgroundDiagnosticBytes: number = 0;
  @State feedbackError: boolean = false;
  @State saving: boolean = false;
  @State autoConnect: boolean = true;
  @State waiting: boolean = false;
  @State elapsed: number = 0;
  private installedBaseCommit: string = '';
  @State version: string = '';
  private service: TunnelService = TunnelService.getShared();
  private conversation: Conversation = new Conversation();
  private outbox: RequestOutbox = new RequestOutbox();
  private scroller: Scroller = new Scroller();
  private pollTimer: number = -1;
  private enrollmentTimer: number = -1;
  private enrollmentChecking: boolean = false;
  private autoTicketFingerprint: string = '';
  private alive: boolean = false;
  private ready: boolean = false;
  private startedAt: number = 0;
  private lastActivity: number = 0;
  private logSequence: number = 0;
  private persistence: Promise<void> = Promise.resolve();
  private historyPartitions: HistoryPartitions = new HistoryPartitions();
  private historySaveWriting: boolean = false;
  private historySaveTimer: number = -1;
  private agentIdlePolls: number = 0;
  @State agentHistoricalView: boolean = false;
  private secureEvents: Promise<void> = Promise.resolve();
  private taskCursor: number = 0;
  private secureEventBatch: number = 0;
  private deferredOutbox: boolean = false;
  private deferredSyncBatch: number = -1;
  private outboxRetryTimer: number = -1;
  private manualRetryRequestId: string = '';

  private context(): common.UIAbilityContext {
    const context = this.getUIContext().getHostContext();
    if (!context) throw new Error('E_UI_CONTEXT');
    return context as common.UIAbilityContext;
  }

  private clock(): string {
    const time = new Date();
    return (time.getHours() < 10 ? '0' : '') + time.getHours() + ':' +
      (time.getMinutes() < 10 ? '0' : '') + time.getMinutes();
  }

  aboutToAppear(): void {
    this.alive = true;
    if (this.showSplash) {
      AppStorage.setOrCreate('courierSplashShown', true);
      // Image completion starts the full display period; this only guards a stalled load.
      this.startSplashTimeout(this.splashImageLoadTimeout);
    }
    this.getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
    this.materialRefreshTimer = setTimeout(() => {
      if (this.alive) this.getUIContext().runScopedTask(() => NativeMaterialService.refreshAvailability());
    }, 100);
    const wake = (): void => {
      if(this.wakeScheduled)return;this.wakeScheduled=true;
      setTimeout(() => {
        this.wakeScheduled=false;
        if (this.alive) this.getUIContext().runScopedTask(() => this.consumeEvents());
      }, 0);
    };
    this.service.onWorkspace = wake;
    this.service.onChatReply = wake;
    this.service.onTask = wake;
    this.service.onContentChanged = () => this.getUIContext().runScopedTask(() => {
      this.invalidateInstalledUpdates();
      this.libraryCache.invalidate();
      this.refreshSessions();
      if (this.currentTab === 1 && !this.selectedId) this.requestWorkspace('apps.list', { query: this.appListQuery, limit: 20 });
    });
    this.service.onPairing = wake;
    this.service.onLog = wake;
    this.service.onState = wake;
    if (this.service.isConnected()) this.service.requestSync();
    this.scheduleUiPoll();
    this.enrollmentTimer = setInterval(() => { this.checkEnrollment(); }, 2000);
    this.initialize();
  }

  private foregroundChanged(): void {
    if(!this.alive)return;
    this.scheduleUiPoll();
    if(this.appForeground){this.invalidateInstalledUpdates();this.consumeEvents();this.pollAgentConversation();}
  }
  private scheduleUiPoll(): void {
    if(this.pollTimer>=0)clearTimeout(this.pollTimer);
    this.pollTimer=setTimeout(()=>{
      this.pollTimer=-1;if(!this.alive)return;
      this.consumeEvents();
      this.pollAgentConversation();
      if (this.environmentBusy) this.environmentElapsed = Math.floor((Date.now() - this.environmentStarted) / 1000);
      if (this.waiting) {
        this.elapsed = Math.floor((Date.now() - this.startedAt) / 1000);
        if (Date.now() - this.lastActivity > 120000 && this.conversation.timeout(this.conversation.activeRequestId)) {
          this.refreshMessages();
          this.service.requestSync();
        }
      }

      this.scheduleUiPoll();
    },this.appForeground?1000:5000);
  }

  aboutToDisappear(): void {
    if(this.previewGeometryTimer>=0){clearTimeout(this.previewGeometryTimer);this.previewGeometryTimer=-1;void this.savePreference('previewGeometry',this.previewGeometryRaw);}
    if(this.permissionModeTimer>=0)clearTimeout(this.permissionModeTimer);
    if(this.appAgentTimer>=0)clearTimeout(this.appAgentTimer);
    this.finishPackageInstall();
    this.finishUpdateCheck();
    if (this.repositoryTimer >= 0) clearTimeout(this.repositoryTimer);
    if (this.updateDownloadTimer >= 0) clearTimeout(this.updateDownloadTimer);
    if (this.libraryCacheTimer >= 0) clearTimeout(this.libraryCacheTimer);
    this.libraryCacheTimer = -1;
    if (this.libraryCacheLoaded) this.flushLibraryCache();
    this.failImageRequest('E_IMAGE_INTERRUPTED');
    this.readDeadlines.forEach((timer: number) => clearTimeout(timer)); this.readDeadlines.clear();
    if (this.taskReadTimer >= 0) clearTimeout(this.taskReadTimer);
    if (this.assistantTimer >= 0) clearTimeout(this.assistantTimer);
    if (this.libraryListTimer >= 0) clearTimeout(this.libraryListTimer);
    if (this.applicationRequestTimer >= 0) clearTimeout(this.applicationRequestTimer);
    if (this.pushRequestTimer >= 0) clearTimeout(this.pushRequestTimer);
    if (this.mentionRefreshTimer >= 0) clearTimeout(this.mentionRefreshTimer);
    if (this.sessionSearchTimer >= 0) clearTimeout(this.sessionSearchTimer);
    if (this.historyTimer >= 0) clearTimeout(this.historyTimer);
    if (this.draftSaveTimer >= 0) clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = -1;
    this.alive = false;
    if (this.splashTimer >= 0) clearTimeout(this.splashTimer);
    this.splashTimer = -1;
    if (this.materialRefreshTimer >= 0) clearTimeout(this.materialRefreshTimer);
    this.materialRefreshTimer = -1;
    this.stopUpgradeTimer();
    if (this.pollTimer >= 0) clearTimeout(this.pollTimer);
    this.pollTimer = -1;
    if (this.enrollmentTimer >= 0) clearInterval(this.enrollmentTimer);
    this.enrollmentTimer = -1;
    if (this.outboxRetryTimer >= 0) clearTimeout(this.outboxRetryTimer);
    this.outboxRetryTimer = -1;
    this.service.onWorkspace = undefined;
    this.service.onChatReply = undefined;
    this.service.onTask = undefined;this.service.onContentChanged = undefined;
    if (this.deviceTimer >= 0) clearTimeout(this.deviceTimer);
    this.service.onPairing = undefined;
    this.service.onLog = undefined;
    this.service.onState = undefined;
    if (this.historySaveTimer >= 0) clearTimeout(this.historySaveTimer); this.historySaveTimer = -1;
    void this.saveHistory().catch(() => {});
  }

  private async initialize(): Promise<void> {
    await this.taskNotifications.initialize(this.context());
    this.notificationsEnabled = this.taskNotifications.getEnabled();
    let imported = false;
    let ticketReady = false;
    try {
      const pref: preferences.Preferences = await preferences.getPreferences(this.context(), 'factory');
      this.projectContentJson = (await pref.get('catalogProjectContentV1', '')) as string;
      this.projectContentStale = !!this.projectContentJson;
      const descriptorRaw=await pref.get('nodeDescriptorV1','');
      if (typeof descriptorRaw!=='string') { this.nodeTrustBlocked=true; throw new Error('E_NODE_DESCRIPTOR'); }
      if (typeof descriptorRaw==='string' && descriptorRaw) {
        this.nodeTrustBlocked=true;
        this.nodeDescriptor=parseNodeDescriptor(descriptorRaw);
        this.applyNodeTrust(this.nodeDescriptor);
        this.nodeTrustBlocked=false;
      }
      const trust = await this.service.loadTrust(this.context());
      this.remoteUnregisterPending = (await pref.get('remoteUnregisterPending', false)) as boolean;
      void this.remotePush.initialize(this.context(), (token: string) => this.queuePushToken(token)).then((code: string) => {
        if (this.remotePushCode !== 'PUSH_REGISTERED') this.remotePushCode = code;
      }).catch(() => { this.remotePushCode = 'E_PUSH_INITIALIZE'; });
      this.host = (await pref.get('serverHost', trust.host)) as string;
      this.port = String(await pref.get('serverPort', trust.port));
      this.debugPort = String(await pref.get('localDebugPort', DEFAULT_DEBUG_PORT));
      this.autoConnect = (await pref.get('autoConnect', true)) as boolean;
      AppStorage.setOrCreate('libraryGrid', (await pref.get('libraryGrid', true)) as boolean);
      this.upgradeMonitoring = (await pref.get('upgradeMonitoring', false)) as boolean;
      this.selectedSessionId = (await pref.get('workspaceSessionId', 'default')) as string || 'default';
      const savedImages = (await pref.get('chatImageDraftsV1', '{"version":1,"entries":[]}')) as string;
      if (!this.imageDraftStore.restore(savedImages)) this.toast('图片草稿读取失败，原缓存文件已保留。');
      this.imageDrafts = this.imageDraftStore.get(this.selectedSessionId);
      const savedDrafts = (await pref.get('sessionDraftsV1', '{"version":1,"entries":[]}')) as string;
      if (!this.sessionDrafts.restore(savedDrafts)) {
        this.draftStorageReadable = false;
        this.toast('E_DRAFT_READ：草稿恢复失败，原记录已保留，本轮草稿无法保存。');
      } else this.draftStorageReadable = true;
      try {
        this.draftSessionId = this.selectedSessionId;
        this.draft = this.sessionDrafts.get(this.draftSessionId);
      } catch {
        this.selectedSessionId = 'default'; this.draftSessionId = 'default';
        this.draft = this.sessionDrafts.get('default');
      }
      this.selectedSessionArchived = (await pref.get('workspaceSessionArchived', false)) as boolean;
      this.showOnboarding = false;
      this.sourceInstallExplained = (await pref.get('sourceInstallExplained', false)) === true;
      this.previewGeometryRaw=(await pref.get('previewGeometry','[]')) as string;
      this.conversation.restore((await pref.get('chatHistory', '[]')) as string);
      if (!this.agentConversation.restore(String(await pref.get('agentConversationsV1', '{"version":1,"sessions":[],"pending":[]}'))))
        this.toast('会话缓存未能恢复，将从工作室重新读取。');
      this.renderAgentConversation();
      this.outbox.restore((await pref.get('requestOutbox', 'null')) as string);
      const appPendingRaw = (await pref.get('applicationOutboxV1', 'null')) as string;
      this.applicationOutbox.restore(appPendingRaw);
      this.applicationOutboxReadable = appPendingRaw === 'null' || !!this.applicationOutbox.pending;
      this.applicationPending = !!this.applicationOutbox.pending || !this.applicationOutboxReadable;
      if (this.outbox.pending) {
        const pending = this.outbox.pending;
        const recovery = this.conversation.recoverPending(pending.requestId,
          pending.text, pending.baseTaskId, this.clock());
        this.conversation.setRequestContext(pending.requestId, pending.appId || '', pending.sessionId || 'default',
          pending.kind || (pending.baseTaskId ? 'improve' : 'create'));
        if (recovery === 'terminal') this.outbox.clear(pending.requestId);
        else if (recovery === 'deferred') this.deferredOutbox = true;
      }
      const active = this.conversation.activeRequestId;
      const activeReply = this.conversation.messages.find(item => item.requestId === active && item.role === 'assistant');
      if (active && activeReply && !activeReply.taskId &&
          (activeReply.status === 'waiting' || activeReply.status === 'timeout')) {
        this.outbox.restoreUnconfirmed(active, this.conversation.requestText(active),
          this.conversation.baseTaskIdForRequest(active));
        this.startedAt = Date.now();
        this.lastActivity = this.startedAt;
        this.waiting = true;
      }
      this.service.watchRequest(this.outbox.pending?.requestId || '');
      this.messages = this.conversation.messages.slice();
      this.taskCursor = (await pref.get('taskCursor', 0)) as number;
      if (!Number.isSafeInteger(this.taskCursor) || this.taskCursor < 0) this.taskCursor = 0;
      const enrollment: EnrollmentResult = this.nodeDescriptor ? { imported: false } : await loadBootstrapCredential(this.context(), pref);
      if (this.nodeDescriptor) {
        const stored=await pref.get('courierCredential','');
        if (typeof stored==='string' && stored) {
          if ((await pref.get('nodeCredentialNodeIdV1',''))===this.nodeDescriptor.nodeId) {
            const credential=JSON.parse(stored) as CourierCredential;
            this.service.setCredential(credential);this.paired=true;
          } else {
            this.feedback='E_NODE_CREDENTIAL_SCOPE：连接凭据尚未完成保存，请在“我的工作室”重新领取。';this.feedbackError=true;
          }
        }
      }
      if (enrollment.credential) {
        this.service.setCredential(enrollment.credential);
        this.paired = true;
        this.showOnboarding = false;
      } else if (!this.nodeDescriptor) {
        const ticket = await readBootstrapTicket(this.context(), pref);
        if (ticket && !ticket.attempted) {
          ticketReady = true;
          this.autoTicketFingerprint = ticket.fingerprint;
        } else if (ticket) {
          this.feedback = 'E_TICKET_ATTEMPTED：票据已发送，请由开发机核对后重新下发。';
          this.feedbackError = true;
        }
      }
      imported = enrollment.imported;
      this.libraryCache.setScope(this.service.libraryScope());
      this.libraryCache.restore((await pref.get('libraryCacheV1', '')) as string);
      this.libraryCacheLoaded = true;
      try {
        const developers = JSON.parse(String(await pref.get('favoriteDevelopersV1','[]'))) as MarketDeveloper[];
        if (Array.isArray(developers)) this.favoriteDevelopers = developers.filter((d:MarketDeveloper)=>!!d?.id && !!d.name && d.url===d.id);
      } catch {}
      this.restoreDiscoveryCache();
      if ((this.currentTab === 1 || this.currentTab === 2) && !this.workspaceItems.length) this.restoreLibraryList(this.libraryListOp());
      this.service.setSyncCursor(this.taskCursor);
    } catch (error) {
      const message = (error as Error).message;
      this.feedback = message && (message.indexOf('E_CONFIG_TRUST') === 0 ||
        message.indexOf('E_ENROLLMENT_') === 0) ? message :
        'E_CONFIG_READ：无法读取本机配置，可重新填写并保存。';
      this.feedbackError = true;
    }
    this.ready = true;
    this.installPackages.onChanged = (items: InstallPackageItem[]) => { this.packageItems = items; };
    this.installPackages.onVerified = (item: InstallPackageItem) => this.reportPackageReady(item);
    try {
      await this.installPackages.initialize(this.context(), this.nodeDescriptor?.apiBase || NODE_API_BASE);
      this.packagesInitialized = true;
    } catch { this.toast('安装包记录未能恢复，请在安装包管理中检查。'); }
    this.consumeEvents();
    try {
      const info: bundleManager.BundleInfo = await bundleManager.getBundleInfoForSelf(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      this.version = info.versionName; this.appVersionCode = info.versionCode; this.ownBundleName = info.name;
      if (info.versionName.split('.').length === 4) {
        try {
          const raw = await this.context().resourceManager.getRawFileContent('developer-version.json');
          const record = JSON.parse(util.TextDecoder.create('utf-8').decodeToString(raw)) as WorkspaceArgs;
          this.installedBaseCommit = record.baseCommit || '';
        } catch { this.installedBaseCommit = ''; }
      }
      for (const item of this.packageItems) {
        if (item.purpose === 'courier-update' && item.bundleName === this.ownBundleName &&
            item.versionCode <= this.appVersionCode && item.state === 'verified' && item.installed !== true)
          await this.installPackages.markInstalled(item.taskId);
      }
    } catch (error) {
      this.version = '未知';
    }
    if ((this.autoConnect || imported || ticketReady) && (this.paired || ticketReady) &&
        !this.service.isRunning() && this.alive) this.connect();
  }

  private async checkEnrollment(): Promise<void> {
    if (!this.alive || !this.ready || this.paired || this.enrollmentChecking) return;
    this.enrollmentChecking = true;
    try {
      const pref = await preferences.getPreferences(this.context(), 'factory');
      const enrollment = await loadBootstrapCredential(this.context(), pref);
      if (!this.alive) return;
      if (enrollment.credential) {
        this.getUIContext().runScopedTask(() => {
          this.service.setCredential(enrollment.credential);
          this.paired = true;
          this.feedback = '';
          this.feedbackError = false;
          this.connect();
        });
        return;
      }
      const ticket = await readBootstrapTicket(this.context(), pref);
      if (ticket && ticket.attempted) {
        this.getUIContext().runScopedTask(() => {
          this.feedback = 'E_TICKET_ATTEMPTED：票据已发送，请由开发机核对后重新下发。';
          this.feedbackError = true;
        });
      } else if (ticket && ticket.fingerprint !== this.autoTicketFingerprint &&
                 !this.service.isRunning() && !this.saving) {
        this.autoTicketFingerprint = ticket.fingerprint;
        this.getUIContext().runScopedTask(() => { this.connect(); });
      }
    } catch (error) {
      const message = (error as Error).message;
      if (message && message.indexOf('E_ENROLLMENT_') === 0 && this.alive) {
        this.getUIContext().runScopedTask(() => {
          this.feedback = message;
          this.feedbackError = true;
        });
      }
    } finally {
      this.enrollmentChecking = false;
    }
  }

  private invalidateInstalledUpdates(): void {
    if (this.installedUpdateRequest) this.workspace.cancel(this.installedUpdateRequest);
    this.installedUpdateRequest = ''; this.installedUpdateAt = 0;
  }
  private refreshInstalledUpdates(): void {
    const scope = this.service.libraryScope();
    if (scope !== this.installedUpdateScope || !this.foremanReady) {
      this.invalidateInstalledUpdates(); this.installedUpdateCount = 0; this.installedUpdateScope = scope;
    }
    if (!this.ready || !this.foremanReady || !this.appForeground || !scope) return;
    const now = Date.now();
    if (this.installedUpdateRequest && now - this.installedUpdateAt >= WORKSPACE_READ_TIMEOUT_MS) {
      this.workspace.cancel(this.installedUpdateRequest); this.installedUpdateRequest = ''; this.installedUpdateCount = 0;
    }
    if (this.installedUpdateRequest || now - this.installedUpdateAt < 60000) return;
    this.installedUpdateAt = now;
    // Global count has its own channel and never inherits the visible list's filters.
    const args: WorkspaceArgs = { limit: 1 };
    this.installedUpdateRequest = this.workspace.request('apps.library', args, 'library-updates');
    if (!this.service.sendWorkspace('apps.library', args, this.installedUpdateRequest)) {
      this.workspace.cancel(this.installedUpdateRequest); this.installedUpdateRequest = '';
    }
  }
  private consumeEvents(): void {
    if (!this.alive) return;
    const appended: ConnectionLog[] = [];
    while (this.service.pendingLogs.length > 0) {
      const event = this.service.pendingLogs.shift();
      if (event) appended.push({ id: ++this.logSequence, time: this.clock(), text: event.text, ok: event.ok });
    }
    if (appended.length > 0) this.logs = [...appended.reverse(), ...this.logs].slice(0, 50);
    this.connected = this.service.isConnected();
    const wasForemanReady = this.foremanReady;
    this.foremanReady = this.service.isForemanReady();
    this.refreshInstalledUpdates();
    if (this.foremanReady && this.packagesInitialized && Date.now() - this.packagePollAt > 30000) this.refreshPackages();
    if (wasForemanReady && !this.foremanReady) {
      this.environmentBusy = false; if (this.environmentRequest) this.workspace.cancel(this.environmentRequest); this.environmentRequest = '';
      this.externalUpdateBusy = false;
      if (this.packageInstallPending) this.finishPackageInstall('连接已中断，安装包已保留。请恢复连接后，从对话或应用详情查看安装结果。');
      if (this.updateCheckRequest) {
        this.finishUpdateCheck();
        if (this.settingsSection === 'updates') this.settingsResult = '工作室连接已断开，请重连后再检查。';
      }
      this.failImageRequest('E_WORKSPACE_OFFLINE');
      this.workspaceListLoading = false; this.workspaceListRequest = '';
      if (this.detailLoadingRequest) this.workspace.cancel(this.detailLoadingRequest);
      this.detailLoading = false; this.detailLoadingRequest = '';
      this.rankingBusy = false; this.installationReads = [];
      this.latestPreviewBusy = false; this.latestPreviewRequest = '';
      this.latestPreviewFeedback = '工作室未连接，连接后可刷新。';
      if (this.taskRequestLoading || this.taskReplyLoading) this.taskDetailContentId = '';
      this.taskRequestLoading = false; this.taskReplyLoading = false; this.taskLogsLoading = false;
      this.upgradeInFlight = false; this.stopUpgradeTimer();
      this.operationInFlight = ''; this.pendingProjectBuild = ''; if (this.sourceExportBusy && !this.sourceDownload.isVerified()) void this.cancelSourceDownload('连接中断，源码下载已停止，可重新导出。');
      this.applicationRequestInFlight = false;
      if (this.applicationRequestTimer >= 0) clearTimeout(this.applicationRequestTimer);
      this.applicationRequestTimer = -1;
      this.pushRequestInFlight = false;
      if (this.pushRequestTimer >= 0) clearTimeout(this.pushRequestTimer);
      this.pushRequestTimer = -1;
      if (this.historyLoading) {
        this.historyLoading = false; this.historyPendingId = ''; this.historyError = 'E_WORKSPACE_OFFLINE';
        if (this.historyTimer >= 0) clearTimeout(this.historyTimer);
        this.historyTimer = -1;
      }
    }
    if (this.ready && !wasForemanReady && this.foremanReady) {
      if (this.remoteUnregisterPending) this.unregisterPush();
      else if (this.notificationsEnabled) {
        void this.remotePush.refresh().then((code: string) => {
          if (this.remotePushCode !== 'PUSH_REGISTERED') this.remotePushCode = code;
        }).catch(() => { this.remotePushCode = 'E_PUSH_TOKEN'; });
      }
      if (this.applicationOutbox.pending) this.retryApplication();
      this.refreshMentionApps();
      if (this.selectedSessionId) this.requestWorkspace('sessions.get', { sessionId: this.selectedSessionId });
      if (this.upgradeMonitoring) this.startUpgradeTimer();
      if (this.currentTab === 0) { this.refreshSessions(); this.assistantRequestOperation('assistant.capabilities', {}); }
      else if (this.currentTab === 1) {
        this.requestWorkspace('apps.list', { limit: 20 });
        if (this.selectedId && !this.projectList) this.requestWorkspace('apps.get', { appId: this.selectedId });
      }
      else if (this.currentTab === 2) { this.requestWorkspace('catalog.list', { limit: 20 }); this.refreshDiscovery(false); }
      else if (this.currentTab === 3) {
        this.requestWorkspace('tasks.list', { limit: 20 });
        if (this.selectedId) { this.requestWorkspace('tasks.get', { taskId: this.selectedId });
          this.requestWorkspace('tasks.timeline', { taskId: this.selectedId, limit: 20 }); }
      }
    }
    if (this.ready) {
      const gitReturn = AppStorage.get<string>('courierGitAuthorizationReturn') || '';
      if (gitReturn) { AppStorage.delete('courierGitAuthorizationReturn'); void this.resumeGitAuthorization(gitReturn); }
      const launchTarget = AppStorage.get<string>('courierLaunchTarget') || '';
      if (launchTarget) {
        AppStorage.delete('courierLaunchTarget');
        try {
          const target = JSON.parse(launchTarget) as NotificationTarget;
          if (validNotificationTarget(target)) { this.dismissSplash(); void this.openNotificationTarget(target); }
        } catch {}
      }
    }
    if (this.ready && this.foremanReady) {
      const launchTask = AppStorage.get<string>('courierLaunchTask') || '';
      if (launchTask) {
        this.dismissSplash();
        AppStorage.delete('courierLaunchTask'); AppStorage.delete('courierLaunchSession');
        this.navigateNotification({ kind: 'task', taskId: launchTask });
      }
    }
    this.paired = this.service.hasCredential();
    this.connectionIssue = this.service.getConnectionIssue();
    this.connectionPhase = this.service.getConnectionPhase();
    this.backgroundStatus = this.service.getBackgroundStatus();
    const diagnosticRevision=this.service.getBackgroundRevision();
    if(diagnosticRevision!==this.backgroundRevision){
      this.backgroundRevision=diagnosticRevision;this.backgroundHistory=this.service.getBackgroundHistory();
      this.backgroundDiagnosticBytes=this.service.getBackgroundDiagnosticBytes();
    }
    this.running = this.service.isRunning();
    this.sessions = this.service.sessionCount();
    if (!this.ready) return;
    while (this.service.pendingWorkspace.length > 0) {
      const result = this.service.pendingWorkspace.shift();
      if (result) this.receiveWorkspace(result);
    }
    if (this.service.pendingPairings.length > 0 || this.service.pendingTasks.length > 0 ||
        this.service.pendingSyncDone.length > 0 || this.service.pendingActionErrors.length > 0 ||
        this.service.pendingReplies.length > 0) this.processSecureEvents();
  }

  private processSecureEvents(): void {
    const batch = ++this.secureEventBatch;
    const pairings = this.service.pendingPairings.splice(0);
    const tasks = this.service.pendingTasks.splice(0);
    const syncs = this.service.pendingSyncDone.splice(0);
    const actionErrors = this.service.pendingActionErrors.splice(0);
    const replies = this.service.pendingReplies.splice(0);
    this.secureEvents = this.secureEvents.then(async () => {
      for (const credential of pairings) {
        let saved = false;
        try {
          const pref: preferences.Preferences = await preferences.getPreferences(this.context(), 'factory');
          await pref.put('courierCredential', JSON.stringify(credential));
          await pref.flush();
          saved = true;
          await removeBootstrapTicket(this.context());
          this.service.completePairing(credential);
          this.paired = true;
          this.feedback = '配对成功，正在验证本机身份。';
          this.feedbackError = false;
        } catch {
          this.feedback = saved ? 'E_TICKET_CLEANUP：凭证已保存，但票据清理失败；请重启后检查。' :
            'E_PAIR_SAVE：凭证未能保存在本机，连接已停止。请检查存储后重新初始化。';
          this.feedbackError = true;
          await this.service.stop(this.context());
        }
      }
      for (const task of tasks) await this.storeTask(task, batch);
      for (const error of actionErrors) {
        const pending = this.outbox.pending;
        const handled = error.action === 'resume' && error.taskId ?
          this.conversation.receiveActionError(error.taskId, error.code, error.message) :
          (error.action === 'improve' || error.action === 'chat') && error.requestId ?
            (this.conversation.receiveError(error.message, error.requestId, error.code) ||
              (pending?.requestId === error.requestId && this.conversation.rejectUnconfirmed(
                error.requestId, pending.text, pending.baseTaskId, this.clock(), error.message, error.code))) : false;
        const matchedOutbox = (error.action === 'improve' || error.action === 'chat') && pending?.requestId === error.requestId;
        if (handled || matchedOutbox) {
          if (matchedOutbox && error.requestId) {
            this.outbox.clear(error.requestId);
            this.deferredOutbox = false;
          }
          await this.saveHistory();
          this.messages = this.conversation.messages.slice();
          this.waiting = this.conversation.activeRequestId.length > 0;
          this.toast(error.code + '：' + error.message.slice(0, 100));
          this.maybeContinueDeferredOutbox(batch);
        }
      }
      for (const reply of replies) {
        const pending = this.outbox.pending;
        const handled = this.conversation.receiveError(reply.text, reply.requestId, reply.errorCode) ||
          (pending?.requestId === reply.requestId && this.conversation.rejectUnconfirmed(
            reply.requestId, pending.text, pending.baseTaskId, this.clock(), reply.text, reply.errorCode));
        if (handled || pending?.requestId === reply.requestId) {
          this.outbox.clear(reply.requestId);
          if (pending?.requestId === reply.requestId) this.deferredOutbox = false;
          if (this.manualRetryRequestId === reply.requestId) this.manualRetryRequestId = '';
          this.lastActivity = Date.now();
          await this.saveHistory();
          this.messages = this.conversation.messages.slice();
          this.waiting = this.conversation.activeRequestId.length > 0;
          this.maybeContinueDeferredOutbox(batch);
        }
      }
      for (const done of syncs) {
        if (done.offline) {
          this.feedback = 'E_EXECUTOR_OFFLINE：设备已连接，执行端暂不在线；操作会在执行端恢复后同步。';
          this.feedbackError = true;
        }
        if (resumeSyncIsCurrent(done.socketEpoch, done.recoveryEpoch, done.offline, done.online,
            this.service.getSocketEpoch(), this.service.getRecoveryEpoch(), this.service.isForemanReady()) &&
            this.conversation.confirmResumeSync(this.conversation.recoverableResumeAttempts(done.recoveryEpoch))) {
          this.messages = this.conversation.messages.slice();
          await this.saveHistory();
        }
        if (this.service.isForemanReady()) await this.retryOutboxAfterSync(batch);
      }
    }).catch(() => {
      this.feedback = 'E_TASK_SAVE：操作进度未能保存，已停止确认。请检查本机存储。';
      this.feedbackError = true;
    });
  }

  private async storeTask(task: TaskSnapshot, batch: number): Promise<void> {
    await this.persistence;
    const previous = this.conversation.serialize();
    const previousOutbox = this.outbox.serialize();
    const previousActive = this.conversation.activeRequestId;
    const changed = this.conversation.applyTask(task, this.clock());
    if (!changed) {
      if (task.seq <= this.taskCursor) { this.service.acknowledge(this.taskCursor); return; }
      throw new Error('E_TASK_FORMAT');
    }
    try {
      this.outbox.clear(task.requestId);
      if (!this.outbox.pending) this.deferredOutbox = false;
      if (this.manualRetryRequestId === task.requestId) this.manualRetryRequestId = '';
      const nextCursor = Math.max(this.taskCursor, task.seq);
      const pref: preferences.Preferences = await preferences.getPreferences(this.context(), 'factory');
      await pref.put('chatHistory', this.conversation.serialize());
      await pref.put('requestOutbox', this.outbox.serialize());
      await pref.put('taskCursor', nextCursor);
      await pref.flush();
      this.taskCursor = nextCursor;
      this.service.setSyncCursor(this.taskCursor);
      this.service.acknowledge(this.taskCursor);
      if (task.state === 'succeeded' && this.packagesInitialized) void this.installPackages.markInstalled(task.taskId).catch(() => {});
      if ((!task.originDeviceId || task.originDeviceId === this.service.getClientDeviceId()) && !(task.kind === 'chat' && task.sessionId && this.conversation.isSessionDeleted(task.sessionId))) {
        const viewed = task.kind === 'chat' && !!task.sessionId && task.sessionId === this.selectedSessionId &&
          this.currentTab === 0 && this.childDepth > 0 && !this.showSplash && !this.conversationScroll.browsing &&
          AppStorage.get<boolean>('courierForeground') === true;
        this.taskNotifications.notify(this.context(), task, viewed).catch(() => {});
      }
      this.messages = this.conversation.messages.slice();
      this.waiting = this.conversation.activeRequestId.length > 0;
      if (task.kind === 'chat' && task.sessionId === this.selectedSessionId &&
          ['succeeded', 'failed', 'interrupted', 'cancelled'].indexOf(task.state) >= 0) {
        this.conversationScroll.incoming(); this.hasNewMessages = this.conversationScroll.hasNew;
        this.requestWorkspace('sessions.get', { sessionId: task.sessionId });
        this.refreshSessions();
      }
      if (task.kind !== 'chat') {
        if (['succeeded','failed','cancelled','interrupted'].includes(task.state)) this.invalidateInstalledUpdates();
        this.libraryCache.invalidate('apps.library'); this.libraryCache.invalidate('catalog.list'); this.libraryCache.invalidate('catalog.home');
        if (this.sessionHistory.applyOperation(task)) this.refreshVisibleMessages();
        if (this.mentionRefreshTimer >= 0) clearTimeout(this.mentionRefreshTimer);
        this.mentionRefreshTimer = setTimeout(() => { this.mentionRefreshTimer = -1; this.refreshMentionApps(); }, 700);
        if ((this.currentTab === 2 || (this.currentTab === 1 && this.projectList && !!this.selectedId)) &&
            (Date.now() - this.libraryRefreshAt > 1800 || ['succeeded','failed','cancelled','interrupted'].indexOf(task.state) >= 0)) {
          this.libraryRefreshAt = Date.now();
          if (this.currentTab === 2) { this.requestWorkspace('catalog.list', { limit: 20 });
            if (['succeeded','failed','cancelled','interrupted'].indexOf(task.state) >= 0) this.refreshDiscovery(false); }
          if (this.selectedId) this.requestWorkspace(this.projectList ? 'projects.get' : 'catalog.get', { id: this.selectedId });
        }
        if (this.currentTab === 1 && !this.selectedId) this.requestWorkspace('apps.list', { query: this.appListQuery, limit: 20 });
        if (this.currentTab === 1 && !this.projectList && this.selectedId === task.appId) this.requestWorkspace('apps.get', { appId: this.selectedId });
      }
      if (this.currentTab === 3) {
        this.requestWorkspace('tasks.list', { query: this.taskListQuery, state: this.taskListState, limit: 20 });
        if (this.selectedId === task.taskId) {
          this.requestWorkspace('tasks.get', { taskId: task.taskId });
          this.requestWorkspace('tasks.timeline', { taskId: task.taskId, limit: 20 });
        }
      }
      if (previousActive === task.requestId && !this.conversation.activeRequestId) {
        this.maybeContinueDeferredOutbox(batch);
      }
    } catch {
      this.conversation.restore(previous);
      this.outbox.restore(previousOutbox);
      this.messages = this.conversation.messages.slice();
      throw new Error('E_TASK_SAVE');
    }
  }

  private refreshMessages(): void {
    this.messages = this.conversation.messages.slice();
    this.waiting = this.conversation.activeRequestId.length > 0;
    this.persistHistory();
  }

  private scrollToLatest(): void {
    if(this.conversationScroll.browsing||this.conversationRestoring)return;
    if (this.currentTab === 0 && (this.agentItems.length > 0 || this.visibleMessages.length > 0)) {
      const sessionId = this.selectedSessionId;
      this.readingMemory.follow(this.readingKey(sessionId));
      setTimeout(() => { if (this.alive && this.currentTab === 0 && this.assistantConversationOpen&&
        !this.conversationScroll.browsing&&!this.conversationRestoring&&this.selectedSessionId === sessionId)
        this.scroller.scrollEdge(Edge.Bottom); }, 100);
    }
  }
  private changeAgentPermissionMode(mode:string):void {
    if(this.agentPermissionBusy||!this.selectedSessionId||!['ask','auto','full'].includes(mode))return;
    const id=this.requestWorkspace('conversation.configure',{sessionId:this.selectedSessionId,permissionMode:mode},'conversation-control');
    if(!id){this.toast('工作室未连接，权限设置尚未更改。');return;}
    this.permissionModeRequest=id;this.agentPermissionBusy=true;
    this.permissionModeTimer=setTimeout(()=>{
      if(this.permissionModeRequest!==id)return;
      this.workspace.cancel(id);this.permissionModeRequest='';this.agentPermissionBusy=false;
      this.toast('权限设置回执超时，正在重新读取工作室状态。');
      this.requestWorkspace('sessions.get',{sessionId:this.selectedSessionId});
    },20000);
  }

  private settingsOperation(op: string): boolean {
    return op.indexOf('courier.') === 0 || op.indexOf('environment.') === 0;
  }
  private visibleOperation(op: string): boolean {
    if (op === 'apps.open' && this.currentTab === 3) return true;
    if (op.indexOf('apps.') === 0 || op.indexOf('source.') === 0) return this.currentTab === 1;
    if (op.indexOf('catalog.') === 0) return this.currentTab === 2 || this.currentTab === 1;
    if (op.indexOf('projects.') === 0) return this.currentTab === 1 || this.currentTab === 2;
    if (op.indexOf('tasks.') === 0) return this.currentTab === 3 || this.currentTab === 0;
    return op.indexOf('sessions.') === 0 && this.currentTab === 0;
  }
  private operationFeedback(op: string, value: string): void {
    if (op === 'apps.versions' || op === 'projects.history') return;
    if (this.settingsOperation(op)) {
      if (this.settingsSection === (op === 'environment.check' ? 'environment' : 'updates') ||
        (op === 'environment.check' && this.showOnboarding)) this.settingsResult = value;
    }
    else if (this.visibleOperation(op)) this.workspaceResult = value;
  }
  private finishUpdateCheck(): void {
    if (this.updateCheckTimer >= 0) clearTimeout(this.updateCheckTimer);
    this.updateCheckTimer = -1;
    if (this.updateCheckRequest) this.workspace.cancel(this.updateCheckRequest);
    this.updateCheckRequest = '';
  }
  private checkCourierUpdate(): void {
    if (this.updateCheckRequest) return;
    this.updateCheckStarted = Date.now();
    const id = this.requestWorkspace('courier.check', { version: this.version, commit: this.installedBaseCommit });
    if (!id) return;
    this.updateCheckRequest = id;
    this.updateCheckTimer = setTimeout(() => {
      this.finishUpdateCheck();
      if (this.settingsSection === 'updates') this.settingsResult = '检查超时，请重试。';
    }, 20000);
  }
  private async resumeGitAuthorization(id: string): Promise<void> {
    try {
      const pref=await preferences.getPreferences(this.context(),'factory');
      const node: NodeManagementService=new NodeManagementService(pref);
      if(!await node.load())return;
      const raw=await pref.get('gitAuthorizationV2','');
      const saved=typeof raw==='string'?readSavedGitAuthorization(raw,node.gitAuthorizationScope()):undefined;
      if(!saved || saved.platform!=='github' || saved.returnTo!=='app' || saved.id!==id)return;
      this.dismissSplash();
      AppStorage.setOrCreate('courierGitAuthorizationRecheck',(AppStorage.get<number>('courierGitAuthorizationRecheck')||0)+1);
      if(this.currentTab!==4 || this.settingsSection!=='git-accounts')this.openSettings('git-accounts');
    } catch { this.toast('授权结果尚未核对，请在代码托管账号页刷新。'); }
  }

  private openSettings(section: string): void {
    this.packageFocusTaskId='';
    if(this.currentTab!==4) {
      this.settingsReturnTab=this.currentTab;this.settingsReturnConversation=this.assistantConversationOpen;
      this.settingsReturnId=this.selectedId;this.settingsReturnItem=this.selectedItem;this.settingsReturnProject=this.projectList;
      this.settingsReturnPage=this.workspacePage;this.settingsReturnDirect=this.taskDirectReturn;
    }
    this.finishUpdateCheck();
    this.getUIContext().runScopedTask(() => NativeMaterialService.refreshAvailability());
    this.currentTab = 4; this.settingsSection = section; this.settingsResult = ''; this.settingsPayload = {};
    this.showConnection = section === 'connection';
    if (section === 'guide') this.showOnboarding = true;
    if (section === 'environment') this.requestWorkspace('environment.check', {});
    if (section === 'updates') this.checkCourierUpdate();
    if (section === 'devices') this.refreshDevices();
    if (section === 'packages') this.refreshPackages(true);
  }
  private openNestedSettings(section: string): void {
    if (this.settingsSection && this.settingsSection !== section) this.settingsParents.push(this.settingsSection);
    this.openSettings(section);
  }
  private refreshDevices(removeId: string = ''): void {
    if (this.deviceBusy) return;
    const scope = this.service.libraryScope();
    if (scope !== this.deviceScope) { this.deviceScope = scope; this.connectedDevices = []; this.deviceCheckedAt = ''; }
    if (!this.service.isConnected()) { this.deviceFeedback = '工作室未连接，请连接后重试。'; return; }
    this.deviceFeedback = ''; this.deviceBusy = true;
    this.deviceRequest = this.requestWorkspace(removeId ? 'devices.remove' : 'devices.list', removeId ? { deviceId: removeId } : {}, 'devices');
    this.deviceTimer = setTimeout(() => { this.deviceBusy = false; this.deviceFeedback = '设备状态尚未确认，请刷新后重试。'; }, 15000);
  }
  private refreshPackages(force: boolean = false): void {
    if (!this.packagesInitialized || !this.foremanReady) {
      if (force) this.packageFeedback = !this.packagesInitialized ? '安装包记录未能恢复，请重新打开应用后重试。' : '当前离线，已有安装包已保留。连接工作室后可获取新包。';
      return;
    }
    if (this.packagePollRequest && Date.now() - this.packagePollAt < 20000) return;
    if (!force && Date.now() - this.packagePollAt < 30000) return;
    this.packagePollAt = Date.now();
    this.packagePollRequest = this.requestWorkspace('packages.pending', {}, 'packages');
    if (!this.packagePollRequest) this.packageFeedback = '请求未发送，请检查工作室连接。';
  }
  private reportPackageReady(item: InstallPackageItem): void {
    if (item.purpose === 'courier-update') {
      if (item.versionCode > this.appVersionCode && this.settingsSection === 'updates')
        this.settingsResult = '';
      return;
    }
    if (!this.foremanReady) return;
    this.requestWorkspace('packages.ready', { taskId: item.taskId, packageId: item.packageId,
      sha256: item.sha256, bytes: item.bytes }, 'packages');
  }
  private finishPackageInstall(message: string = ''): void {
    if (this.packageAckTimer >= 0) clearTimeout(this.packageAckTimer);
    this.packageInstallGeneration++;
    this.packageAckTimer = -1; this.packageInstallPending = ''; this.packageInstallRequest = '';
    if (message) this.packageFeedback = message;
  }
  private async receivePackage(descriptor: InstallPackageDescriptor, manual: boolean = false): Promise<void> {
    try {
      const known = this.packageItems.find((item: InstallPackageItem) => item.packageId === descriptor.packageId);
      if (known?.state === 'verified' && known.sha256 === descriptor.sha256 && known.bytes === descriptor.bytes) {
        this.reportPackageReady(known); return;
      }
      await this.installPackages.enqueue(descriptor, manual);
    }
    catch (error) {
      const message = (error as Error).message;
      this.packageFeedback = (/^E_[A-Z0-9_]{1,80}$/.test(message) ? message : 'E_DOWNLOAD_START') + '：下载未开始，请刷新授权后重试。';
      if (descriptor.purpose === 'courier-update') this.settingsResult = this.packageFeedback;
    }
  }
  private async cleanPackages(ids: string[], oldOnly: boolean = true): Promise<void> {
    if(this.packageCleaning)return;
    this.packageCleaning=true;this.packageCleanupOldOnly=oldOnly;this.packageCleanupFailed=[];
    const selected=Array.from(new Set(ids)),failed:string[]=[];let done=0,bytes=0;
    try {
      for(let index=0;index<selected.length;index++) {
        const id=selected[index];this.packageCleanupStatus='正在清理 '+(index+1)+' / '+selected.length+'，可离开此页。';
        if(this.packageInstallPending===id || oldOnly&&!oldInstalledPackages(this.installPackages.list(),this.ownBundleName,this.appVersionCode).some((p:InstallPackageItem)=>p.packageId===id))continue;
        try{bytes+=await this.installPackages.remove(id);done++;}
        catch(error){failed.push(id);const code=(error as Error).message;this.packageFeedback=code==='E_DOWNLOAD_TASK_SERVICE'?'系统下载服务暂不可用，正在下载的文件已保留；可稍后重试。':code==='E_DOWNLOAD_STATE'?'清理记录暂未保存，请检查本机空间后重试；已完成的删除不会自动重新下载。':code==='E_DOWNLOAD_DELETE'?'文件未能删除，已保留记录；请稍后重试。':'此安装包暂未清理，已保留记录（'+(/^E_[A-Z0-9_]+$/.test(code)?code:'E_DOWNLOAD_REMOVE')+'）。';}
      }
      this.packageCleanupFailed=failed;
      this.packageCleanupStatus='已清理 '+done+' 份，释放 '+(bytes/1048576).toFixed(1)+' MB'+(failed.length?'；'+failed.length+' 份未完成，可重试。':'。');
      if(!failed.length)this.packageFeedback='';
    } finally {this.packageCleaning=false;}
  }
  private async packageAction(action: string, id: string): Promise<void> {
    if(this.packageCleaning && action!=='remove')return;
    let generation = -1;
    try {
      if (action === 'pause') await this.installPackages.pause(id);
      else if (action === 'resume') await this.installPackages.resume(id);
      else if (action === 'remove') {
        if (this.packageInstallPending === id) { this.toast('正在提交安装，请稍后清理。'); return; }
        await this.cleanPackages([id],false);
      } else if (action === 'retry') {
        const item = this.packageItems.find((entry: InstallPackageItem) => entry.packageId === id);
        if (item) {
          try { await this.installPackages.retry(id); }
          catch {
            if (item.purpose === 'courier-update') this.prepareClientUpdate();
            else this.requestWorkspace('packages.prepare', { taskId: item.taskId }, 'packages-manual');
          }
        }
      } else if (action === 'install') {
        if (this.packageInstallPending) { this.toast('正在处理另一项安装，请稍候。'); return; }
        if (!this.foremanReady) { this.toast('请先连接工作室，安装包会保留在手机上。'); return; }
        this.packageInstallPending = id;
        generation = ++this.packageInstallGeneration;
        const item = await this.installPackages.verifyForInstall(id);
        if (generation !== this.packageInstallGeneration) return;
        if (item.purpose === 'courier-update') {
          this.finishPackageInstall();
          if (item.bundleName !== this.ownBundleName) { this.toast('此更新包与当前应用不匹配。'); return; }
          if (!compatibleCourierVersion(this.version,item.versionName)) { this.toast('请使用基于当前源码合并构建的后续版本。'); return; }
          if (item.versionCode <= this.appVersionCode) { this.toast('当前版本已相同或更新，无需安装。'); return; }
          if (this.upgradeMonitoring) { this.toast('请先核对上次升级状态。'); return; }
          this.requestWorkspace('courier.installUpdate', { packageId: id });
          return;
        }
        this.packageFeedback = '正在提交安装，请稍候…';
        this.packageInstallRequest = this.requestWorkspace('packages.ready', {
          taskId:item.taskId,packageId:id,sha256:item.sha256,bytes:item.bytes
        },'package-install');
        if (!this.packageInstallRequest) { this.finishPackageInstall('未能发送安装请求，请检查工作室连接。'); return; }
        this.packageAckTimer = setTimeout(() => {
          if (generation === this.packageInstallGeneration) this.finishPackageInstall('尚未收到安装回执，请从对话或应用详情查看安装结果，避免重复安装。');
        }, 20000);
      }
    } catch (error) {
      if(action==='install') {
        if (generation!==this.packageInstallGeneration) return;
        this.finishPackageInstall();
      }
      if (action === 'resume' && (error as Error).message === 'E_DOWNLOAD_REAUTHORIZE' && this.foremanReady) {
        const item = this.packageItems.find((entry: InstallPackageItem) => entry.packageId === id);
        if (item?.purpose === 'courier-update') this.prepareClientUpdate();
        else if (item) this.requestWorkspace('packages.prepare', { taskId: item.taskId }, 'packages-manual');
      } else this.toast('操作未完成，请检查安装包状态后重试。');
    }
  }
  private openTaskPackage(taskId: string): void {
    this.openSettings('packages');
    this.packageFocusTaskId=taskId;this.packageFocusRequest++;
    if (taskId && this.foremanReady) this.requestWorkspace('packages.prepare', { taskId: taskId }, 'packages-manual');
  }
  private openAppPackages(appId:string):void {
    const item=this.packageItems.filter((p:InstallPackageItem)=>p.appId===appId)
      .sort((a:InstallPackageItem,b:InstallPackageItem)=>b.versionCode-a.versionCode||(b.createdAt||0)-(a.createdAt||0))[0];
    if(item)this.openTaskPackage(item.taskId);else this.openSettings('packages');
  }
  private rememberTasksReturn(): void {
    if (this.currentTab === 3) return;
    this.tasksReturnTab = this.currentTab;
    this.tasksReturnConversation = this.currentTab === 0 && this.assistantConversationOpen;
    this.tasksReturnItem = this.selectedId && (this.currentTab === 1 || this.currentTab === 2) ? this.selectedItem : {};
    this.tasksReturnProject = this.projectList;
    this.tasksReturnPage=this.workspacePage;
  }
  private returnFromTasks(): void {
    const item = this.tasksReturnItem, project = this.tasksReturnProject;
    this.showTab(this.tasksReturnTab, this.tasksReturnTab === 0 && this.tasksReturnConversation);
    if (item.appId || item.projectId || item.id) {
      this.projectList = project; this.selectWorkspace(item);
      this.restoreWorkspacePage(this.tasksReturnPage);
    }
    this.tasksReturnItem = {};
  }
  private restoreWorkspacePage(page:string):void {
    if(page==='versions') {this.openWorkspaceForm='versions';this.readVersionRecords(this.projectList);}
    else if(page==='source') {this.openWorkspaceForm='source';this.requestWorkspace('source.list',{appId:this.selectedId,limit:20});}
    else if(page==='repository')this.openWorkspaceForm='repository:'+this.selectedId;
  }
  private openTasks(): void {
    if (this.currentTab !== 3) this.rememberTasksReturn();
    this.showTab(3);
  }
  private closeWorkspaceDetail(): void {
    if (this.currentTab === 3 && this.taskDirectReturn) { this.returnFromTasks(); return; }
    this.taskDetailContentId = ''; this.taskDetailReplySeq = 0; this.taskRequestLoading = false; this.taskReplyLoading = false; this.taskLogsLoading = false;
    this.requestReader.clear(); this.replyTaskId = ''; this.replyText = '';
    this.selectedId = ''; this.selectedItem = {}; this.selectedTask = {};
    this.workspaceResult = ''; this.detailPayload = {}; this.openWorkspaceForm = '';
    this.sourceItems = []; this.sourceCursor = ''; this.versionItems = []; this.taskRequestText = ''; this.taskReplyText = '';
  }
  private readExternalUpdate(id: string, force: boolean): void {
    if (!id || this.externalUpdateBusy && this.externalUpdateTarget === id) return;
    if (this.externalUpdateRequest) this.workspace.cancel(this.externalUpdateRequest);
    this.externalUpdateTarget = id;
    if (this.externalUpdateItem.id !== id) this.externalUpdateItem = {};
    this.externalUpdateFeedback = '正在核对来源版本…'; this.externalUpdateBusy = true;
    this.externalUpdateRequest = this.requestWorkspace(force ? 'projects.refresh' : 'projects.get', { id: id }, 'external-update');
    if (!this.externalUpdateRequest) { this.externalUpdateBusy = false; this.externalUpdateFeedback = '请连接工作室后检查来源更新。'; }
  }
  private buildProject(id: string): void {
    if (!id || this.operationInFlight) { this.toast('已有操作正在进行，请等待结果。'); return; }
    this.pendingProjectBuild = id;
    this.requestWorkspace('projects.inspect', { id: id });
  }
  private async changeAppearance(mode: AppearanceMode): Promise<void> {
    if (!await AppearanceService.getShared().setMode(mode)) this.toast('E_APPEARANCE_SAVE：外观未能保存，请重试。');
  }
  private async toggleNotifications(): Promise<void> {
    if (this.notificationsEnabled) {
      const code = await this.remotePush.disable();
      this.remotePushCode = code;
      if (code !== 'PUSH_DISABLED') this.toast(code + '：本机偏好未保存，请稍后重试关闭。');
      this.pendingPushToken = '';
      this.sentPushToken = '';
      this.remoteUnregisterPending = true;
      try {
        const pref = await preferences.getPreferences(this.context(), 'factory');
        await pref.put('remoteUnregisterPending', true); await pref.flush();
      } catch { this.toast('E_PUSH_PREFERENCE_WRITE：关闭状态未能保存，请重试。'); }
      try { await this.taskNotifications.disable(this.context()); this.notificationsEnabled = false; }
      catch { this.toast('E_NOTIFICATION_SAVE：本机通知设置未保存，请重试。'); }
      this.unregisterPush();
    } else {
      if (!await this.taskNotifications.enable(this.context())) {
        this.toast('E_NOTIFICATION_PERMISSION：通知未启用，可在系统设置中调整。'); return;
      }
      this.notificationsEnabled = true;
      const code = await this.remotePush.enable();
      if (this.remotePushCode !== 'PUSH_REGISTERED') this.remotePushCode = code;
      if (this.remoteUnregisterPending) this.unregisterPush();
    }
  }

  private queuePushToken(token: string): void {
    if (!this.notificationsEnabled || !token) return;
    this.pendingPushToken = token;
    if (this.remoteUnregisterPending) this.unregisterPush();
    else this.registerPush();
  }
  private registerPush(): void {
    if (!this.foremanReady || this.pushRequestInFlight || !this.notificationsEnabled ||
        this.remoteUnregisterPending || !this.pendingPushToken) return;
    const args: WorkspaceArgs = { pushToken: this.pendingPushToken, enabled: true };
    this.sentPushToken = this.pendingPushToken;
    const id = this.workspace.request('notifications.register', args, 'push');
    try { this.pushRequestInFlight = this.service.sendWorkspace('notifications.register', args, id); }
    catch { this.pushRequestInFlight = false; }
    if (!this.pushRequestInFlight) { this.workspace.cancel(id); this.remotePushCode = 'E_PUSH_REGISTER_SEND'; }
    else this.watchPushRequest();
  }
  private unregisterPush(): void {
    if (!this.foremanReady || this.pushRequestInFlight || !this.remoteUnregisterPending) return;
    const args: WorkspaceArgs = {};
    const id = this.workspace.request('notifications.unregister', args, 'push');
    try { this.pushRequestInFlight = this.service.sendWorkspace('notifications.unregister', args, id); }
    catch { this.pushRequestInFlight = false; }
    if (!this.pushRequestInFlight) { this.workspace.cancel(id); this.remotePushCode = 'E_PUSH_UNREGISTER_SEND'; }
    else this.watchPushRequest();
  }
  private checkPushStatus(): void {
    if (!this.foremanReady) { this.toast('E_WORKSPACE_OFFLINE：连接工作室后可检查云端通知。'); return; }
    if (this.pushRequestInFlight || this.remoteUnregisterPending) return;
    const args: WorkspaceArgs = {};
    const id = this.workspace.request('notifications.status', args, 'push');
    try { this.pushRequestInFlight = this.service.sendWorkspace('notifications.status', args, id); }
    catch { this.pushRequestInFlight = false; }
    if (!this.pushRequestInFlight) { this.workspace.cancel(id); this.remotePushCode = 'E_PUSH_STATUS_SEND'; }
    else this.watchPushRequest('E_PUSH_STATUS_WAIT');
  }
  private watchPushRequest(waitCode: string = 'E_PUSH_REGISTER_WAIT'): void {
    if (this.pushRequestTimer >= 0) clearTimeout(this.pushRequestTimer);
    this.pushRequestTimer = setTimeout(() => {
      this.pushRequestTimer = -1; this.pushRequestInFlight = false;
      this.remotePushCode = this.remoteUnregisterPending ? 'E_PUSH_UNREGISTER_WAIT' : waitCode;
    }, 15000);
  }
  private async finishPushRequest(result: WorkspaceResult): Promise<void> {
    this.pushRequestInFlight = false;
    if (this.pushRequestTimer >= 0) clearTimeout(this.pushRequestTimer);
    this.pushRequestTimer = -1;
    if (!result.ok) {
      this.remotePushCode = result.error?.code && /^E_[A-Z0-9_]+$/.test(result.error.code) ? result.error.code : 'E_PUSH_REGISTER';
      if (this.remoteUnregisterPending && result.op === 'notifications.register') this.unregisterPush();
      return;
    }
    if (result.op === 'notifications.unregister') {
      this.remotePushQueue = '';
      try {
        const pref = await preferences.getPreferences(this.context(), 'factory');
        await pref.put('remoteUnregisterPending', false); await pref.flush();
        this.remoteUnregisterPending = false;
      } catch { this.remotePushCode = 'E_PUSH_PREFERENCE_WRITE'; return; }
      if (this.notificationsEnabled && this.pendingPushToken) this.registerPush();
      else this.remotePushCode = 'PUSH_DISABLED';
    } else if (result.op === 'notifications.register' || result.op === 'notifications.status') {
      if (this.remoteUnregisterPending) { this.unregisterPush(); return; }
      if (this.notificationsEnabled && this.pendingPushToken !== this.sentPushToken) { this.registerPush(); return; }
      try {
        const status = JSON.parse(result.data || '{}') as RemotePushRegistrationStatus;
        const queueSummary = notificationQueueSummary(status);
        this.remotePushQueue = queueSummary ? '最近检查（' + this.clock() + '）：' + queueSummary : '';
        this.remotePushCode = status.canAttemptRemotePush === true ? 'PUSH_REGISTERED' :
          (status.code && /^E_[A-Z0-9_]+$/.test(status.code) ? status.code : 'E_PUSH_UNAVAILABLE');
      } catch { this.remotePushCode = 'E_PUSH_RESPONSE'; }
    }
  }
  private confirmUnpair(): void {
    this.getUIContext().getPromptAction().showDialog({ title: '解除设备配对？',
      message: '清除本机连接和管理授权，保留应用与账号内容。再次接入时需重新申请并由工作室管理员批准。云端接入记录须在“接入设备管理”中移除。',
      buttons: [{ text: '保留', color: this.theme.secondary }, { text: '解除', color: this.theme.red }]
    }).then(result => { if (result.index === 1) this.unpair(); }).catch(() => {});
  }

  private refreshSessions(): void {
    if (this.sessionSearchTimer >= 0) clearTimeout(this.sessionSearchTimer);
    this.sessionSearchTimer = -1;
    this.pinnedSessionItems = []; this.recentSessionItems = []; this.sessionItems = []; this.sessionListCursor = 0;
    this.requestWorkspace('sessions.list', { archived: this.showArchivedSessions, pinned: true, query: this.sessionQuery, toolId: this.sessionToolFilter || undefined, limit: 10 });
    this.requestWorkspace('sessions.list', { archived: this.showArchivedSessions, pinned: false, query: this.sessionQuery, toolId: this.sessionToolFilter || undefined, limit: 20 });
  }
  private refreshVisibleMessages(): void {
    this.visibleMessages = this.sessionHistory.sessionId === this.selectedSessionId ?
      this.sessionHistory.render(this.messages, this.mentionApps) :
      this.messages.filter((item: ChatMessage) => (item.sessionId || 'default') === this.selectedSessionId);
  }
  private startHistory(sessionId: string): void {
    if(this.agentPollId) this.workspace.cancel(this.agentPollId);
    this.agentPollId = ''; this.agentPollAt = 0;
    this.agentHistoricalView = false;
    this.historyCursor = 0; this.historyError = ''; this.historyLoading = false;
    this.historyWindowShifted = false; this.conversationScroll.reset(); this.hasNewMessages = false;
    this.conversationScroll.browsing=!this.readingMemory.position(this.readingKey(sessionId)).atLatest;
    this.renderAgentConversation();
    this.scrollToLatest();
    if(sessionId && this.foremanReady) this.readAgentConversation();
  }
  private requestHistory(more: boolean, anchor: string = ''): void {
    if (this.selectedSessionId && this.foremanReady && more && this.historyCursor > 0 && !this.historyLoading) {
      this.historyLoading = true;
      this.historyPendingId = this.requestWorkspace('conversation.history', { sessionId:this.selectedSessionId, beforeSeq:this.historyCursor, limit:60 }, 'conversation-history');
      if (!this.historyPendingId) this.historyLoading = false;
      return;
    }
    if (!this.selectedSessionId || this.historyLoading || (more && !this.historyCursor)) return;
    if (!this.foremanReady) { this.historyError = 'E_WORKSPACE_OFFLINE'; return; }
    this.historyLoading = true; this.historyError = '';
    this.historyAnchor = more ? anchor : '';
    const args: WorkspaceArgs = { sessionId: this.selectedSessionId, limit: 20 };
    if (more) args.beforeCursor = this.historyCursor;
    const requestId = this.requestWorkspace('sessions.history', args, 'history');
    if (!requestId) { this.historyLoading = false; this.historyError = 'E_WORKSPACE_SEND'; return; }
    this.historyPendingId = requestId;
    this.historyRequests.push({ requestId: requestId, generation: this.sessionHistory.generation });
    if (this.historyRequests.length > 50) this.historyRequests.shift();
    this.historyTimer = setTimeout(() => {
      this.historyTimer = -1;
      if (this.historyPendingId !== requestId) return;
      this.historyPendingId = ''; this.historyLoading = false; this.historyError = 'E_HISTORY_TIMEOUT';
    }, 15000);
  }
  private searchSessions(query: string): void {
    this.sessionQuery = query;
    if (this.sessionSearchTimer >= 0) clearTimeout(this.sessionSearchTimer);
    this.sessionSearchTimer = setTimeout(() => { this.sessionSearchTimer = -1; this.refreshSessions(); }, 300);
  }
  private refreshMentionApps(): void {
    this.mentionApps = []; this.mentionCursor = 0; this.mentionTruncated = false; this.mentionLoading = true;
    if (!this.requestWorkspace('apps.list', { limit: 20 }, 'mentions')) this.mentionLoading = false;
  }
  private saveApplicationOutbox(): Promise<void> {
    const snapshot = this.applicationOutbox.serialize();
    const saved = this.persistence.catch(() => {}).then(async () => {
      const pref = await preferences.getPreferences(this.context(), 'factory');
      await pref.put('applicationOutboxV1', snapshot); await pref.flush();
    });
    this.persistence = saved;
    return saved;
  }
  private async submitApplication(args: WorkspaceArgs): Promise<void> {
    if (!this.applicationOutboxReadable) { this.toast('E_APP_OUTBOX：本机记录不可读取，请先核对操作。'); return; }
    if (this.applicationOutbox.pending || this.applicationPending) { this.toast('上次开发请求待核对，请先检查其状态。'); return; }
    if (!this.foremanReady) { this.toast('E_WORKSPACE_OFFLINE：连接工作室后再提交。'); return; }
    const appId = args.appId || '', text = (args.text || '').trim();
    const requestId = this.workspace.request('apps.develop', { appId: appId, text: text }, 'application');
    try {
      this.applicationOutbox.create(requestId, appId, text, Date.now());
      this.applicationPending = true;
      await this.saveApplicationOutbox();
    } catch {
      this.applicationOutbox.clear(requestId); this.workspace.cancel(requestId); this.applicationPending = false;
      this.toast('E_APP_OUTBOX：请求未发送，请检查本机存储或输入。'); return;
    }
    try { this.applicationRequestInFlight = this.service.sendWorkspace('apps.develop', { appId: appId, text: text }, requestId); }
    catch { this.applicationRequestInFlight = false; }
    if (!this.applicationRequestInFlight) {
      this.workspace.cancel(requestId);
      this.operationFeedback('apps.develop', 'E_WORKSPACE_SEND：请求待核对；重连后使用原请求编号继续核对。');
    } else { this.watchApplication(requestId); this.operationFeedback('apps.develop', '开发请求已发送，等待工作室确认。'); }
  }
  private watchApplication(requestId: string): void {
    if (this.applicationRequestTimer >= 0) clearTimeout(this.applicationRequestTimer);
    this.applicationRequestTimer = setTimeout(() => {
      this.applicationRequestTimer = -1;
      if (this.applicationOutbox.pending?.requestId !== requestId) return;
      this.applicationRequestInFlight = false;
      this.operationFeedback('apps.develop', '请求尚未确认，请使用“核对上次操作”。');
    }, 15000);
  }
  private retryApplication(): void {
    const pending = this.applicationOutbox.pending;
    if (!this.applicationOutboxReadable) { this.toast('E_APP_OUTBOX：本机待核对记录不可读取，请先检查操作中心。'); return; }
    if (!pending || this.applicationRequestInFlight) return;
    if (!this.foremanReady) { this.toast('E_WORKSPACE_OFFLINE：请先连接工作室。'); return; }
    const args: WorkspaceArgs = { appId: pending.appId, text: pending.text };
    const requestId = this.workspace.request('apps.develop', args, 'application', pending.requestId);
    try { this.applicationRequestInFlight = this.service.sendWorkspace('apps.develop', args, requestId); }
    catch { this.applicationRequestInFlight = false; }
    if (!this.applicationRequestInFlight) this.workspace.cancel(requestId);
    else this.watchApplication(requestId);
    this.operationFeedback('apps.develop', this.applicationRequestInFlight ? '正在核对上次开发请求…' : 'E_WORKSPACE_SEND：请检查连接后重试。');
  }
  private async finishApplication(result: WorkspaceResult): Promise<void> {
    const before = this.applicationOutbox.serialize();
    if (!this.applicationOutbox.clear(result.requestId)) return;
    this.applicationRequestInFlight = false;
    if (this.applicationRequestTimer >= 0) clearTimeout(this.applicationRequestTimer);
    this.applicationRequestTimer = -1;
    try { await this.saveApplicationOutbox(); }
    catch {
      this.applicationOutbox.restore(before); this.applicationPending = true;
      this.operationFeedback('apps.develop', 'E_APP_OUTBOX：确认结果未能保存，请核对上次操作。'); return;
    }
    this.applicationPending = false;
    if (result.ok) {
      this.developAccepted++;
      this.operationFeedback('apps.develop', '开发操作已受理，可在操作中心查看进度。');
      this.refreshMentionApps();
      if (this.currentTab === 1 && this.selectedId && !this.projectList) this.requestWorkspace('apps.get', { appId: this.selectedId });
    } else {
      const code = result.error?.code || 'E_WORKSPACE';
      this.operationFeedback('apps.develop', code + '：' + (result.error?.message || '请求未完成，请核对后重试。'));
    }
  }
  private readVersionRecords(project: boolean): void {
    if (this.installationRequest) this.workspace.cancel(this.installationRequest);
    this.installationRequest = ''; this.installationItems = []; this.installationNotice = '';
    this.installationTarget = project ? '' : this.selectedId;
    if (!project) {
      this.installationRequest = this.requestWorkspace('tasks.list', { appId: this.selectedId, order: 'desc', limit: 20 }, 'installation-records');
      this.installationNotice = this.installationRequest ? '正在读取安装结果…' : '未能连接工作室，请连接后刷新。';
      const request = this.installationRequest;
      if (request) setTimeout(() => {
        if (this.installationRequest !== request) return;
        this.workspace.cancel(request); this.installationRequest = '';
        if (this.installationTarget === this.selectedId) this.installationNotice = '安装结果读取超时，请刷新重试。';
      }, WORKSPACE_READ_TIMEOUT_MS);
    }
    if (this.versionRequest) this.workspace.cancel(this.versionRequest);
    const id = this.selectedId;
    this.versionTarget = id;
    const request = project ? this.requestWorkspace('projects.history', { id: id, limit: 20 }, 'versions') :
      this.requestWorkspace('apps.versions', { appId: id, limit: 20 }, 'versions');
    this.versionRequest = request;
    this.versionNotice = request ? '正在读取版本记录…' : '未能连接工作室，请检查连接后重试。';
    if (request) setTimeout(() => {
      if (this.versionRequest !== request) return;
      this.workspace.cancel(request); this.versionRequest = '';
      if (this.selectedId === id) this.versionNotice = '读取版本记录超时，请重试。';
    }, WORKSPACE_READ_TIMEOUT_MS);
  }
  private requestWorkspace(op: string, args: WorkspaceArgs, channel: string = '', retryId: string = ''): string {
    if (op === 'environment.check' && this.environmentBusy) return this.environmentRequest;
    if (op === 'catalog.ranking' && !channel) channel = 'ranking';
    if (op === 'apps.list' && !channel) op = 'apps.library';
    if (op === 'apps.library') args.limit = Math.min(args.limit || 20, 20);
    if (op === 'apps.library' && !channel) {
      if (args.filter === undefined) args.filter = this.appLibraryFilter;
      if (!args.cursor) { this.appListQuery = args.query || ''; this.appLibraryFilter = args.filter || 'all'; }
    }
    if (op === 'catalog.list' && !channel) {
      if (args.category === undefined) args.category = this.catalogCategory;
      if (args.developer === undefined) args.developer = this.catalogDeveloper || undefined;
      if (!args.cursor) this.catalogCategory = args.category || '';
    }
    if (!channel && (op === 'apps.library' || op === 'catalog.list')) {
      if (!args.cursor) this.listBundleType = args.bundleType || '';
      else args.bundleType = this.listBundleType || undefined;
    }
    if ((op === 'projects.list' || op === 'catalog.list') && !channel && !args.cursor) this.librarySearchQuery = args.query || '';
    if (!retryId) {
      const existingRead = this.workspace.inFlight(op, args, channel);
      if (existingRead) return existingRead;
    }
    if (channel === 'ranking') { this.rankingActionsReady=false; this.rankingBusy = true; this.rankingFeedback = '';
      if (this.rankingRequest) this.workspace.cancel(this.rankingRequest);
      this.rankingKey = args.metric || '';
      this.rankingPageKey = this.rankingKey + (args.cursor ? '|' + args.cursor : '');
      this.libraryCache.setScope(this.service.libraryScope());
      if (args.cursor && this.rankingKey==='recent') {
        const cached = this.libraryCache.get(op,this.rankingPageKey);
        if (cached && !this.foremanReady) {
          this.rankingItems = this.workspace.merge(this.rankingItems,cached.items);
          this.rankingCursor = cached.cursor; this.rankingBusy = false; return '';
        }
      }
      if (!args.cursor) {
        const cached = this.libraryCache.get(op,this.rankingKey);
        this.rankingItems = cached?.items.slice(0,20) || [];
        this.rankingCursor = cached?.cursor || '';
        if (cached && !this.foremanReady && !args.force) {
          this.workspace.cancel(this.workspace.request(op,args,channel));
          this.rankingFeedback=this.rankingKey === 'recent' ? '工作室未连接，正在显示缓存的最新应用。' : '工作室未连接，正在显示缓存的榜单。';
          this.rankingBusy = false; return '';
        }
      }
    }
    const libraryList = !channel && ['apps.library', 'catalog.list', 'projects.list'].indexOf(op) >= 0;
    const firstLibraryPage = libraryList && !args.cursor && !args.afterSeq;
    if (firstLibraryPage) {
      const nextKey = this.librarySignature(op);
      if (this.workspaceListRequest && nextKey !== this.libraryViewSignature) {
        this.workspace.cancel(this.workspaceListRequest); this.workspaceListRequest = ''; this.workspaceListLoading = false;
      }
      if (this.libraryDisplayScope !== this.service.libraryScope()) this.restoreLibraryList(op);
      if (op === 'projects.list' || op === 'catalog.list') {
        const changed = this.projectList !== (op === 'projects.list');
        this.projectList = op === 'projects.list';
        if (changed) this.libraryRefresh.reset();
      }
      if (nextKey !== this.libraryViewSignature || !this.workspaceItems.length) this.restoreLibraryList(op);
      if (this.workspaceListLoading && this.workspaceListRequest && this.libraryRefresh.isActive(nextKey)) return this.workspaceListRequest;
      if (!args.force && this.workspaceHasCache && this.libraryCache.fresh(op, this.libraryCacheKey(op), op === 'apps.library' ? 15000 : 300000)) {
        this.workspaceResult = this.foremanReady ? '' : '工作室未连接，正在显示缓存内容。'; return '';
      }
    }
    if (firstLibraryPage) {
      const key = this.librarySignature(op);
      this.libraryRefresh.begin(key, key === this.libraryViewSignature ? this.workspaceItems.length : 0);
      this.libraryRefreshDeviceAvailable = true;
    }
    if (op === 'tasks.list' || (op === 'tasks.timeline' && this.currentTab === 3)) {
      args.order = 'desc'; args.beforeSeq = args.beforeSeq || args.afterSeq; args.afterSeq = undefined;
    }
    if (op === 'tasks.list' && !args.sessionId && !channel) {
      if (this.workspaceListRequest) {
        this.workspace.cancel(this.workspaceListRequest);
        this.workspaceListRequest = ''; this.workspaceListLoading = false;
      }
      if (this.taskListQuery !== (args.query || '') || this.taskListState !== (args.state || '')) {
        this.workspaceItems = []; this.workspaceCursor = ''; this.workspaceHasCache = false; this.workspaceReadAt = 0;
      }
      this.taskListQuery = args.query || ''; this.taskListState = args.state || '';
    }
    if (op === 'projects.add' || op === 'projects.collect') this.openWorkspaceForm = '';
    if ((op === 'source.export' || op === 'source.share') && (this.sourceExportBusy || this.sourceWriting)) { this.toast('源码正在准备中，请等待完成。'); return ''; }
    if (['apps.new', 'projects.add', 'projects.collect', 'projects.advance', 'projects.refresh', 'catalog.select','catalog.favorite'].indexOf(op) >= 0 && this.operationInFlight === op) return '';
    if (!channel && ['apps.library', 'catalog.list', 'projects.list', 'tasks.list'].indexOf(op) >= 0 && !args.sessionId) this.expectedListOperation = op;
    if (!this.foremanReady) {
      if (channel === 'ranking') { this.rankingBusy = false; this.rankingFeedback = '工作室未连接，请连接后重试。'; }
      if (op === 'sessions.new') this.sessionCreationPending = false;
      this.operationFeedback(op, 'E_WORKSPACE_OFFLINE：请在“配置管理 → 工作室”中检查连接。');
      if (op === 'projects.inspect') this.pendingProjectBuild = ''; return '';
    }
    if (op === 'source.read' && !args.offset) { this.sourceText = ''; this.sourceReadAppId = args.appId || ''; }
    if (op === 'tasks.timeline' && this.currentTab === 3) this.taskLogsLoading = true;
    if (op === 'tasks.timeline' && !args.afterSeq && !args.beforeSeq) {
      if (this.timelineTaskId !== args.taskId) this.timelineItems = [];
      this.timelineTaskId = args.taskId || ''; this.timelineCursor = 0;
    }
    if (['apps.library', 'apps.installed', 'apps.list', 'catalog.list', 'projects.list'].includes(op)) args.iconKeys = this.libraryCache.knownIconKeys();
    if(['apps.library','apps.installed','apps.get','apps.open','catalog.list','catalog.get','projects.list','projects.get','repositories.communityList','environment.check','conversation.events','conversation.history'].includes(op))args.experienceTrace=true;
    const requestId = this.workspace.request(op, args, channel, retryId);
    if (channel === 'ranking') this.rankingRequest = requestId;
    if (channel === 'latest-preview') this.latestPreviewRequest = requestId;
    if (args.experienceTrace) this.requestTraces.set(requestId,this.nativeTrace.begin('request.'+op));
    if (op === 'environment.check') { this.environmentBusy = true; this.environmentStarted = Date.now(); this.environmentElapsed = 0; this.environmentRequest = requestId; }
    if (readRequestSignature(op, args, channel) || channel === 'external-update') {
      this.readStarted.set(requestId, Date.now());
      const timer = setTimeout(() => {
        this.nativeTrace.finish(this.requestTraces.get(requestId)||0);this.requestTraces.delete(requestId);
        const began=this.readStarted.get(requestId);if(began!==undefined&&this.workspace.isPending(requestId)){this.experienceMetrics.record(op,'roundtrip',Date.now()-began,false);this.refreshExperienceTimings();}
        this.readStarted.delete(requestId); this.readDeadlines.delete(requestId);
        if (!this.workspace.isPending(requestId)) return;
        if (channel === 'latest-preview' && this.latestPreviewRequest === requestId) {
          this.latestPreviewRequest = ''; this.latestPreviewBusy = false;
          this.latestPreviewFeedback = '最新应用读取超时，可重试。';
        }
        if (channel === 'ranking' && this.rankingRequest===requestId) { this.rankingBusy=false; this.rankingFeedback='读取超时，请刷新重试。'; }
        this.workspace.cancel(requestId);
        if (channel.startsWith('source-chunk-') && this.sourceRequests.has(requestId)) void this.cancelSourceDownload('源码下载超时，已停止，可重新导出。');
        if (op === 'environment.check' && this.environmentRequest === requestId) {
          this.environmentBusy = false; this.environmentRequest = '';
          this.settingsResult = '检查暂未完成，已停止等待。后台可能仍在检查；稍后点“重新检查”核对，不会重复启动同一项检查。';
        }
        if (channel === 'conversation-history' && this.historyPendingId === requestId) { this.historyPendingId = ''; this.historyLoading = false; this.historyError = '历史读取超时，已有内容已保留，请重试。'; }
        if (channel === 'external-update' && this.externalUpdateRequest === requestId) { this.externalUpdateBusy = false; this.externalUpdateFeedback = '来源读取暂未完成，已有版本信息已保留，请重试。'; }
      }, WORKSPACE_READ_TIMEOUT_MS);
      this.readDeadlines.set(requestId, timer);
    }
    if (['apps.get','projects.get','projects.refresh','catalog.get'].indexOf(op) >= 0 && !channel) {
      this.detailLoading = true; this.detailLoadingRequest = requestId;
      setTimeout(() => {
        if (this.detailLoadingRequest !== requestId || !this.detailLoading) return;
        this.workspace.cancel(requestId); this.detailLoading = false; this.detailLoadingRequest = '';
        this.workspaceResult = 'E_REQUEST_TIMEOUT：读取暂未完成，已有内容已保留，请重试。';
      }, WORKSPACE_READ_TIMEOUT_MS);
    }
    if (channel === 'latest-preview') setTimeout(() => {
      if (this.latestPreviewRequest !== requestId || !this.workspace.isPending(requestId)) return;
      this.workspace.cancel(requestId);
      this.latestPreviewRequest = ''; this.latestPreviewBusy = false;
      this.latestPreviewFeedback = '最新应用读取超时，可重试。';
    }, WORKSPACE_READ_TIMEOUT_MS);
    if (channel === 'ranking') setTimeout(() => {
      if (this.rankingRequest !== requestId || !this.workspace.isPending(requestId)) return;
      this.workspace.cancel(requestId); this.rankingBusy = false; this.rankingFeedback = '读取超时，请点右上角刷新。';
    }, WORKSPACE_READ_TIMEOUT_MS);
    if (!this.service.sendWorkspace(op, args, requestId)) {
      this.nativeTrace.finish(this.requestTraces.get(requestId)||0);this.requestTraces.delete(requestId);
      this.workspace.cancel(requestId);
      if (op === 'environment.check') { this.environmentBusy = false; this.environmentRequest = ''; }
      if (this.detailLoadingRequest === requestId) this.detailLoading = false;
      if (channel === 'ranking') { this.rankingBusy=false; this.rankingFeedback='请求未发送，请检查连接后点右上角刷新。'; }
      if (op === 'sessions.new') this.sessionCreationPending = false;
      this.operationFeedback(op, 'E_WORKSPACE_SEND：请求未发送，请检查连接并重试。');
      if (op === 'projects.inspect') this.pendingProjectBuild = '';
      return '';
    } else {
      if (channel.startsWith('home-') && op === 'catalog.list') {
        const read = channel + ':' + requestId;
        this.installationReads = [...this.installationReads.filter((value: string) => !value.startsWith(channel + ':')), read];
        setTimeout(() => {
          if (!this.alive || this.installationReads.indexOf(read) < 0) return;
          this.workspace.cancel(requestId);
          this.installationReads = this.installationReads.filter((value: string) => value !== read);
          this.discoveryFailure(channel.slice(5), '更新超时，已保留上次内容。');
        }, WORKSPACE_READ_TIMEOUT_MS);
      }
      if (!channel && ['apps.library', 'catalog.list', 'projects.list', 'tasks.list'].indexOf(op) >= 0 && !args.sessionId) {
        this.workspaceListRequest = requestId; this.workspaceListLoading = true; this.workspaceResult = '';
        if (this.libraryListTimer >= 0) clearTimeout(this.libraryListTimer);
        this.libraryListTimer = setTimeout(() => {
          if (this.workspaceListRequest !== requestId) return;
          this.workspace.cancel(requestId);
          this.workspaceListLoading = false; this.workspaceListRequest = '';
          this.workspaceResult = 'E_LIST_TIMEOUT：刷新暂未完成，已保留缓存内容；可下拉重试。';
        }, WORKSPACE_READ_TIMEOUT_MS);
      }
      if (op === 'source.export' || op === 'source.share') {
        this.sourceExportBusy = true; this.sourceExportRequest = requestId;
        setTimeout(() => { if (this.alive && this.sourceExportRequest === requestId) void this.cancelSourceDownload('源码准备超时，已停止等待。后台可能仍在完成导出，可稍后重新导出。'); },WORKSPACE_READ_TIMEOUT_MS);
      }
    if (['apps.new', 'projects.add', 'projects.collect', 'projects.advance', 'projects.refresh', 'projects.inspect', 'projects.build', 'projects.install', 'catalog.select','catalog.favorite', 'catalog.recommend', 'tasks.cancel', 'tasks.resume'].indexOf(op) >= 0 && channel !== 'external-update') this.operationInFlight = op;
      if (op === 'courier.installUpdate') {
        this.upgradeInFlight = true; this.upgradeMonitoring = true;
        this.savePreference('upgradeMonitoring', true); this.startUpgradeTimer();
      }
      if (op === 'courier.status') this.upgradeStatusPending = true;
      if (op !== 'source.download' && !op.startsWith('packages.') && !['tasks.list', 'tasks.get', 'tasks.timeline', 'tasks.request', 'tasks.reply'].includes(op) &&
          (op !== 'courier.status' || !this.upgradeMonitoring) && channel !== 'external-update') this.operationFeedback(op, '正在处理…');
    }
    return requestId;
  }
  private assistantRequestOperation(op: string, args: WorkspaceArgs): void {
    if (this.assistantBusy) return;
    this.assistantStatus = '';
    if (op === 'assistant.capabilities') { this.assistantStaged = []; this.assistantCursor = 0; }
    this.sendAssistantRequest(op, args);
  }
  private sendAssistantRequest(op: string, args: WorkspaceArgs): void {
    const id = this.requestWorkspace(op, args, 'assistant');
    if (!id) { this.assistantStatus = '连接失败，已保留原选择。'; return; }
    this.assistantBusy = true; this.assistantRequest = id;
    if (this.assistantTimer >= 0) clearTimeout(this.assistantTimer);
    this.assistantTimer = setTimeout(() => {
      if (this.assistantRequest !== id) return;
      this.workspace.cancel(id); this.assistantRequest = ''; this.assistantBusy = false;
      this.assistantStatus = op === 'assistant.capabilities' ? '模型列表读取超时，已保留原列表，请重试。' : '请求超时，请刷新会话确认选择。';
      if (op === 'sessions.configure') {
        this.assistantUncertain = true;
        this.requestWorkspace('sessions.get', { sessionId: args.sessionId || '' });
      }
    }, 20000);
  }
  private receiveWorkspace(result: WorkspaceResult): void {
    const page = this.workspace.isPage(result.requestId);
    const sessionId = this.workspace.sessionFor(result.requestId);
    const pinned = this.workspace.pinnedFor(result.requestId);
    const channel = this.workspace.channelFor(result.requestId);
    const historyRequest = this.historyRequests.find((item: HistoryRequest) => item.requestId === result.requestId);
    this.historyRequests = this.historyRequests.filter((item: HistoryRequest) => item.requestId !== result.requestId);
    const nativeTraceId=this.requestTraces.get(result.requestId)||0;this.requestTraces.delete(result.requestId);
    this.nativeTrace.finish(nativeTraceId);
    if(result.ok&&result.data&&['apps.library','catalog.list','projects.list','catalog.get'].includes(result.op))this.experienceMetrics.wire(result.op,result.data);
    if (!this.workspace.accept(result)) return;
    const started = this.readStarted.get(result.requestId);
    if (started !== undefined) {
      const received=Date.now();this.experienceMetrics.record(result.op,'roundtrip',received-started,result.ok);this.readStarted.delete(result.requestId);
      if(result.ok){const timing=this.workspace.parse(result.data)._experience;if(timing){this.experienceMetrics.record(result.op,'serverQueue',timing.queueMs);this.experienceMetrics.record(result.op,'serverWork',timing.workMs);}}
      this.refreshExperienceTimings();
      if(result.op!=='source.download'&&result.op!=='conversation.events')try{this.getUIContext().postFrameCallback(new ExperienceFrame(()=>{if(this.alive){this.experienceMetrics.record(result.op,'nextFrame',Date.now()-received);this.refreshExperienceTimings();}}));}catch{}
    }
    const deadline = this.readDeadlines.get(result.requestId); if (deadline !== undefined) clearTimeout(deadline); this.readDeadlines.delete(result.requestId);
    if (channel === 'library-updates') {
      if (result.requestId !== this.installedUpdateRequest) return;
      this.installedUpdateRequest = '';
      if (this.installedUpdateScope !== this.service.libraryScope() || !this.foremanReady) return;
      const summary = this.workspace.parse(result.data);
      const previousCount = this.installedUpdateCount;
      this.installedUpdateCount = result.ok && summary.deviceAvailable === true &&
        Number.isSafeInteger(summary.updateCount) && (summary.updateCount || 0) >= 0 ? summary.updateCount || 0 : 0;
      if (summary.deviceAvailable === true && previousCount !== this.installedUpdateCount &&
          this.currentTab === 1 && !this.selectedId && !this.workspaceListLoading) {
        this.requestWorkspace('apps.list', { query: this.appListQuery, limit: 20 });
      }
      return;
    }
    if (result.op === 'environment.check' && result.requestId === this.environmentRequest) { this.environmentBusy = false; this.environmentRequest = ''; }
    if (channel.startsWith('source-chunk-')) {
      const expected = this.sourceRequests.get(result.requestId);
      this.sourceRequests.delete(result.requestId);
      if (expected === undefined || !this.sourceExportBusy) return;
      if (!result.ok) { void this.cancelSourceDownload('源码下载未完成，请检查连接后重新导出。'); return; }
      const chunk = JSON.parse(result.data || '{}') as SourceChunk;
      if (chunk.offset !== expected) { void this.cancelSourceDownload('源码分块不匹配，已停止下载，请重新导出。'); return; }
      this.sourceChunks.set(expected, chunk); void this.acceptSourceChunk(); return;
    }
    if(channel==='community-summary'){if(result.ok){const data=this.workspace.parse(result.data).communitySummary;if(data&&data.scope==='saved_records'&&Number.isSafeInteger(data.pending))this.communityPending=data.pending;}return;}
    if (channel === 'conversation-history') {
      if (result.requestId !== this.historyPendingId) return;
      this.historyPendingId = ''; this.historyLoading = false;
      if (!result.ok) { this.historyError = '历史暂未读取完成，请重试。'; return; }
      const history = JSON.parse(result.data || '{}') as AgentPage;
      if (history.sessionId !== this.selectedSessionId || history.snapshot !== true) return;
      this.agentHistoricalView = true; this.agentItems = this.agentConversation.historyItems(history);
      this.historyCursor = history.hasEarlier ? history.firstSeq || 0 : 0; this.historyError = '';
      this.hasNewMessages = this.agentConversation.session(this.selectedSessionId).running;
      return;
    }
    if (channel === 'external-update') {
      if (result.requestId !== this.externalUpdateRequest) return;
      this.externalUpdateRequest = ''; this.externalUpdateBusy = false;
      if (result.ok) { const item = JSON.parse(result.data || '{}') as WorkspaceItem; if(item.id !== this.externalUpdateTarget) { this.externalUpdateFeedback = '来源结果已变化，请重新检查。'; return; } this.externalUpdateItem = item; this.externalUpdateFeedback = this.externalUpdateItem.update?.status === 'unknown' ? '暂时无法确认来源的新版本，已有源码已保留。' : '来源已核对。构建前仍会检查所选固定源码，当前安装保持不变。'; }
      else this.externalUpdateFeedback = '无法读取来源。请检查网络及原仓读取授权后重试，当前安装保持不变。';
      return;
    }
    if (channel === 'devices') {
      if (result.requestId !== this.deviceRequest) return;
      if (this.deviceTimer >= 0) clearTimeout(this.deviceTimer);
      this.deviceTimer = -1; this.deviceBusy = false;
      if (!result.ok) { this.deviceFeedback = result.error?.code === 'E_DEVICE_SELF' ? '不能移除当前设备。' : '设备操作未完成，请刷新后重试。'; return; }
      if (result.op === 'devices.remove') { this.refreshDevices(); return; }
      try { const data = JSON.parse(result.data || '{}') as ConnectedDevicesPayload; this.connectedDevices = data.devices || []; this.deviceCheckedAt = new Date().toLocaleString(); }
      catch { this.deviceFeedback = '无法读取设备列表，请重试。'; }
      return;
    }
    if(channel === 'session-availability') {
      if(result.ok){const payload=this.workspace.parse(result.data);for(const item of payload.items||[]){if(item.sessionId===this.selectedSessionId&&item.availability)this.sessionAvailability=item.availability;this.sessionItems=this.sessionItems.map((s:WorkspaceItem)=>{if(s.sessionId!==item.sessionId)return s;const copy=copySessionItem(s,s.title||'');copy.availability=item.availability;return copy;});}}
      return;
    }
    if(channel === 'studio'){
      if(result.requestId!==this.studioRequestId||this.studioRequestSession!==this.selectedSessionId)return;
      this.studioRequestId='';
      if(!result.ok){this.studioFeedback=(result.error?.code||'E_STUDIO')+'：'+(result.error?.message||'工程操作未完成，请刷新核对。');return;}
      try{const page=JSON.parse(result.data||'{}') as StudioPage;
        if(page.projects){this.studioProjects=page.cursor?this.studioProjects.concat(page.projects.filter((p:StudioProject)=>!this.studioProjects.some((v:StudioProject)=>v.projectId===p.projectId))):page.projects;this.studioNextCursor=page.nextCursor||'';this.studioExecutions=page.executions||[];this.studioCapacity=page.capacity||1;this.studioParallel=page.parallel===true;this.studioFeedback='';}
        else {if(page.parallel!==undefined)this.studioParallel=page.parallel;this.studioAction('list','');}
      }catch{this.studioFeedback='工程信息无法读取，请刷新。';}return;
    }
    if(channel === 'conversation-read' || channel === 'conversation-send' || channel === 'conversation-control') {
      if (sessionId && this.conversation.isSessionDeleted(sessionId)) return;
      if(result.op==='conversation.configure') {
        if(result.requestId!==this.permissionModeRequest)return;
        clearTimeout(this.permissionModeTimer);this.permissionModeRequest='';this.agentPermissionBusy=false;
        if(!result.ok){this.toast(result.error?.code==='E_AGENT_MODE_BUSY'?'请先停止当前执行，再切换完全访问范围。':'权限设置未成功，请重试。');return;}
      }
      if(channel === 'conversation-read' && result.requestId === this.agentPollId) this.agentPollId = '';
      if(!result.ok) {
        if(channel==='conversation-send'&&((result.error?.code||'').startsWith('E_STUDIO_')||['E_SESSION_CLI_UNAVAILABLE','E_AI_PROFILE_CHANGED','E_AI_UNAUTHORIZED','E_AGENT_RESUME_UNSUPPORTED','E_SESSION_TOOL_UNKNOWN','E_AI_NOT_CONFIGURED'].includes(result.error?.code||''))) {
          const request=this.agentSubmissionRequests.get(result.requestId);if(request)this.agentConversation.block(request);
          this.agentSubmissionRequests.delete(result.requestId);this.persistHistory(['agentConversationsV1']);this.renderAgentConversation();this.checkSessionAvailability();
          this.toast((result.error?.code||'').startsWith('E_STUDIO_')?'工程未受理，消息已保留。请核对目标工程和权限后继续。':'原 AI 工具暂不可用，未发送消息已保留；恢复后可继续发送。');
        } else if(sessionId === this.selectedSessionId) this.historyError=result.error?.code||'E_CONVERSATION';return;
      }
      const agentPage = JSON.parse(result.data || '{}') as AgentPage;
      if (this.conversation.isSessionDeleted(agentPage.sessionId)) return;
      if(agentPage.sessionId===this.selectedSessionId&&agentPage.availability)this.sessionAvailability=agentPage.availability;
      if(channel==='conversation-send')this.agentSubmissionRequests.delete(result.requestId);
      if(agentPage.sessionId===this.selectedSessionId && agentPage.boundToolId!==undefined && (agentPage.sessionSeq||0)>=this.selectedSessionSeq) {
        this.selectedSessionSeq=agentPage.sessionSeq||this.selectedSessionSeq;this.selectedSessionToolId=agentPage.boundToolId;this.selectedSessionToolUnknown=agentPage.toolBindingUnknown===true;
        if(agentPage.selection&&agentPage.selection.toolId===agentPage.boundToolId&&!this.assistantBusy)this.assistantSelection=agentPage.selection;
      }
      if(agentPage.sessionId===this.selectedSessionId && agentPage.permissionMode && ['ask','auto','full'].includes(agentPage.permissionMode)) {
        this.agentPermissionMode=agentPage.permissionMode;
        if(result.op==='conversation.configure'){this.refreshSessions();this.requestWorkspace('sessions.get',{sessionId:agentPage.sessionId});}
      }
      if(result.op === 'conversation.events' || result.op === 'conversation.history') {
        const wasRunning = this.agentConversation.session(agentPage.sessionId).running;
        if(!(result.op === 'conversation.history' ? this.agentConversation.snapshot(agentPage) : this.agentConversation.apply(agentPage))) { this.historyError = 'E_CONVERSATION_CURSOR'; return; }
        if(agentPage.sessionId === this.selectedSessionId) {
          this.historyError = ''; this.historyLoading = false;
          const changed = result.op === 'conversation.history' || !!agentPage.events?.length || wasRunning !== agentPage.running;
          this.agentIdlePolls = agentPage.events?.length || agentPage.running ? 0 : Math.min(4, this.agentIdlePolls + 1);
          if (changed && !this.agentHistoricalView) this.renderAgentConversation();
          if (!this.agentHistoricalView) this.historyCursor = (this.agentConversation.session(agentPage.sessionId).firstSeq || 1) > 1 ? this.agentConversation.session(agentPage.sessionId).firstSeq || 0 : 0;
          if(agentPage.events && agentPage.events.length) {
            this.persistHistory(['agentConversationsV1']);this.conversationScroll.incoming();this.hasNewMessages=this.conversationScroll.hasNew;
            if(!this.conversationScroll.browsing)this.scrollToLatest();
          }
        }
        if(agentPage.hasMore && agentPage.sessionId === this.selectedSessionId) this.readAgentConversation();
      } else if(result.op === 'conversation.send' && agentPage.accepted && agentPage.requestId) {
        this.agentConversation.accepted(agentPage.requestId); this.persistHistory(['agentConversationsV1']);
        if(agentPage.sessionId===this.selectedSessionId)this.requestWorkspace('sessions.get',{sessionId:agentPage.sessionId});
        this.agentPollAt = 0;
      }
      return;
    }
    if (channel === 'installation-records') {
      if (result.requestId !== this.installationRequest) return;
      this.installationRequest = '';
      if (this.installationTarget !== this.selectedId) return;
      const items = result.ok ? this.workspace.parse(result.data).items : undefined;
      if (!items) { this.installationNotice = result.error?.message || '安装结果读取失败，请刷新重试。'; }
      else {
        this.installationItems = items.filter((item: WorkspaceItem) =>
          ['create', 'improve', 'external_install', 'workspace_install'].indexOf(item.kind || '') >= 0);
        this.installationNotice = this.installationItems.length ? '' : '暂无近期安装记录';
      }
      return;
    }
    if (channel === 'versions') {
      if (result.requestId !== this.versionRequest) return;
      this.versionRequest = '';
      if (this.versionTarget !== this.selectedId) return;
      const records = result.ok ? this.workspace.parse(result.data).items : undefined;
      if (!records) {
        this.versionNotice = result.error?.message || '版本记录读取失败，请重试。';
      } else {
        this.versionItems = records;
        this.versionNotice = records.length || !this.projectList && this.currentTab === 1 ? '' : '暂无版本记录';
      }
      return;
    }
    if (channel === 'repository') {
      if (result.requestId !== this.repositoryRequest) return;
      if (this.repositoryTimer >= 0) clearTimeout(this.repositoryTimer);
      this.repositoryTimer = -1; this.repositoryRequest = ''; this.repositoryBusy = false;
      this.repositoryOperation = result.ok ? result.op : 'repositories.error';
      this.repositoryResponse = result.ok ? result.data || '{}' : JSON.stringify({ operation: result.op, errorCode: result.error?.code || 'E_REPOSITORY', message:
        result.error?.message || '仓库操作未完成，请核对操作记录后重试。' });
      return;
    }
    if (channel === 'courier-download') {
      if (result.requestId !== this.updateDownloadRequest) return;
      if (this.updateDownloadTimer >= 0) clearTimeout(this.updateDownloadTimer);
      this.updateDownloadRequest = ''; this.updateDownloadTimer = -1;
      const response = this.workspace.parse(result.data);
      if (!result.ok || !response.package) {
        this.settingsResult = (result.error?.code || 'E_UPDATE_DOWNLOAD') + '：更新包未就绪，请重试。'; return;
      }
      const descriptor = response.package;
      if (descriptor.purpose !== 'courier-update' || descriptor.bundleName !== this.ownBundleName || descriptor.versionCode <= this.appVersionCode || !compatibleCourierVersion(this.version,descriptor.versionName)) {
        this.settingsResult = 'E_UPDATE_IDENTITY：更新包身份或版本不匹配，已停止下载。'; return;
      }
      this.settingsResult = '';
      void this.receivePackage(descriptor, true);
      return;
    }
    if (channel === 'package-install') {
      if (!this.packageInstallPending || result.requestId !== this.packageInstallRequest) return;
      if (!result.ok) { this.finishPackageInstall(result.error?.message || '安装请求未完成，请核对工作室状态。'); return; }
      if (result.op === 'packages.ready') {
        const data=this.workspace.parse(result.data);
        if (data.ready !== true || data.packageId !== this.packageInstallPending || !data.taskId) {
          this.finishPackageInstall('安装包回执不匹配，请核对安装包状态。'); return;
        }
        this.packageInstallRequest = this.requestWorkspace('packages.install', {packageId:data.packageId,taskId:data.taskId},'package-install');
        if (!this.packageInstallRequest) this.finishPackageInstall('安装请求未发送，请检查工作室连接。');
      } else if (result.op === 'packages.install') {
        this.finishPackageInstall('安装已提交，可从对话或应用详情查看安装结果。');
        this.toast('安装已提交，可从对话或应用详情查看安装结果。');
      }
      return;
    }
    if (channel === 'packages' || channel === 'packages-manual') {
      if (result.requestId === this.packagePollRequest) this.packagePollRequest = '';
      if (!result.ok) {
        if (this.packageInstallPending) return;
        this.packageFeedback = '工作室暂时无法提供安装包。请检查工作室下载服务后刷新。';
        return;
      }
      if (!this.packageInstallPending) this.packageFeedback = '';
      const packages = this.workspace.parse(result.data);
      if (packages.packages) for (const descriptor of packages.packages) void this.receivePackage(descriptor);
      if (packages.package) void this.receivePackage(packages.package, channel === 'packages-manual');
      return;
    }
    if (result.op === 'courier.check') {
      if (this.updateCheckRequest !== result.requestId) return;
      clearTimeout(this.updateCheckTimer);
      // Keep fast replies visibly distinct from a tap that did nothing.
      this.updateCheckTimer = setTimeout(() => this.finishUpdateCheck(),
        Math.max(0, 650 - (Date.now() - this.updateCheckStarted)));
      if (this.settingsSection !== 'updates') return;
    }
    if (channel === 'image-upload') {
      if (result.requestId !== this.imageRequestId) return;
      if (this.imageRequestTimer >= 0) clearTimeout(this.imageRequestTimer);
      this.imageRequestTimer = -1; this.imageRequestId = '';
      const resolve = this.imageResolve; const reject = this.imageReject;
      this.imageResolve = undefined; this.imageReject = undefined;
      if (result.ok) { if (resolve) resolve(this.workspace.parse(result.data)); }
      else if (reject) reject(result.error?.code || 'E_IMAGE_UPLOAD');
      return;
    }
    if (channel === 'editorial') {
      if (result.ok) {
        const response = JSON.parse(result.data || '{}') as ContentResponse;
        if (response.content) {
          const raw = JSON.stringify(response.content);
          this.projectContentJson = JSON.stringify(projectContent(raw));
          void this.persistProjectContent();
        }
        this.projectContentStale = response.stale === true;
      } else this.projectContentStale = true;
      return;
    }
    if (channel === 'latest-preview') {
      if (result.requestId !== this.latestPreviewRequest) return;
      this.latestPreviewRequest = ''; this.latestPreviewBusy = false;
      if (!result.ok) {
        this.latestPreviewFeedback = '最新应用更新未完成，可重试。'; return;
      }
      const data = this.workspace.parse(result.data);
      this.latestPreviewStaging = this.libraryCache.hydrate(this.workspace.merge(this.latestPreviewStaging, data.items || [])).slice(0, 10);
      if (data.hasMore && data.nextCursor && this.latestPreviewStaging.length < 10) {
        this.latestPreviewBusy = true;
        if (!this.requestWorkspace('catalog.ranking', { metric: 'recent', cursor: String(data.nextCursor), limit: 10 }, 'latest-preview')) {
          this.latestPreviewBusy = false; this.latestPreviewFeedback = '最新应用读取中断，可重试。';
        }
        return;
      }
      this.latestPreviewItems = this.latestPreviewStaging;
      this.latestPreviewFeedback = data.stale ? '正在显示缓存，可重试更新。' : '';
      this.libraryCache.put('catalog.home', this.latestPreviewItems, '', 'latest');
      if (data.stale) this.libraryCache.invalidate('catalog.home', 'latest');
      this.saveLibraryCache();
      return;
    }
    if (channel.indexOf('home-') === 0) {
      this.installationReads = this.installationReads.filter((value: string) => value !== channel + ':' + result.requestId);
      if (!result.ok) { this.discoveryFailure(channel.slice(5), '更新未完成，已保留上次内容。'); return; }
      const payload = this.workspace.parse(result.data), category = channel.slice(5);
      const staged = this.libraryCache.hydrate(this.workspace.merge(page ? this.homeStaging.get(category) || [] : [], payload.items || []));
      this.homeStaging.set(category, staged);
      if (payload.hasMore && payload.nextCursor && staged.length < 6) {
        this.requestWorkspace('catalog.list', { category: category, cursor: payload.nextCursor, limit: 6 }, channel); return;
      }
      this.discoverySections = [...this.discoverySections.filter((section: MarketSection) => section.id !== category), { id: category, items: staged.slice(0, 6), updatedAt: Date.now() }];
      this.libraryCache.put('catalog.home', staged.slice(0, 6), '', category); this.saveLibraryCache();
      if (payload.stale) this.libraryCache.invalidate('catalog.home', category);
      this.homeStaging.delete(category);
      return;
    }
    if (channel === 'related') {
      if (result.ok) this.relatedApps = this.libraryCache.hydrate((this.workspace.parse(result.data).items || []).slice(0, 6));
      return;
    }
    if (channel === 'ranking') {
      if (this.rankingRequest !== result.requestId) return;
      this.rankingRequest = ''; this.rankingBusy = false;
      this.rankingActionsReady = result.ok;
      if (result.ok) { const data = this.workspace.parse(result.data); this.rankingItems = this.libraryCache.hydrate(page ? this.workspace.merge(this.rankingItems, data.items || []) : data.items || []); this.rankingFeedback = data.message || ''; this.rankingCursor = data.hasMore ? String(data.nextCursor || '') : '';
        this.libraryCache.put(result.op,data.items || [],this.rankingCursor,this.rankingPageKey);
        if (data.stale) this.libraryCache.invalidate(result.op,this.rankingPageKey);
        this.saveLibraryCache();
      }
      else this.rankingFeedback = this.rankingKey === 'recent' ? '最新应用暂不可用，请点右上角刷新。' : '榜单暂不可用，请点右上角刷新。';
      return;
    }
    if (result.requestId === this.workspaceListRequest) {
      this.workspaceListLoading = false; this.workspaceListRequest = '';
      if (this.libraryListTimer >= 0) clearTimeout(this.libraryListTimer);
      this.libraryListTimer = -1;
    }
    if (channel === 'assistant') {
      if (result.requestId !== this.assistantRequest) return;
      if (this.assistantTimer >= 0) clearTimeout(this.assistantTimer);
      this.assistantTimer = -1; this.assistantRequest = ''; this.assistantBusy = false;
      if (!result.ok) {
        const code=result.error?.code||'E_ASSISTANT';
        this.assistantStatus = code==='E_SESSION_TOOL_BOUND' ? '此会话固定使用原 AI 工具。请点“使用其他 AI 工具新建对话”，原记录会保留。' :
          code==='E_SESSION_TOOL_UNKNOWN' ? '无法确认历史 AI 工具，请保留原记录并新建对话。' :
          code==='E_AGENT_MODEL_BUSY' ? '当前正在执行，请等待本轮结束后再更换模型。' : code+'：操作失败，已保留原选择。';
        if(code==='E_SESSION_TOOL_BOUND'||code==='E_SESSION_TOOL_UNKNOWN')this.requestWorkspace('sessions.get',{sessionId:this.selectedSessionId});
        return;
      }
      const data = this.workspace.parse(result.data);
      if (result.op === 'assistant.capabilities') {
        if (!Array.isArray(data.tools)) { this.assistantStatus = '能力列表格式错误，已保留原内容。'; return; }
        this.assistantStaged = mergeAssistantTools(this.assistantStaged, data.tools);
        if (data.hasMore === true) {
          const next = data.nextCursor;
          if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= this.assistantCursor || next > 10000) {
            this.assistantStatus = '能力列表分页无效，已保留原内容。'; return;
          }
          this.assistantCursor = next;
          this.sendAssistantRequest('assistant.capabilities', { cursor: next }); return;
        }
        this.assistantTools = this.assistantStaged;
        if (data.defaultSelection) this.assistantDefaultSelection = data.defaultSelection;
        this.assistantStatus = this.assistantTools.length ? '模型列表已更新。' : '工作室尚无已验证的模型，请先在工作室管理页配置。';
      } else if (result.op === 'sessions.configure') {
        if (sessionId !== this.selectedSessionId) return;
        if (!data.session || data.session.sessionId !== sessionId || !data.session.selection) {
          this.assistantStatus = '选择结果无效，请刷新会话确认。'; return;
        }
        this.assistantSelection = data.session.selection;
        this.selectedSessionSeq=data.session.seq||this.selectedSessionSeq;
        this.assistantUncertain = false;
        this.assistantStatus = '已选择模型，之后的消息使用此配置。';
      }
      return;
    }
    if (channel === 'push' && (result.op === 'notifications.register' || result.op === 'notifications.unregister' || result.op === 'notifications.status')) {
      void this.finishPushRequest(result); return;
    }
    if (channel === 'application' && result.op === 'apps.develop') { void this.finishApplication(result); return; }
    if (channel === 'history' && result.op === 'sessions.history') {
      if (result.requestId !== this.historyPendingId || !historyRequest ||
          historyRequest.generation !== this.sessionHistory.generation || sessionId !== this.selectedSessionId) return;
      if (this.historyTimer >= 0) clearTimeout(this.historyTimer);
      this.historyTimer = -1;
      this.historyLoading = false; this.historyPendingId = '';
      if (!result.ok) { this.historyError = result.error?.code || 'E_HISTORY_READ'; return; }
      const historyPayload = this.workspace.parse(result.data);
      const next = Number(historyPayload.nextCursor || 0);
      if (historyPayload.sessionId !== sessionId || !historyPayload.historyItems ||
          !this.sessionHistory.accept(sessionId, historyRequest.generation, historyPayload.historyItems,
            next, historyPayload.hasMore === true, page)) {
        this.historyError = 'E_HISTORY_FORMAT'; return;
      }
      this.historyCursor = this.sessionHistory.hasMore ? this.sessionHistory.nextCursor : 0;
      this.historyWindowShifted = this.sessionHistory.windowShifted;
      this.refreshVisibleMessages();
      if (page && this.historyAnchor) {
        const anchor = this.historyAnchor, session = this.selectedSessionId;
        setTimeout(() => {
          if (!this.alive || this.selectedSessionId !== session || this.currentTab !== 0) return;
          const index = this.visibleMessages.findIndex((message: ChatMessage) => message.requestId + '|' + message.role === anchor);
          if (index >= 0) this.scroller.scrollToIndex(index + (this.historyCursor > 0 ? 1 : 0), false, ScrollAlign.START);
        }, 100);
      } else if (!page && !this.conversationScroll.browsing) this.scrollToLatest();
      this.historyAnchor = '';
      return;
    }
    if (!channel && ['apps.library', 'catalog.list', 'projects.list', 'tasks.list'].indexOf(result.op) >= 0 &&
        !sessionId && this.expectedListOperation && result.op !== this.expectedListOperation) return;
    if (['apps.get','projects.get','projects.refresh','catalog.get'].indexOf(result.op) >= 0 && result.requestId === this.detailLoadingRequest) this.detailLoading = false;
    if (this.operationInFlight === result.op) this.operationInFlight = '';
    if (result.op === 'courier.status') this.upgradeStatusPending = false;
    if (result.op === 'courier.installUpdate') { this.upgradeInFlight = false; this.startUpgradeTimer(); }
    if (!result.ok) {
      if(result.op==='sessions.new')this.appAgentDraft=undefined;
      if(result.op==='sessions.get'&&this.appAgentDraft?.sessionId===sessionId)this.failApplicationHandoff();
      if (result.requestId === this.centerInstallRequest) this.centerInstallRequest = '';
      if (channel === 'mentions') { this.mentionLoading = false; this.mentionTruncated = true; }
      if (result.op.indexOf('source.') === 0) this.sourceExportBusy = false;
      if (result.op === 'tasks.timeline') this.taskLogsLoading = false;
      if (result.op === 'tasks.reply') this.taskReplyLoading = false;
      if (result.op === 'tasks.request') {
        this.taskRequestLoading = false;
        this.requestReader.clear();
        this.sessionResult = (result.error?.code || 'E_REQUEST_READ') + '：读取原始需求失败，请重试。';
      }
      if (result.op === 'sessions.new' && this.sessionCreation.isPending(result.requestId)) {
        this.sessionCreationPending = false; this.sessionCreation.cancel(result.requestId);
      }
      if (result.op === 'projects.inspect' || result.op === 'projects.build') this.pendingProjectBuild = '';
      const errorCode = result.error?.code || 'E_WORKSPACE';
      const advice = workspaceErrorAdvice(errorCode);
      this.operationFeedback(result.op, errorCode + '：' +
        (result.error?.message || '请求失败，请检查连接后重试。') + (advice ? '\n下一步：' + advice : ''));
      return;
    }
    if (result.op === 'projects.list' && this.currentTab === 1) this.projectList = true;
    if (result.op === 'catalog.list') this.projectList = false;
    const payload = this.workspace.parse(result.data);
    if (result.op === 'tasks.get' && (!payload.task || this.currentTab !== 3 || payload.task.taskId !== this.selectedId)) return;
    if (result.op === 'tasks.timeline' && (this.currentTab !== 3 || this.timelineTaskId !== this.selectedId)) return;
    if (result.op === 'apps.get' && (!payload.app || this.currentTab !== 1 || this.projectList ||
        (payload.app.appId || payload.app.bundleName) !== this.selectedId)) return;
    if (this.settingsOperation(result.op)) {
      if (this.settingsSection === (result.op === 'environment.check' ? 'environment' : 'updates')) this.settingsPayload = payload;
    }
    else if (result.op !== 'source.download' && this.visibleOperation(result.op) &&
        !(result.op === 'apps.library' && this.currentTab === 1 && !!this.selectedId)) this.detailPayload = payload;
    if (result.op === 'source.list' && payload.items) {
      this.sourceItems = page ? this.workspace.merge(this.sourceItems, payload.items) : payload.items;
      this.sourceCursor = payload.hasMore ? String(payload.nextCursor || '') : '';
    }
    if (result.op === 'projects.inspect' && this.pendingProjectBuild) {
      const id = this.pendingProjectBuild; this.pendingProjectBuild = '';
      if (canBuildSource(sourceChecks(payload, this.selectedItem), this.selectedItem.commit || payload.commit || '')) {
        this.requestWorkspace('projects.build', { id: id }); return;
      }
      this.workspaceResult = 'E_SOURCE_INSPECT_REQUIRED：初检发现阻断问题或扫描未完成，请展开初检证据，修复后重新检查。';
      return;
    }
    if (result.op === 'courier.status' && this.upgradeMonitoring && !this.upgradeInFlight &&
        (payload.status === 'verified' || payload.status === 'failed' || payload.status === 'available')) {
      this.upgradeMonitoring = false; this.savePreference('upgradeMonitoring', false); this.stopUpgradeTimer();
    }
    const items = payload.items || payload.sessions || payload.apps || payload.tasks || payload.projects || payload.entries;
    if(items&&['apps.library','apps.installed','apps.list','catalog.list','projects.list'].includes(result.op)&&this.libraryCache.learnIcons(items))this.saveLibraryCache();
    if (result.op === 'apps.list' && channel === 'mentions') {
      if (items) this.mentionApps = page ? this.workspace.merge(this.mentionApps, items) : items;
      this.refreshVisibleMessages();
      const next = Number(payload.nextCursor || 0);
      if (payload.hasMore && next > this.mentionCursor && this.mentionApps.length < 2000) {
        this.mentionCursor = next;
        if (!this.requestWorkspace('apps.list', { limit: 20, afterSeq: next }, 'mentions')) this.mentionLoading = false;
      } else {
        this.mentionLoading = false; this.mentionTruncated = payload.hasMore === true;
      }
      return;
    }
    if (result.op === 'apps.new' && payload.app && this.currentTab === 1) {
      this.openWorkspaceForm = '';
      this.selectedId = payload.app.appId || '';
      payload.app.isCollected = this.selectedItem.isCollected; payload.app.projectId = this.selectedItem.projectId; payload.app.itemType = 'app';
      this.selectedItem = payload.app;
      this.refreshMentionApps();
    }
    if ((result.op === 'sessions.new' || result.op === 'sessions.get') && payload.session) {
      const incoming = payload.session.sessionId || '';
      if (result.op === 'sessions.get' && incoming === this.selectedSessionId &&
          (payload.session.seq || 0) < this.selectedSessionSeq) return;
      const wasPending = this.sessionCreation.isPending(result.requestId);
      const creation = result.op === 'sessions.new' ? this.sessionCreation.finish(result.requestId, this.selectedSessionId) : false;
      if (result.op === 'sessions.new') {
        if (wasPending) this.sessionCreationPending = false;
        if (!creation) { if(wasPending)this.appAgentDraft=undefined;this.refreshSessions(); return; }
        if (this.currentTab === 0) this.assistantConversationOpen = true;
        if(payload.session.selection?.toolId&&this.sessionToolFilter&&payload.session.selection.toolId!==this.sessionToolFilter)this.sessionToolFilter='';
        if (incoming === this.selectedSessionId) {
          if ((payload.session.seq || 0) >= this.selectedSessionSeq) {
            this.selectedSessionTitle = payload.session.title || this.selectedSessionTitle;
            this.selectedSessionSeq = payload.session.seq || 0;
          }
          this.refreshSessions(); return;
        }
      }
      if (result.op === 'sessions.new' || incoming === this.selectedSessionId) {
        if (!this.activateSessionDraft(incoming)) return;
        if (result.op === 'sessions.new') this.sessionCreation.selectionChanged();
        this.selectedSessionId = incoming;
        this.selectedSessionTitle = payload.session.title || '';
        this.selectedSessionSeq = payload.session.seq || 0;
        this.selectedSessionArchived = payload.session.archived === true;
        this.agentPermissionMode = payload.session.permissionMode || 'ask';
        this.assistantSelection = payload.session.selection || { toolId: '', model: '' };
        this.selectedSessionToolId = payload.session.boundToolId || '';
        this.selectedSessionToolUnknown = payload.session.toolBindingUnknown === true;
        if(payload.session.availability)this.sessionAvailability=payload.session.availability;
        if(this.selectedSessionToolId&&this.assistantSelection.toolId!==this.selectedSessionToolId)
          this.assistantSelection={toolId:this.selectedSessionToolId,model:''};
        this.assistantUncertain = false;
        if (this.sessionHistory.sessionId !== incoming || result.op === 'sessions.new' || this.historyError) this.startHistory(incoming);
        this.saveWorkspaceSelection();
        this.persistHistory(['agentConversationsV1','sessionDraftsV1']);
        if (result.op === 'sessions.new') {
          this.requestReader.clear(); this.replyTaskId = ''; this.replyText = '';
          this.sessionResult = '';
          this.timelineTaskId = ''; this.timelineCursor = 0; this.timelineItems = [];
          if(this.appAgentDraft&&!this.appAgentDraft.sessionId)void this.finishApplicationHandoff();
        }
        if(result.op==='sessions.get'&&this.appAgentDraft?.sessionId===incoming)void this.finishApplicationHandoff();
      }
    }
    if (result.op === 'sessions.new' && !payload.session) {
      if (this.sessionCreation.isPending(result.requestId)) this.sessionCreationPending = false;
      this.sessionCreation.cancel(result.requestId);
      this.toast('E_SESSION_RESPONSE：会话未返回，请刷新历史对话。'); return;
    }
    if (result.op === 'sessions.list' && items) {
      if (pinned === true) this.pinnedSessionItems = items;
      else {
        this.recentSessionItems = page ? this.workspace.merge(this.recentSessionItems, items) : items;
        this.sessionListCursor = payload.hasMore ? Number(payload.nextCursor || 0) : 0;
      }
      this.sessionItems = this.workspace.merge(this.pinnedSessionItems, this.recentSessionItems).sort(compareSessions);
      const selectedItem = this.sessionItems.find((item: WorkspaceItem) => item.sessionId === this.selectedSessionId);
      if (selectedItem && (selectedItem.seq || 0) >= this.selectedSessionSeq) {
        this.selectedSessionTitle = selectedItem.title || '';
        this.selectedSessionSeq = selectedItem.seq || 0;
      } else if (selectedItem && this.selectedSessionTitle) {
        this.sessionItems = this.sessionItems.map((item: WorkspaceItem) => item.sessionId === this.selectedSessionId ?
          copySessionItem(item, this.selectedSessionTitle, undefined, this.selectedSessionSeq) : item).sort(compareSessions);
      }
      if (this.currentTab === 0 && this.selectedSessionArchived && !this.appAgentDraft && !this.showArchivedSessions && !this.sessionQuery) {
        const recent = this.sessionItems.find((item: WorkspaceItem) => item.archived !== true && item.sessionId !== this.selectedSessionId);
        if (recent?.sessionId && this.activateSessionDraft(recent.sessionId)) {
          this.selectedSessionId = recent.sessionId; this.selectedSessionArchived = false;
          this.selectedSessionTitle = recent.title || '';
          this.selectedSessionSeq = recent.seq || 0;
          this.assistantSelection = recent.selection || { toolId: '', model: '' };
          this.startHistory(recent.sessionId); this.saveWorkspaceSelection();
          this.requestWorkspace('sessions.get', { sessionId: recent.sessionId });
        }
      }
    }
    else if (items && ((this.currentTab === 1 && result.op === 'apps.library') ||
        (this.currentTab === 2 && result.op === 'catalog.list') ||
        (this.currentTab === 3 && result.op === 'tasks.list'))) {
      const libraryList = ['apps.library', 'catalog.list', 'projects.list'].indexOf(result.op) >= 0;
      const key = this.librarySignature(result.op);
      let incoming = items;
      let cursor = payload.hasMore && payload.nextCursor !== undefined ? String(payload.nextCursor) : '';
      let replace = !page;
      if (libraryList && this.libraryRefresh.isActive(key)) {
        if (payload.deviceAvailable === false) this.libraryRefreshDeviceAvailable = false;
        const staged = this.libraryRefresh.accept(key, incoming, cursor, !page);
        if (staged.error) { this.workspaceResult = staged.error + '：刷新分页未完成，已有内容已保留，请下拉重试。'; return; }
        if (!staged.ready) {
          this.requestWorkspace(result.op, { cursor: staged.cursor, limit: 20,
            query: result.op === 'apps.library' ? this.appListQuery : this.librarySearchQuery,
            filter: result.op === 'apps.library' ? this.appLibraryFilter : undefined,
            category: result.op === 'catalog.list' ? this.catalogCategory : undefined });
          return;
        }
        incoming = staged.items; cursor = staged.cursor; replace = true;
      }
      if (result.op === 'apps.library' && (payload.deviceAvailable === false || !this.libraryRefreshDeviceAvailable)) {
        incoming = retainUnknownInstallations(this.workspaceItems, incoming);
      }
      this.workspaceItems = this.libraryCache.hydrate(replace ? incoming : this.workspace.merge(this.workspaceItems, incoming));
      this.workspaceCursor = cursor; this.workspaceHasCache = true; this.workspaceReadAt = Date.now(); this.libraryViewSignature = key;
      if (libraryList) {
        this.libraryCache.put(result.op, this.workspaceItems, this.workspaceCursor, this.libraryCacheKey(result.op));
        if (payload.stale || payload.deviceAvailable === false) this.libraryCache.invalidate(result.op, this.libraryCacheKey(result.op));
        this.saveLibraryCache();
      }
    }
    if (result.op === 'apps.get' && payload.app &&
        (payload.app.appId || payload.app.bundleName) === this.selectedId) {
      if (!payload.app.name) payload.app.name = this.selectedItem.name;
      this.selectedItem = payload.app;
    }
    if ((result.op === 'projects.get' || result.op === 'projects.advance' || result.op === 'projects.refresh' || result.op === 'catalog.get') && payload.id === this.selectedId &&
        ((result.op !== 'catalog.get') === this.projectList)) {
      this.selectedItem = payload as WorkspaceItem;
      if (this.currentTab === 1 && this.projectList) { this.selectedItem.itemType = 'project'; this.selectedItem.isCollected = true; this.selectedItem.projectId = payload.id; }
      if (result.op === 'catalog.get' && this.selectedItem.commit) {
        this.libraryCache.put('catalog.get', [this.selectedItem], '', this.selectedId + '|' + this.selectedItem.commit); this.saveLibraryCache();
      }
    }
    if ((result.op === 'apps.get' || result.op === 'projects.get' || result.op === 'projects.refresh' || result.op === 'catalog.get') && this.selectedId) {
      this.libraryCache.mergeDetails(this.selectedItem);
      this.workspaceItems = this.libraryCache.hydrate(this.workspaceItems);
      this.discoverySections = this.discoverySections.map((section: MarketSection): MarketSection => ({ id: section.id, items: this.libraryCache.hydrate(section.items), updatedAt: section.updatedAt, error: section.error }));
      this.latestPreviewItems = this.libraryCache.hydrate(this.latestPreviewItems);
      this.relatedApps = this.libraryCache.hydrate(this.relatedApps); this.rankingItems = this.libraryCache.hydrate(this.rankingItems);
      this.saveLibraryCache();
      const developer = developerOf(this.selectedItem);
      if (developer.id && developer.id !== this.relatedDeveloperId) {
        this.relatedDeveloperId = developer.id; this.relatedApps = [];
        this.requestWorkspace('catalog.list', { developer: developer.id, limit: 6 }, 'related');
      }
    }
    if (result.op === 'projects.get' && payload.id === this.selectedId) this.requestWorkspace('projects.status', { id: this.selectedId });
    if (result.op === 'projects.updates') {
      this.workspaceItems = this.workspaceItems.map((item: WorkspaceItem) => {
        const changed = payload.items?.find((candidate: WorkspaceItem) => candidate.id === item.id);
        if (changed) item.update = changed.update;
        return item;
      });
      if (this.currentTab === 1) this.requestWorkspace('apps.list', { query: this.appListQuery, limit: 20 });
      if (this.currentTab === 1 && this.selectedId && this.projectList) this.requestWorkspace('projects.get', { id: this.selectedId });
      return;
    }
    if (result.op === 'catalog.favorite') {
      this.libraryCache.invalidate('apps.library'); this.libraryCache.invalidate('catalog.list');
      this.libraryCache.invalidate('catalog.get'); this.libraryCache.invalidate('catalog.home'); this.saveLibraryCache();
      if (this.currentTab===2 && this.selectedId===payload.id) {
        const updated = JSON.parse(JSON.stringify(this.selectedItem)) as WorkspaceItem;
        updated.isCollected = payload.isCollected === true;
        this.selectedItem = updated;
        this.toast(payload.isCollected?'已加入收藏':'已取消收藏');
      }
      return;
    }
    if (result.op === 'catalog.select' && result.requestId === this.centerInstallRequest) {
      this.centerInstallRequest = '';
      if (payload.id) this.requestWorkspace('projects.install', { id: payload.id, prepare: true });
      return;
    }
    if (result.op === 'catalog.select' && this.currentTab === 2 && this.selectedId) {
      const collected = JSON.parse(JSON.stringify(this.selectedItem)) as WorkspaceItem;
      collected.isCollected = true; this.selectedItem = collected;
      this.libraryCache.invalidate('apps.library'); this.libraryCache.invalidate('catalog.get');
      this.toast('已加入收藏'); return;
    }
    if (result.op === 'projects.add' || result.op === 'projects.collect' || result.op === 'catalog.select') {
      this.showTab(1); this.openWorkspaceForm = 'sources';
    }
    if (result.op === 'projects.advance' && payload.id) this.requestWorkspace('projects.get', { id: payload.id });
    if (result.op === 'apps.open') {
      if (payload.bundleName) void this.launchApplication(payload.bundleName, payload.abilityName || '', payload.moduleName || '');
    }
    if ((result.op === 'source.export' || result.op === 'source.share') && payload.downloadToken) {
      if (!this.sourceExportBusy || result.requestId !== this.sourceExportRequest) return;
      this.sourceExportRequest = ''; this.shareExport = result.op === 'source.share';
      this.beginSourceDownload(payload); return;
    }
    if (result.op === 'source.download') return;
    if (result.op === 'source.read' && payload.content !== undefined) {
      this.sourceText += payload.content;
      if (this.sourceText.length > 65536) { this.workspaceResult = 'E_SOURCE_LIMIT：源码超出查看上限，请导出工程。'; return; }
      if (payload.hasMore) this.requestWorkspace('source.read', { appId: this.sourceReadAppId,
        path: payload.path, offset: payload.nextOffset, limit: 8192 });
      else this.workspaceResult = (payload.path || '') + '\n\n' + this.sourceText;
      return;
    }
    if (result.op === 'tasks.request') {
      if (payload.taskId !== this.requestReader.taskId) return;
      if (!this.requestReader.append(payload)) {
        this.taskRequestLoading = false; this.requestReader.clear(); this.sessionResult = 'E_REQUEST_READ：需求读取未完成，请重试。'; return;
      }
      if (payload.hasMore) this.requestWorkspace('tasks.request', {
        taskId: this.requestReader.taskId, offset: this.requestReader.offset, limit: 8192 });
      else {
        this.taskRequestLoading = false; this.taskRequestText = this.requestReader.text; this.sessionResult = '原始需求\n\n' + this.requestReader.text;
        if (this.sessionHistory.applyFull(this.requestReader.taskId, 'user', this.requestReader.text)) this.refreshVisibleMessages();
        this.requestReader.clear();
      }
      return;
    }
    if (result.op === 'tasks.reply' && payload.taskId === this.replyTaskId) {
      this.replyText += payload.content || '';
      if (this.replyText.length > 65536) { this.taskReplyLoading = false; this.replyTaskId = ''; this.toast('E_REPLY_LIMIT：回复长度超出允许范围。'); return; }
      if (payload.hasMore) this.requestWorkspace('tasks.reply', { taskId: this.replyTaskId, offset: payload.nextOffset, limit: 8192 });
      else {
        this.taskReplyLoading = false; this.taskReplyText = this.replyText;
        if (this.conversation.completeReply(this.replyTaskId, this.replyText)) this.refreshMessages();
        else if (this.sessionHistory.applyFull(this.replyTaskId, 'assistant', this.replyText)) this.refreshVisibleMessages();
        else this.sessionResult = this.replyText;
        this.replyTaskId = ''; this.replyText = '';
      }
      return;
    }
    if (result.op === 'tasks.get' && payload.task && payload.task.taskId === this.selectedId) {
      this.selectedTask = payload.task;
      if (this.taskDetailContentId !== this.selectedId) {
        this.taskDetailContentId = this.selectedId; this.taskDetailReplySeq = 0;
        this.taskReplyText = ''; this.replyTaskId = ''; this.replyText = '';
        this.readRequest(this.selectedId);
      }
      if (['succeeded', 'failed', 'interrupted', 'cancelled'].includes(payload.task.state || '') && this.taskDetailReplySeq !== (payload.task.seq || 0)) {
        this.taskDetailReplySeq = payload.task.seq || 0; this.readReply(this.selectedId);
      }
    }
    if ((result.op === 'tasks.cancel' || result.op === 'tasks.resume') && payload.task && payload.task.taskId === this.selectedId) this.selectedTask = payload.task;
    if (result.op === 'tasks.timeline' && payload.items) {
      this.taskLogsLoading = false;
      this.timelineItems = page ? this.workspace.merge(this.timelineItems, payload.items) : payload.items;
      this.timelineCursor = payload.hasMore ? Number(payload.nextCursor || 0) : 0;
      payload.items = this.timelineItems.slice().reverse();
    }
    if ((result.op === 'projects.install' || result.op === 'apps.install') && payload.taskId) {
      this.rememberTasksReturn(); this.showTab(3); this.selectedId = payload.taskId;
      this.requestWorkspace('tasks.get', { taskId: payload.taskId });
      this.requestWorkspace('tasks.timeline', { taskId: payload.taskId, limit: 20 });
      this.workspaceResult = '安装操作已受理。这里查看进度，安装成功后会出现在“我的应用”。';
      return;
    }
    if ((result.op === 'projects.build' || result.op === 'projects.inspect') && this.selectedId && this.currentTab === 2) this.requestWorkspace('projects.get', { id: this.selectedId });
    const description = this.workspace.describe(payload);
    const structured = ['apps.list', 'apps.library', 'projects.list', 'catalog.list', 'tasks.list', 'apps.get', 'projects.get',
      'catalog.get', 'source.list', 'apps.versions', 'tasks.get', 'tasks.timeline', 'sessions.list', 'sessions.get'];
    let feedback = structured.indexOf(result.op) >= 0 ? (payload.message || '') : description;
    if (result.op === 'courier.check') {
      const available = this.canDownloadCourierUpdate(payload) ? payload.version : this.clientUpdatePackage()?.versionName;
      feedback = courierUpdateMessage(this.version, payload.officialStatus || '', payload.officialVersion || '',
        payload.status || '', available || '');
    }
    if (result.op === 'courier.status' || result.op === 'courier.installUpdate') {
      feedback = payload.status ? '升级状态：' + workspaceStateLabel(payload.status) : '暂未取得升级状态。';
    }
    if (result.op === 'projects.inspect') feedback = sourceInspectionSummary(sourceChecks(payload, this.selectedItem),
      this.selectedItem.commit || payload.commit || '');
    if (result.op === 'projects.status') feedback = '项目初检、构建及安装条件已更新。';
    if (result.op === 'projects.build') feedback = '隔离构建验证完成，临时产物已清理；正在刷新安装条件。';
    this.operationFeedback(result.op, feedback);
    if (this.currentTab === 0 && (result.op === 'tasks.get' || result.op === 'tasks.timeline'))
      this.sessionResult = description;
    if (result.op === 'sessions.archive' && payload.session && payload.session.sessionId === this.selectedSessionId) {
      this.selectedSessionArchived = payload.session.archived === true;
      this.saveWorkspaceSelection();
    }
    if (result.op === 'sessions.rename' && payload.session) {
      const changed = payload.session;
      if (changed.sessionId === this.selectedSessionId) this.selectedSessionTitle = changed.title || '';
      if (changed.sessionId === this.selectedSessionId) this.selectedSessionSeq = changed.seq || this.selectedSessionSeq;
      this.sessionItems = this.sessionItems.map((item: WorkspaceItem) => item.sessionId === changed.sessionId ?
        copySessionItem(item, changed.title || '', changed.updatedAt, changed.seq) : item).sort(compareSessions);
      this.pinnedSessionItems = this.pinnedSessionItems.map((item: WorkspaceItem) => item.sessionId === changed.sessionId ?
        copySessionItem(item, changed.title || '', changed.updatedAt, changed.seq) : item);
      this.recentSessionItems = this.recentSessionItems.map((item: WorkspaceItem) => item.sessionId === changed.sessionId ?
        copySessionItem(item, changed.title || '', changed.updatedAt, changed.seq) : item);
    }
    if (result.op === 'sessions.delete' && sessionId && sessionId === this.selectedSessionId) {
      this.selectedSessionArchived = true;
      this.mentionedApp = {};
      this.draft = '';
      this.startHistory('');
      this.startSession('新对话');
    }
    if (result.op === 'sessions.delete' && sessionId) {
      this.sessionDrafts.set(sessionId, '');
      const removedImages=this.imageDraftStore.get(sessionId);
      this.imageDraftStore.set(sessionId, []);
      for(const image of removedImages)void ChatImagePicker.remove(this.context(),image);
      this.agentConversation.remove(sessionId);
      this.conversation.removeSession(sessionId);
      this.messages = this.conversation.messages.slice(); this.persistHistory(HISTORY_PARTITIONS);
    }
    if (['sessions.new', 'sessions.rename', 'sessions.archive', 'sessions.pin', 'sessions.delete'].indexOf(result.op) >= 0)
      this.refreshSessions();
  }
  private startSession(title: string, selection?: AssistantSelection): void {
    if (this.sessionCreationPending || !this.rememberDraft()) return;
    const current = this.selectedSessionId || 'default';
    const hasChat = this.messages.some((item: ChatMessage) => (item.sessionId || 'default') === current && (!item.kind || item.kind === 'chat')) ||
      this.visibleMessages.some((item: ChatMessage) => (item.sessionId || 'default') === current && (!item.kind || item.kind === 'chat'));
    const hasPending = this.outbox.pending && (this.outbox.pending.sessionId || 'default') === current;
    const historyKnownEmpty = this.sessionHistory.sessionId === current && this.sessionHistory.loaded &&
      !this.historyLoading && !this.historyError && !this.sessionHistory.hasMore && !this.historyWindowShifted && !this.historyCursor;
    if (!selection && title.trim()==='新对话' && !this.selectedSessionArchived && historyKnownEmpty && !hasChat && !hasPending &&
        !this.draft.trim() && !this.imageDrafts.length && !this.imagesBusy) {
      this.assistantConversationOpen = true; this.toast('已打开空白对话，可直接输入内容。'); return;
    }
    const excluded = new Set<string>([...this.sessionDrafts.occupiedSessionIds(), ...this.imageDraftStore.occupiedSessionIds()]);
    if(selection)excluded.add(current);
    if (this.outbox.pending) excluded.add(this.outbox.pending.sessionId || 'default');
    if (this.draft || this.imageDrafts.length || this.imagesBusy) excluded.add(current);
    if (excluded.size > 64) { this.toast('已有太多未发送的会话草稿，请先处理后再新建对话。'); return; }
    this.sessionCreationPending = true;
    const requestId = this.requestWorkspace('sessions.new', { title: Array.from(title.trim()).slice(0, 24).join('') || '新对话', excludeSessionIds: Array.from(excluded),
      toolId: selection?.toolId, model: selection?.model, profileId: selection?.profileId });
    if (requestId) this.sessionCreation.begin(requestId, this.selectedSessionId);
    else this.sessionCreationPending = false;
  }
  private saveWorkspaceSelection(): Promise<void> {
    const sessionId = this.selectedSessionId;
    const archived = this.selectedSessionArchived;
    const saved = this.persistence.catch(() => {}).then(async () => {
      const pref = await preferences.getPreferences(this.context(), 'factory');
      await pref.put('workspaceSessionId', sessionId);
      await pref.put('workspaceSessionArchived', archived);
      await pref.flush();
    });
    this.persistence = saved;
    return saved.catch(() => { this.toast('E_WORKSPACE_SAVE：会话选择未保存，请检查本机存储。'); });
  }
  private stopUpgradeTimer(): void {
    if (this.upgradeTimer >= 0) clearInterval(this.upgradeTimer);
    this.upgradeTimer = -1; this.upgradeStatusPending = false;
  }
  private startUpgradeTimer(): void {
    if (!this.alive || !this.foremanReady || this.upgradeInFlight || this.upgradeTimer >= 0) return;
    this.requestWorkspace('courier.status', {});
    this.upgradeTimer = setInterval(() => {
      if (!this.alive || !this.foremanReady) { this.stopUpgradeTimer(); return; }
      if (!this.upgradeStatusPending) this.requestWorkspace('courier.status', {});
    }, 4000);
  }
  private canDownloadCourierUpdate(payload: WorkspacePayload): boolean {
    return payload.status === 'available' && (payload.versionCode || 0) > this.appVersionCode &&
      compatibleCourierVersion(this.version, payload.version || '');
  }
  private clientUpdatePackage(): InstallPackageItem | undefined {
    return selectClientUpdate(this.packageItems.filter((item: InstallPackageItem) => compatibleCourierVersion(this.version,item.versionName)), this.ownBundleName, this.appVersionCode,
      this.settingsPayload.versionCode || 0, this.settingsPayload.sha256 || '');
  }
  private clientUpdateStatus(): string {
    const item = this.clientUpdatePackage();
    if (!item) return '';
    if (item.state === 'verified') return '更新包已校验，等待安装';
    if (item.state === 'verifying') return '正在校验更新包';
    if (item.state === 'paused') return '更新下载已暂停';
    if (item.state === 'failed') return '更新下载未完成，可重试';
    return '正在下载更新  ' + Math.floor(item.received / item.bytes * 100) + '%';
  }
  private prepareClientUpdate(): void {
    if (this.updateDownloadRequest || this.upgradeMonitoring) return;
    const id = this.requestWorkspace('courier.prepareUpdate', {}, 'courier-download');
    if (!id) return;
    this.settingsResult = '';
    this.updateDownloadRequest = id;
    this.updateDownloadTimer = setTimeout(() => {
      if (this.updateDownloadRequest !== id) return;
      this.workspace.cancel(id); this.updateDownloadRequest = ''; this.updateDownloadTimer = -1;
      this.settingsResult = '准备更新包超时，请检查工作室后重试。尚未开始安装。';
    }, 120000);
  }
  private installClientUpdate(): void {
    const item = this.clientUpdatePackage();
    if (item?.state === 'verified') void this.packageAction('install', item.packageId);
  }
  private confirmDownloadUpdate(): void {
    if (this.upgradeMonitoring) { this.toast('升级状态核对中，请等待回执。'); return; }
    this.getUIContext().getPromptAction().showDialog({
      title: '下载长庚开物更新？',
      message: '下载完成后，点“安装更新”。安装时应用会重启。',
      buttons: [{ text: '取消', color: this.theme.secondary }, { text: '下载更新', color: this.theme.blue }]
    }).then(result => { if (result.index === 1) this.prepareClientUpdate(); }).catch(() => {});
  }
  private openSelectedApplication(): void {
    const appId = this.currentTab === 1 ? this.selectedId : '';
    if (appId) this.requestWorkspace('apps.open', { appId: appId });
    else this.toast('E_APP_NOT_INSTALLED：请先选择已安装的应用。');
  }
  private async requestRepository(op: string, args: WorkspaceArgs, appId: string, retryId: string = ''): Promise<void> {
    if (this.repositoryBusy && this.repositoryContext === appId) return;
    if (this.repositoryRequest) this.workspace.cancel(this.repositoryRequest);
    if (this.repositoryTimer >= 0) clearTimeout(this.repositoryTimer);
    this.repositoryContext = appId; this.repositoryResponse = ''; this.repositoryOperation = op; this.repositoryBusy = true;
    const write = ['repositories.create','repositories.push','repositories.setVisibility','repositories.releaseCreate','repositories.releasePush','repositories.releaseSetVisibility','repositories.communitySubmit'].includes(op);
    const ticket = retryId || 'repo-' + util.generateRandomUUID();
    this.repositoryRequest = ticket;
    if (write) {
      try {
        const pref = await preferences.getPreferences(this.context(), 'factory');
        await pref.put('repositoryJobV1:' + (appId || 'import'), ticket);
        await pref.put('repositoryIntentV1:' + (appId || 'import'), JSON.stringify({ op, args, appId, requestId: ticket }));
        await pref.flush();
      } catch {
        if (this.repositoryRequest !== ticket) return;
        this.repositoryBusy = false; this.repositoryRequest = ''; this.repositoryOperation = 'repositories.error';
        this.repositoryResponse = JSON.stringify({ message: '操作记录未能保存，尚未发送仓库写入请求。请检查手机存储。' }); return;
      }
    }
    if (this.repositoryRequest !== ticket || !this.alive) return;
    const id = this.requestWorkspace(op, args, 'repository', write ? ticket : retryId);
    if (!id) {
      this.repositoryBusy = false; this.repositoryOperation = 'repositories.error';
      this.repositoryResponse = JSON.stringify({ message: '工作室未连接，请连接后重试。' }); return;
    }
    this.repositoryBusy = true; this.repositoryRequest = id;
    this.repositoryTimer = setTimeout(() => {
      if (this.repositoryRequest !== id) return;
      this.workspace.cancel(id); this.repositoryRequest = ''; this.repositoryBusy = false;
      this.repositoryOperation = 'repositories.error';
      this.repositoryResponse = JSON.stringify({ message: write ? '响应超时。写操作可能已被受理，请到操作记录核对，避免重复提交。' : '仓库查询超时，请重试。' });
    }, 120000);
  }
  private openRepositoryAccounts(appId: string): void {
    this.gitReturnTab = this.currentTab; this.gitReturnAppId = appId; this.openSettings('git-accounts');
  }
  private closeRepositoryAccounts(): void {
    if (this.gitReturnTab < 0) { this.settingsSection = ''; return; }
    const tab = this.gitReturnTab, appId = this.gitReturnAppId;
    this.gitReturnTab = -1; this.gitReturnAppId = ''; this.settingsSection = ''; this.showTab(tab);
    if (appId.startsWith('star:') || appId.startsWith('star-project:')) {
      this.projectList=appId.startsWith('star-project:');
      this.selectedId = appId.slice(appId.indexOf(':')+1);
      if (tab===2 || this.projectList) this.requestWorkspace(this.projectList?'projects.get':'catalog.get',{id:this.selectedId});
      else this.requestWorkspace('apps.get',{appId:this.selectedId});
      return;
    }
    if (appId.startsWith('community:') || appId.startsWith('release:')) { this.openWorkspaceForm = appId; return; }
    if (appId) { this.selectedId = appId; this.requestWorkspace('apps.get', { appId }); }
    this.openWorkspaceForm = 'repository:' + appId;
  }
  private readRequest(taskId: string): void {
    if (!taskId) return;
    this.requestReader.begin(taskId); this.taskRequestText = '';
    this.taskRequestLoading = this.currentTab === 3 && this.selectedId === taskId;
    this.sessionResult = '正在读取原始需求…';
    const requestId = this.requestWorkspace('tasks.request', { taskId: taskId, offset: 0, limit: 8192 });
    if (this.taskReadTimer >= 0) clearTimeout(this.taskReadTimer);
    if (!requestId) { this.taskRequestLoading = false; this.taskDetailContentId = ''; return; }
    this.taskReadTimer = setTimeout(() => {
      if (!this.alive || this.requestReader.taskId !== taskId || !this.taskRequestLoading) return;
      this.taskRequestLoading = false; this.taskDetailContentId = '';
      this.workspaceResult = 'E_REQUEST_TIMEOUT：完整需求暂未同步，已保留摘要，可点刷新重试。';
    }, 20000);
  }
  private readReply(taskId: string): void {
    this.replyTaskId = taskId; this.replyText = ''; this.taskReplyText = '';
    this.taskReplyLoading = this.currentTab === 3 && this.selectedId === taskId;
    this.requestWorkspace('tasks.reply', { taskId: taskId, offset: 0, limit: 8192 });
  }
  private async launchApplication(bundleName: string, abilityName: string, moduleName: string): Promise<void> {
    if (!/^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(bundleName)) return;
    if (!/^[A-Za-z][A-Za-z0-9_.]{0,255}$/.test(abilityName) || !/^[A-Za-z][A-Za-z0-9_.]{0,127}$/.test(moduleName)) {
      this.toast('E_APP_ENTRY：尚未取得应用的实际启动入口，请刷新工作室状态。'); return;
    }
    const began=Date.now(),trace=this.nativeTrace.begin('launchAccepted');
    try {
      await this.context().startAbility({ bundleName: bundleName, abilityName: abilityName, moduleName: moduleName });
      this.nativeTrace.finish(trace);this.experienceMetrics.record('apps.open','launchAccepted',Date.now()-began);
    }
    catch (error) {
      this.nativeTrace.finish(trace);this.experienceMetrics.record('apps.open','launchAccepted',Date.now()-began,false);
      const code = (error as BusinessError).code;
      this.workspaceResult = 'E_APP_OPEN：系统未能打开应用' + (Number.isSafeInteger(code) ? '（' + code.toString() + '）' : '') + '。请刷新安装状态后重试，或查看原仓库的启动说明。';
      this.toast(this.workspaceResult);
    }
  }
  private async openSourceRepository(repository: string): Promise<void> {
    if (!safeRepositoryUrl(repository)) { this.toast('E_SOURCE_URL：来源地址无效，请在项目详情核对。'); return; }
    try { await this.context().startAbility({ action: 'ohos.want.action.viewData', uri: repository }); }
    catch { this.toast('E_SOURCE_OPEN：无法打开原仓库，请复制来源地址后在浏览器访问。'); }
  }
  private async cancelSourceDownload(message: string = '已取消源码下载，可重新导出。'): Promise<void> {
    this.sourceGeneration++; this.sourceExportBusy = false;
    if (this.sourceExportRequest) this.workspace.cancel(this.sourceExportRequest); this.sourceExportRequest = '';
    for (const id of this.sourceRequests.keys()) this.workspace.cancel(id);
    this.sourceRequests.clear(); this.sourceChunks.clear(); this.workspaceResult = message;
    // An ongoing local append finishes before its file is closed.
    if (!this.sourceWriting) { try { await this.sourceDownload.cancel();this.sourceCleanupPending=false; } catch(error) { this.sourceCleanupPending=true;this.workspaceResult=(error as Error).message==='E_EXPORT_CLEANUP'?'临时副本清理未完成，文件仍保留，可点击重试清理。':'系统下载任务尚未停止，临时文件暂时保留，可点击重试清理。'; } }
  }
  private async retrySourceCleanup():Promise<void> {
    try {await this.sourceDownload.cancel();this.sourceCleanupPending=false;this.workspaceResult='源码临时副本已清理，可重新导出。';}
    catch {this.sourceCleanupPending=true;this.workspaceResult='临时副本仍未清理，请稍后重试；已有应用与保存的文件保留。';}
  }
  private fillSourceWindow(): void {
    while (this.sourceExportBusy && this.sourceNext < this.sourceTotal && this.sourceRequests.size + this.sourceChunks.size < 4) {
      const offset = this.sourceNext; this.sourceNext += 9216;
      const id = this.requestWorkspace('source.download', { downloadToken:this.sourceDownload.getToken(), offset:offset },
        'source-chunk-' + this.sourceGeneration + '-' + offset);
      if (!id) { void this.cancelSourceDownload('连接中断，源码下载已停止，可重新导出。'); return; }
      this.sourceRequests.set(id, offset);
    }
  }
  private async beginSourceDownload(payload: WorkspacePayload): Promise<void> {
    const generation = this.sourceGeneration;
    try {
      const info: SourceExport = { fileName: payload.fileName || '', sha256: payload.sha256 || '',
        downloadToken: payload.downloadToken || '', totalBytes: payload.totalBytes || 0 };
      await this.sourceDownload.begin(this.context(), info);
      if (!this.sourceExportBusy || generation !== this.sourceGeneration) { await this.sourceDownload.cancel(); return; }
      this.sourceNext = 0; this.sourceTotal = info.totalBytes; this.sourceChunks.clear();
      this.workspaceResult = '正在下载已核验的源码工程（最多 10 MB，可取消）…';
      if (payload.http) {
        await this.sourceDownload.receiveHttp(this.context(), payload.http.url, payload.http.id, this.nodeDescriptor?.apiBase || NODE_API_BASE,
          (received:number,total:number) => { if (this.sourceExportBusy && generation === this.sourceGeneration) this.workspaceResult = '源码下载 ' + received + ' / ' + total + ' 字节'; });
        if (!this.sourceExportBusy || generation !== this.sourceGeneration) return;
        await this.deliverSourceFile();
      } else this.fillSourceWindow();
    } catch(error) {
      const code=(error as Error).message;
      if(generation===this.sourceGeneration&&['E_EXPORT_CLEANUP','E_EXPORT_SAVED_CLEANUP','E_EXPORT_CANCELLED_CLEANUP'].includes(code)){this.sourceExportBusy=false;this.sourceCleanupPending=true;this.workspaceResult=this.sourceCleanupMessage(code);return;}
      if (generation === this.sourceGeneration && this.sourceExportBusy) await this.cancelSourceDownload('源码下载或校验未完成，已有应用保留，请检查连接后重新导出。');
    }
  }
  private sourceCleanupMessage(code:string):string {
    return code==='E_EXPORT_SAVED_CLEANUP'?'源码已保存，临时副本清理未完成。请重试清理，不必再次导出。':
      code==='E_EXPORT_CANCELLED_CLEANUP'?'已取消保存，临时副本清理未完成。请重试清理。':'旧的源码临时副本清理未完成，请先重试清理，再重新导出。';
  }
  private async deliverSourceFile():Promise<void> {
    try {
      if(this.shareExport){await this.sourceDownload.share(this.context());this.workspaceResult='源码已校验，已打开系统分享面板。';}
      else this.workspaceResult=await this.sourceDownload.save(this.context())?'源码已校验并保存。':'已取消保存，可重新导出。';
      this.sourceExportBusy=false;
    } catch(error) {
      const code=(error as Error).message;
      if(!['E_EXPORT_CLEANUP','E_EXPORT_SAVED_CLEANUP','E_EXPORT_CANCELLED_CLEANUP'].includes(code))throw new Error(/^E_[A-Z0-9_]+$/.test(code)?code:'E_SOURCE_DELIVERY');
      this.sourceExportBusy=false;this.sourceCleanupPending=true;this.workspaceResult=this.sourceCleanupMessage(code);
    }
  }
  private async acceptSourceChunk(): Promise<void> {
    if (this.sourceWriting) return;
    const generation = this.sourceGeneration; this.sourceWriting = true;
    try {
      while (this.sourceExportBusy && generation === this.sourceGeneration) {
        const offset = this.sourceDownload.getOffset(), chunk = this.sourceChunks.get(offset);
        if (!chunk) break;
        this.sourceChunks.delete(offset);
        const finished = await this.sourceDownload.append(chunk);
        if (!this.sourceExportBusy || generation !== this.sourceGeneration) break;
        this.workspaceResult = '源码下载 ' + this.sourceDownload.getOffset() + ' / ' + chunk.totalBytes + ' 字节';
        if (finished) {
          await this.deliverSourceFile();return;
        }
        this.fillSourceWindow();
      }
    } catch { await this.cancelSourceDownload('源码下载或校验未完成，请检查连接后重新导出。'); }
    finally { this.sourceWriting = false; if (generation !== this.sourceGeneration) await this.sourceDownload.cancel(); }
  }
  private selectWorkspace(item: WorkspaceItem): void {
    const project = this.currentTab === 1 && item.itemType === 'project';
    const id = this.currentTab === 3 ? (item.taskId || '') : this.currentTab === 1 && !project ?
      (item.appId || '') : (item.projectId || item.id || '');
    this.projectList = project;
    this.selectedId = id; this.selectedItem = item; this.workspaceResult = ''; this.detailPayload = {};
    if (this.currentTab === 2 && item.commit) {
      const cached = this.libraryCache.get('catalog.get', id + '|' + item.commit);
      if (cached?.items.length) { this.selectedItem = cached.items[0]; this.selectedItem.library = item.library || this.selectedItem.library; }
    }
    this.taskRequestText = ''; this.taskReplyText = ''; this.sourceItems = []; this.sourceCursor = ''; this.versionItems = [];
    this.selectedTask = this.currentTab === 3 ? item : {};
    const force = item.library?.installation.state === 'unknown';
    if (this.currentTab === 1 && !project) this.requestWorkspace('apps.get', { appId: id, force: force });
    else if (this.currentTab === 2 || project) this.requestWorkspace(project ? 'projects.get' : 'catalog.get', { id: id, force: force });
    else if (this.currentTab === 3) {
      this.requestWorkspace('tasks.get', { taskId: id }); this.requestWorkspace('tasks.timeline', { taskId: id, limit: 20 });
    }
  }

  private openLibraryTask(id: string): void {
    if (!id) { this.toast('暂无可用的交付记录。'); return; }
    this.rememberTasksReturn(); this.showTab(3); this.selectedId = id;
    this.taskDirectReturn = true;
    this.requestWorkspace('tasks.get', { taskId: id }); this.requestWorkspace('tasks.timeline', { taskId: id, limit: 20 });
  }
  private openLibrarySource(id: string): void {
    if (!id) { this.toast('此应用暂无对应的收藏记录。'); return; }
    this.showTab(1); this.projectList = true; this.selectedId = id; this.selectedItem = { id: id, projectId: id, itemType: 'project', isCollected: true };
    this.requestWorkspace('projects.get', { id: id });
  }
  private primaryLibraryItem(item: WorkspaceItem): void {
    const lib = item.library;
    if (lib?.pending && lib.taskId) {
      this.rememberTasksReturn(); this.showTab(3); this.selectedId = lib.taskId;
      this.requestWorkspace('tasks.get', { taskId: lib.taskId });
      this.requestWorkspace('tasks.timeline', { taskId: lib.taskId, limit: 20 }); return;
    }
    if (lib?.installation.state === 'unknown') { this.selectWorkspace(item); return; }
    if (lib?.canOpen && lib.appId && !(this.currentTab === 2 && lib.sourceCommit && item.commit && lib.sourceCommit !== item.commit)) { this.requestWorkspace('apps.open', { appId: lib.appId }); return; }
    if (!this.sourceInstallExplained && !(this.currentTab === 1 && lib?.canInstall && lib.installation.state === 'absent')) {
      const tab=this.currentTab, project=this.projectList;
      AlertDialog.show({title:'从源码构建安装',message:'将固定源码版本交给自己的工作室检查、构建并使用自己的身份签名，再下载到手机安装。首次构建可能需要几分钟，可离开当前页面并在应用详情查看结果。',
        primaryButton:{value:'返回',action:()=>{}},secondaryButton:{value:'开始构建安装',action:()=>{
          if (this.currentTab!==tab || this.projectList!==project) return;
          this.sourceInstallExplained=true;this.savePreference('sourceInstallExplained',true);this.primaryLibraryItem(item);
        }}});return;
    }
    if (this.currentTab === 1) {
      if (lib?.canInstall && lib.appId && lib.installation.state === 'absent') { this.requestWorkspace('apps.install', { appId: lib.appId }); return; }
      if (item.itemType === 'project') { this.requestWorkspace('projects.install', { id: item.projectId || item.id, prepare: true }); return; }
      if (lib?.sourceProjectId && lib.installation.state === 'absent') {
        this.requestWorkspace('projects.install', { id: lib.sourceProjectId, prepare: true }); return;
      }
      this.selectWorkspace(item); return;
    }
    if (this.projectList) this.requestWorkspace('projects.install', { id: item.id, prepare: true });
    else {
      if (this.centerInstallRequest) return;
      this.centerInstallRequest = this.requestWorkspace('catalog.select', { id: item.id });
    }
  }

  private showTab(index: number, openConversation: boolean = false): void {
    this.nativeTrace.finish(this.pageTrace);this.pageBegan=0;
    if(index===1||index===2){this.pageBegan=Date.now();this.pageOperation=index===1?'apps.library':'catalog.list';this.pageTrace=this.nativeTrace.begin('page.'+this.pageOperation);}
    if(index===1&&this.communityPendingScope!==this.service.libraryScope()){this.communityPending=-1;this.communityPendingScope=this.service.libraryScope();}
    if(index===1&&this.foremanReady)this.requestWorkspace('repositories.communityList',{summaryOnly:true},'community-summary');
    this.settingsReturnTab=-1;
    this.taskDirectReturn = false;
    this.settingsParents = []; this.gitReturnTab = -1; this.gitReturnAppId = '';
    if (index === 0) this.assistantConversationOpen = openConversation;
    this.returnToGuide = false;
    if (this.workspaceListRequest) this.workspace.cancel(this.workspaceListRequest);
    this.libraryRefresh.reset();
    this.workspaceListLoading = false; this.workspaceListRequest = '';
    this.childDepth = 0;
    this.primaryPageSignal++;
    this.showConnection = false; this.settingsSection = ''; this.openWorkspaceForm = '';
    this.selectedItem = {}; this.selectedTask = {}; this.detailPayload = {}; this.sourceItems = []; this.sourceCursor = ''; this.versionItems = [];
    this.taskRequestText = ''; this.taskReplyText = ''; this.expectedListOperation = '';
    this.timelineItems = []; this.timelineTaskId = ''; this.timelineCursor = 0;
    this.taskDetailContentId = ''; this.taskDetailReplySeq = 0; this.taskRequestLoading = false; this.taskReplyLoading = false; this.taskLogsLoading = false;
    this.requestReader.clear(); this.replyTaskId = ''; this.replyText = '';
    this.workspaceResult = ''; this.selectedId = '';
    this.listBundleType=''; this.appListQuery = ''; this.librarySearchQuery = ''; this.catalogCategory = ''; this.catalogDeveloper = ''; this.catalogDeveloperName = ''; this.projectList = false;
    if (index === 1 || index === 2) this.restoreLibraryList(index === 1 ? 'apps.library' : 'catalog.list');
    else { this.workspaceItems = []; this.workspaceCursor = ''; this.workspaceHasCache = false; this.workspaceReadAt = 0; this.libraryViewSignature = ''; }
    this.currentTab = index;
    if (index === 0) { this.sessionQuery = ''; this.showArchivedSessions = false; this.refreshSessions(); this.refreshMentionApps(); if (this.foremanReady) this.assistantRequestOperation('assistant.capabilities', {}); }
    if (index === 1) this.requestWorkspace('apps.list', { limit: 20 });
    if (index === 2) { this.restoreDiscoveryCache(); this.requestWorkspace('catalog.list', { limit: 20 }); this.refreshDiscovery(false); }
    if (index === 3) this.requestWorkspace('tasks.list', { limit: 20 });
    // Remote source update checks are explicit; they must not hold up entering a list.
  }

  private refreshLatestPreview(force: boolean): void {
    if (!this.foremanReady) {
      this.latestPreviewBusy = false;
      this.latestPreviewFeedback = '工作室未连接，连接后可刷新。';
      return;
    }
    this.libraryCache.setScope(this.service.libraryScope());
    if (!force && this.libraryCache.fresh('catalog.home', 'latest')) { this.latestPreviewFeedback = ''; return; }
    if (this.latestPreviewRequest) this.workspace.cancel(this.latestPreviewRequest);
    this.latestPreviewStaging = []; this.latestPreviewBusy = true; this.latestPreviewFeedback = '';
    if (!this.requestWorkspace('catalog.ranking', { metric: 'recent', limit: 10, force: force }, 'latest-preview')) {
      this.latestPreviewRequest = ''; this.latestPreviewBusy = false;
      this.latestPreviewFeedback = '最新应用请求未发送，请重试。';
    }
  }
  private refreshDiscovery(force: boolean): void {
    this.refreshLatestPreview(force);
    if (!this.foremanReady) return;
    MARKET_CATEGORIES.forEach((category) => {
      if (!force && this.libraryCache.fresh('catalog.home', category.id)) return;
      this.homeStaging.delete(category.id);
      this.requestWorkspace('catalog.list', { category: category.id, limit: 6, force: force }, 'home-' + category.id);
    });
    this.requestWorkspace('catalog.content', { force: force }, 'editorial');
  }
  private async persistProjectContent(): Promise<void> {
    try {
      const pref = await preferences.getPreferences(this.context(), 'factory');
      await pref.put('catalogProjectContentV1', this.projectContentJson); await pref.flush();
    } catch (_) {}
  }
  private async toggleDeveloper(developer: MarketDeveloper): Promise<void> {
    if (this.savingDeveloper || !developer.id) return;
    this.savingDeveloper = true;
    try {
      const next = this.favoriteDevelopers.some((item:MarketDeveloper)=>item.id===developer.id)
        ? this.favoriteDevelopers.filter((item:MarketDeveloper)=>item.id!==developer.id) : [...this.favoriteDevelopers,developer];
      const pref = await preferences.getPreferences(this.context(),'factory');
      await pref.put('favoriteDevelopersV1',JSON.stringify(next)); await pref.flush();
      this.favoriteDevelopers = next;
    } catch { this.toast('开发者收藏保存失败，请重试。'); }
    finally { this.savingDeveloper = false; }
  }
  private openMarketDeveloper(developer: MarketDeveloper): void {
    if (!developer.id) return;
    this.showTab(2); this.catalogDeveloper = developer.id; this.catalogDeveloperName = developer.name;
    this.restoreLibraryList('catalog.list');
    this.requestWorkspace('catalog.list', { developer: developer.id, limit: 20 });
  }
  private libraryListOp(): string { return this.currentTab === 1 ? 'apps.library' : 'catalog.list'; }
  private libraryCacheKey(op: string): string {
    if (this.listBundleType) return JSON.stringify([this.listBundleType,op === 'apps.library' ? this.appListQuery : this.librarySearchQuery,op === 'apps.library' ? this.appLibraryFilter : this.catalogCategory,this.catalogDeveloper]);
    if (op === 'apps.library') return this.appListQuery || this.appLibraryFilter !== 'all' ? JSON.stringify([this.appListQuery, this.appLibraryFilter]) : '';
    return this.librarySearchQuery || this.catalogCategory || this.catalogDeveloper ? JSON.stringify([this.librarySearchQuery, this.catalogCategory, this.catalogDeveloper]) : '';
  }
  private discoveryFailure(id: string, message: string): void {
    const previous = this.discoverySections.find((section: MarketSection) => section.id === id);
    this.discoverySections = [...this.discoverySections.filter((section: MarketSection) => section.id !== id),
      { id:id,items:previous?.items || [],updatedAt:previous?.updatedAt,error:message }];
  }
  private restoreDiscoveryCache(): void {
    const scope = this.service.libraryScope(); this.libraryCache.setScope(scope);
    if (this.discoveryScope !== scope) this.discoverySections = [];
    if (this.discoveryScope !== scope && this.latestPreviewRequest) {
      this.workspace.cancel(this.latestPreviewRequest); this.latestPreviewRequest = '';
    }
    this.latestPreviewItems = this.libraryCache.get('catalog.home', 'latest')?.items.slice(0, 10) || [];
    this.latestPreviewFeedback = ''; this.latestPreviewBusy = false;
    this.discoveryScope = scope;

    const sections: MarketSection[] = [];
    MARKET_CATEGORIES.forEach((category) => {
      const cached = this.libraryCache.get('catalog.home', category.id);
      if (cached) sections.push({ id: category.id, items: cached.items, updatedAt: cached.readAt || cached.at });
    });
    this.discoverySections = sections;
  }
  private librarySignature(op: string): string {
    return [this.service.libraryScope(), op, this.listBundleType, op === 'apps.library' ? this.appListQuery : this.librarySearchQuery,
      op === 'apps.library' ? this.appLibraryFilter : '', op === 'catalog.list' ? this.catalogCategory + '|' + this.catalogDeveloper : ''].join('|');
  }
  private restoreLibraryList(op: string): void {
    const scope = this.service.libraryScope();
    this.libraryCache.setScope(scope);
    const cacheStart=Date.now();const saved = this.libraryCache.get(op, this.libraryCacheKey(op));
    this.experienceMetrics.record(op,'cache',Date.now()-cacheStart,!!saved);
    this.libraryDisplayScope = scope; this.workspaceHasCache = saved !== undefined; this.workspaceReadAt = saved?.readAt || 0;
    this.workspaceItems = saved ? saved.items.slice() : [];
    this.workspaceCursor = saved ? saved.cursor : '';
    this.libraryViewSignature = this.librarySignature(op);
  }
  private saveLibraryCache(): void {
    if (!this.libraryCacheLoaded) return;
    if (this.libraryCacheTimer >= 0) clearTimeout(this.libraryCacheTimer);
    this.libraryCacheTimer = setTimeout(() => { this.libraryCacheTimer = -1; this.flushLibraryCache(); }, 400);
  }
  private flushLibraryCache(): void {
    const raw = this.libraryCache.serialize();
    if (raw === this.libraryCacheQueued || raw === this.libraryCacheSaved) return;
    this.libraryCacheQueued = raw;
    if (this.libraryCacheWriting) return;
    this.libraryCacheWriting = true;
    this.libraryCacheWrite = this.libraryCacheWrite.then(async () => {
      const pref = await preferences.getPreferences(this.context(), 'factory');
      while (this.libraryCacheQueued !== undefined) {
        const latest = this.libraryCacheQueued; this.libraryCacheQueued = undefined;
        await pref.put('libraryCacheV1', latest); await pref.flush(); this.libraryCacheSaved = latest;
      }
    }).catch(() => {}).finally(() => { this.libraryCacheWriting = false; });
  }

  private toast(message: string): void {
    const notice = operationFeedback(message);
    if (notice.code) {
      this.operationNotice = notice.message;
      this.operationCode = notice.code;
      this.operationDetails = false;
      return;
    }
    try {
      this.getUIContext().getPromptAction().showToast({ message: notice.message, duration: 2000 });
    } catch (error) {
      this.feedback = notice.message;
      this.feedbackError = true;
    }
  }

  @Builder
  operationFeedbackCard() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(this.operationNotice).fontSize(14).lineHeight(22).fontColor(this.theme.ink).layoutWeight(1).id('operation-notice-message')
        Button('关闭').fontSize(13).height(48).backgroundColor(Color.Transparent).fontColor(this.theme.secondary)
          .onClick(() => { this.operationNotice = ''; this.operationCode = ''; this.operationDetails = false; }).id('operation-notice-dismiss')
      }.width('100%').alignItems(VerticalAlign.Top)
      Button(this.operationDetails ? '收起错误详情' : '错误详情').fontSize(12).height(48)
        .backgroundColor(Color.Transparent).fontColor(this.theme.blue).onClick(() => this.operationDetails = !this.operationDetails).id('operation-notice-details')
      if (this.operationDetails) { Text(this.operationCode).fontSize(12).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice).id('operation-notice-code') }
    }.alignItems(HorizontalAlign.Start).width('100%').padding(14).borderRadius(18).backgroundColor(this.theme.surface)
  }

  private navigateNotification(target: NotificationTarget): void {
    const normalized = normalizeNotificationTarget(target);
    if (!normalized) return;
    target = normalized;
    if (target.kind === 'session') {
      const id = target.sessionId || '';
      if (this.conversation.isSessionDeleted(id)) { this.toast('该对话已删除。'); return; }
      if (!this.activateSessionDraft(id)) return;
      this.sessionCreation.selectionChanged(); this.sessionCreationPending = false;
      this.selectedSessionId = id; this.selectedSessionArchived = false;
      this.selectedSessionTitle = ''; this.selectedSessionSeq = 0;
      this.startHistory(id);
      this.saveWorkspaceSelection(); this.showTab(0, true);
      if (this.foremanReady) {
        this.requestWorkspace('sessions.get', { sessionId: id });
      }
    } else if (target.kind === 'task') {
      if (this.currentTab !== 3) this.rememberTasksReturn();
      this.showTab(3); this.selectedId = target.taskId || '';
      this.selectedTask = { taskId: this.selectedId };
      if (this.foremanReady && this.selectedId) {
        this.requestWorkspace('tasks.get', { taskId: this.selectedId });
        this.requestWorkspace('tasks.timeline', { taskId: this.selectedId, limit: 20 });
      } else this.workspaceResult = '工作室尚未连接，连接恢复后会自动读取此操作。';
    } else if (target.kind === 'app') {
      this.showTab(1); this.projectList = false; this.selectedId = target.appId || '';
      this.selectedItem = this.workspaceItems.find((item: WorkspaceItem) => item.appId === this.selectedId) ||
        { appId: this.selectedId };
      if (this.foremanReady && this.selectedId) this.requestWorkspace('apps.get', { appId: this.selectedId });
    } else if (target.kind === 'settings') {
      const section = target.section || '';
      if (['connection', 'node', 'notifications', 'environment', 'updates', 'data'].indexOf(section) >= 0)
        this.openSettings(section);
    }
  }

  private async openNotificationTarget(target: NotificationTarget): Promise<void> {
    if (target.noticeId) {
      const item = this.taskNotifications.get(target.noticeId);
      if (!item || !item.read) {
        const saved = await this.taskNotifications.markRead(this.context(), target.noticeId);
        if (!saved && this.taskNotifications.getErrorCode() === 'E_NOTIFICATION_INBOX_WRITE')
          this.toast('E_NOTIFICATION_INBOX_WRITE：消息已打开，已读状态未保存。');
      }
    }
    this.navigateNotification(target);
  }

  private persistHistory(keys: string[] = ['chatHistory','requestOutbox']): void {
    this.historyPartitions.mark(keys);
    if (!this.ready) return;
    if (this.historySaveTimer >= 0) clearTimeout(this.historySaveTimer);
    this.historySaveTimer = setTimeout(() => {
      this.historySaveTimer = -1;
      this.saveHistory([]).catch(() => { this.feedback = '本机记录未保存，请检查设备空间。'; this.feedbackError = true; });
    }, 300);
  }

  private rememberDraft(): boolean {
    let previous='';try{previous=this.sessionDrafts.get(this.draftSessionId);}catch{}
    const stored = this.sessionDrafts.set(this.draftSessionId, this.draft);
    if(stored&&previous!==this.draft)this.historyPartitions.mark(['sessionDraftsV1']);
    if (!stored && !this.draftLimitNotified) {
      this.draftLimitNotified = true;
      this.toast('E_DRAFT_LIMIT：草稿已达上限，请先发送或清空当前输入后切换会话。');
    }
    if (stored) this.draftLimitNotified = false;
    return stored;
  }

  private draftChanged(): void {
    if (!this.ready || !this.rememberDraft()) return;
    if (this.draftSaveTimer >= 0) clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = setTimeout(() => {
      this.draftSaveTimer = -1;
      this.saveHistory(['sessionDraftsV1']).catch(() => this.toast('E_DRAFT_SAVE：草稿未保存到本机，当前输入仍保留。'));
    }, 400);
  }

  private activateSessionDraft(sessionId: string): boolean {
    if (!sessionId || !this.rememberDraft()) return false;
    let next: string;
    try { next = this.sessionDrafts.get(sessionId); }
    catch { this.toast('E_SESSION_DRAFT_ID：会话标识无效，请重新同步。'); return false; }
    if (sessionId !== this.draftSessionId) { this.mentionedApp = {}; this.mentionGeneration++; }
    this.draftSessionId = sessionId;
    this.draft = next;
    this.imageDrafts = this.imageDraftStore.get(sessionId);
    return true;
  }

  private serializeHistoryPartition(key:string): string {
    const trace=this.nativeTrace.begin('history.serialize'),began=Date.now();
    try {
    if(key==='chatHistory')return this.conversation.serialize();
    if(key==='requestOutbox')return this.outbox.serialize();
    if(key==='sessionDraftsV1')return this.sessionDrafts.serialize();
    if(key==='chatImageDraftsV1')return this.imageDraftStore.serialize();
    if(key==='agentConversationsV1')return this.agentConversation.serialize();
    throw new Error('E_HISTORY_PARTITION');
    } finally {this.nativeTrace.finish(trace);this.experienceMetrics.record('history','serialize',Date.now()-began);}
  }

  private saveHistory(keys:string[]=HISTORY_PARTITIONS): Promise<void> {
    this.rememberDraft();this.historyPartitions.mark(keys);
    if(this.historySaveTimer>=0){clearTimeout(this.historySaveTimer);this.historySaveTimer=-1;}
    if(this.historySaveWriting)return this.persistence;
    this.historySaveWriting=true;
    this.persistence=this.persistence.catch(()=>{}).then(async()=>{
      try {
        if(!this.draftStorageReadable)throw new Error('E_DRAFT_READ');
        const pref=await preferences.getPreferences(this.context(),'factory');
        while(this.historyPartitions.hasDirty()) {
          const changed=this.historyPartitions.capture((key:string)=>this.serializeHistoryPartition(key));
          if(!changed.length)continue;
          try {
            for(const entry of changed)await pref.put(entry.key,entry.value);
            const trace=this.nativeTrace.begin('history.flush'),began=Date.now();
            try{await pref.flush();this.historyPartitions.committed(changed);}
            finally{this.nativeTrace.finish(trace);this.experienceMetrics.record('history','flush',Date.now()-began);}
          } catch {this.historyPartitions.failed(changed);throw new Error('E_HISTORY_SAVE');}
        }
      } finally {this.historySaveWriting=false;}
    });
    return this.persistence;
  }

  private async savePreference(key: string, value: boolean | string): Promise<void> {
    try {
      const pref: preferences.Preferences = await preferences.getPreferences(this.context(), 'factory');
      await pref.put(key, value);
      await pref.flush();
    } catch (error) {
      this.toast('E_CONFIG_SAVE：设置保存失败，请重试。');
    }
  }

  private maybeContinueDeferredOutbox(batch: number): void {
    if (!this.deferredOutbox || !this.outbox.pending || this.conversation.activeRequestId ||
        this.deferredSyncBatch === batch) return;
    this.deferredSyncBatch = batch;
    this.service.requestSync();
  }

  private async retryOutboxAfterSync(batch: number): Promise<void> {
    const pending = this.outbox.pending;
    if (!pending || !this.service.isForemanReady()) return;
    if (this.service.hasObservedRequestResult(pending.requestId)) return;
    if (pending.kind !== 'chat') {
      if (this.conversation.unconfirmed(pending.requestId)) this.refreshMessages();
      return;
    }
    if (this.deferredOutbox) {
      if (this.conversation.activeRequestId && this.conversation.activeRequestId !== pending.requestId) return;
      if (batch <= this.deferredSyncBatch) return;
      if (this.conversation.recoverPending(pending.requestId, pending.text,
          pending.baseTaskId, this.clock()) !== 'ready') return;
      this.deferredOutbox = false;
      await this.saveHistory();
      this.messages = this.conversation.messages.slice();
      this.waiting = true;
    }
    if (this.conversation.hasTask(pending.requestId)) {
      this.outbox.clear(pending.requestId);
      await this.saveHistory();
      return;
    }
    const reply = this.conversation.messages.find(item => item.requestId === pending.requestId && item.role === 'assistant');
    if (!reply || reply.status === 'failed') return;
    const manual = this.manualRetryRequestId === pending.requestId;
    if (!manual && pending.autoAttempts >= MAX_AUTO_ATTEMPTS) {
      if (this.conversation.unconfirmed(pending.requestId)) this.refreshMessages();
      return;
    }
    const elapsed = Date.now() - pending.lastAttemptAt;
    if (!manual && pending.lastAttemptAt && elapsed < MIN_RETRY_INTERVAL_MS) {
      if (this.outboxRetryTimer >= 0) clearTimeout(this.outboxRetryTimer);
      this.outboxRetryTimer = setTimeout(() => {
        this.outboxRetryTimer = -1;
        if (this.service.isForemanReady() && this.outbox.pending?.requestId === pending.requestId &&
            !this.conversation.hasTask(pending.requestId) &&
            !this.service.hasObservedRequestResult(pending.requestId)) this.service.requestSync();
      }, MIN_RETRY_INTERVAL_MS - elapsed);
      return;
    }
    const before = this.outbox.serialize();
    if (!this.outbox.markAttempt(Date.now(), manual)) return;
    let sent = false;
    try {
      sent = await sendAfterPersist(() => this.saveHistory(), () => {
        const current = this.conversation.messages.find(item => item.requestId === pending.requestId &&
          item.role === 'assistant');
        return this.outbox.pending === pending && this.conversation.activeRequestId === pending.requestId &&
          !!current && current.status !== 'failed' && !current.taskId &&
          this.service.isForemanReady() && !this.service.hasObservedRequestResult(pending.requestId);
      }, () => this.service.sendChat(pending.text, pending.requestId,
        pending.appId || '', pending.sessionId || 'default', pending.attachments || []));
    }
    catch {
      if (this.outbox.pending === pending && !this.service.hasObservedRequestResult(pending.requestId)) {
        this.outbox.restore(before);
      }
      throw new Error('E_OUTBOX_SAVE');
    }
    if (this.outbox.pending !== pending || this.service.hasObservedRequestResult(pending.requestId)) return;
    if (manual) this.manualRetryRequestId = '';
    if (sent) {
      this.startedAt = Date.now();
      this.lastActivity = this.startedAt;
      this.elapsed = 0;
      this.toast(manual ? '已用原请求编号再次提交，等待工厂核对。' : '正在用原请求编号核对受理状态。');
    } else if (this.conversation.unconfirmed(pending.requestId)) this.refreshMessages();
  }

  private checkUnconfirmed(requestId: string): void {
    const pending = this.outbox.pending;
    if (!pending || pending.requestId !== requestId || this.conversation.hasTask(requestId)) {
      this.toast('操作已经受理或请求已被拒绝，请同步工厂状态。'); return;
    }
    if (pending.kind !== 'chat') {
      this.toast('旧版制作请求未自动重发，原文已保留。请先核对操作状态。'); return;
    }
    if (!this.service.isForemanReady()) {
      this.toast('执行端尚未就绪，连接恢复后再核对原请求。'); this.currentTab = 4; this.showConnection = true; return;
    }
    this.manualRetryRequestId = requestId;
    if (!this.service.requestSync()) this.toast('连接已断开，请重连后核对原请求。');
    else this.toast('正在先同步操作，再核对原请求编号。');
  }

  private applyNodeTrust(value: NodeDescriptor): void {
    this.service.setConfirmedTrust({version:2,host:value.relay.host,port:value.relay.port,
      serverName:value.relay.serverName,ca:value.relay.caPem,serverCertSha256:value.relay.certSha256});
  }

  private async confirmImportedNode(value: NodeDescriptor): Promise<void> {
    if (this.saving) return;
    if (this.nodeTrustBlocked) { this.feedback='E_NODE_DESCRIPTOR：已保存的工作室信息无法核对，请保留数据并检查配置。';this.feedbackError=true;return; }
    if (!this.ready) { this.feedback='E_NODE_NOT_READY：本机仍在初始化，请稍后重试。';this.feedbackError=true;return; }
    this.saving=true;
    try {
      const pref=await preferences.getPreferences(this.context(),'factory');
      const current=await pref.get('nodeDescriptorV1','');
      if (typeof current==='string' && current) {
        if (current!==JSON.stringify(value)) throw new Error('E_NODE_SWITCH：当前版本不能切换或替换已有工作室，请保留现有数据。');
        this.feedback='此工作室已确认，请到“我的工作室”完成授权。';this.feedbackError=false;return;
      }
      const data: LegacyNodeData={credential:String(await pref.get('courierCredential','')),
        grant:String(await pref.get('nodeManagementGrantEnvelopeV1','')),
        history:String(await pref.get('chatHistory','[]')),drafts:String(await pref.get('sessionDraftsV1','{"version":1,"entries":[]}')),
        outbox:String(await pref.get('requestOutbox','null')),appOutbox:String(await pref.get('applicationOutboxV1','null')),
        cursor:Number(await pref.get('taskCursor',0)),sessionId:String(await pref.get('workspaceSessionId','default')),draft:this.draft};
      if (!canImportFirstNode(data) || this.service.hasCredential() || this.paired || this.taskCursor!==0 ||
          this.conversation.messages.length>0 || this.outbox.pending || this.applicationPending || this.taskNotifications.list().length>0 ||
          this.sessionDrafts.serialize()!=='{"version":1,"entries":[]}')
        throw new Error('E_NODE_SWITCH：本机已有工作室数据，当前版本不能切换工作室；原数据已保留。');
      if (this.service.isRunning()) await this.service.stop(this.context());
      await pref.put('nodeDescriptorV1',JSON.stringify(value));
      await pref.put('serverHost',value.relay.host);await pref.put('serverPort',value.relay.port);await pref.flush();
      this.nodeTrustBlocked=true;this.nodeDescriptor=value;this.applyNodeTrust(value);this.nodeTrustBlocked=false;this.host=value.relay.host;this.port=value.relay.port.toString();
      if (this.packagesInitialized) this.installPackages.setNodeApiBase(value.apiBase);
      this.feedback='工作室已核对。请打开“我的工作室”，提交手机授权申请并在工作室管理台批准。';this.feedbackError=false;
    } catch (error) {
      this.feedback=error instanceof Error && error.message.startsWith('E_') ? error.message : 'E_NODE_IMPORT：工作室未保存，请检查本机状态后重试。';
      this.feedbackError=true;
    } finally { this.saving=false; }
  }

  private async connect(): Promise<void> {
    if (this.saving || !this.ready) return;
    if (this.nodeTrustBlocked) { this.feedback='E_NODE_DESCRIPTOR：已保存的工作室信息无法核对，连接已停止。';this.feedbackError=true;return; }
    this.feedback = '';
    this.feedbackError = false;
    try {
      await this.service.loadTrust(this.context());
      const endpoint = parseEndpoint(this.host, this.port);
      if (this.nodeDescriptor && (endpoint.host!==this.nodeDescriptor.relay.host || endpoint.port!==this.nodeDescriptor.relay.port))
        throw new Error('E_NODE_ENDPOINT：已确认工作室的连接地址不能手工替换。');
      const debugPort = parseDebugPort(this.debugPort);
      this.saving = true;
      const pref: preferences.Preferences = await preferences.getPreferences(this.context(), 'factory');
      await pref.put('serverHost', endpoint.host);
      await pref.put('serverPort', endpoint.port);
      await pref.put('localDebugPort', debugPort);
      await pref.flush();
      this.host = endpoint.host;
      this.port = endpoint.port.toString();
      this.debugPort = debugPort.toString();
      if (!this.service.hasCredential()) {
        if (this.nodeDescriptor) {
          this.feedback='E_ENROLLMENT_REQUIRED：请先在“我的工作室”申请并领取开发连接授权。';
          this.feedbackError=true;return;
        }
        const enrollment = await loadBootstrapCredential(this.context(), pref);
        if (enrollment.credential) {
          this.service.setCredential(enrollment.credential);
          this.paired = true;
        } else {
          const ticket = await readBootstrapTicket(this.context(), pref);
          if (!ticket) {
            this.feedback = 'E_ENROLLMENT_REQUIRED：等待开发机初始化设备。';
            this.feedbackError = true;
            return;
          }
          if (ticket.attempted) {
            this.feedback = 'E_TICKET_ATTEMPTED：票据已发送，请由开发机核对后重新下发。';
            this.feedbackError = true;
            return;
          }
          this.service.setPairingTicket(ticket.code, ticket.ownerId, ticket.deviceId,
            async (): Promise<void> => {
              await pref.put('courierTicketAttempt', ticket.fingerprint);
              await pref.flush();
            });
        }
      }
      if (this.service.isRunning()) await this.service.stop(this.context());
      this.service.setServer(endpoint.host, endpoint.port);
      this.service.setDebugPort(debugPort);
      this.service.setSyncCursor(this.taskCursor);
      await this.service.start(this.context());
      this.feedback = '配置已保存，连接状态会在上方实时更新。';
      this.consumeEvents();
    } catch (error) {
      const message = (error as Error).message;
      this.feedback = message && message.indexOf('E_') === 0 ? message : 'E_CONNECT_START：连接未能启动，请检查地址和网络后重试。';
      this.feedbackError = true;
    } finally {
      this.saving = false;
    }
  }

  private async disconnect(): Promise<void> {
    await this.service.stop(this.context());
    this.feedback = '已断开。重新连接后可继续使用。';
    this.feedbackError = false;
    this.consumeEvents();
  }

  private renderAgentConversation(): void {
    if (this.agentHistoricalView) return;
    this.syncStudioScope();
    const scope=this.service.libraryScope();if(!scope){this.agentItems=[];this.agentRunning=false;return;}
    this.agentConversation.bindScope(scope);
    const cache = this.agentConversation.session(this.selectedSessionId || 'default');
    this.agentItems = cache.items.map((i: AgentItem): AgentItem => ({id:i.id,type:i.type,requestId:i.requestId,text:i.text,
      title:i.title,status:i.status,revision:i.revision,at:i.at,permissionId:i.permissionId,options:i.options.slice(),operationId:i.operationId,toolLabel:i.toolLabel,
      toolCallId:i.toolCallId,choice:i.choice,choiceKind:i.choiceKind,projectId:i.projectId,projectName:i.projectName,executionId:i.executionId}));
    this.studioSelectedIds=this.agentConversation.projectTargets(this.selectedSessionId);
    this.agentRunning = cache.running;
    this.blockedAgentMessage=this.agentConversation.pending.some((p:AgentSubmission)=>p.sessionId===this.selectedSessionId&&p.blocked===true);
  }
  private syncStudioScope():void {
    const scope=this.service.libraryScope();if(scope===this.studioDisplayScope)return;
    this.studioDisplayScope=scope;this.studioProjects=[];this.studioExecutions=[];this.studioSelectedIds=[];this.studioNextCursor='';this.studioParallel=false;this.studioCapacity=1;this.studioFeedback='';
    if(this.studioRequestId)this.workspace.cancel(this.studioRequestId);this.studioRequestId='';
  }
  private studioAction(action:string,value:string):void {
    this.syncStudioScope();
    this.studioRequestSession=this.selectedSessionId;
    this.studioFeedback=action==='list'?'正在读取工程…':'正在处理…';
    this.studioRequestId=this.requestWorkspace('conversation.studio',{sessionId:this.selectedSessionId,action:action==='more'?'list':action,cursor:action==='more'?this.studioNextCursor:undefined,
      name:action==='create'?value:undefined,parallel:action==='configure'?value==='true':undefined,
      executionId:action==='stop'?value:undefined},'studio');
    if(!this.studioRequestId)this.studioFeedback='工作室未连接，请连接后刷新。';
  }
  private readAgentConversation(): void {
    if(!this.foremanReady || !this.selectedSessionId || this.agentPollId) return;
    this.agentConversation.bindScope(this.service.libraryScope());
    const cache = this.agentConversation.session(this.selectedSessionId);
    this.agentPollAt = Date.now();
    this.agentPollId = this.requestWorkspace(cache.needsLatest || cache.cursor === 0 ? 'conversation.history' : 'conversation.events',
      cache.needsLatest || cache.cursor === 0 ? {sessionId:this.selectedSessionId,limit:50} : {sessionId:this.selectedSessionId,afterSeq:cache.cursor,limit:30}, 'conversation-read');
  }
  private pollAgentConversation(): void {
    if(!this.foremanReady || AppStorage.get<boolean>('courierForeground') === false) return;
    const now = Date.now();
    if(this.agentPollId && now-this.agentPollAt>15000) {this.workspace.cancel(this.agentPollId);this.agentPollId='';}
    const delay = this.agentRunning ? 1000 : Math.min(15000, 2000 * Math.pow(2, this.agentIdlePolls));
    if(this.currentTab === 0 && this.assistantConversationOpen && !this.agentPollId && now-this.agentPollAt>=delay) this.readAgentConversation();
    const pending = this.agentConversation.pending.find((p:AgentSubmission)=>p.blocked!==true);
    if(pending && now-this.agentSendAt>5000) this.transmitAgentSubmission(pending);
  }
  private transmitAgentSubmission(value: AgentSubmission): void {
    this.agentSendAt=Date.now();
    const id=this.requestWorkspace('conversation.send', {sessionId:value.sessionId,requestId:value.requestId,text:value.text,
      attachments:value.attachments,appId:value.appId,projectIds:value.projectIds}, 'conversation-send');
    if(id){this.agentSubmissionRequests.set(id,value.requestId);if(this.agentSubmissionRequests.size>60)this.agentSubmissionRequests.delete(this.agentSubmissionRequests.keys().next().value as string);}
  }
  private checkSessionAvailability(): void {
    if(this.foremanReady&&this.selectedSessionId)this.requestWorkspace('sessions.availability',{sessionIds:[this.selectedSessionId],force:true},'session-availability');
  }
  private resumeBlockedMessage(): void {
    if(!this.sessionAvailability.canSend||!this.foremanReady)return;
    const p=this.agentConversation.pending.find((v:AgentSubmission)=>v.sessionId===this.selectedSessionId&&v.blocked===true);
    if(p){this.agentConversation.resume(p.requestId);this.transmitAgentSubmission(p);this.renderAgentConversation();this.persistHistory(['agentConversationsV1']);}
  }
  private currentSessionBusy(): boolean { return this.agentRunning; }
  private failImageRequest(message: string): void {
    if (this.imageRequestTimer >= 0) clearTimeout(this.imageRequestTimer);
    if (this.imageRequestId) this.workspace.cancel(this.imageRequestId);
    this.imageRequestTimer = -1; this.imageRequestId = '';
    const reject = this.imageReject; this.imageReject = undefined; this.imageResolve = undefined;
    if (reject) reject(message);
  }
  private imageRpc(op: string, args: WorkspaceArgs): Promise<WorkspacePayload> {
    return new Promise<WorkspacePayload>((resolve, reject) => {
      if (this.imageRequestId || !this.foremanReady) { reject(new Error('E_WORKSPACE_OFFLINE')); return; }
      this.imageResolve = resolve; this.imageReject = (message: string) => reject(new Error(message));
      this.imageRequestId = this.requestWorkspace(op, args, 'image-upload');
      if (!this.imageRequestId) { this.failImageRequest('E_IMAGE_SEND'); return; }
      this.imageRequestTimer = setTimeout(() => this.failImageRequest('E_IMAGE_TIMEOUT'), 30000);
    });
  }
  private async addChatImages(): Promise<void> {
    if (this.imagesBusy || this.selectedSessionArchived) return;
    const session = this.selectedSessionId || 'default';
    const prior = this.imageDraftStore.get(session);
    if (prior.length >= 3) { this.toast('每条消息最多添加 3 张图片。'); return; }
    this.imagesBusy = true;
    try {
      const added = await ChatImagePicker.pick(this.context(), 3 - prior.length);
      this.imageDraftStore.set(session, [...prior, ...added]);
      if (this.selectedSessionId === session) this.imageDrafts = this.imageDraftStore.get(session);
      await this.saveHistory(['chatImageDraftsV1']);
    } catch (_) { this.toast('图片未能添加，已有输入保留。'); }
    finally { this.imagesBusy = false; }
  }
  private async removeChatImage(id: string): Promise<void> {
    if (this.imagesBusy) return;
    const session = this.selectedSessionId || 'default';
    const image = this.imageDrafts.find((item: ChatImageDraft) => item.localId === id);
    if (!image) return;
    this.imageDrafts = this.imageDrafts.filter((item: ChatImageDraft) => item.localId !== id);
    this.imageDraftStore.set(session, this.imageDrafts);
    await this.saveHistory(['chatImageDraftsV1']);
    await ChatImagePicker.remove(this.context(), image);
  }
  private async uploadChatImages(session: string, drafts: ChatImageDraft[]): Promise<ChatImageReference[]> {
    const refs: ChatImageReference[] = [];
    for (const draft of drafts) {
      if (!validImageDraft(draft) || draft.uri !== fileUri.getUriFromPath(this.context().filesDir + '/courier-chat-image-' + draft.localId + '.jpg')) throw new Error('E_IMAGE_FILE');
      if (draft.attachmentId && draft.uploaded) {
        const ref: ChatImageReference = { id: draft.attachmentId, mimeType: draft.mimeType, bytes: draft.bytes, sha256: draft.sha256 };
        if (!validImageReference(ref)) throw new Error('E_IMAGE_REFERENCE');
        refs.push(ref); continue;
      }
      const begin = await this.imageRpc('attachments.begin', { mimeType: draft.mimeType, bytes: draft.bytes, sha256: draft.sha256 });
      if (!begin.uploadId) throw new Error('E_IMAGE_UPLOAD');
      const file = await fileIo.open(draft.uri, fileIo.OpenMode.READ_ONLY);
      try {
        let offset = 0;
        const encoder = new util.Base64Helper();
        while (offset < draft.bytes) {
          const buffer = new ArrayBuffer(Math.min(6144, draft.bytes - offset));
          const count = await fileIo.read(file.fd, buffer);
          if (count < 1) throw new Error('E_IMAGE_READ');
          const chunk = await this.imageRpc('attachments.put', { uploadId: begin.uploadId, offset: offset,
            contentBase64: encoder.encodeToStringSync(new Uint8Array(buffer.slice(0, count))) });
          if (chunk.nextOffset !== offset + count) throw new Error('E_IMAGE_OFFSET');
          offset += count;
        }
        const committed = await this.imageRpc('attachments.commit', { uploadId: begin.uploadId });
        if (!committed.attachment || !validImageReference(committed.attachment) || committed.attachment.sha256 !== draft.sha256) throw new Error('E_IMAGE_COMMIT');
        refs.push(committed.attachment); draft.attachmentId = committed.attachment.id; draft.uploaded = true;
      } finally { await fileIo.close(file); }
    }
    this.imageDraftStore.set(session, drafts);
    if (this.selectedSessionId === session) this.imageDrafts = drafts.slice();
    await this.saveHistory(['chatImageDraftsV1']);
    return refs;
  }
  private async send(): Promise<void> {
    if(this.agentConversation.pending.length>=64){this.toast('待确认消息较多，请先核对已有消息；草稿已保留。');return;}
    if(this.appAgentDraft?.sessionId){this.toast('正在打开应用原对话，请稍候。');return;}
    if(this.imagesBusy || this.assistantBusy || this.sessionCreationPending) return;
    if(!this.sessionAvailability.canSend){this.toast(this.sessionAvailability.label+'，草稿已保留。');this.checkSessionAvailability();return;}
    if(this.selectedSessionArchived) {this.toast('会话已归档，请先恢复。');return;}
    if(this.assistantUncertain) {this.toast('工具选择尚未确认，请刷新后发送。');return;}
    if(!this.foremanReady) {this.toast('请先连接工作室，草稿已保留。');return;}
    const submittedDraft=this.draft;
    const text=submittedDraft.trim() || (this.imageDrafts.length?'请分析我发送的图片。':'');
    if(!text) return;
    if(text.length>4000) {this.toast('消息过长，请分段发送。');return;}
    const sessionId=this.selectedSessionId || 'default';
    const images=this.imageDrafts.slice();
    let attachments: ChatImageReference[]=[];
    if(images.length) {
      this.imagesBusy=true;
      try {attachments=await this.uploadChatImages(sessionId,images);}
      catch(error) {this.toast('E_IMAGE_SEND：图片尚未发送，草稿保留，请检查后重试。');return;}
      finally {this.imagesBusy=false;}
    }
    if(this.selectedSessionId!==sessionId || this.selectedSessionArchived) return;
    const submission: AgentSubmission={sessionId:sessionId,requestId:util.generateRandomUUID(true),text:text,
      attachments:attachments,appId:this.mentionedApp.appId,
      projectIds:this.studioSelectedIds.length?this.studioSelectedIds.slice():undefined};
    this.agentConversation.optimistic(submission); this.renderAgentConversation();
    try {await this.saveHistory();}
    catch {this.agentConversation.cancelUnsent(submission.requestId);this.renderAgentConversation();this.toast('消息未能保存，尚未发送。请检查本机存储。');return;}
    this.transmitAgentSubmission(submission);
    if(this.draft===submittedDraft) this.draft='';
    this.imageDraftStore.set(sessionId,[]); this.imageDrafts=[];this.mentionedApp={};this.mentionGeneration++;
    this.persistHistory(['agentConversationsV1','sessionDraftsV1','chatImageDraftsV1']);this.conversationScroll.reset();this.hasNewMessages=false;this.scrollToLatest();
  }

  private sendApplicationToAgent(args: WorkspaceArgs): void {
    if(this.agentConversation.pending.length>=64){this.toast('待确认消息较多，请先核对已有消息。');return;}
    if(!args.appId||!args.text?.trim()||this.sessionCreationPending||this.appAgentDraft)return;
    if(this.appAgentTimer>=0)clearTimeout(this.appAgentTimer);this.appAgentTimer=-1;
    if(!this.foremanReady){this.toast('请先连接工作室，应用需求已保留。');return;}
    const name=this.selectedItem.name||this.selectedItem.title||'应用';
    if(!this.sessionDrafts.set('appdraft-'+args.appId,args.text)){this.toast('应用需求尚未保存，请先清理未使用的草稿。');return;}
    this.persistHistory(['sessionDraftsV1']);
    const sessionId=this.selectedItem.agentSessionId;
    this.appAgentDraft={appId:args.appId,text:args.text,name:name,sessionId:sessionId};
    if(sessionId){
      if(!this.activateSessionDraft(sessionId)){this.appAgentDraft=undefined;return;}
      this.selectedSessionId=sessionId;this.selectedSessionSeq=0;this.selectedSessionArchived=false;
      this.selectedSessionTitle=this.sessionItems.find((s:WorkspaceItem)=>s.sessionId===sessionId)?.title||name;
      this.assistantUncertain=true;
      this.showTab(0, true);this.startHistory(sessionId);this.saveWorkspaceSelection();
      if(!this.requestWorkspace('sessions.get',{sessionId:sessionId})){this.failApplicationHandoff();return;}
      this.appAgentTimer=setTimeout(()=>{if(this.appAgentDraft?.sessionId===sessionId)this.failApplicationHandoff();},20000);
      return;
    }
    this.startSession(name+' · 开发');
    if(!this.sessionCreationPending)this.appAgentDraft=undefined;
  }
  private savedApplicationDraft(appId:string):string {
    if(!appId||appId.length>110)return '';
    try{return this.sessionDrafts.get('appdraft-'+appId);}catch{return '';}
  }
  private failApplicationHandoff():void {
    if(this.appAgentTimer>=0)clearTimeout(this.appAgentTimer);this.appAgentTimer=-1;
    const pending=this.appAgentDraft;this.appAgentDraft=undefined;
    if(pending?.sessionId===this.selectedSessionId&&!this.draft)this.draft=pending?.text||'';
    this.persistHistory(['sessionDraftsV1']);this.toast('原对话尚未打开，应用需求已保留，可从应用详情重试。');
  }
  private async finishApplicationHandoff(): Promise<void> {
    if(this.appAgentTimer>=0)clearTimeout(this.appAgentTimer);this.appAgentTimer=-1;
    const pending=this.appAgentDraft;if(!pending)return;this.appAgentDraft=undefined;
    if(this.selectedSessionArchived){this.toast('原对话已归档，请先在历史对话中恢复，再继续修改应用。');return;}
    const target=this.studioProjects.find((p:StudioProject)=>p.appId===pending.appId);
    this.agentConversation.setProjectTargets(this.selectedSessionId,target?[target.projectId]:[]);
    const value:AgentSubmission={sessionId:this.selectedSessionId,requestId:util.generateRandomUUID(true),text:pending.text||'',appId:pending.appId,projectIds:target?[target.projectId]:undefined};
    this.agentConversation.optimistic(value);this.showTab(0, true);this.renderAgentConversation();
    try{await this.saveHistory();}
    catch{this.agentConversation.cancelUnsent(value.requestId);this.renderAgentConversation();this.toast('应用需求未能保存，尚未发送。');return;}
    this.transmitAgentSubmission(value);this.conversationScroll.reset();this.hasNewMessages=false;this.scrollToLatest();
    if(pending.appId)this.sessionDrafts.set('appdraft-'+pending.appId,'');this.persistHistory(['agentConversationsV1','sessionDraftsV1']);
  }

  private retry(requestId: string): void {
    const taskReply = this.conversation.messages.find(item => item.requestId === requestId && item.role === 'assistant');
    if (taskReply?.taskId) {
      this.toast('操作已经受理，请重新连接同步；不要重复提交。'); return;
    }
    const requestText = this.conversation.requestText(requestId);
    if (this.draft && this.draft !== requestText) {
      this.toast('当前输入仍保留，请先处理已有草稿，再填回原需求。'); return;
    }
    if (taskReply?.appId) this.mentionedApp = this.mentionApps.find((item: WorkspaceItem) => item.appId === taskReply.appId) || {};
    this.draft = requestText;
    this.showTab(0, true);
    this.toast('原需求已填回，请确认后再发送。');
  }

  private selectImprove(taskId: string): void {
    const target = this.conversation.messages.find((item: ChatMessage) => item.role === 'assistant' && item.taskId === taskId);
    if (!target?.appId || (target.sessionId || 'default') !== this.selectedSessionId) {
      this.toast('E_APP_REFERENCE：请先在当前对话中选择已同步的应用。'); return;
    }
    const app = this.mentionApps.find((item: WorkspaceItem) => item.appId === target.appId);
    if (!app) { this.toast('E_APP_REFERENCE：应用信息尚未同步，请稍后重试。'); this.refreshMentionApps(); return; }
    this.mentionedApp = app;
    this.showTab(0, true);
  }

  private resume(taskId: string): void {
    if (!this.connected) { this.toast('请先连接工厂，再继续交付。'); this.currentTab = 4; this.showConnection = true; return; }
    if (!this.conversation.canResume(taskId)) return;
    if (!this.conversation.markResumePending(taskId, this.service.getRecoveryEpoch())) return;
    let sent = false;
    try { sent = this.service.sendResume(taskId); } catch {}
    if (!sent) {
      this.conversation.cancelResumePending(taskId);
      this.messages = this.conversation.messages.slice();
      this.toast('E_RESUME_OFFLINE：请求未能入队，请检查连接后重试。');
      return;
    }
    this.messages = this.conversation.messages.slice();
    this.toast('继续交付请求已发送，等待工厂确认。');
  }

  private clearHistory(): void {
    if (this.waiting) { this.toast('操作仍在进行，请完成或中断后再清空记录。'); return; }
    try {
      this.getUIContext().getPromptAction().showDialog({
        title: '清空本机对话？',
        message: '只删除这台手机中的记录，不会取消工厂正在处理的操作。',
        buttons: [{ text: '保留', color: this.theme.secondary }, { text: '清空', color: this.theme.red }]
      }).then(result => {
        if (result.index === 1) {
          this.secureEvents = this.secureEvents.then(async () => {
            const pref: preferences.Preferences = await preferences.getPreferences(this.context(), 'factory');
            await pref.put('chatHistory', '[]'); await pref.put('taskCursor', 0);
            await pref.put('requestOutbox', 'null'); await pref.flush();
            this.conversation.clear(); this.taskCursor = 0; this.service.setSyncCursor(0);
            if (this.outbox.pending) this.outbox.clear(this.outbox.pending.requestId);
            this.messages = []; this.waiting = false;
            this.toast('本机记录已清空，连接后会重新同步操作。');
          }).catch(() => this.toast('E_HISTORY_SAVE：无法清空本机记录，请重试。'));
        }
      }).catch(() => {});
    } catch (error) {
      this.toast('E_UI_DIALOG：无法打开确认窗口，请稍后重试。');
    }
  }

  private async unpair(): Promise<void> {
    try {
      await this.service.stop(this.context());
      const pref: preferences.Preferences = await preferences.getPreferences(this.context(), 'factory');
      for (const key of ['courierCredential', 'nodeManagementGrantEnvelopeV1', 'nodeManagementNodeIdV1',
        'nodeEnrollmentPendingV1', 'nodeCredentialNodeIdV1', 'nodeRelayClaimUncertainV1']) {
        await pref.delete(key);
      }
      await pref.flush();
      this.service.setCredential(undefined); this.paired = false;
      this.feedback = '已清除本机连接和管理授权。请在工作室接入与授权中重新申请，云端内容与已安装应用保留。';
      this.feedbackError = false;
      this.currentTab = 4; this.showConnection = true;
    } catch { this.toast('E_UNPAIR_SAVE：本机凭证清除失败，请重试。'); }
  }

  onBackPress(): boolean {
    if (this.showSplash) { this.dismissSplash(); return true; }
    if (this.showOnboarding) {
      if (this.onboardingStep > 0) this.onboardingStep--;
      else { this.showOnboarding = false; this.settingsSection = ''; }
      return true;
    }
    if (this.currentTab === 4 && (this.showConnection || this.settingsSection)) {
      if (this.settingsSection === 'git-accounts') this.closeRepositoryAccounts();
      else this.leaveSettingsDetail();
      return true;
    }
    if (this.childDepth > 0) { this.childBackSignal++; return true; }
    if (this.currentTab === 2 && this.catalogDeveloper) { this.showTab(2); return true; }
    if (this.currentTab === 3) { this.returnFromTasks(); return true; }
    if (this.currentTab !== 2) { this.showTab(2); return true; }
    return false;
  }

  private dismissSplash(): void {
    this.showSplash = false;
    if (this.splashTimer >= 0) clearTimeout(this.splashTimer);
    this.splashTimer = -1;
    if (this.materialRefreshTimer >= 0) clearTimeout(this.materialRefreshTimer);
    this.materialRefreshTimer = setTimeout(() => {
      this.materialRefreshTimer = -1;
      if (this.alive) this.getUIContext().runScopedTask(() => NativeMaterialService.refreshAvailability());
    }, 100);
  }

  private startSplashTimeout(delay: number): void {
    if (this.splashTimer >= 0) clearTimeout(this.splashTimer);
    this.splashTimer = setTimeout(() => { if (this.alive) this.dismissSplash(); }, delay);
  }

  private previewSplash(): void { this.showSplash = true; this.startSplashTimeout(this.splashImageLoadTimeout); }

  private leaveSettingsDetail(): void {
    const parent = this.settingsParents.pop();
    if (parent) { this.openSettings(parent); return; }
    if(this.settingsReturnTab>=0) {
      const tab=this.settingsReturnTab,conversation=this.settingsReturnConversation,id=this.settingsReturnId,item=this.settingsReturnItem;
      const project=this.settingsReturnProject,page=this.settingsReturnPage,direct=this.settingsReturnDirect;
      this.showTab(tab,conversation);
      if(tab===3&&id) {this.selectedId=id;this.taskDirectReturn=direct;this.requestWorkspace('tasks.get',{taskId:id});this.requestWorkspace('tasks.timeline',{taskId:id,limit:20});}
      else if(item.appId||item.projectId||item.id) {this.projectList=project;this.selectWorkspace(item);this.restoreWorkspacePage(page);}
      return;
    }
    this.showConnection = false; this.settingsSection = ''; this.settingsResult = '';
    if (this.returnToGuide) {
      this.returnToGuide = false; this.settingsSection = 'guide'; this.showOnboarding = true;
    }
  }

  @Builder
  settingsBack(title: string) {
    SecondaryPageHeader({ title: title, onBack: () => this.leaveSettingsDetail() })
      .padding({ left: UiLayout.page, right: UiLayout.page, top: 8, bottom: 8 })
  }

  @Builder
  settingsDetails() {
    Column() {
      this.settingsBack(this.settingsSection === 'updates' ? '应用更新' : this.settingsSection === 'environment' ?
        '环境自检' : this.settingsSection === 'notifications' ? '消息与操作通知' : '数据与设备')
      Scroll() {
        Column({ space: UiLayout.section }) {
          if (this.settingsSection === 'updates') {
            Text('当前版本 ' + this.version).fontSize(15).fontColor(this.theme.ink).width('100%')
            if (this.settingsResult && !this.updateCheckRequest) {
              Text(operationFeedback(this.settingsResult).message).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.theme.ink).width('100%')
            }
            if (!this.updateCheckRequest && this.canDownloadCourierUpdate(this.settingsPayload) && this.settingsPayload.notes) {
              Text(this.settingsPayload.notes || '').fontSize(14).lineHeight(23).fontColor(this.theme.secondary).width('100%')
            }
            Button(this.updateCheckRequest ? '正在检查…' : '检查更新').width('100%').height(48)
              .fontColor(this.updateCheckRequest ? this.theme.secondary : this.theme.blue)
              .backgroundColor(this.updateCheckRequest ? this.theme.surface : this.theme.blueTint)
              .enabled(!this.updateCheckRequest).onClick(() => this.checkCourierUpdate()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            if (this.clientUpdatePackage()) {
              Text('目标版本 ' + this.clientUpdatePackage()!.versionName + ' · ' + this.clientUpdateStatus())
                .fontSize(14).fontColor(this.theme.ink).width('100%')
              DownloadProgress({received:this.clientUpdatePackage()!.received,total:this.clientUpdatePackage()!.bytes,state:this.clientUpdatePackage()!.state})
              if (this.clientUpdatePackage()?.state === 'verified') {
                Button(this.upgradeMonitoring ? '正在核对升级状态' : '安装更新').width('100%').height(48)
                  .fontColor(this.theme.canvas).backgroundColor(this.theme.blue).enabled(!this.upgradeMonitoring)
                  .onClick(() => this.installClientUpdate()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
              }
              Button('查看下载与安装包').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
                .onClick(() => this.openNestedSettings('packages')).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            } else if (!this.updateCheckRequest && this.canDownloadCourierUpdate(this.settingsPayload)) {
              Button(this.updateDownloadRequest ? '正在准备更新包…' : '下载更新').width('100%').height(48)
                .fontColor(this.theme.canvas).backgroundColor(this.theme.blue).enabled(!this.upgradeMonitoring && !this.updateDownloadRequest)
                .onClick(() => this.confirmDownloadUpdate()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
            if (this.upgradeMonitoring || ['dispatching', 'dispatched', 'verification_pending', 'failed'].includes(this.settingsPayload.status || '')) {
              Button('查看升级状态').fontColor(this.theme.blue).backgroundColor(this.theme.surface)
                .onClick(() => this.requestWorkspace('courier.status', {})).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          } else if (this.settingsSection === 'environment') {
            Text('检查工作室的执行与签名条件，结果会给出下一步。')
              .fontSize(14).lineHeight(23).fontColor(this.theme.secondary).width('100%')
            if (this.environmentBusy) {
              Row({ space: 8 }) { LoadingProgress().width(20).height(20).color(this.theme.blue); Text('正在核对设备、构建工具和签名配置 · ' + this.environmentElapsed + ' 秒').fontSize(13).fontColor(this.theme.secondary).layoutWeight(1) }
              Text('可以返回其他页面；检查结果不会修改已安装应用。').fontSize(12).fontColor(this.theme.secondary)
            }
            Button(this.environmentBusy ? '正在检查…' : '重新检查').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.blueTint)
              .enabled(!this.environmentBusy).onClick(() => this.requestWorkspace('environment.check', {})).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            Button(this.showEnvironmentTechnical ? '收起技术诊断' : '查看技术诊断').height(48).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
              .onClick(() => { this.showEnvironmentTechnical = !this.showEnvironmentTechnical; this.refreshExperienceTimings(); })
            if (this.showEnvironmentTechnical) {
              Text(this.sourceDownload.cacheSummary(this.context())+'\n'+this.historyPartitions.summary()+'\n'+NativeMaterialService.diagnostics()).fontSize(12).lineHeight(20).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice).id('native-material-diagnostics')
              Text('阶段：cache=缓存读取，roundtrip=往返，serverQueue=工作室分派等待，serverWork=处理（含内部等待），nextFrame=收到数据至下一帧开始。\n成功样本不足100时仅显示中位与范围，不估计尾部分位数。\n' + this.recentReadTimings.join('\n')).fontSize(12).lineHeight(20).fontColor(this.theme.secondary).copyOption(CopyOptions.LocalDevice)
            }
          } else if (this.settingsSection === 'notifications') {
            Text('通知提醒任务的关键结果，点击可返回对应应用。关闭通知仍可在应用中查看结果。').fontSize(14).lineHeight(23).fontColor(this.theme.secondary).width('100%')
            Button(this.notificationsEnabled ? '关闭消息与操作通知' : '开启消息与操作通知').width('100%').height(48)
              .fontColor(this.theme.blue).backgroundColor(this.theme.blueTint).onClick(() => this.toggleNotifications()).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            Text('应用内提醒：' + (this.notificationsEnabled ? '已开启（系统权限请查看详情）' : '已关闭') + '\n离线通知：' + (this.remotePushCode === 'PUSH_REGISTERED' ? '已登记，送达仍需实际验证' : '尚未确认就绪'))
              .fontSize(14).lineHeight(24).fontColor(this.theme.ink).width('100%')
            Button(this.showNotificationDetails ? '收起通知详情' : '查看权限、登记与送达详情').height(48).fontColor(this.theme.secondary).backgroundColor(Color.Transparent)
              .onClick(() => { this.showNotificationDetails = !this.showNotificationDetails; })
            if (this.showNotificationDetails) {
            Text(notificationStatus(this.notificationsEnabled, this.foremanReady, this.remoteUnregisterPending, this.remotePushCode).local)
              .fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
            Text(notificationStatus(this.notificationsEnabled, this.foremanReady, this.remoteUnregisterPending, this.remotePushCode).remote)
              .fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
            Text(notificationStatus(this.notificationsEnabled, this.foremanReady, this.remoteUnregisterPending, this.remotePushCode).connection)
              .fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
            Text('状态代码：' + notificationStatus(this.notificationsEnabled, this.foremanReady, this.remoteUnregisterPending, this.remotePushCode).code)
              .fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
              .copyOption(CopyOptions.LocalDevice).id('notification-status-code')
            if (this.remotePushQueue) {
              Text(this.remotePushQueue).fontSize(12).lineHeight(20).fontColor(this.theme.secondary).width('100%')
            }
            }
            Button('检查云端通知状态').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
              .enabled(!this.pushRequestInFlight && !this.remoteUnregisterPending).onClick(() => this.checkPushStatus())
              .id('check-push-status').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            if (this.remoteUnregisterPending || this.notificationsEnabled) {
              Button('重新同步远程通知').width('100%').height(48).fontColor(this.theme.blue).backgroundColor(this.theme.surface)
                .onClick(() => {
                  if (this.remoteUnregisterPending) this.unregisterPush();
                  else void this.remotePush.enable().then((code: string) => {
                    if (this.remotePushCode !== 'PUSH_REGISTERED') this.remotePushCode = code;
                  }).catch(() => { this.remotePushCode = 'E_PUSH_TOKEN'; });
                }).attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          } else {
            Row() {
              Column({ space: 6 }) {
                Text('启动时自动连接').fontSize(15).fontColor(this.theme.ink)
                Text('使用已保存的工作室').fontSize(12).fontColor(this.theme.secondary)
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.autoConnect }).selectedColor(this.theme.blue)
                .onChange((value: boolean) => { this.autoConnect = value; this.savePreference('autoConnect', value); })
                .id('auto-connect-toggle')
            }.width('100%')
            Divider().color(this.theme.border)
            Text('本机对话共有 ' + this.messages.length + ' 条。清空后仍可从工作室读取已保存的操作。')
              .fontSize(13).lineHeight(21).fontColor(this.theme.secondary).width('100%')
            Button('清空本机对话').width('100%').height(48).fontColor(this.theme.red).backgroundColor(this.theme.surface)
              .onClick(() => this.clearHistory()).id('clear-history-button').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            if (this.paired) {
              Button('解除设备配对').width('100%').height(48).fontColor(this.theme.red).backgroundColor(this.theme.surface)
                .onClick(() => this.confirmUnpair()).id('unpair-button').attributeModifier(new ActionMaterial(this.theme, 14, this.fontScale))
            }
          }
          if (this.settingsResult && this.settingsSection === 'environment') {
            Text(this.settingsResult).fontSize(13).lineHeight(22).fontColor(this.theme.secondary).width('100%')
              .padding(16).backgroundColor(this.theme.surface).borderRadius(14).copyOption(CopyOptions.LocalDevice)
          }
        }.width('100%').padding(UiLayout.page).alignItems(HorizontalAlign.Start)
      }.width('100%').layoutWeight(1).align(Alignment.TopStart).scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
    }.width('100%').height('100%')
  }

  private activeNativeIndex(): number {
    return nativeIndexForRoute(this.currentTab, this.tasksReturnTab);
  }

  private selectNativeTab(index: number): void {
    const route = routeForNativeTab(index);
    if (route === undefined) return;
    // A tab tap leaves the editor's draft intact while dismissing its keyboard.
    this.getUIContext().getFocusController().clearFocus();
    if (shouldOpenPrimaryTab(this.currentTab, route, this.childDepth, this.showOnboarding,
      this.showConnection, this.settingsSection)) {
      this.showOnboarding = false;
      this.showTab(route);
    }
    this.syncNativeTabs();
  }

  private syncNativeTabs(): void {
    this.tabsController.changeIndex(this.activeNativeIndex());
  }

  private nativeTabChanged(index: number): void {
    // Route selection has one owner. Native initialization/material rebuild
    // callbacks must never overwrite it with a default or stale index.
    if (this.activeNativeIndex() !== index) this.syncNativeTabs();
  }

  private async changeImmersive(value: boolean): Promise<void> {
    const saved = await NativeMaterialService.setEnabled(this.context(), value);
    if (!this.alive) return;
    this.getUIContext().runScopedTask(() => {
      NativeMaterialService.refreshAvailability();
      if (!saved) this.toast('E_MATERIAL_SAVE：光感设置未保存，请重试。');
    });
  }

  private clearNativeBarMaterial(): CommonModifier {
    return new CommonModifier().systemMaterial(uiMaterial.Material.empty);
  }

  @Builder
  navigation(label: string, icon: Resource, index: number, identifier: string) {
    NativeTabBarItem({ label: label, icon: icon, selected: this.activeNativeIndex() === index,
      identifier: identifier, supported: this.immersiveAvailable, badgeCount: index === 1 ? this.installedUpdateCount : 0,
      immersive: this.immersiveAvailable && this.immersiveEnabled,
      onSelect: () => this.selectNativeTab(index) })
  }

  @Builder
  pageHost() {
      Column() {
        if (this.showOnboarding) {
          OnboardingPage({ step: $onboardingStep, route: $onboardingRoute, paired: this.paired, connected: this.connected, foremanReady: this.foremanReady,
            environment: this.settingsResult,
            onConnection: () => { this.returnToGuide = true; this.showOnboarding = false; this.openSettings('connection'); },
            onCheck: () => this.requestWorkspace('environment.check', {}),
            onFinish: (openAssistant: boolean) => {
              this.showOnboarding = false; this.onboardingStep = 0; this.savePreference('onboardingSeen', true);
              this.showTab(openAssistant ? 0 : 2);
            } })
        } else if (this.currentTab === 0) {
          CreationPage({ backSignal: this.childBackSignal, conversationOpen: $assistantConversationOpen, sessionCreating: this.sessionCreationPending, onDepthChanged: (depth: number) => { this.childDepth = depth; }, messages: this.visibleMessages, agentItems: this.agentItems, nativeMode: true,
            permissionMode:this.agentPermissionMode,permissionModeBusy:this.agentPermissionBusy,
            onPermissionMode:(mode:string)=>this.changeAgentPermissionMode(mode),
            studioProjects:this.studioProjects,studioExecutions:this.studioExecutions,studioSelectedIds:this.studioSelectedIds,
            studioFeedback:this.studioFeedback,studioCapacity:this.studioCapacity,studioParallel:this.studioParallel,studioHasMore:this.studioNextCursor.length>0,
            onStudio:(action:string,value:string)=>this.studioAction(action,value),
            onStudioSelect:(ids:string[])=>{this.agentConversation.setProjectTargets(this.selectedSessionId,ids);this.studioSelectedIds=ids.slice();this.persistHistory(['agentConversationsV1']);},
            onStop: () => { this.requestWorkspace('conversation.stop', {sessionId:this.selectedSessionId}, 'conversation-control'); },
            onDelivery: (operationId: string) => this.openTaskPackage(operationId),
            onPermission: (permissionId: string, optionId: string) => { this.requestWorkspace('conversation.permission', {sessionId:this.selectedSessionId,permissionId:permissionId,optionId:optionId || null}, 'conversation-control'); },
            imageDrafts: this.imageDrafts, imagesBusy: this.imagesBusy,
            onAddImages: () => { void this.addChatImages(); }, onRemoveImage: (id: string) => { void this.removeChatImage(id); },
            assistantTools: this.assistantTools, assistantSelection: this.assistantSelection.toolId ? this.assistantSelection : this.assistantDefaultSelection, assistantStatus: this.assistantStatus, assistantBusy: this.assistantBusy,
            availability: this.sessionAvailability, blockedMessage: this.blockedAgentMessage, onAvailabilityCheck: ()=>this.checkSessionAvailability(), onBlockedResume: ()=>this.resumeBlockedMessage(),
            boundToolId: this.selectedSessionToolId, toolBindingUnknown: this.selectedSessionToolUnknown, sessionToolFilter: this.sessionToolFilter,
            onAssistantRefresh: () => this.assistantRequestOperation('assistant.capabilities', {}),
            onModelManagement: () => this.openSettings('node'),
            onAssistantSelect: (toolId: string, model: string, profileId: string) => this.assistantRequestOperation('sessions.configure', { sessionId: this.selectedSessionId, toolId: toolId, model: model, profileId: profileId }),
            onAssistantNew: (toolId: string, model: string, profileId: string) => this.startSession('新对话',{toolId:toolId,model:model,profileId:profileId}),
            sessionItems: this.sessionItems, sessionQuery: this.sessionQuery, selectedSessionId: this.selectedSessionId, selectedSessionTitle: this.selectedSessionTitle, sessionArchived: this.selectedSessionArchived, showArchived: this.showArchivedSessions, sessionListCursor: this.sessionListCursor,
            historyReadOnly: this.agentHistoricalView, historyCursor: this.historyCursor, historyLoading: this.historyLoading, historyError: this.historyError,
            historyWindowShifted: this.historyWindowShifted, hasNewMessages: this.hasNewMessages,
            onConversationMove: () => { this.conversationScroll.userMoved(); },
            readingPosition:this.readingMemory.position(this.readingKey(this.selectedSessionId)),
            expandedCards:this.readingMemory.expandedIds(this.readingKey(this.selectedSessionId)),
            onReadingPosition:(sessionId:string,position:ConversationPosition)=>{this.readingMemory.save(this.readingKey(sessionId),position);
              if(this.currentTab===0&&this.assistantConversationOpen&&sessionId===this.selectedSessionId&&!this.conversationRestoring)this.conversationScroll.browsing=!position.atLatest;},
            onRestoringPosition:(restoring:boolean,atLatest:boolean)=>{this.conversationRestoring=restoring;
              if(!restoring&&this.currentTab===0&&this.assistantConversationOpen)this.conversationScroll.browsing=!this.readingMemory.position(this.readingKey(this.selectedSessionId)).atLatest;},
            onCardExpansion:(sessionId:string,id:string,value:boolean)=>this.readingMemory.expand(this.readingKey(sessionId),id,value),
            readPageOffset:(key:string)=>this.readingMemory.offset(this.readingKey(key)),
            onPageOffset:(key:string,offset:number)=>this.readingMemory.saveOffset(this.readingKey(key),offset),
            onConversationBottom: () => { this.conversationScroll.settledAtBottom(); this.hasNewMessages = false; },
            onGoLatest: () => { this.conversationScroll.reset(); this.hasNewMessages = false; this.scrollToLatest(); },
            appItems: this.mentionApps, mentionedApp: this.mentionedApp, mentionLoading: this.mentionLoading, mentionTruncated: this.mentionTruncated,
            onMentionChanged: (app: WorkspaceItem) => { this.mentionedApp = app; this.mentionGeneration++; },
            onDraftChanged: (text: string) => { if (text !== this.draft) this.draft = text; },
            onSession: (op: string, id: string, title: string) => {
              if (op === 'select') {
                if (!this.activateSessionDraft(id)) return;
                this.assistantConversationOpen = true;
                this.sessionCreation.selectionChanged();
                this.sessionCreationPending = false;
                this.requestReader.clear(); this.replyTaskId = ''; this.replyText = '';
                this.selectedSessionId = id;
                this.agentPermissionMode = this.sessionItems.find((item: WorkspaceItem) => item.sessionId === id)?.permissionMode || 'ask';
                this.selectedSessionTitle = this.sessionItems.find((item: WorkspaceItem) => item.sessionId === id)?.title || '';
                this.selectedSessionSeq = this.sessionItems.find((item: WorkspaceItem) => item.sessionId === id)?.seq || 0;
                const session=this.sessionItems.find((item: WorkspaceItem)=>item.sessionId===id);
                this.sessionAvailability=session?.availability||{state:'checking',label:'正在检查 AI 工具',reason:'',action:'recheck',canSend:false};
                this.selectedSessionToolId=session?.boundToolId||'';this.selectedSessionToolUnknown=session?.toolBindingUnknown===true;
                this.assistantSelection = session?.selection || { toolId: this.selectedSessionToolId, model: '' }; this.assistantStatus = '';
                this.selectedSessionArchived = this.sessionItems.find((item: WorkspaceItem) => item.sessionId === id)?.archived === true;
                this.startHistory(id);
                this.sessionResult = '';
                this.timelineTaskId = ''; this.timelineCursor = 0; this.timelineItems = [];
                this.saveWorkspaceSelection();
                if (id) {
                  this.requestWorkspace('sessions.get', { sessionId: id });
                }
              } else if (op === 'sessions.tool') {
                this.sessionToolFilter=id;this.refreshSessions();
              } else if (op === 'sessions.toggle') {
                this.showArchivedSessions = !this.showArchivedSessions; this.refreshSessions();
              } else if (op === 'sessions.search') {
                this.searchSessions(title);
              } else if (op === 'sessions.more') {
                if (this.sessionListCursor > 0) this.requestWorkspace('sessions.list', { archived: this.showArchivedSessions,
                  pinned: false, query: this.sessionQuery, toolId:this.sessionToolFilter||undefined, beforeCursor: this.sessionListCursor, limit: 20 });
              } else if (op === 'sessions.history.more') {
                this.requestHistory(true, title);
              } else if (op === 'sessions.history.latest') {
                this.startHistory(this.selectedSessionId);
              } else if (op === 'sessions.history.retry') {
                this.startHistory(this.selectedSessionId);
              }
              else if (op === 'sessions.new') this.startSession(title);
              else if (op === 'sessions.rename') this.requestWorkspace(op, { sessionId: id, title: Array.from(title.trim()).slice(0, 24).join('') });
              else if (op === 'sessions.pin' || op === 'sessions.unpin')
                this.requestWorkspace('sessions.pin', { sessionId: id, pinned: op === 'sessions.pin' });
              else if (op === 'sessions.delete') {
                if ((this.outbox.pending && (this.outbox.pending.sessionId || 'default') === id) || this.agentConversation.pending.some((p:AgentSubmission)=>p.sessionId===id)) {
                  this.toast('该对话有尚未确认的请求，请先核对后再删除。'); return;
                }
                this.requestWorkspace('sessions.delete', { sessionId: id });
              }
              else if (op === 'sessions.archive' || op === 'sessions.restore')
                this.requestWorkspace('sessions.archive', { sessionId: id, archived: op === 'sessions.archive' });
              else if (op === 'sessions.list') this.refreshSessions();
              else this.requestWorkspace(op, { limit: 20 });
            }, connected: this.foremanReady, relayConnected: this.connected, waiting: this.currentSessionBusy(),
            elapsed: this.elapsed, draft: $draft, scroller: this.scroller,
            onSend: () => this.send(), onConnection: () => this.openSettings('connection'),
            onReadRequest: (taskId: string) => this.readRequest(taskId),
            onReadReply: (taskId: string) => this.readReply(taskId),
            onRetry: (requestId: string) => { if (!this.selectedSessionArchived) this.retry(requestId); else this.toast('请先恢复会话。'); },
            onCheckRequest: (requestId: string) => { if (!this.selectedSessionArchived) this.checkUnconfirmed(requestId); else this.toast('请先恢复会话。'); },
            onResume: (taskId: string) => { if (!this.selectedSessionArchived) this.resume(taskId); else this.toast('请先恢复会话。'); },
            onImprove: (taskId: string) => { if (!this.selectedSessionArchived) this.selectImprove(taskId); else this.toast('请先恢复会话。'); },
            onTaskRecords: () => this.openTasks(),
            onOperationTask: (taskId: string) => this.openLibraryTask(taskId) })
        } else if (this.currentTab >= 1 && this.currentTab <= 3) {
          WorkspacePage({ communityPending:this.communityPending, appPackage: this.packageItems.filter((item: InstallPackageItem) => item.appId === this.selectedId && item.versionCode >= (this.selectedItem.library?.installation.versionCode || 0)).sort((a: InstallPackageItem,b: InstallPackageItem)=>b.versionCode-a.versionCode)[0], onDownloads: () => this.openAppPackages(this.selectedId), sourceExportBusy: this.sourceExportBusy, sourceCleanupPending:this.sourceCleanupPending, onSourceCleanup:()=>{void this.retrySourceCleanup();}, onCancelExport: () => { if(this.sourceDownload.isVerified())this.toast('文件已校验，正在交给系统保存或分享；可在系统窗口取消。');else void this.cancelSourceDownload(); }, savedLibraryFilter: this.appLibraryFilter, backSignal: this.childBackSignal, primarySignal: this.primaryPageSignal, onDepthChanged: (depth: number) => { this.childDepth = depth; }, section: this.currentTab, connected: this.foremanReady, relayConnected: this.connected, projectList: this.projectList,
            onPageChanged:(page:string)=>{this.workspacePage=page;},
            readPageOffset:(key:string)=>this.readingMemory.offset(this.readingKey('workspace:'+key)),
            onPageOffset:(key:string,offset:number)=>this.readingMemory.saveOffset(this.readingKey('workspace:'+key),offset),
            externalUpdateItem: this.externalUpdateItem, externalUpdateBusy: this.externalUpdateBusy, externalUpdateFeedback: this.externalUpdateFeedback,
            onExternalUpdate: (id: string, force: boolean) => this.readExternalUpdate(id, force),
            repositoryBusy: this.repositoryBusy, repositoryOperation: this.repositoryOperation,
            repositoryResponse: this.repositoryResponse, repositoryContext: this.repositoryContext,
            onRepositoryRequest: (op: string, args: WorkspaceArgs, appId: string, retryId: string) => { void this.requestRepository(op, args, appId, retryId); },
            onRepositoryAccounts: (appId: string) => this.openRepositoryAccounts(appId),
            onRepositoryTask: (id: string) => this.openLibraryTask(id),
            favoriteDevelopers:this.favoriteDevelopers, onFavoriteDeveloper:(developer:MarketDeveloper)=>{void this.toggleDeveloper(developer);},
            latestPreviewItems: this.latestPreviewItems, latestPreviewBusy: this.latestPreviewBusy,
            latestPreviewFeedback: this.latestPreviewFeedback, onRefreshLatest: () => this.refreshLatestPreview(true),
            discoverySections: this.discoverySections, developerId: this.catalogDeveloper, developerName: this.catalogDeveloperName,
            relatedApps: this.relatedApps, installationReadScopes: this.installationReads.map((value: string) => value.split(':')[0]),
            projectContentJson: this.projectContentJson, projectContentStale: this.projectContentStale,
            onRefreshDiscovery: () => this.refreshDiscovery(true),
            onRefreshSection: (id: string) => this.requestWorkspace('catalog.list', {category:id,limit:6,force:true}, 'home-' + id),
            onRefreshEditorial: () => this.requestWorkspace('catalog.content', { force: true }, 'editorial'),
            onDeveloper: (developer: MarketDeveloper) => this.openMarketDeveloper(developer),
            onLeaveDeveloper: () => this.showTab(2),
            onLeaveCategory: () => { this.catalogCategory = ''; this.librarySearchQuery = ''; this.closeWorkspaceDetail(); this.requestWorkspace('catalog.list', { category: '', query: '', limit: 20 }); },
            onCreate: () => this.showTab(0),
            onDiscover: () => this.showTab(2),
            onCatalogApp: (item: WorkspaceItem) => { this.showTab(2); this.selectWorkspace(item); },
            onContentReady: () => this.contentReady(),
            items: this.workspaceItems, listLoading: this.workspaceListLoading, hasCachedList: this.workspaceHasCache, lastReadAt: this.workspaceReadAt, result: this.workspaceResult, selectedId: this.selectedId,
            selectedTask: this.selectedTask, selectedItem: this.selectedItem, detailLoading: this.detailLoading,
            rankingActionsReady:this.rankingActionsReady, rankingItems: this.rankingItems, rankingBusy: this.rankingBusy, rankingFeedback: this.rankingFeedback, rankingCursor: this.rankingCursor,
            payload: this.detailPayload, applicationDraftText:this.savedApplicationDraft(this.selectedId),
            sourceItems: this.sourceItems, sourceCursor: this.sourceCursor, versionItems: this.versionItems, timelineItems: this.timelineItems,
            versionNotice: this.versionNotice, installationItems: this.installationItems, installationNotice: this.installationNotice,
            onReadVersions: (project: boolean) => this.readVersionRecords(project),
            taskRequestText: this.taskRequestText, taskReplyText: this.taskReplyText, taskRequestLoading: this.taskRequestLoading,
            taskReplyLoading: this.taskReplyLoading, taskLogsLoading: this.taskLogsLoading, busy: this.operationInFlight,
            applicationPending: this.applicationPending, developAccepted: this.developAccepted,
            openForm: this.openWorkspaceForm, cursor: this.workspaceCursor,
            timelineCursor: this.timelineCursor, timelineTaskId: this.timelineTaskId,
            onRequest: (op: string, args: WorkspaceArgs) => { if (op === 'packages.open') this.openTaskPackage(args.taskId || ''); else if (op === 'apps.develop') this.sendApplicationToAgent(args); else if (op === 'library.source') this.openLibrarySource(args.id || ''); else if (op === 'library.task') this.openLibraryTask(args.taskId || ''); else this.requestWorkspace(op, args); },
            onPrimaryItem: (item: WorkspaceItem) => this.primaryLibraryItem(item),
            onLayoutChanged: (grid: boolean) => { void this.savePreference('libraryGrid', grid); },
            onDevelopCheck: () => this.retryApplication(),
            onSelect: (item: WorkspaceItem) => this.selectWorkspace(item),
            onCloseDetail: () => this.closeWorkspaceDetail(), onBuildProject: (id: string) => this.buildProject(id),
            onRefreshTask: (id: string) => { this.taskDetailContentId = ''; this.requestWorkspace('tasks.get', { taskId: id });
              this.requestWorkspace('tasks.timeline', { taskId: id, limit: 20 }); },
            onBack: () => this.returnFromTasks(),
            onOpen: () => this.openSelectedApplication(),
            onOpenSource: (repository: string) => this.openSourceRepository(repository),
            onConnection: () => this.openSettings('connection') })
        } else if (this.showConnection) {
          Column() {
            this.settingsBack('工作室')
            ConnectionPage({ connected: this.connected, foremanReady: this.foremanReady,
              paired: this.paired, running: this.running, saving: this.saving,
              sessions: this.sessions, issue: this.connectionIssue, phase: this.connectionPhase,
              backgroundStatus: this.backgroundStatus, backgroundHistory: this.backgroundHistory,
              backgroundDiagnosticBytes: this.backgroundDiagnosticBytes,
              feedback: this.feedback, feedbackError: this.feedbackError,
              logs: this.logs, host: $host, port: $port, debugPort: $debugPort,
              onConnect: () => this.connect(), onDisconnect: () => this.disconnect(),
              onConfirmNode: (value: NodeDescriptor) => { void this.confirmImportedNode(value); },
              onNodeManagement: () => this.openNestedSettings('node') })
          }.width('100%').height('100%')
        } else if (this.settingsSection === 'appearance') {
          AppearancePage({ onBack: () => this.leaveSettingsDetail(),
            onPreview: () => this.previewSplash(),
            onImmersive: (value: boolean) => { void this.changeImmersive(value); },
            onModeChanged: (mode: AppearanceMode) => this.changeAppearance(mode) })
        } else if (this.settingsSection === 'node') {
          NodeManagementPage({ onBack: () => this.leaveSettingsDetail(),
            onPaired: (credential: CourierCredential) => {
              if (this.nodeDescriptor) { this.service.setCredential(credential);this.paired=true; }
            } })
        } else if (this.settingsSection === 'packages') {
          InstallPackagesPage({ focusTaskId:this.packageFocusTaskId,focusRequest:this.packageFocusRequest,cleanupBusy:this.packageCleaning,cleanupStatus:this.packageCleanupStatus,cleanupFailed:this.packageCleanupFailed.length,onCleanup:(ids:string[])=>{void this.cleanPackages(ids);},onRetryCleanup:()=>{void this.cleanPackages(this.packageCleanupFailed,this.packageCleanupOldOnly);}, ownBundle: this.ownBundleName, ownVersion: this.appVersionCode, items: this.packageItems, feedback: this.packageFeedback, busyId: this.packageInstallPending, onBack: () => this.leaveSettingsDetail(),
            onRefresh: () => this.refreshPackages(true),
            onPause: (id: string) => { void this.packageAction('pause', id); },
            onResume: (id: string) => { void this.packageAction('resume', id); },
            onRetry: (id: string) => { void this.packageAction('retry', id); },
            onRemove: (id: string) => { void this.packageAction('remove', id); },
            onInstall: (id: string) => { void this.packageAction('install', id); } })
        } else if (this.settingsSection === 'devices') {
          ConnectedDevicesPage({ devices: this.connectedDevices, feedback: this.deviceFeedback, busy: this.deviceBusy, connected: this.connected, checkedAt: this.deviceCheckedAt,
            onBack: () => this.leaveSettingsDetail(), onRefresh: () => this.refreshDevices(),
            onRemove: (id: string) => this.refreshDevices(id) })
        } else if (this.settingsSection === 'git-accounts') {
          GitAccountsPage({ onBack: () => this.closeRepositoryAccounts(), onNode: () => this.openNestedSettings('node') })
        } else if (this.settingsSection) {
          this.settingsDetails()
        } else {
          SettingsPage({ scrollOffset: $settingsScroll, paired: this.paired, connected: this.connected, foremanReady: this.foremanReady, running: this.running, issue: this.connectionIssue,
            version: this.version, appearance: this.appearanceMode,
            onNavigate: (section: string) => this.openSettings(section) })
        }
      }.width('100%').height('100%').padding({ bottom: UiLayout.navigationBar(this.fontScale) + 8 })
        .backgroundColor(Color.Transparent)
        .onTouch((event: TouchEvent) => {
          // Inputs stop only touch bubbling; native editing and selection remain enabled.
          if (event.type === TouchType.Up) this.getUIContext().getFocusController().clearFocus();
        })
  }

  @Builder
  tabPages() {
    TabContent() { if (this.activeNativeIndex() === 0) { this.pageHost() } }
      .backgroundColor(Color.Transparent)
      .tabBar(this.navigation('应用发现', $r('app.media.nav_discover'), 0, 'nav-discover'))
    TabContent() { if (this.activeNativeIndex() === 1) { this.pageHost() } }
      .backgroundColor(Color.Transparent)
      .tabBar(this.navigation('我的应用', $r('app.media.nav_apps'), 1, 'nav-apps'))
    TabContent() { if (this.activeNativeIndex() === 2) { this.pageHost() } }
      .backgroundColor(Color.Transparent)
      .tabBar(this.navigation('工厂助手', $r('app.media.nav_create'), 2, 'nav-create'))
    TabContent() { if (this.activeNativeIndex() === 3) { this.pageHost() } }
      .backgroundColor(Color.Transparent)
      .tabBar(this.navigation('配置管理', $r('app.media.nav_settings'), 3, 'nav-settings'))
  }

  build() {
    Stack() {
      AppBackdrop()
      if (!this.showSplash) {
        if (this.immersiveAvailable && this.immersiveEnabled) {
          Tabs({ barPosition: BarPosition.End, index: 0, controller: this.tabsController }) { this.tabPages() }
            .width('100%').height('100%').backgroundColor(Color.Transparent).vertical(false).scrollable(false).barMode(BarMode.Fixed)
            .barOverlap(true).animationDuration(0)
            .barHeight(UiLayout.navigationBar(this.fontScale), true)
            .barFloatingStyle({ barSideMargin: 12, barBottomMargin: 4,
              systemMaterial: NativeMaterialService.tabMaterial() })
            .onAppear(() => this.syncNativeTabs())
            .onChange((index: number) => this.nativeTabChanged(index)).id('courier-native-tabs')
        } else if (this.immersiveAvailable) {
          Tabs({ barPosition: BarPosition.End, index: 0, controller: this.tabsController,
            barModifier: this.clearNativeBarMaterial() }) { this.tabPages() }
            .width('100%').height('100%').backgroundColor(Color.Transparent).vertical(false).scrollable(false).barMode(BarMode.Fixed)
            .barOverlap(true).animationDuration(0).barHeight(UiLayout.navigationBar(this.fontScale)).barBackgroundColor(this.theme.surface)
            .onAppear(() => this.syncNativeTabs())
            .onChange((index: number) => this.nativeTabChanged(index)).id('courier-native-tabs')
        } else {
          Tabs({ barPosition: BarPosition.End, index: 0, controller: this.tabsController }) { this.tabPages() }
            .width('100%').height('100%').backgroundColor(Color.Transparent).vertical(false).scrollable(false).barMode(BarMode.Fixed)
            .barOverlap(true).animationDuration(0).barHeight(UiLayout.navigationBar(this.fontScale))
            .barBackgroundColor(this.immersiveEnabled ? this.theme.frosted : this.theme.surface)
            .barBackgroundBlurStyle(this.immersiveEnabled ? BlurStyle.COMPONENT_REGULAR : BlurStyle.NONE)
            .onAppear(() => this.syncNativeTabs())
            .onChange((index: number) => this.nativeTabChanged(index)).id('courier-native-tabs')
        }
      }
      if (!this.showSplash && this.operationNotice) {
        Column() { this.operationFeedbackCard() }.width('100%').padding({ left: 16, right: 16, bottom: UiLayout.navigationBar(this.fontScale) + 12 }).align(Alignment.Bottom)
      }
      if (this.showSplash) { SplashScreen({ onFinish: () => this.dismissSplash(),
        onReady: () => { if (this.showSplash) this.startSplashTimeout(this.splashMinimumDuration); } }) }
    }.width('100%').height('100%').backgroundColor(this.theme.canvas)
  }
}
