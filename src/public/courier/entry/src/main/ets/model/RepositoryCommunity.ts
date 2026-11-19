import type { GitPlatform, GitBinding, GitRepositoryInfo, GitPreviewFile } from './GitRepository';
export interface CommunityPreview {
  previewId: string; action: string; kind: string; title: string; body: string; fullName: string;
  platform: GitPlatform; login: string; number?: string; headFullName?: string; headBranch?: string;
  baseBranch?: string; headCommit?: string; baseCommit?: string; files?: GitPreviewFile[]; fileCount?: number; listingAction?: string;
}
export interface CommunityRemote {
  reviewState?: string;
  number?: string; kind?: string; title?: string; body?: string; state?: string; authorId?: string;
  url?: string; updatedAt?: string; repository?: GitRepositoryInfo;
}
export interface CommunityRecord {
  parentId?: string;
  id: string; requestId: string; state: string; action: string; appId?: string; sourceKey: string;
  platform: GitPlatform; fullName: string; title: string; kind: string; number?: string;
  updatedAt: number; errorCode?: string; result?: CommunityRemote; listingAction?: string; stale?: boolean;
}
export interface CommunityComment { body: string; author: string; createdAt: string; }
export interface PublicationStatus { appId: string; fullName: string; commit: string; listed: boolean; listedCommit: string; stale: boolean; }
export interface CommunityReply {
  communitySummary?: {total:number;pending:number;checkedAt:number;scope:string;};
  binding?: GitBinding | null;
  communityPreview?: CommunityPreview; records?: CommunityRecord[]; record?: CommunityRecord;
  comments?: CommunityComment[]; commentsUnavailable?: boolean; publication?: PublicationStatus;
  hasMore?: boolean; nextOffset?: number; message?: string; errorCode?: string; operation?: string;
}
export function communityState(record: CommunityRecord): string {
  if (record.state === 'checking' || record.state === 'running') return '结果待核对';
  if (record.state === 'failed') return '提交未完成';
  if (record.action === 'listing') {
    if (record.stale) return '申请状态待刷新';
    if (record.result?.reviewState === 'needs_information') return '需补充 · 请查看回复';
    if (record.result?.state === 'closed') return '申请已结束 · 请查看回复';
    if (record.result?.state !== 'open') return '申请已提交';
    if (record.listingAction === 'update') return '更新申请已提交 · 待处理';
    if (record.listingAction === 'withdraw') return '撤回申请已提交 · 待处理';
    return '收录申请已提交 · 待处理';
  }
  if (record.result?.state === 'merged') return '已合并';
  if (record.result?.state === 'closed') return '已关闭';
  if (record.action === 'fork') return '副本已创建';
  if (record.action === 'comment') return '回复已发送';
  return '进行中';
}

export function listingDirectoryState(record: CommunityRecord, publication?: PublicationStatus): string {
  if (!publication || !record.appId || publication.appId !== record.appId ||
    record.sourceKey?.replace(/\.git$/, '') !== 'https://gitcode.com/' + publication.fullName) {
    return '目录状态待核对';
  }
  const label = publication.stale ? '目录缓存' : '当前目录';
  if (!publication.listed) return label + ' · 尚未收录';
  const commit = publication.listedCommit?.slice(0, 12) || '';
  return label + ' · 已收录' + (commit ? ' · ' + commit : '');
}

export function communityError(code: string): string {
  switch (code) {
    case 'E_PUBLICATION_REPOSITORY': return '请先选择 GitCode 公开发布仓，并保存源码。';
    case 'E_PUBLICATION_PUBLIC_SOURCE': return '请先将发布仓设为公开，并保存源码。';
    case 'E_PUBLICATION_UNSAVED': return '应用源码有新改动，请先保存到公开发布仓。';
    case 'E_REPOSITORY_CONFLICT': return '仓库版本或权限已变化，请先核对源码与更新。';
    case 'E_COMMUNITY_ACCOUNT': return '请连接源码所在平台的账号。';
    case 'E_COMMUNITY_NO_CHANGES': return '当前分支没有可提交的代码改动，请先完成修改。';
    case 'E_COMMUNITY_PERMISSION': return '当前账号没有执行这项操作的权限。';
    case 'E_COMMUNITY_CHANGED': return '代码或发布信息已变化，请重新预览。';
    case 'E_COMMUNITY_RECORD': return '尚未查到这次请求，可用原请求继续核对或提交。';
    case 'E_COMMUNITY_PREVIEW': return '预览已过期，请重新预览后提交。';
    case 'E_COMMUNITY_SOURCE': return '当前应用没有可用的上游仓库信息。';
    default: return '';
  }
}
