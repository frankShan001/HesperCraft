import type { WorkspaceItem } from './Workspace';

export interface LibraryRefreshResult { items: WorkspaceItem[]; cursor: string; ready: boolean; error?: string; }

/** Stage a bounded refresh so a cached multi-page list is replaced only when ready. */
export class LibraryRefresh {
  private key: string = '';
  private target: number = 0;
  private items: WorkspaceItem[] = [];
  private cursors: string[] = [];
  private started: boolean = false;
  begin(key: string, targetCount: number): void {
    this.reset(); this.key = key;
    this.target = Math.min(120, Math.max(0, Math.floor(Number.isFinite(targetCount) ? targetCount : 0)));
  }
  reset(): void { this.key = ''; this.target = 0; this.items = []; this.cursors = []; this.started = false; }
  isActive(key: string): boolean { return !!key && this.key === key; }
  accept(key: string, items: WorkspaceItem[], nextCursor: string, firstPage: boolean): LibraryRefreshResult {
    if (!this.isActive(key)) return { items: [], cursor: '', ready: false, error: 'E_REFRESH_SCOPE' };
    const prior = this.cursors.length ? this.cursors[this.cursors.length - 1] : '';
    const backwards = prior && nextCursor && /^\d+$/.test(prior) && /^\d+$/.test(nextCursor) && Number(nextCursor) <= Number(prior);
    if (firstPage === this.started || (nextCursor && (this.cursors.indexOf(nextCursor) >= 0 || backwards || items.length === 0))) {
      this.reset(); return { items: [], cursor: '', ready: false, error: 'E_REFRESH_CURSOR' };
    }
    this.started = true;
    if (nextCursor) this.cursors.push(nextCursor);
    this.items = this.items.concat(items);
    const result: LibraryRefreshResult = { items: this.items.slice(), cursor: nextCursor,
      ready: !nextCursor || this.items.length >= this.target };
    if (result.ready) this.reset();
    return result;
  }
}

function identity(item: WorkspaceItem): string[] {
  const values = [item.appId, item.projectId, item.library?.appId, item.library?.sourceProjectId];
  if (item.itemType === 'project') values.push(item.id);
  const ids: string[] = [];
  for (const value of values) if (value) ids.push(value);
  return ids;
}

/** A failed inventory is unknown, not evidence that a formerly installed app vanished. */
export function retainUnknownInstallations(previous: WorkspaceItem[], fresh: WorkspaceItem[]): WorkspaceItem[] {
  const result = fresh.slice();
  const retained: WorkspaceItem[] = [];
  for (const old of previous) {
    if (!old.appId || !old.library || (old.library.installation.state !== 'installed' &&
        !(old.library.installation.state === 'unknown' && old.lastKnownInstalled))) continue;
    const oldIds = identity(old);
    const index = result.findIndex(item => identity(item).some(id => oldIds.indexOf(id) >= 0));
    const current = index >= 0 ? result[index] : undefined;
    const library = { ...old.library, ...(current?.library || {}),
      installation: { ...old.library.installation, state: 'unknown' }, canOpen: false };
    const item: WorkspaceItem = { ...old, ...(current || {}), appId: old.appId, itemType: old.itemType || 'app', library: library,
      lastKnownInstalled: true };
    // A linked repository may have a different name and icon from the app on the phone.
    if (old.itemType === 'app' && current?.itemType === 'project') {
      item.name = old.name || item.name;
      item.iconDataUri = old.iconDataUri || item.iconDataUri;
    }
    if (index >= 0) result.splice(index, 1);
    retained.push(item);
  }
  return retained.concat(result);
}
