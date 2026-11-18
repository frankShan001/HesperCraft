export interface PendingApplicationRequest {
  requestId: string;
  appId: string;
  text: string;
  createdAt: number;
}

const validId = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);

/** A standalone application action journal; it has no conversation identity. */
export class ApplicationOutbox {
  pending: PendingApplicationRequest | undefined;

  create(requestId: string, appId: string, text: string, now: number): void {
    if (this.pending || !validId(requestId) || !validId(appId) || !text.trim() || text.length > 4000 ||
        !Number.isSafeInteger(now) || now < 0) throw new Error('E_APP_OUTBOX');
    this.pending = { requestId, appId, text: text.trim(), createdAt: now };
  }

  clear(requestId: string): boolean {
    if (this.pending?.requestId !== requestId) return false;
    this.pending = undefined;
    return true;
  }

  serialize(): string { return JSON.stringify(this.pending || null); }

  restore(raw: string): void {
    this.pending = undefined;
    try {
      const value = JSON.parse(raw) as PendingApplicationRequest;
      if (!value || !validId(value.requestId) || !validId(value.appId) ||
          typeof value.text !== 'string' || !value.text.trim() || value.text.length > 4000 ||
          !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) return;
      this.pending = { requestId: value.requestId, appId: value.appId,
        text: value.text, createdAt: value.createdAt };
    } catch {}
  }
}
