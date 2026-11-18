export type GitPlatform = 'gitcode' | 'github' | 'gitee';
export interface GitAccount { id: string; remoteUserId: string; login: string; scope?: string; expiresAt?: string | null; reauthorizationRequired?: boolean; authType?: 'oauth' | 'token'; }
export interface GitProvider { platform: GitPlatform; configured: boolean; oauthConfigured?: boolean; authorizationKind?: 'github-app' | 'oauth-app'; callbackPath?: string; installUrl?: string | null; accounts: GitAccount[]; }
export interface GitStatus { providers: GitProvider[]; }
export interface GitAuthorization {
  id: string; requestId: string; platform: GitPlatform; status: string; expiresAt: string;
  returnTo?: 'app' | 'web'; authorizationUrl?: string; accountId?: string; errorCode?: string;
}
export interface GitInstallation { id: string; account: string; repositorySelection: string; suspended: boolean; }
export interface GitInstallations { installations: GitInstallation[]; totalCount: number; }
export interface GitRepositoryInfo {
  id: string; fullName: string; private: boolean; defaultBranch: string; htmlUrl?: string;
  permissions?: GitRepositoryPermissions;
}
export interface GitRepositoryPermissions { admin?: boolean; push?: boolean; }
export interface GitBinding {
  appId: string; platform: GitPlatform; accountId: string; repositoryId: string;
  fullName: string; subPath: string; branch: string; syncCommit?: string | null;
}
export interface GitPreviewFile { path: string; sha256?: string; bytes?: number; status?: string; }
export interface GitRepositoryTask {
  taskId?: string; id?: string; requestId?: string; state: string; stage?: string; errorCode?: string;
  result?: GitRepositoryReply;
  retryAvailable?: boolean; foundRepository?: GitRepositoryInfo; message?: string;
}
export interface GitImportedProject { id: string; name?: string; repository?: string; commit?: string; }
export interface GitRepositoryReply {
  errorCode?: string;
  operation?: string;
  items?: GitRepositoryInfo[]; hasMore?: boolean; nextPage?: number; repository?: GitRepositoryInfo;
  separateRelease?: boolean;
  binding?: GitBinding | null; previewId?: string; baseCommit?: string | null; files?: GitPreviewFile[];
  changes?: GitPreviewFile[]; baseBranch?: string;
  fileCount?: number; changeCount?: number; nextCursor?: number | null;
  message?: string; fromPrivate?: boolean; toPrivate?: boolean; task?: GitRepositoryTask;
  repositoryId?: string; fullName?: string; branch?: string; syncCommit?: string | null;
  remoteCommit?: string; changed?: boolean; taskId?: string; project?: GitImportedProject;
}

export function repositoryLookupError(value: string): string {
  const name = value.trim();
  if (!name) return '请输入仓库全名，例如 owner/repository。';
  if (name.length > 256 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name))
    return '请填写 owner/repository 格式的仓库全名。';
  return '';
}

export function officialGitUrl(value: string, platform: GitPlatform): boolean {
  if (platform === 'gitee') return false;
  if (typeof value !== 'string' || value.length > 4096 || /[\s\\]/.test(value)) return false;
  if (platform === 'gitcode') return /^https:\/\/gitcode\.com\/oauth\/authorize\?[^#]+$/.test(value);
  return /^https:\/\/github\.com\/login\/oauth\/authorize\?[^#]+$/.test(value) ||
    /^https:\/\/github\.com\/apps\/[A-Za-z0-9-]+\/installations\/new(?:\?[^#]*)?$/.test(value);
}

export function validGitStatus(value: GitStatus): boolean {
  return !!value && Array.isArray(value.providers) && value.providers.length <= 3 &&
    value.providers.every((p: GitProvider) => ['gitcode','github','gitee'].includes(p.platform) &&
      typeof p.configured === 'boolean' && Array.isArray(p.accounts) && p.accounts.length <= 100 &&
      p.accounts.every((a: GitAccount) => /^[0-9a-f-]{36}$/i.test(a.id) && typeof a.login === 'string' && a.login.length <= 128) &&
      (!p.installUrl || officialGitUrl(p.installUrl, p.platform)));
}

export function validGitAuthorization(value: GitAuthorization): boolean {
  return !!value && /^[0-9a-f-]{36}$/i.test(value.id) && /^[0-9a-f-]{36}$/i.test(value.requestId) &&
    ['gitcode','github'].includes(value.platform) && ['pending','processing','authorized','failed','expired','cancelled'].includes(value.status) &&
    Number.isFinite(Date.parse(value.expiresAt)) && (!value.returnTo || ['app','web'].includes(value.returnTo)) && (!value.authorizationUrl || officialGitUrl(value.authorizationUrl, value.platform));
}

export function gitPlatformLabel(platform: string): string { return platform === 'gitcode' ? 'GitCode' : platform === 'gitee' ? 'Gitee' : 'GitHub'; }

/** Only a correlation ID is accepted. The node remains the authority for results. */
export function gitAuthorizationReturnId(value: string): string {
  const match=/^hespercraft:\/\/git-auth\/callback\?requestId=([0-9a-f-]{36})$/i.exec(value || '');
  return match && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(match[1]) ? match[1] : '';
}

export interface SavedGitAuthorization { version: number; scope: string; authorization: GitAuthorization; }
export function readSavedGitAuthorization(raw: string, scope: string): GitAuthorization | undefined {
  if (!scope || !raw || raw.length > 8192) return undefined;
  try {
    const value=JSON.parse(raw) as SavedGitAuthorization;
    return value.version===2 && value.scope===scope && validGitAuthorization(value.authorization) ? value.authorization : undefined;
  } catch { return undefined; }
}
