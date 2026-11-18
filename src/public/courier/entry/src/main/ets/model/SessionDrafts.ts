export interface SessionDraftEntry {
  sessionId: string;
  text: string;
}

export interface SessionDraftSnapshot {
  version: number;
  entries: SessionDraftEntry[];
}

const MAX_ENTRIES: number = 64;
const MAX_DRAFT_LENGTH: number = 4000;
const MAX_TOTAL_LENGTH: number = 256000;
// JSON escaping can expand each UTF-16 code unit to six characters.
const MAX_SERIALIZED_LENGTH: number = 1600000;

function validSessionId(value: string): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

/** Bounded, per-session drafts. Rejected operations never alter the current set. */
export class SessionDrafts {
  private entries: SessionDraftEntry[] = [];

  get(sessionId: string): string {
    if (!validSessionId(sessionId)) throw new Error('E_SESSION_DRAFT_ID');
    return this.entries.find((entry: SessionDraftEntry) => entry.sessionId === sessionId)?.text || '';
  }

  occupiedSessionIds(): string[] { return this.entries.map((entry: SessionDraftEntry) => entry.sessionId); }

  set(sessionId: string, text: string): boolean {
    if (!validSessionId(sessionId) || typeof text !== 'string' || text.length > MAX_DRAFT_LENGTH) return false;
    const index = this.entries.findIndex((entry: SessionDraftEntry) => entry.sessionId === sessionId);
    if (!text) {
      if (index >= 0) this.entries.splice(index, 1);
      return true;
    }
    if (index < 0 && this.entries.length >= MAX_ENTRIES) return false;
    const total = this.entries.reduce((sum: number, entry: SessionDraftEntry) => sum + entry.text.length, 0);
    if (total - (index >= 0 ? this.entries[index].text.length : 0) + text.length > MAX_TOTAL_LENGTH) return false;
    const entry: SessionDraftEntry = { sessionId: sessionId, text: text };
    if (index < 0) this.entries.push(entry);
    else this.entries[index] = entry;
    return true;
  }

  clearIfUnchanged(sessionId: string, expected: string): boolean {
    if (!validSessionId(sessionId) || this.get(sessionId) !== expected) return false;
    return this.set(sessionId, '');
  }

  serialize(): string {
    const snapshot: SessionDraftSnapshot = { version: 1, entries: this.entries };
    return JSON.stringify(snapshot);
  }

  restore(raw: string): boolean {
    if (typeof raw !== 'string' || raw.length > MAX_SERIALIZED_LENGTH) return false;
    let snapshot: SessionDraftSnapshot;
    try { snapshot = JSON.parse(raw) as SessionDraftSnapshot; } catch { return false; }
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
        Object.keys(snapshot).sort().join(',') !== 'entries,version' || snapshot.version !== 1 ||
        !Array.isArray(snapshot.entries) || snapshot.entries.length > MAX_ENTRIES) return false;
    const next: SessionDraftEntry[] = [];
    let total = 0;
    for (const entry of snapshot.entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          Object.keys(entry).sort().join(',') !== 'sessionId,text' || !validSessionId(entry.sessionId) ||
          typeof entry.text !== 'string' || !entry.text || entry.text.length > MAX_DRAFT_LENGTH ||
          next.some((old: SessionDraftEntry) => old.sessionId === entry.sessionId)) return false;
      total += entry.text.length;
      if (total > MAX_TOTAL_LENGTH) return false;
      next.push({ sessionId: entry.sessionId, text: entry.text });
    }
    this.entries = next;
    return true;
  }
}
