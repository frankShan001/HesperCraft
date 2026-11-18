import type { WorkspaceItem } from './Workspace';

export interface InstallationRecord {
  key: string;
  item: WorkspaceItem;
  verification?: WorkspaceItem;
}

/** Attach version evidence to its installation task, preserving separate attempts. */
export function mergedInstallationRecords(tasks: WorkspaceItem[], versions: WorkspaceItem[]): InstallationRecord[] {
  const records: InstallationRecord[] = [];
  const byTask: Map<string, InstallationRecord> = new Map();
  tasks.forEach((item: WorkspaceItem, index: number) => {
    const key = item.taskId || 'installation-row-' + index;
    const existing = item.taskId ? byTask.get(item.taskId) : undefined;
    if (existing) { existing.item = item; return; }
    const record: InstallationRecord = { key: key, item: item };
    records.push(record);
    if (item.taskId) byTask.set(item.taskId, record);
  });
  versions.forEach((version: WorkspaceItem, index: number) => {
    const existing = version.taskId ? byTask.get(version.taskId) : undefined;
    if (existing) { existing.verification = version; return; }
    const record: InstallationRecord = { key: version.taskId || 'verification-row-' + index,
      item: { ...version, state: 'succeeded', updatedAt: version.at }, verification: version };
    records.push(record);
    if (version.taskId) byTask.set(version.taskId, record);
  });
  return records.sort((a: InstallationRecord, b: InstallationRecord): number => {
    const time = (record: InstallationRecord): number => Date.parse(record.verification?.at ||
      record.item.updatedAt || record.item.createdAt || '') || 0;
    return time(b) - time(a) || a.key.localeCompare(b.key);
  });
}

export function taskKindLabel(kind: string | undefined): string {
  if (kind === 'chat') return '助手对话';
  if (kind === 'create') return '创建应用';
  if (kind === 'improve') return '修改应用';
  if (kind === 'external_install') return '安装开源应用';
  if (kind === 'workspace_install') return '安装创作应用';
  if (kind === 'repository') return '源码仓库';
  return '云端任务';
}
export function taskTriggerLabel(trigger: string | undefined): string {
  return trigger === 'assistant' ? '助手自动发起' : trigger === 'manual' ? '手动发起' : '来源未记录';
}
export function newestTasks(items: WorkspaceItem[]): WorkspaceItem[] {
  return items.slice().sort((a: WorkspaceItem, b: WorkspaceItem): number => {
    if ((a.createdSeq || 0) > 0 && (b.createdSeq || 0) > 0 && a.createdSeq !== b.createdSeq) return (b.createdSeq || 0) - (a.createdSeq || 0);
    const created = (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0);
    return created || (b.createdSeq || 0) - (a.createdSeq || 0) || (a.taskId || '').localeCompare(b.taskId || '');
  });
}
