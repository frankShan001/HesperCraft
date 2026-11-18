import type { WorkspaceArgs } from './Workspace';

// Includes the device resolver and the server's 45-second inventory budget.
// This is a fallback deadline, never a reason to keep an idle spinner running.
export const WORKSPACE_READ_TIMEOUT_MS: number = 65000;

const READS: string[] = ['apps.library', 'apps.installed', 'apps.get', 'apps.versions', 'apps.open', 'environment.check',
  'projects.list', 'projects.get', 'projects.history', 'catalog.list', 'catalog.get', 'catalog.ranking',
  'tasks.list', 'tasks.get', 'tasks.timeline', 'tasks.request', 'tasks.reply',
  'sessions.list', 'sessions.get', 'sessions.history', 'conversation.events', 'conversation.history', 'assistant.capabilities',
  'repositories.communityInfo','repositories.communityList','repositories.communityStatus','repositories.publicationStatus','repositories.binding','repositories.task','repositories.releaseBinding','repositories.releaseTask',
  'devices.list', 'packages.list', 'source.list', 'source.read', 'source.download'];

export function readRequestSignature(op: string, args: WorkspaceArgs, channel: string): string {
  if (READS.indexOf(op) < 0) return '';
  return JSON.stringify([op, channel, args.id, args.appId, args.taskId, args.sessionId, args.projectId,
    args.query, args.bundleType, args.filter, args.category, args.developer, args.metric, args.state, args.archived, args.pinned,
    args.cursor, args.afterSeq, args.beforeSeq, args.beforeCursor, args.limit, args.path, args.offset,
    args.requestId, args.repository, args.platform, args.accountId, args.commit, args.downloadToken, args.force, args.order, args.excludeSessionIds]);
}
