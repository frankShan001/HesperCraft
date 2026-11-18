export const NODE_API_BASE: string = 'https://119.3.238.58/console/api/v1';
export const NODE_CONSOLE_URL: string = 'https://119.3.238.58:9443/console/';

export interface NodeKeyProvider {
  hasKey(): Promise<boolean>;
  generate(): Promise<void>;
  exportPublic(): Promise<Uint8Array>;
}

export async function ensureNodePublicKey(provider: NodeKeyProvider): Promise<Uint8Array> {
  if (!await provider.hasKey()) await provider.generate();
  return await provider.exportPublic();
}

export interface DeviceRequest {
  requestId: string;
  claimToken: string;
  fingerprint: string;
  nodeId: string;
  expiresAt: string;
}

export interface NodeGrant {
  version: number;
  nodeId: string;
  apiBase: string;
  token: string;
  expiresAt: string | null;
}

export interface NodeTool {
  id: string;
  name: string;
  packageName: string | null;
  executable: string;
  sources: string[];
  supportTier?: string;
  distribution?: string;
  classification?: string;
  checkedAt?: string;
  region?: string;
  supportReason?: string | null;
  recipeVerified: boolean | null;
  nodeInstalled: boolean | null;
  nodeVersionVerified: boolean | null;
  nodeVersion: string | null;
  readiness: string;
  mobileSetup?: boolean;
  authorizationStatus?: string;
}

export function canPlanNodeTool(tool: NodeTool): boolean {
  return tool.supportTier === undefined || tool.supportTier === 'installed_recipe';
}

export function nodeSupportLabel(tool: NodeTool): string {
  if (tool.supportTier === 'manual_guided') return '官方引导安装';
  if (tool.supportTier === 'not_compatible') return '当前工作室不兼容';
  if (canPlanNodeTool(tool)) return '可生成安装计划';
  return '支持状态未知';
}

export interface NodePlan {
  planId: string;
  toolId: string;
  version: string;
  packageName: string;
  executable: string;
  sources: string[];
  expiresAt: string;
}

export interface NodeJob {
  id: string;
  kind: string;
  state: string;
  toolId: string;
  version: string;
  createdAt: string;
  updatedAt: string;
  error?: NodeJobError;
}

export interface NodeJobError { code: string; next: string; }

export interface NodeAuthorization {
  id: string;
  toolId: string;
  state: string;
  expiresAt: string;
  authorizationUrl?: string;
  profileId?: string;
  error?: NodeJobError;
  next?: string;
}

export interface ProfileTestResult {
  authorized: boolean | null;
  ready: boolean;
  checkedAt: string;
  code?: string;
}

export function officialCodeBuddyUrl(value: string): boolean {
  return typeof value === 'string' && value.length >= 30 && value.length <= 4096 &&
    /^https:\/\/copilot\.tencent\.com(?:[/?][^\s#]*)?$/.test(value);
}

export interface NodeAgcStatus {
  configured: boolean;
  state: string;
  projectSelected: boolean;
  checkedAt?: string;
  code?: string;
}

export function checkedAgcStatus(value: NodeAgcStatus): NodeAgcStatus {
  const states: string[] = ['not_configured','configured_unchecked','checking','selection_required',
    'ready','check_failed','executor_unavailable'];
  if (!value || typeof value.configured !== 'boolean' || typeof value.projectSelected !== 'boolean' ||
      !states.includes(value.state) || (value.projectSelected && !value.configured) ||
      (value.state === 'ready' && (!value.configured || !value.projectSelected))) throw new Error('E_NODE_AGC_RESPONSE');
  const result: NodeAgcStatus = { configured: value.configured, state: value.state, projectSelected: value.projectSelected };
  if (typeof value.checkedAt === 'string' && Number.isFinite(Date.parse(value.checkedAt))) result.checkedAt = value.checkedAt;
  if (typeof value.code === 'string' && /^E_[A-Z0-9_]{1,60}$/.test(value.code)) result.code = value.code;
  return result;
}

export function nodeAgcLabel(value?: NodeAgcStatus): string {
  if (!value) return '签名状态待检查';
  const labels: Record<string, string> = { not_configured: '待在 Web 配置', configured_unchecked: '配置已保存，待检查',
    checking: '正在检查 AGC 访问', selection_required: '待在 Web 选择项目', ready: 'AGC 项目访问已验证',
    check_failed: 'AGC 访问检查未通过', executor_unavailable: '工作室签名管理未接入' };
  return labels[value.state] || '签名状态待检查';
}

export interface NodeSnapshot {
  agc?: NodeAgcStatus;
  health: string;
  toolInstallationAvailable: boolean;
  initialized: boolean;
  setupState: string;
  setupNext: string;
  setupAuthorization: string;
  aiStatus: string;
  activeProfileId: string;
  activeToolId: string;
  checkedAt: string;
  foreman: string;
  relay: string;
  device: string;
  tools: NodeTool[];
  jobs: NodeJob[];
}

export function nodeServiceLabel(state: string): string {
  if (state === 'active' || state === 'running' || state === 'ok') return '运行中';
  if (state === 'inactive') return '未启动';
  if (state === 'failed' || state === 'unavailable') return '异常';
  return '待检查';
}

export function nodeDeviceLabel(state: string): string {
  return state === 'verified' ? '已核验' : '待检查';
}

export function nodeAiLabel(snapshot: NodeSnapshot, authorizationState: string = ''): string {
  if (snapshot.setupState === 'ready') return snapshot.aiStatus === 'ready' ? '可用' : '待检查';
  if (snapshot.setupState === 'awaiting_validation' || authorizationState === 'authorized') return '待验证';
  if (snapshot.setupState === 'awaiting_authentication' ||
      authorizationState === 'starting' || authorizationState === 'waiting') return '待授权';
  if (snapshot.setupState === 'awaiting_cli_selection') return '尚未启用';
  return '待检查';
}

export function nodeAiNext(snapshot: NodeSnapshot, authorizationState: string = ''): string {
  const label = nodeAiLabel(snapshot, authorizationState);
  if (label === '可用') return '模型已验证；开发执行和设备交付仍需分别核验。';
  if (label === '待验证') return '点击下方“验证模型”，确认模型可用。';
  if (label === '待授权') return '选择当前工具，完成账号或模型配置。';
  if (label === '尚未启用') return '选择一个 AI 工具，按提示完成配置。';
  return '刷新状态；仍异常时在 Web 管理台检查。';
}

export function nodeToolAuthorized(snapshot: NodeSnapshot | undefined, tool: NodeTool | undefined): boolean {
  return !!snapshot && !!tool && snapshot.activeToolId === tool.id &&
    !!snapshot.activeProfileId && snapshot.setupAuthorization === 'authorized';
}

export function nodeToolState(tool: NodeTool, snapshot?: NodeSnapshot): string {
  if (tool.readiness === 'ready' || (nodeToolAuthorized(snapshot, tool) && snapshot?.setupState === 'ready')) return '已授权 · 可用';
  if (tool.authorizationStatus === 'authorized' || nodeToolAuthorized(snapshot, tool)) return '已授权 · 待验证';
  if (tool.nodeInstalled === true) return '已安装 · 配置状态待检查';
  return tool.nodeInstalled === false ? '尚未安装' : '安装状态待检查';
}

export function nodeAuthorizationLabel(state: string): string {
  if (state === 'starting') return '正在准备官方登录';
  if (state === 'waiting') return '等待完成官方登录';
  if (state === 'authorized') return '已授权，待验证';
  if (state === 'expired') return '授权已过期';
  if (state === 'cancelled') return '授权已取消';
  if (state === 'failed') return '授权失败';
  return '待检查';
}

export function validNodeGrant(value: NodeGrant, expectedNodeId: string, now: number, expectedApiBase: string = NODE_API_BASE): boolean {
  return !!value && value.nodeId === expectedNodeId &&
    value.apiBase === expectedApiBase && typeof value.token === 'string' &&
    /^[A-Za-z0-9_-]{32,256}$/.test(value.token) && ((value.version === 2 && value.expiresAt === null) ||
    (value.version === 1 && typeof value.expiresAt === 'string' &&
    Number.isFinite(Date.parse(value.expiresAt)) && Date.parse(value.expiresAt) > now + 5000 &&
    Date.parse(value.expiresAt) <= now + 65 * 60 * 1000));
}

export function nodeInstallLabel(tool: NodeTool): string {
  if (tool.nodeInstalled === true) return tool.nodeVersionVerified === true ? '已安装，版本已核实' : '已安装，版本未核实';
  if (tool.nodeInstalled === false) return '未安装';
  return '安装状态未知';
}

export function nodeJobLabel(job: NodeJob): string {
  if (job.state === 'succeeded') return '安装作业完成，工具就绪仍需核验';
  if (job.state === 'failed') return '作业失败';
  if (job.state === 'interrupted') return '作业中断';
  if (job.state === 'running') return '正在安装';
  if (job.state === 'queued') return '等待执行';
  return '状态未知';
}
