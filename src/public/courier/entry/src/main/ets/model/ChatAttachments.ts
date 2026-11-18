export interface ChatImageDraft {
  localId: string;
  uri: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  attachmentId?: string;
  uploaded?: boolean;
}

export interface ChatImageReference {
  id: string;
  mimeType: string;
  bytes: number;
  sha256: string;
}

export function validImageReference(ref: ChatImageReference): boolean {
  return !!ref && typeof ref.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(ref.id) &&
    ['image/jpeg', 'image/png', 'image/webp'].indexOf(ref.mimeType) >= 0 &&
    Number.isSafeInteger(ref.bytes) && ref.bytes > 0 && ref.bytes <= 2 * 1024 * 1024 &&
    typeof ref.sha256 === 'string' && /^[a-f0-9]{64}$/.test(ref.sha256);
}

export function validImageDraft(draft: ChatImageDraft): boolean {
  return !!draft && typeof draft.localId === 'string' && /^[a-f0-9]{32}$/.test(draft.localId) &&
    typeof draft.uri === 'string' && draft.uri.startsWith('file://') && draft.mimeType === 'image/jpeg' &&
    Number.isSafeInteger(draft.bytes) && draft.bytes > 0 && draft.bytes <= 2 * 1024 * 1024 &&
    typeof draft.sha256 === 'string' && /^[a-f0-9]{64}$/.test(draft.sha256) &&
    (draft.attachmentId === undefined || /^[A-Za-z0-9_-]{1,128}$/.test(draft.attachmentId));
}
