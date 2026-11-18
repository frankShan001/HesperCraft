import type { ChatMessage, TaskSnapshot } from './Conversation';
import type { SessionHistoryItem, WorkspaceItem } from './Workspace';
import type { ChatImageReference } from './ChatAttachments';
import { validImageReference } from './ChatAttachments';

/** Server history window remains independent of the bounded live-message cache. */
export class SessionHistory {
  sessionId: string = '';
  generation: number = 0;
  nextCursor: number = 0;
  hasMore: boolean = false;
  loaded: boolean = false;
  windowShifted: boolean = false;
  private baseline: string[] = [];
  private items: SessionHistoryItem[] = [];
  private revisions: Map<string, number> = new Map<string, number>();

  reset(sessionId: string, live: ChatMessage[]): number {
    this.sessionId = sessionId; this.generation++; this.nextCursor = 0;
    this.hasMore = false; this.loaded = false; this.windowShifted = false; this.items = []; this.revisions.clear();
    this.baseline = live.filter(m => (m.sessionId || 'default') === sessionId).map(m => m.requestId);
    return this.generation;
  }

  accept(sessionId: string, generation: number, page: SessionHistoryItem[], cursor: number, hasMore: boolean,
         append: boolean): boolean {
    if (sessionId !== this.sessionId || generation !== this.generation || !Array.isArray(page) ||
        !Number.isSafeInteger(cursor) || cursor < 0 || typeof hasMore !== 'boolean' ||
        (hasMore && (!cursor || (append && cursor >= this.nextCursor)))) return false;
    const seen: string[] = [];
    let previous = append ? this.nextCursor : Number.MAX_SAFE_INTEGER;
    for (const item of page) {
      if (!item || !item.taskId || !item.requestId || !Number.isSafeInteger(item.seq) || item.seq < 1 ||
          item.seq >= previous || !Number.isSafeInteger(item.serverSeq) || item.serverSeq < item.seq ||
          !item.user || typeof item.user.content !== 'string' || seen.includes(item.requestId)) return false;
      seen.push(item.requestId); previous = item.seq;
    }
    if (page.length && cursor !== page[page.length - 1].seq) return false;
    if (hasMore && !page.length) return false;
    const next = append ? this.items.slice() : [];
    for (const item of page) {
      const index = next.findIndex(old => old.requestId === item.requestId);
      if (index < 0) next.push(item);
      else if (item.serverSeq > next[index].serverSeq) next[index] = item;
    }
    if (next.length > 100) { this.items = next.slice(-100); this.windowShifted = true; }
    else this.items = next;
    this.revisions.forEach((_value: number, taskId: string) => {
      if (!this.items.some(item => item.taskId === taskId)) this.revisions.delete(taskId);
    });
    this.nextCursor = cursor; this.hasMore = hasMore; this.loaded = true;
    return true;
  }

  applyFull(taskId: string, role: string, text: string): boolean {
    const item = this.items.find(row => row.taskId === taskId);
    if (!item || (role !== 'user' && role !== 'assistant')) return false;
    if (role === 'user') { item.user.content = text; item.user.contentTruncated = false; }
    else if (item.assistant) { item.assistant.preview = text; item.assistant.summaryTruncated = false; }
    else return false;
    this.revisions.set(taskId, (this.revisions.get(taskId) || 0) + 1);
    return true;
  }

  applyOperation(task: TaskSnapshot): boolean {
    let changed = false;
    for (const item of this.items) {
      if (!item.operations) continue;
      item.operations = item.operations.map(operation => {
        if (operation.taskId !== task.taskId || operation.appId !== task.appId || (operation.seq || 0) >= task.seq)
          return operation;
        changed = true;
        this.revisions.set(item.taskId, (this.revisions.get(item.taskId) || 0) + 1);
        return { taskId: operation.taskId, appId: operation.appId, kind: operation.kind, state: task.state,
          stage: task.stage, summary: task.summary, errorCode: task.error?.code, seq: task.seq };
      });
    }
    return changed;
  }

  render(live: ChatMessage[], apps: WorkspaceItem[]): ChatMessage[] {
    const current = live.filter(message => (message.sessionId || 'default') === this.sessionId &&
      (!message.kind || message.kind === 'chat'));
    if (!this.loaded) return current;
    const indexed = this.items.slice().sort((a, b) => a.seq - b.seq);
    const known = indexed.map(item => item.requestId);
    const inFlight = current.filter(message => message.role === 'assistant' && !message.taskId &&
      ['waiting', 'working', 'timeout'].includes(message.status)).map(message => message.requestId);
    const older = current.filter(message => !this.windowShifted && !known.includes(message.requestId) &&
      this.baseline.includes(message.requestId) && !inFlight.includes(message.requestId));
    const newer = current.filter(message => !known.includes(message.requestId) &&
      (!this.baseline.includes(message.requestId) || inFlight.includes(message.requestId)));
    const rows: ChatMessage[] = [];
    for (const item of indexed) {
      const time = new Date(item.createdAt);
      const timeText = Number.isFinite(time.getTime()) ?
        String(time.getHours()).padStart(2, '0') + ':' + String(time.getMinutes()).padStart(2, '0') : '';
      const liveUser = current.find(message => message.requestId === item.requestId && message.role === 'user');
      const liveReply = current.find(message => message.requestId === item.requestId && message.role === 'assistant');
      const app = apps.find(value => value.appId === item.appId);
      const revision = item.serverSeq + (this.revisions.get(item.taskId) || 0);
      rows.push(liveUser || { id: item.requestId + '-history-user', requestId: item.requestId, taskId: item.taskId,
        role: 'user', text: item.user.content, time: timeText, status: 'sent', revision: revision,
        appId: item.appId, sessionId: this.sessionId, kind: 'chat', requestTruncated: item.user.contentTruncated === true,
        referenceName: app?.name || app?.title });
      if (!liveUser && item.user.attachments) rows[rows.length - 1].images = item.user.attachments.filter(validImageReference).map((ref: ChatImageReference) =>
        ({ localId: ref.id, uri: '', mimeType: ref.mimeType, bytes: ref.bytes, sha256: ref.sha256, attachmentId: ref.id, uploaded: true }));
      const status = item.state === 'succeeded' ? 'received' : item.state === 'failed' ? 'failed' :
        item.state === 'interrupted' ? 'interrupted' : item.state === 'cancelled' ? 'cancelled' : 'working';
      const historyReply: ChatMessage = { id: item.requestId + '-history-reply', requestId: item.requestId,
        taskId: item.taskId, role: 'assistant', text: item.assistant?.preview ||
          (item.errorCode ? item.errorCode + '：请求未完成。' : status === 'working' ? '正在处理…' : '暂无回复。'),
        time: timeText, status: status, revision: revision, serverSeq: item.serverSeq,
        stage: item.stage, errorCode: item.errorCode, appId: item.appId, sessionId: this.sessionId, kind: 'chat',
        summaryTruncated: item.assistant?.summaryTruncated === true, operations: item.operations };
      rows.push(liveReply && (liveReply.serverSeq || 0) >= item.serverSeq ? liveReply : historyReply);
    }
    return [...older, ...rows, ...newer];
  }
}
