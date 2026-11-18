import type { ChatImageReference } from './ChatAttachments';
import { validImageReference } from './ChatAttachments';

export interface PendingRequest {
  attachments?: ChatImageReference[];
  requestId: string;
  text: string;
  baseTaskId: string;
  autoAttempts: number;
  manualAttempts: number;
  lastAttemptAt: number;
  appId?: string;
  sessionId?: string;
  kind?: string;
  referenceName?: string;
}

const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const MAX_AUTO_ATTEMPTS = 3;
export const MIN_RETRY_INTERVAL_MS = 5000;

export class RequestOutcomeGuard {
  private requestId: string = '';
  private observed: boolean = false;

  watch(requestId: string): void {
    if (this.requestId === requestId) return;
    this.requestId = requestId;
    this.observed = false;
  }

  observe(requestId: string): void {
    if (requestId && requestId === this.requestId) this.observed = true;
  }

  hasResult(requestId: string): boolean {
    return requestId !== '' && requestId === this.requestId && this.observed;
  }
}

export async function sendAfterPersist(persist: () => Promise<void>,
                                       maySend: () => boolean, send: () => boolean): Promise<boolean> {
  await persist();
  if (!maySend()) return false;
  return send();
}

export class RequestOutbox {
  pending?: PendingRequest;

  create(requestId: string, text: string, baseTaskId: string = '', appId: string = '',
         sessionId: string = '', kind: string = '', referenceName: string = '', attachments: ChatImageReference[] = []): void {
    if (attachments.length > 3 || !attachments.every(validImageReference)) throw new Error('E_OUTBOX_IMAGES');
    if (this.pending || !REQUEST_ID.test(requestId) || !text.trim() || text.length > 4000 ||
        (baseTaskId !== '' && !REQUEST_ID.test(baseTaskId)) || (appId !== '' && !REQUEST_ID.test(appId)) ||
        (sessionId !== '' && !REQUEST_ID.test(sessionId)) || (kind !== '' && !['create','improve','chat'].includes(kind)))
      throw new Error('E_OUTBOX_FORMAT');
    this.pending = { requestId, text: text.trim(), baseTaskId, autoAttempts: 0,
      manualAttempts: 0, lastAttemptAt: 0 };
    if (appId) this.pending.appId = appId;
    if (sessionId) this.pending.sessionId = sessionId;
    if (kind) this.pending.kind = kind;
    if (referenceName) this.pending.referenceName = referenceName.slice(0, 100);
    if (attachments.length) this.pending.attachments = attachments.slice();
  }

  restore(raw: string): void {
    this.pending = undefined;
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const entry = value as Record<string, unknown>;
    if (typeof entry.requestId !== 'string' || !REQUEST_ID.test(entry.requestId) ||
        typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 4000 ||
        typeof entry.baseTaskId !== 'string' || (entry.baseTaskId !== '' && !REQUEST_ID.test(entry.baseTaskId)) ||
        !Number.isSafeInteger(entry.autoAttempts) || (entry.autoAttempts as number) < 0 ||
        (entry.autoAttempts as number) > MAX_AUTO_ATTEMPTS ||
        !Number.isSafeInteger(entry.manualAttempts) || (entry.manualAttempts as number) < 0 ||
        (entry.manualAttempts as number) > 1000000 ||
        (entry.appId !== undefined && (typeof entry.appId !== 'string' || !REQUEST_ID.test(entry.appId))) ||
        (entry.sessionId !== undefined && (typeof entry.sessionId !== 'string' || !REQUEST_ID.test(entry.sessionId))) ||
        (entry.kind !== undefined && !['create','improve','chat'].includes(String(entry.kind))) ||
        !Number.isSafeInteger(entry.lastAttemptAt) || (entry.lastAttemptAt as number) < 0) return;
    const pending = entry as unknown as PendingRequest;
    if (pending.attachments !== undefined && (!Array.isArray(pending.attachments) || pending.attachments.length > 3 || !pending.attachments.every(validImageReference))) return;
    this.pending = pending;
  }

  restoreUnconfirmed(requestId: string, text: string, baseTaskId: string): void {
    if (this.pending || !REQUEST_ID.test(requestId) || !text || text.length > 4000) return;
    this.create(requestId, text, baseTaskId);
    // Old history has no durable attempt count; require a deliberate manual retry.
    this.pending!.autoAttempts = MAX_AUTO_ATTEMPTS;
  }

  markAttempt(now: number, manual: boolean = false): boolean {
    const item = this.pending;
    if (!item || !Number.isSafeInteger(now) || now < 0) return false;
    if (!manual && item.autoAttempts >= MAX_AUTO_ATTEMPTS) return false;
    if (!manual && item.lastAttemptAt && now - item.lastAttemptAt < MIN_RETRY_INTERVAL_MS) return false;
    if (manual) {
      item.manualAttempts = Math.min(item.manualAttempts + 1, 1000000);
      item.autoAttempts = MAX_AUTO_ATTEMPTS;
    }
    else item.autoAttempts++;
    item.lastAttemptAt = now;
    return true;
  }

  clear(requestId: string): void {
    if (this.pending?.requestId === requestId) this.pending = undefined;
  }

  serialize(): string { return JSON.stringify(this.pending || null); }
}
