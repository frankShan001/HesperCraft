import type { ChatImageDraft } from './ChatAttachments';
import { validImageDraft } from './ChatAttachments';

interface ImageDraftEntry { sessionId: string; images: ChatImageDraft[]; }
interface ImageDraftSnapshot { version: number; entries: ImageDraftEntry[]; }

/** Metadata only; binary data stays in the application's private files directory. */
export class ImageDrafts {
  private entries: ImageDraftEntry[] = [];
  get(sessionId: string): ChatImageDraft[] { return this.entries.find((entry: ImageDraftEntry) => entry.sessionId === sessionId)?.images.slice() || []; }
  occupiedSessionIds(): string[] { return this.entries.map((entry: ImageDraftEntry) => entry.sessionId); }
  set(sessionId: string, images: ChatImageDraft[]): void {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sessionId) || images.length > 3 || !images.every(validImageDraft)) throw new Error('E_IMAGE_DRAFT');
    this.entries = this.entries.filter((entry: ImageDraftEntry) => entry.sessionId !== sessionId);
    if (images.length) this.entries.push({ sessionId: sessionId, images: images.slice() });
  }
  serialize(): string { const snapshot: ImageDraftSnapshot = { version: 1, entries: this.entries }; return JSON.stringify(snapshot); }
  restore(raw: string): boolean {
    if (!raw || raw.length > 200000) return false;
    try {
      const data = JSON.parse(raw) as ImageDraftSnapshot;
      if (data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > 64) return false;
      const next = new ImageDrafts();
      for (const entry of data.entries) {
        if (!entry || !Array.isArray(entry.images)) return false;
        next.set(entry.sessionId, entry.images);
      }
      this.entries = next.entries; return true;
    } catch (_) { return false; }
  }
}
