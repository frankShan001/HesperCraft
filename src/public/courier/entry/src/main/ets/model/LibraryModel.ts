import type { WorkspaceItem } from './Workspace';
import { workspaceStateLabel } from './Workspace';

export function libraryStage(value: string): string {
  const labels: Record<string, string> = { building: '构建中', inspecting: '校验中', signing: '签名中',
    transferring: '传输中', installing: '安装中', verifying: '确认安装结果', generating: '制作中', queued: '排队中',
    waiting_configuration: '等待配置' };
  return labels[value] || workspaceStateLabel(value);
}
export function installationActionLoading(item: WorkspaceItem, queryLoading: boolean): boolean {
  return queryLoading && item.library?.pending !== true &&
    (!item.library || item.library.installation.state === 'unknown');
}
export function marketActionIntent(label: string): string {
  if (label === '打开') return 'open';
  if (label.indexOf('安装') >= 0 || label === '获取') return 'install';
  if (label === '更新') return 'update';
  if (label === '重试' || label.indexOf('核对') >= 0) return 'retry';
  return 'view';
}
export function installedLabel(item: WorkspaceItem, queryLoading: boolean = false): string {
  const lib = item.library;
  if (lib?.pending) return libraryStage(lib.stage || lib.taskState || 'queued');
  if (installationActionLoading(item, queryLoading)) return item.isCollected ? '已收藏' : '';
  if (lib?.installation.state === 'installed') return '已安装' + (lib.installation.versionName ? ' · ' + lib.installation.versionName : '');
  if (item.isCollected && lib?.installation.state !== 'installed') return lib?.installation.state === 'absent' ? '已收藏 · 未安装' : '已收藏';
  if (lib?.installation.state === 'unknown') return '安装状态暂不可用';
  if (lib?.lastTaskState) return workspaceStateLabel(lib.lastTaskState) + ' · 尚未安装';
  if (item.status === 'draft') return '创作草稿 · 尚未安装';
  return lib?.installation.state === 'absent' ? '未安装' : '安装状态暂不可用';
}
export function libraryAction(item: WorkspaceItem, section: number): string {
  if (item.library?.pending) return libraryStage(item.library.stage || item.library.taskState || 'queued');
  if (item.library?.installation.state === 'unknown') return '重试';
  if (section === 2 && item.library?.canOpen && item.library.sourceCommit && item.commit && item.library.sourceCommit !== item.commit) return '更新';
  if (item.library?.canOpen && item.library?.installation.state === 'installed') return '打开';
  if (section === 1 && item.library?.canInstall && item.library.installation.state === 'absent') return '安装';
  if (section === 1 && item.isCollected) return '安装';
  if (section === 2) return '安装';
  if (item.library?.sourceProjectId && item.library.installation.state === 'absent') return '重新安装';
  return item.status === 'draft' ? '继续制作' : '查看';
}
export function libraryBadge(item: WorkspaceItem): string {
  if (item.library?.updateAvailable) return item.library.updateKind === 'source' ? '新源码' : '可更新';
  if (item.update?.status === 'available') return '新源码';
  return '';
}
export function addedLabel(item: WorkspaceItem, compact: boolean = false): string {
  const date = new Date(item.addedAt || '');
  if (Number.isNaN(date.getTime())) return '添加时间未记录';
  return '添加于 ' + date.getFullYear() + '/' + String(date.getMonth() + 1).padStart(2, '0') + '/' + String(date.getDate()).padStart(2, '0') + (compact ? '' : ' ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0'));
}
export function visibleLibrary(items: WorkspaceItem[], section: number, filter: string = 'all'): WorkspaceItem[] {
  if (section !== 1) return items;
  return items.filter((item: WorkspaceItem) => {
    const installed = item.library?.installation.state === 'installed';
    if (filter === 'installed') return installed;
    if (filter === 'collected') return item.isCollected === true;
    return installed || item.isCollected === true || item.lastKnownInstalled === true;
  }).sort((a: WorkspaceItem, b: WorkspaceItem) => Number(hasInstalledUpdate(b)) - Number(hasInstalledUpdate(a)));
}
export function hasInstalledUpdate(item: WorkspaceItem): boolean {
  return item.library?.installation.state === 'installed' && item.library?.updateAvailable === true;
}
export function shortCommit(value: string | undefined): string { return value ? value.slice(0, 8) : '待获取'; }

// Keep visible changes reactive, but polling timestamps and list positions must
// not destroy unchanged cards or restart their image decoding.
export function libraryRenderKey(item: WorkspaceItem, index: number): string {
  const lib = item.library;
  return (item.appId || item.id || item.taskId || item.projectId || 'row-' + index.toString()) + ':' + (item.projectId || '') + ':' +
    JSON.stringify([item.seq, item.name, item.title, item.status, item.state, item.stage, item.summary,
      item.versionName, item.versionCode, item.commit, item.addedAt, item.isCollected, item.itemType, item.lastKnownInstalled,
      item.update?.status, item.update?.commit,
      lib?.installation.state, lib?.installation.versionName, lib?.installation.versionCode, lib?.installation.code,
      lib?.canOpen, lib?.pending, lib?.stage, lib?.taskState, lib?.taskId, lib?.appId, lib?.sourceProjectId,
      lib?.sourceCommit, lib?.updateAvailable, lib?.updateKind, lib?.lastTaskState, lib?.errorCode,
      item.review?.status, item.iconDataUri || item.presentation?.iconDataUri || item.presentation?.iconUrl]);
}
