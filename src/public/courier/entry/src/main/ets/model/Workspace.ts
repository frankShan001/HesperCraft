import type { ApplicationOperation } from './Conversation';
import type { ChatImageReference } from './ChatAttachments';
import type { InstallPackageDescriptor } from './InstallPackage';
import { readRequestSignature, WORKSPACE_READ_TIMEOUT_MS } from './RequestPolicy';

export interface WorkspaceArgs {
  baseCommit?: string;
  iconKeys?: string[]; summaryOnly?: boolean; experienceTrace?: boolean;
  action?:string; projectIds?:string[]; parallel?:boolean; executionId?:string;
  sessionIds?: string[];
  bundleType?: string;
  metric?: string;
  deviceId?: string;
  permissionMode?: string;
  attachments?: ChatImageReference[]; permissionId?: string; optionId?: string | null;
  platform?: 'github' | 'gitcode' | 'gitee'; accountId?: string; repositoryId?: string; fullName?: string;
  branch?: string; newBranch?: string; private?: boolean; previewId?: string; message?: string; page?: number; requestId?: string;
  packageId?: string;
  uploadId?: string; mimeType?: string; bytes?: number; contentBase64?: string; sha256?: string;
  filter?: string; category?: string; developer?: string;
  prepare?: boolean; force?: boolean; ref?: string;
  pushToken?: string;
  enabled?: boolean;
  cursor?: string | number; afterSeq?: number; beforeSeq?: number; order?: string; beforeCursor?: number; limit?: number; archived?: boolean; pinned?: boolean; title?: string; state?: string; appId?: string; sessionId?: string; taskId?: string; excludeSessionIds?: string[];
  id?: string; projectId?: string; subPath?: string; name?: string; query?: string; path?: string; repository?: string;
  commit?: string; downloadToken?: string; text?: string; version?: string;
  offset?: number; toolId?: string; model?: string; profileId?: string;
}
export interface WorkspaceError { code: string; message: string; }
export interface WorkspaceResult {
  version: number; requestId: string; op: string; ok: boolean;
  data?: string; error?: WorkspaceError;
}
export interface WorkspaceCheck { code?: string; label?: string; status?: string; next?: string; }
export interface SourceIssue { code: string; severity: string; ruleId: string; path: string; line?: number; summary: string; }
export interface SourceFacts { bundleName?: string; versionCode?: number; permissions?: string[]; license?: string; }
export interface SourceScope { complete: boolean; scannedFiles: number; scannedBytes: number; manifestSha256: string;
  excludedDirectories?: string[]; unscanned?: string[]; reviewStatus?: string; omittedIssues?: number; }
export interface SourceChecks { version: number; commit: string; issues: SourceIssue[]; facts: SourceFacts;
  evidence: WorkspaceFile[]; scope: SourceScope; }
export interface WorkspaceDelivery { available: boolean; reason?: string; mode?: string; taskId?: string; appId?: string; }
export interface ExternalSourceRef { id: string; repository: string; commit: string; subPath: string; }
export interface WorkspaceReview { status?: string; summary?: string; commit?: string; evidence?: string[]; }
export interface WorkspaceChanges { added?: string[]; modified?: string[]; removed?: string[]; }
export interface WorkspacePreview { url: string; caption: string; kind: string; external?: boolean; width?: number; height?: number; }
export interface AppDetailPoint { title: string; body: string; }
export interface AppDetails { features: AppDetailPoint[]; technologies: AppDetailPoint[]; }
export interface WorkspacePresentation {
  version?: number; repository?: string; commit?: string; checkedAt?: string; status?: string; code?: string;
  summary?: string; iconDataUri?: string; iconUrl?: string; iconPath?: string; readmePath?: string;
  description?: string; features?: string[]; technologies?: string[]; notes?: string[]; detailSchema?: number;
  previews?: WorkspacePreview[]; lastError?: string; lastAttemptAt?: string;
}
export interface WorkspaceDetail {
  fileCount?: number; attempt?: number; artifactBytes?: number; errorCode?: string;
  files?: string[]; changes?: WorkspaceChanges;
}
export function formatArtifactSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0) return '';
  const exact = bytes.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' 字节';
  if (bytes < 1024) return exact;
  const units: string[] = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
  return value.toFixed(1).replace(/\.0$/, '') + ' ' + units[index] + '（' + exact + '）';
}
export function timelineFacts(detail: WorkspaceDetail | undefined): string {
  if (!detail) return '';
  const lines: string[] = [];
  if (Number.isSafeInteger(detail.fileCount) && (detail.fileCount as number) >= 0) lines.push('文件数：' + detail.fileCount);
  if (Number.isSafeInteger(detail.attempt) && (detail.attempt as number) >= 0) lines.push('尝试次数：' + detail.attempt);
  const size = formatArtifactSize(detail.artifactBytes);
  if (size) lines.push('产物大小：' + size);
  return lines.join('\n');
}
export interface ConversationAvailability { state: string; label: string; reason: string; action: string; canSend: boolean; checkedAt?: string; }
export interface AssistantSelection { toolId: string; model: string; profileId?: string; }
export interface AssistantModel { model: string; name: string; profileId: string; images?: boolean; }
export interface AssistantTool { toolId: string; name: string; available: boolean; models: AssistantModel[]; }
export function assistantToolLabel(toolId: string): string {
  switch(toolId) {
    case 'codearts': return '华为云码道'; case 'codebuddy': return 'CodeBuddy';
    case 'dsh': return 'DeepSeek Harness'; case 'qwen': return 'Qwen Code';
    case 'gemini': return 'Gemini CLI'; case 'codex': return 'Codex'; case 'claude': return 'Claude Code';
    default: return toolId || '尚未选择 AI 工具';
  }
}
export function mergeAssistantTools(previous: AssistantTool[], incoming: AssistantTool[]): AssistantTool[] {
  const result: AssistantTool[] = previous.map((tool: AssistantTool) => ({
    toolId: tool.toolId, name: tool.name, available: tool.available, models: tool.models.slice()
  }));
  for (const tool of incoming) {
    if (!tool || tool.available !== true || !tool.toolId || !Array.isArray(tool.models)) continue;
    const existing = result.find((item: AssistantTool) => item.toolId === tool.toolId);
    if (!existing) result.push({ toolId: tool.toolId, name: tool.name, available: true, models: tool.models.slice() });
    else for (const model of tool.models) {
      if (!existing.models.some((item: AssistantModel) => item.profileId === model.profileId && item.model === model.model)) existing.models.push(model);
    }
  }
  return result;
}
export interface WorkspaceDeveloper { id: string; name: string; url: string; }
export interface WorkspaceVersion { name: string; date?: string; notes?: string; }
export interface WorkspaceItem {
  bundleType?: string;
  rank?: number;
  repositoryMetrics?: RepositoryMetrics;
  permissionMode?: string;
  agentSessionId?: string;
  details?: AppDetails;
  developer?: WorkspaceDeveloper;
  publishedAt?: string;
  versionHistory?: WorkspaceVersion[];
  changelog?: string;
  trigger?: string; parentTaskId?: string; createdSeq?: number;
  selection?: AssistantSelection;
  availability?: ConversationAvailability;
  boundToolId?: string; hasMessages?: boolean; toolBindingUnknown?: boolean;
  category?: string; itemType?: string; isCollected?: boolean; lastKnownInstalled?: boolean;
  addedAt?: string; pinChangedAt?: string; batchId?: string; inspected?: boolean; built?: boolean;
  update?: SourceUpdate; library?: LibraryStatus;
  id?: string; projectId?: string; appId?: string; sessionId?: string; taskId?: string; seq?: number; name?: string;
  title?: string; summary?: string; state?: string; status?: string; bundleName?: string;
  versionCode?: number; versionName?: string; lastTaskId?: string; repository?: string;
  commit?: string; path?: string; sourceAvailable?: boolean; stage?: string; detail?: WorkspaceDetail;
  at?: string; createdAt?: string; updatedAt?: string; errorCode?: string;
  bytes?: number; sha256?: string; iconDataUri?: string; iconKey?: string; iconKind?: string;
  deliveryResumable?: boolean; canImprove?: boolean; kind?: string; archived?: boolean; pinned?: boolean;
  permissions?: string[]; review?: WorkspaceReview; files?: string[]; request?: string;
  license?: string; subPath?: string; stale?: boolean; centerReview?: WorkspaceReview;
  inspection?: WorkspaceInspection;
  build?: WorkspaceBuild;
  cleanupPending?: boolean; cleanupCode?: string;
  origin?: string; sourceRef?: ExternalSourceRef;
  presentation?: WorkspacePresentation;
}
export interface RepositoryMetrics { stars: number | null; downloads: number | null; checkedAt?: string; starsCheckedAt?: string; downloadsCheckedAt?: string; stale?: boolean; downloadSource?: string; }

export function rankingStatisticsTime(items: WorkspaceItem[], metric: string): string {
  const times: number[] = [];
  for (const item of items) {
    const data = item.repositoryMetrics;
    if (!data) continue;
    const value = (metric === 'downloads' ? data.downloadsCheckedAt : data.starsCheckedAt) || data.checkedAt;
    if (localEventTime(value)) times.push(Date.parse(value || ''));
  }
  if (!times.length) return '统计时间未提供';
  const first = localEventTime(new Date(Math.min(...times)).toISOString());
  const last = localEventTime(new Date(Math.max(...times)).toISOString());
  return '统计时间：' + first + (first === last ? '' : ' 至 ' + last);
}

/** Copy only the fields returned for a session, keeping ArkTS updates typed. */
export function copySessionItem(item: WorkspaceItem, title: string, updatedAt?: string, seq?: number): WorkspaceItem {
  return { id: item.id, sessionId: item.sessionId, name: item.name, title: title,
      archived: item.archived, pinned: item.pinned, selection: item.selection,
      availability: item.availability, boundToolId: item.boundToolId, hasMessages: item.hasMessages, toolBindingUnknown: item.toolBindingUnknown,
    createdAt: item.createdAt, updatedAt: updatedAt === undefined ? item.updatedAt : updatedAt,
    pinChangedAt: item.pinChangedAt, seq: seq === undefined ? item.seq : seq };
}
export function safeSourceMediaUrl(value: string): string {
  if (value.length > 1200 || /[\\\u0000-\u0020?#]/.test(value)) return '';
  const match = /^https:\/\/([a-z0-9.-]+)(\/[^\s]+)$/i.exec(value);
  if (!match) return '';
  const host = match[1].toLowerCase(), file = match[2];
  const allowed = ['raw.githubusercontent.com', 'raw.gitcode.com', 'gitcode.com', 'gitee.com'].indexOf(host) >= 0 ||
    /^[a-z0-9-]+\.obs\.[a-z0-9-]+\.myhuaweicloud\.com$/.test(host) ||
    (host === 'github.com' && /^\/user-attachments\/assets\/[a-f0-9-]+$/i.test(file));
  return allowed && (/\.(png|jpe?g|gif|webp|mp4|webm)$/i.test(file) || host === 'github.com') ? value : '';
}
export interface WorkspaceFile { path?: string; name?: string; bytes?: number; sha256?: string; }
export interface WorkspaceInspection { commit?: string; checkedAt?: string; scope?: string; files?: WorkspaceFile[]; checks?: SourceChecks; }
export interface WorkspaceBuild { built?: boolean; commit?: string; builtAt?: string; batchId?: string; artifact?: WorkspaceFile; }
export interface SourceUpdate { status?: string; commit?: string; checkedAt?: string; code?: string; }
export interface InstallationStatus { state: string; versionName?: string; versionCode?: number; checkedAt?: string; code?: string; abilityName?: string; moduleName?: string; }
export interface LibraryStatus {
  installation: InstallationStatus; pending: boolean; canOpen: boolean; canInstall?: boolean; updateAvailable: boolean;
  updateKind?: string; appId?: string; sourceProjectId?: string; sourceCommit?: string;
  taskId?: string; stage?: string; taskState?: string; hiddenLegacy?: boolean; lastTaskState?: string; errorCode?: string;
}
export interface SessionHistoryUser { role: string; content: string; contentTruncated?: boolean; requestAvailable?: boolean; attachments?: ChatImageReference[]; }
export interface SessionHistoryAssistant { role: string; preview: string; summaryTruncated?: boolean; replyAvailable?: boolean; }
export interface SessionHistoryItem {
  taskId: string; requestId: string; seq: number; serverSeq: number; appId?: string;
  state: string; stage: string; createdAt: string; updatedAt?: string;
  errorCode?: string; user: SessionHistoryUser; assistant?: SessionHistoryAssistant;
  operations?: ApplicationOperation[];
}
export interface WorkspacePayload {
  officialStatus?: string; officialVersion?: string; officialCommit?: string;
  updateCount?: number;
  isCollected?: boolean;
  _experience?: {queueMs:number;workMs:number;};
  communitySummary?: { total:number; pending:number; checkedAt:number; scope:string; };
  packages?: InstallPackageDescriptor[]; package?: InstallPackageDescriptor; packageId?: string; ready?: boolean;
  defaultSelection?: AssistantSelection;
  uploadId?: string; attachment?: ChatImageReference;
  tools?: AssistantTool[];
  deviceAvailable?: boolean;
  abilityName?: string; moduleName?: string;
  historyItems?: SessionHistoryItem[];
  sessionId?: string; deleted?: boolean;
  id?: string; projectId?: string; appId?: string; stale?: boolean; centerReview?: WorkspaceReview; subPath?: string;
  bundleName?: string; taskId?: string; path?: string; name?: string; next?: string;
  installed?: boolean; built?: boolean; files?: WorkspaceFile[]; artifacts?: WorkspaceFile[];
  contentBase64?: string; offset?: number; nextOffset?: number; totalBytes?: number;
  session?: WorkspaceItem; items?: WorkspaceItem[]; sessions?: WorkspaceItem[]; apps?: WorkspaceItem[];
  tasks?: WorkspaceItem[]; projects?: WorkspaceItem[]; entries?: WorkspaceItem[];
  nextCursor?: string | number; item?: WorkspaceItem; message?: string; notes?: string;
  http?: { url: string; id: string; expiresAt: number; };
  fileName?: string; sha256?: string; downloadToken?: string; content?: string;
  task?: WorkspaceItem; app?: WorkspaceItem; project?: WorkspaceItem; catalog?: WorkspaceItem;
  status?: string; state?: string; code?: string; summary?: string; progress?: string;
  permissions?: string[]; review?: WorkspaceReview; commit?: string; repository?: string;
  versions?: WorkspaceItem[]; timeline?: WorkspaceItem[]; checks?: WorkspaceCheck[] | SourceChecks; hasMore?: boolean;
  inspection?: WorkspaceInspection; build?: WorkspaceBuild; delivery?: WorkspaceDelivery;
  version?: string; versionCode?: number; verified?: boolean; cancelRequested?: boolean;
}
export interface WorkspacePending { requestId: string; op: string; page: boolean; sessionId: string; generation: number; key: string; pinned?: boolean; channel: string; signature?: string; at?: number; }

/** Tracks only requests made by this client; stale and mismatched replies are ignored. */
interface WorkspaceGeneration { key: string; generation: number; signature: string; }

export function workspaceStateLabel(value: string): string {
  const labels: Record<string, string> = { queued: '排队中', running: '处理中', succeeded: '已完成',
    failed: '未完成', interrupted: '已中断', cancelled: '已取消', waiting_download: '等待下载安装', waiting_configuration: '等待完成配置', ready: '已就绪', draft: '草稿', preparing: '准备中',
    unreviewed: '未初审', passed: '初审通过', rejected: '初审未通过', dispatched: '已派发升级',
    dispatching: '正在派发', verified: '安装成功', verification_pending: '等待确认安装结果', unavailable: '尚不可用',
    available: '有可用更新', signing_identity: '准备独立签名', building_identity: '初始化应用工程',
    verifying_identity: '核验应用身份', generating: '生成源码', building: '构建应用', signing: '核验签名',
    transferring: '传输安装包', installing: '安装到手机', verifying: '确认安装结果', discussing: '讨论需求',
    searching_sources: '搜索应用来源', resolving_source: '核对仓库版本', adding_source: '加入我的收藏',
    repairing: '修正编译问题', checking: '检查文件', cancelling: '等待安全停止', configured: '已配置，响应待验证',
    not_checked: '尚未检查', submitted: '已提交中心', inspecting: '检查固定源码',
    fetching_source: '获取固定版本', source_inspection: '检查源码范围', sandbox_build: '隔离构建验证',
    preparing_identity: '准备独立调试身份', verifying_artifact: '核对安装包身份',
    delivering: '交付手机', external_install: '安装外部应用', cleanup_warning: '安装成功，临时文件待清理',
    repository: '仓库操作', repository_checking: '核对远端结果' };
  return labels[value] || value;
}

export function projectInputError(name: string, repository: string, commit: string, subPath: string = ''): string {
  if (!name.trim() || name.trim().length > 100) return 'E_PROJECT_NAME：请输入 1 至 100 个字符的项目名称。';
  if (!/^https:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/.test(repository.trim()))
    return 'E_PROJECT_REPOSITORY：请输入 HTTPS 仓库地址，不含查询参数或片段。';
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit.trim()))
    return 'E_PROJECT_COMMIT：请输入 40 或 64 位小写十六进制完整提交号。';
  if (subPath.length > 500 || (subPath && subPath.split('/').some(part => !part || part === '.' || part === '..' || !/^[A-Za-z0-9._-]+$/.test(part))))
    return 'E_PROJECT_PATH：子目录使用相对路径，仅支持字母、数字、点、下划线和短横线。';
  return '';
}

export function workspaceErrorAdvice(code: string): string {
  const advice: Record<string, string> = {
    E_APP_SIGNING_NOT_READY: '应用草稿已保留。请到配置管理或工作室管理台完成独立签名配置后继续，现有应用身份保持不变。',
    E_AGC_CREDENTIALS: '请在工作室管理台保存 AGC API Client 凭据，选择本项目并运行只读检查。',
    E_AGC_CONFIG: '请在工作室管理台核对 AGC 凭据、签名项目和当前手机登记选择。',
    E_AGC_PROJECT_NOT_FOUND: '请在工作室管理台重新选择有权访问的本项目，再运行只读检查；不要使用无关项目。',
    E_AGC_DEVICE_NOT_FOUND: '请让长庚开物连接工作室，再在工作室管理台核对当前手机，并明确选择是否允许登记调试设备。',
    E_AGC_CERT_CREATE_REJECTED: '证书申请未获受理。请在华为开发者中心核对证书数量、权限和已有材料；不要废除其他证书或重建密钥。',
    E_AGC_UNCERTAIN: '签名申请结果尚未确认。请在工作室核对原请求与材料；不要重复申请或重建身份。',
    E_APP_SIGNING_UNCERTAIN: '签名准备结果尚未确认。请在工作室核对已有材料，不要重复申请或更换密钥。',
    E_AGC_IDENTITY_CONFLICT: '签名材料与原记录不一致。请由工作室管理者核对完整备份和材料，不要重建或覆盖身份。',
    E_AGC_IDENTITY_EXISTS: '工作室已有签名材料或同名证书，请核对原申请；不要删除材料后重新申请。',
    E_AGC_APP_EXISTS: '该包名已有远端应用记录，请核对原申请和本地材料，不要换包名绕过。',
    E_AGC_PROFILE_MISMATCH: 'Profile 与应用、手机或证书不匹配，请在工作室核对原材料，暂不安装。',
    E_AGC_STORAGE: '签名材料保存未完成。请检查工作室磁盘和私有目录权限，核对原申请后再处理；不要重建密钥。',
    E_SIGNING_MATERIAL: '工作室签名保护材料未就绪，请在工作室管理台核对初始化结果，不要重建已有身份。',
    E_APP_INSTALL_UNCERTAIN: '上次安装结果尚未核对，请先查询手机实际版本，不要重复制作或安装。',
    E_APP_BUSY: '该应用已有执行中的操作，请先查看操作进度。',
    E_APP_NOT_INSTALLED: '手机上未找到此应用。请从收藏重新安装，历史制作记录仍保留。',
      E_INSTALL_DEVICE: '这条安装属于另一台设备。请在本机的应用页发起安装。',
      E_DEVICE_API_UNSUPPORTED: '当前系统版本不支持此应用，请升级系统后重试。',
      E_DEVICE_TYPE_UNSUPPORTED: '此应用暂不支持当前设备类型。',
      E_DEVICE_ABI_UNSUPPORTED: '此应用暂不支持当前设备的处理器架构。',
      E_DEVICE_COMPATIBILITY_UNKNOWN: '暂时无法核对设备兼容性，请保持设备连接后重试。',
      E_COURIER_PROFILE_REQUIRED: '更新包尚未授权这台设备，请在工作室准备覆盖本设备的更新包。',
      E_PACKAGE_SOURCE_MISSING: '该版本安装包已不可用。请从已有固定源码重新构建，原应用身份保留。',
    E_DEVICE_NOT_CHECKED: '暂未核对手机安装状态，请保持手机与工作室连接后刷新。',
    E_PROJECT_SELF_REPOSITORY: '这是 HesperCraft 自身的源码仓库，无需加入应用收藏。可在项目主页查看项目更新。',
    E_PROJECT_BUSY: '此项目仍有安装操作，请等待完成后切换源码版本。',
    E_SOURCE_UPDATE_CHANGED: '更新候选已变化，请重新检查仓库更新。',
    E_APP_REFERENCE: '引用的应用已删除或无权访问，请重新选择 @ 应用。',
    E_CATALOG_NOT_FOUND: '返回开源中心并刷新，确认该版本是否已撤回。',
    E_SOURCE_HOST: '请使用受支持的 GitHub、Gitee 或 GitCode 公网仓库地址。',
    E_REPOSITORY: '核对无凭据的公网 HTTPS 仓库地址后重试。',
    E_SOURCE_INSPECT: '核对固定提交和工程子目录，并确认项目包含必要的鸿蒙工程元数据。',
    E_SOURCE_INSPECT_REQUIRED: '先重新检查固定提交，处理阻断问题并确认扫描范围完整。',
    E_EXTERNAL_INSTALL_UNAVAILABLE: '请在自己的工作室配置独立调试签名与设备交付条件，再查看构建状态。',
    E_EXTERNAL_INSTALL_BUSY: '该应用已有安装操作，请到操作中心查看现有操作进度，完成后再提交。',
    E_EXTERNAL_INSTALL_UNCERTAIN: '上次安装状态未确认，请先核查设备上的包与版本；确认前不要重复安装。',
    E_SANDBOX_UNAVAILABLE: '请在工作室检查隔离构建环境及远端连接，再重试。',
    E_SANDBOX_TIMEOUT: '隔离操作超时；检查工作室资源和源码获取网络后重试。',
    E_CANCEL_RUNNING: '当前步骤无法安全停止，请查看操作进度并等待结果。',
    E_WORKSPACE_OFFLINE: '请在“我的”中检查连接，并确认工作室在线。',
    E_WORKSPACE_SEND: '请求未发送，请检查连接后重新操作。'
  };
  return advice[code] || '';
}

export function sourceChecks(payload: WorkspacePayload, item: WorkspaceItem): SourceChecks | undefined {
  const direct = payload.checks;
  if (direct && !Array.isArray(direct) && Array.isArray(direct.issues) && direct.scope) return direct;
  return payload.inspection?.checks || item.inspection?.checks;
}
export function sourceCheckCounts(checks: SourceChecks): { blockers: number; reviews: number } {
  return { blockers: checks.issues.filter(issue => issue.severity === 'blocker').length,
    reviews: checks.issues.filter(issue => issue.severity === 'review').length };
}
export function canBuildSource(checks: SourceChecks | undefined, commit: string): boolean {
  return !!checks && checks.commit === commit && checks.scope.complete === true &&
    sourceCheckCounts(checks).blockers === 0;
}
export function canInstallSource(checks: SourceChecks | undefined, commit: string,
  delivery: WorkspaceDelivery | undefined): boolean {
  return canBuildSource(checks, commit) && delivery?.available === true &&
    delivery.mode === 'independent-debug';
}
export function safeRepositoryUrl(value: string): boolean {
  return typeof value === 'string' && value.length <= 512 &&
    /^https:\/\/(?:github\.com|gitee\.com|gitcode\.com|gitlab\.com)\/[A-Za-z0-9._~/-]+\/?$/.test(value) &&
    !/(?:token|secret|password|api[_-]?key|gh[pousr]_|github_pat_)/i.test(value);
}
export function externalSource(item: WorkspaceItem): ExternalSourceRef | undefined {
  const value = item.sourceRef;
  if (item.origin !== 'external' || item.sourceAvailable === true || !value ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.id || '') ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.commit || '') ||
      !safeRepositoryUrl(value.repository) ||
      typeof value.subPath !== 'string' || value.subPath.length > 500 ||
      (value.subPath && value.subPath.split('/').some(part => !part || part === '.' || part === '..' ||
        !/^[A-Za-z0-9._-]+$/.test(part)))) return undefined;
  return value;
}
export function sourceInspectionSummary(checks: SourceChecks | undefined, commit: string): string {
  if (!checks) return '尚未完成固定版本初检。下一步：重新检查固定提交。';
  if (checks.commit !== commit) return '初检记录与当前提交不一致。下一步：重新检查固定提交。';
  const counts = sourceCheckCounts(checks);
  const reason = counts.blockers ? checks.issues.find(issue => issue.severity === 'blocker')?.summary || '存在阻断问题。' : '';
  const result = !checks.scope.complete ? '扫描未完成，暂不能构建。' : counts.blockers ?
    '暂不能构建：' + reason + '（共 ' + counts.blockers + ' 项阻断）' : '初检完成，可构建或提交安装操作。';
  return result + '\n' + counts.reviews + ' 项需人工复核。\n' +
    '已扫描 ' + checks.scope.scannedFiles + ' 个文件、' + checks.scope.scannedBytes + ' 字节。' +
    '\n此为有限静态初检，状态为未人工审查，不代表源码安全。' +
    (!checks.scope.complete || counts.blockers ? '\n下一步：展开问题与检查依据，修复后重新检查固定提交。' : '');
}
export function sourceInspectionCode(checks: SourceChecks | undefined, commit: string): string {
  return !canBuildSource(checks, commit) ? 'E_SOURCE_INSPECT_REQUIRED' : '';
}
export function taskStatus(item: WorkspaceItem): string {
  if (item.kind === 'repository' && item.stage === 'repository_checking') return '待核对远端结果';
  const state = item.state || item.status || '';
  const stage = item.stage || '';
  return workspaceStateLabel(state) + (stage && stage !== state && !['succeeded','failed','interrupted','cancelled'].includes(state) ?
    ' · ' + workspaceStateLabel(stage) : '');
}
export function taskOutcome(item: WorkspaceItem): string {
  if (item.kind === 'repository') return item.stage === 'repository_checking' ? '远端操作结果尚未确认。' :
    item.state === 'succeeded' ? '仓库操作完成，已核对远端结果。' : item.state === 'failed' ? '仓库操作未完成，请查看具体原因。' : '工作室正在处理仓库操作。';
  if (item.state === 'waiting_download') return '安装包已准备好，正在等待手机完成下载并选择安装。';
  if (item.state === 'waiting_configuration') return '操作已保留，等待完成工作室或设备配置。';
  if (item.state === 'succeeded' && ['external_install', 'workspace_install'].indexOf(item.kind || '') >= 0)
    return '应用安装成功' + (item.versionName ? '，版本 ' + item.versionName : '') + '。';
  if (item.summary) return item.summary;
  if (item.state === 'succeeded' && item.kind === 'create')
    return '应用已创建' + (item.versionName ? '，版本 ' + item.versionName : '') + '。';
  if (item.state === 'succeeded' && item.kind === 'improve')
    return '应用已更新' + (item.versionName ? '，版本 ' + item.versionName : '') + '。';
  if (item.state === 'succeeded') return '操作已完成。';
  if (item.state === 'failed' || item.state === 'interrupted') return '操作未完成，请查看原因并核对设备状态。';
  return '操作正在处理，进度可在下方查看。';
}
export function taskNext(item: WorkspaceItem): string {
  if (item.kind === 'repository') return item.stage === 'repository_checking' ?
    '返回应用的源码仓库核对原操作结果，不要重复提交。' : '可返回源码仓库查看同步结果或继续操作。';
  if (item.state === 'waiting_download') return '打开安装包管理，可暂停、继续下载；校验完成后点击安装，无需重新制作应用。';
  if (item.state === 'waiting_configuration') return (workspaceErrorAdvice(item.errorCode || '') || '请检查工作室和设备配置。') + ' 完成后可继续同一个操作。';
  if (item.errorCode === 'E_EXTERNAL_INSTALL_UNCERTAIN') return workspaceErrorAdvice(item.errorCode);
  if (item.cleanupPending === true && item.cleanupCode === 'E_EXTERNAL_CLEANUP')
    return '应用安装成功；请联系工作室维护者清理临时文件，不要重复安装。';
  if (item.state === 'succeeded' && item.kind === 'chat') return '可在当前会话继续讨论。';
  if (item.state === 'succeeded' && item.kind === 'external_install') return '可在“我的应用”打开应用或查看固定来源。';
  if (item.state === 'succeeded') return '可返回应用列表打开应用。';
  if (item.state === 'failed' || item.state === 'interrupted') {
    if (item.errorCode === 'E_DEVICE_OFFLINE') return item.deliveryResumable === true ?
      '手机连接工作室后，可从当前操作继续交付。' :
      '请打开长庚开物并连接工作室；当前没有可续接的安装包，恢复连接后从应用页提交。';
    const advice = workspaceErrorAdvice(item.errorCode || '');
    return advice || '查看诊断代码和执行记录，确认后再重试。';
  }
  return '等待操作更新；如工作室断开，请重新连接并同步。';
}
export function localEventTime(value: string | undefined): string {
  if (!value || value.length > 40 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const two = (n: number): string => String(n).padStart(2, '0');
  return (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + two(date.getHours()) + ':' + two(date.getMinutes());
}
export function timelineSummary(items: WorkspaceItem[]): string {
  const stages: string[] = [];
  for (const item of items) {
    const stage = item.stage || item.state || '';
    if (stage && !['queued','running','succeeded','preparing','transferring'].includes(stage) &&
        stages.indexOf(stage) < 0) stages.push(stage);
  }
  return stages.length ? stages.slice(0, 7).map(stage => workspaceStateLabel(stage)).join(' → ') +
    (stages.length > 7 ? '…' : '') : '暂无执行步骤。';
}
export function sourceInspectionEvidence(checks: SourceChecks): string {
  const lines: string[] = [];
  lines.push('工程：' + (checks.facts.bundleName || '未识别') + ' · 版本码 ' +
    (checks.facts.versionCode === undefined ? '未识别' : checks.facts.versionCode));
  lines.push('权限：' + (checks.facts.permissions?.length ? checks.facts.permissions.join('、') : '未声明或未识别'));
  lines.push('许可：' + (checks.facts.license || '未识别'));
  for (const issue of checks.issues.slice(0, 12)) lines.push((issue.severity === 'blocker' ? '阻断' : '复核') +
    ' · ' + issue.code + ' · ' + issue.summary + '\n' + issue.path + (issue.line ? ':' + issue.line : '') + ' · ' + issue.ruleId);
  if (checks.issues.length > 12 || checks.scope.omittedIssues) lines.push('其余问题未在此展开：' +
    (Math.max(0, checks.issues.length - 12) + (checks.scope.omittedIssues || 0)) + ' 项。');
  lines.push('清单 SHA-256：' + checks.scope.manifestSha256);
  for (const file of checks.evidence.slice(0, 8)) lines.push('证据：' + file.path + ' · ' + file.bytes + ' 字节 · SHA-256 ' + file.sha256);
  if (checks.evidence.length > 8) lines.push('其余证据文件：' + (checks.evidence.length - 8) + ' 个。');
  if (checks.scope.excludedDirectories?.length) lines.push('排除目录：' + checks.scope.excludedDirectories.join('、'));
  if (checks.scope.unscanned?.length) lines.push('未扫描：' + checks.scope.unscanned.join('、'));
  return lines.join('\n');
}

export function canCancelWorkspaceTask(item: WorkspaceItem): boolean {
  if (item.kind === 'repository') return false;
  return item.state === 'queued' || item.state === 'waiting_configuration' || (item.state === 'running' &&
    ['preparing', 'signing_identity', 'building_identity', 'verifying_identity',
      'generating', 'checking', 'building', 'signing', 'repairing', 'discussing', 'searching_sources', 'resolving_source'].indexOf(item.stage || '') >= 0);
}
export class PagedTaskText {
  taskId: string = '';
  text: string = '';
  offset: number = 0;
  begin(taskId: string): void { this.taskId = taskId; this.text = ''; this.offset = 0; }
  clear(): void { this.begin(''); }
  append(payload: WorkspacePayload): boolean {
    if (!this.taskId || payload.taskId !== this.taskId || payload.content === undefined ||
        !Number.isSafeInteger(payload.nextOffset) || (payload.nextOffset || 0) < this.offset ||
        (payload.hasMore === true && (payload.nextOffset || 0) <= this.offset) ||
        this.text.length + payload.content.length > 65536) return false;
    this.text += payload.content; this.offset = payload.nextOffset || 0; return true;
  }
}
export class WorkspaceModel {
  private sequence: number = 0;
  private pending: WorkspacePending[] = [];
  private latest: string[] = [];
  private generations: WorkspaceGeneration[] = [];
  inFlight(op: string, args: WorkspaceArgs = {}, channel: string = ''): string {
    const signature = readRequestSignature(op, args, channel);
    if (!signature) return '';
    const pending = this.pending.find(item => item.signature === signature &&
      Date.now() - (item.at || 0) < WORKSPACE_READ_TIMEOUT_MS &&
      this.generations.some(generation => generation.key === item.key && generation.generation === item.generation));
    return pending?.requestId || '';
  }
  request(op: string, args: WorkspaceArgs = {}, channel: string = '', retryId: string = ''): string {
    if (retryId && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(retryId)) throw new Error('E_WORKSPACE_REQUEST_ID');
    const id = retryId || 'ws-' + Date.now().toString(36) + '-' + (++this.sequence).toString(36);
    this.pending = this.pending.filter(item => item.requestId !== id);
    this.latest = this.latest.filter(value => value !== id);
    // Native event cursors resume a stream, including after switching cached
    // sessions. They do not continue a previously selected list generation.
    const page = op !== 'conversation.events' && (!!args.cursor || !!args.afterSeq || !!args.beforeSeq || !!args.beforeCursor);
    // Token registration, revocation and status share one operation slot.
    const key = (channel === 'push' ? 'notifications' : op) + ':' + channel +
      (op === 'sessions.list' ? ':' + String(args.pinned) : '');
    const signature = [args.query || '', args.sessionId || '', args.appId || '', args.taskId || '',
      args.state || '', args.id || '', args.filter || '', args.category || '', args.bundleType || '', args.developer || '', args.metric || '', args.order || '', args.toolId || '', args.archived === undefined ? '' : String(args.archived)].join('|');
    let current = this.generations.find(item => item.key === key);
    if (!current) { current = { key, generation: 0, signature }; this.generations.push(current); }
    if (!page) { current.generation++; current.signature = signature; }
    const generation = page && signature !== current.signature ? -1 : current.generation;
    this.pending = this.pending.filter(item => item.key !== key || item.generation === generation);
    this.pending.push({ requestId: id, op, page, sessionId: args.sessionId || '', generation, key, pinned: args.pinned, channel,
      signature: readRequestSignature(op, args, channel), at: Date.now() });
    if (this.pending.length > 100) this.pending.shift();
    return id;
  }
  sessionFor(id: string): string { return this.pending.find(item => item.requestId === id)?.sessionId || ''; }
  pinnedFor(id: string): boolean | undefined { return this.pending.find(item => item.requestId === id)?.pinned; }
  channelFor(id: string): string { return this.pending.find(item => item.requestId === id)?.channel || ''; }
  isPending(id: string): boolean { return this.pending.some(item => item.requestId === id); }
  isPage(id: string): boolean { return this.pending.some(item => item.requestId === id && item.page); }
  cancel(id: string): void { this.pending = this.pending.filter(item => item.requestId !== id); }
  accept(result: WorkspaceResult): boolean {
    const index = this.pending.findIndex(item => item.requestId === result.requestId && item.op === result.op);
    if (index < 0 || this.latest.indexOf(result.requestId) >= 0) return false;
    const pending = this.pending[index];
    this.pending.splice(index, 1);
    const generation = this.generations.find(item => item.key === pending.key);
    if (!generation || generation.generation !== pending.generation) return false;
    this.latest.push(result.requestId);
    if (this.latest.length > 100) this.latest.shift();
    return true;
  }
  merge(previous: WorkspaceItem[], next: WorkspaceItem[]): WorkspaceItem[] {
    const all = previous.slice();
    for (const item of next) {
      const key = item.id || item.projectId || item.taskId || item.sessionId || item.appId || item.path || (item.seq !== undefined ? 'seq:' + item.seq : '');
      if (!key || !all.some(old => (old.id || old.projectId || old.taskId || old.sessionId || old.appId || old.path ||
        (old.seq !== undefined ? 'seq:' + old.seq : '')) === key)) all.push(item);
    }
    return all;
  }
  describeItem(item: WorkspaceItem): string {
    const lines: string[] = [];
    if (item.name || item.title) lines.push(item.name || item.title || '');
    if (item.summary) lines.push(item.summary);
    if (item.state || item.status) lines.push('状态：' + workspaceStateLabel(item.state || item.status || ''));
    if (item.stage) lines.push('步骤：' + workspaceStateLabel(item.stage));
    if (item.path) lines.push('文件：' + item.path);
    if (formatArtifactSize(item.bytes)) lines.push('大小：' + formatArtifactSize(item.bytes));
    if (item.sha256) lines.push('SHA-256：' + item.sha256);
    if (item.at) lines.push('时间：' + item.at);
    if (item.detail) {
      if (item.detail.fileCount !== undefined) lines.push('文件数：' + item.detail.fileCount);
      if (item.detail.attempt !== undefined) lines.push('尝试次数：' + item.detail.attempt);
      if (formatArtifactSize(item.detail.artifactBytes)) lines.push('产物大小：' + formatArtifactSize(item.detail.artifactBytes));
      if (item.detail.errorCode) lines.push('错误：' + item.detail.errorCode);
      if (item.detail.files && item.detail.files.length) lines.push('文件：' + item.detail.files.join('、'));
      const changes = item.detail.changes;
      if (changes) {
        if (changes.added && changes.added.length) lines.push('新增：' + changes.added.join('、'));
        if (changes.modified && changes.modified.length) lines.push('修改：' + changes.modified.join('、'));
        if (changes.removed && changes.removed.length) lines.push('删除：' + changes.removed.join('、'));
      }
    }
    if (item.errorCode) lines.push('错误：' + item.errorCode);
    if (item.cleanupPending === true && item.cleanupCode === 'E_EXTERNAL_CLEANUP')
      lines.push('E_EXTERNAL_CLEANUP：应用安装成功，但工作室临时文件仍待清理。请联系工作室维护者检查并清理；不要因此重复安装。');
    if (item.bundleName) lines.push('包名：' + item.bundleName);
    if (item.versionName || item.versionCode) lines.push('版本：' + (item.versionName || '') + ' / ' + (item.versionCode || 0));
    if (item.repository) lines.push('来源：' + item.repository);
    if (item.commit) lines.push('固定提交：' + item.commit);
    if (item.permissions && item.permissions.length) lines.push('权限：' + item.permissions.join('、'));
    if (item.review) {
      lines.push('初审：' + workspaceStateLabel(item.review.status || '未审查'));
      if (item.review.summary) lines.push(item.review.summary);
      if (item.review.commit) lines.push('初审绑定提交：' + item.review.commit);
    }
    if (item.files && item.files.length) lines.push('文件变更：' + item.files.join('、'));
    return lines.join('\n');
  }
  describe(payload: WorkspacePayload): string {
    if (payload.content !== undefined) return payload.content;
    const parts: string[] = [];
    const item = payload.task || payload.app || payload.project || payload.catalog || payload.item || payload.session;
    if (item) parts.push(this.describeItem(item));
    if (payload.cancelRequested === true) parts.push('已请求安全停止，等待操作确认；此时操作尚未取消。');
    if (payload.name) parts.push(payload.name);
    if (payload.message) parts.push(payload.message);
    if (payload.next) parts.push('下一步：' + payload.next);
    if (payload.built === true) parts.push('隔离构建验证完成，临时产物已清理。');
    if (payload.installed === false) parts.push('尚未安装。');
    const files = payload.files || payload.artifacts;
    if (files && files.length) parts.push(files.map(file => (file.path || file.name || '文件') +
      (file.bytes !== undefined ? ' · ' + file.bytes + ' 字节' : '') +
      (file.sha256 ? ' · SHA-256 ' + file.sha256 : '')).join('\n'));
    if (payload.summary) parts.push(payload.summary);
    if (payload.notes) parts.push('更新说明：' + payload.notes);
    if (payload.version || payload.versionCode) parts.push('版本：' + (payload.version || '') + ' / ' + (payload.versionCode || 0));
    if (payload.status || payload.state) parts.push('状态：' + workspaceStateLabel(payload.status || payload.state || ''));
    if (payload.verified === true) parts.push('校验：通过');
    if (payload.checks && Array.isArray(payload.checks) && payload.checks.length) parts.push(payload.checks.map(check =>
      (check.label || check.code || '检查') + '：' + workspaceStateLabel(check.status || '未知') +
      (check.next ? '；下一步：' + check.next : '')).join('\n'));
    if (payload.checks && !Array.isArray(payload.checks)) parts.push(sourceInspectionSummary(payload.checks, payload.commit || payload.checks.commit));
    if (payload.progress) parts.push('进度：' + payload.progress);
    if (payload.code) parts.push('结果代码：' + payload.code);
    if (payload.repository) parts.push('来源：' + payload.repository);
    if (payload.commit) parts.push('固定提交：' + payload.commit);
    if (payload.permissions && payload.permissions.length) parts.push('权限：' + payload.permissions.join('、'));
    if (payload.review) {
      parts.push('初审：' + (payload.review.status || '未审查'));
      if (payload.review.summary) parts.push(payload.review.summary);
      if (payload.review.commit) parts.push('初审绑定提交：' + payload.review.commit);
    }
    if (payload.fileName) parts.push('文件：' + payload.fileName);
    if (payload.sha256) parts.push('SHA-256：' + payload.sha256);
    const entries = payload.versions || payload.timeline || payload.items;
    if (entries && entries.length) parts.push(entries.map(item => this.describeItem(item)).join('\n\n'));
    return parts.filter(part => !!part).join('\n\n') || '操作已完成。';
  }
  parse(data: string | undefined): WorkspacePayload {
    if (!data) return {};
    try {
      const parsed = JSON.parse(data) as WorkspacePayload | null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  }
}


