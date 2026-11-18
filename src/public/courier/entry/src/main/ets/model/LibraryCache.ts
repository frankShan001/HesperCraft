import type { WorkspaceItem, LibraryStatus } from './Workspace';

export interface LibrarySnapshot { op: string; key?: string; items: WorkspaceItem[]; cursor: string; at: number; stale?: boolean; readAt?: number; }
interface CachedIcon { id: string; value: string; key?: string; }
interface WireIcon { key: string; value: string; }
interface LiveInstallation { appId: string; library: LibraryStatus; at: number; }
interface SavedLibrary { version: number; scope: string; entries: LibrarySnapshot[]; content?: WorkspaceItem[]; icons?: CachedIcon[]; }
function contentKey(item: WorkspaceItem): string {
  const repository = item.repository || item.sourceRef?.repository || item.presentation?.repository || '';
  const commit = item.commit || item.sourceRef?.commit || item.presentation?.commit || '';
  if (repository && commit) return repository.replace(/\.git\/?$/, '').replace(/\/$/, '') + '|' + (item.subPath || item.sourceRef?.subPath || '') + '|' + commit;
  return item.appId ? 'app|' + item.appId : '';
}
export function mergeLibraryContent(item: WorkspaceItem, fresh: WorkspaceItem): WorkspaceItem {
  if (!contentKey(item) || contentKey(item) !== contentKey(fresh)) return item;
  const presentation = fresh.presentation ? { ...item.presentation, ...fresh.presentation } : item.presentation;
  const previousIcon=item.iconDataUri || item.presentation?.iconDataUri;
  const nextIcon=fresh.iconDataUri || fresh.presentation?.iconDataUri;
  const icon = nextIcon || previousIcon;
  const iconKey=fresh.iconKey || (nextIcon && nextIcon!==previousIcon ? undefined : item.iconKey);
  return { ...item, iconKey: iconKey, iconKind:fresh.iconKind || item.iconKind, ...(presentation ? { presentation: presentation } : {}), ...(icon ? { iconDataUri: icon } : {}),
    ...(fresh.details ? { details: fresh.details } : {}), ...(fresh.summary ? { summary: fresh.summary } : {}) };
}
const OPS: string[] = ['apps.library', 'apps.installed', 'catalog.list', 'projects.list', 'catalog.home', 'catalog.ranking', 'catalog.get'];
const MAX_AGE: number = 7 * 86400000;

/** Display snapshots only. Every install/open action still validates current device state. */
export class LibraryCache {
  private scope: string = '';
  private entries: LibrarySnapshot[] = [];
  private content: WorkspaceItem[] = [];
  private wireIcons: WireIcon[] = [];
  /** Learn immutable artwork immediately, before a multi-page list is committed. */
  learnIcons(items: WorkspaceItem[]): boolean {
    if (!this.scope) return false;
    let changed=false;
    for (const item of items) {
      const key=item.iconKey || '', value=item.iconDataUri || item.presentation?.iconDataUri;
      if (!/^[a-f0-9]{64}$/.test(key)) continue;
      const previous=this.wireIcons.find((icon: WireIcon)=>icon.key===key);
      const body=value?.startsWith('data:image/') ? value : previous?.value;
      if (!body || body.length>1024*1024) continue;
      if(!previous || previous.value!==body)changed=true;
      this.wireIcons=[...this.wireIcons.filter((icon: WireIcon)=>icon.key!==key),{key,value:body}].slice(-96);
      let bytes=this.wireIcons.reduce((n:number,icon:WireIcon)=>n+icon.value.length,0);
      while(bytes>1024*1024 && this.wireIcons.length>1)bytes-=(this.wireIcons.shift() as WireIcon).value.length;
    }
    return changed;
  }
  private wireIcon(item: WorkspaceItem, key: string = item.iconKey || ''): WorkspaceItem {
    if (!key) return item;
    const icon=this.wireIcons.find((value: WireIcon)=>value.key===key);
    if (!icon) return {...item,iconKey:key};
    const copy={...item,iconKey:key,iconDataUri:icon.value};
    if(copy.presentation){copy.presentation={...copy.presentation};delete copy.presentation.iconDataUri;}
    return copy;
  }
  private installations: LiveInstallation[] = [];
  private rememberInstallation(item: WorkspaceItem): void {
    const appId = item.library?.appId || item.appId || '', library = item.library;
    const at = Date.parse(library?.installation.checkedAt || '');
    if (!appId || !library || !Number.isFinite(at) || at > Date.now() || Date.now() - at > 20000) return;
    const previous = this.installations.find((value: LiveInstallation) => value.appId === appId);
    if (previous && previous.at > at) return;
    this.installations = [...this.installations.filter((value: LiveInstallation) => value.appId !== appId),
      { appId: appId, library: JSON.parse(JSON.stringify(library)) as LibraryStatus, at: at }].slice(-120);
  }
  private liveInstallation(item: WorkspaceItem): WorkspaceItem {
    const appId = item.library?.appId || item.appId || '', library = item.library;
    const fresh = this.installations.find((value: LiveInstallation) => value.appId === appId && Date.now() - value.at <= 20000);
    if (!fresh || !library || Date.parse(library.installation.checkedAt || '') > fresh.at) return item;
    return { ...item, library: { ...library, installation: fresh.library.installation,
      canOpen: !library.pending && fresh.library.canOpen } };
  }
  private rememberContent(item: WorkspaceItem, replace: boolean = false): void {
    const key = contentKey(item); if (!key || !(item.presentation || item.iconDataUri || item.details || item.summary)) return;
    const previous = this.content.find((value: WorkspaceItem) => contentKey(value) === key);
    const fresh: WorkspaceItem = { appId: item.appId, repository: item.repository || item.sourceRef?.repository,
      commit: item.commit || item.sourceRef?.commit, subPath: item.subPath || item.sourceRef?.subPath,
      presentation: item.presentation, iconDataUri: item.iconDataUri, iconKey: item.iconKey, iconKind:item.iconKind, details: item.details, summary: item.summary };
    const combined = !previous ? fresh : replace ? mergeLibraryContent(previous, fresh) : mergeLibraryContent(fresh, previous);
    const merged=this.wireIcon(combined,fresh.iconKey || combined.iconKey || '');
    this.content = [...this.content.filter((value: WorkspaceItem) => contentKey(value) !== key),
      JSON.parse(JSON.stringify(merged)) as WorkspaceItem].slice(-120);
  }
  setScope(scope: string): void {
    if (scope !== this.scope) { this.scope = scope; this.entries = []; this.content = []; this.installations = []; this.wireIcons=[]; }
  }
  knownIconKeys(): string[] {
    return this.wireIcons.slice(-48).map((icon: WireIcon)=>icon.key);
  }
  hydrate(items: WorkspaceItem[]): WorkspaceItem[] {
    this.learnIcons(items);
    return items.map((item: WorkspaceItem) => {
      const incomingKey=item.iconKey || '';
      if (item.iconKey && !item.iconDataUri) {
        const icon = items.find((value: WorkspaceItem) => value.iconKey === item.iconKey && !!value.iconDataUri) ||
          this.content.find((value: WorkspaceItem) => value.iconKey === item.iconKey && !!value.iconDataUri);
        if (icon) item = { ...item, iconDataUri: icon.iconDataUri };
      }
      const fresh = this.content.find((value: WorkspaceItem) => contentKey(value) === contentKey(item));
      return this.liveInstallation(this.wireIcon(fresh ? mergeLibraryContent(item, fresh) : item,incomingKey || fresh?.iconKey || ''));
    });
  }
  mergeDetails(item: WorkspaceItem): void {
    this.learnIcons([item]);
    this.rememberInstallation(item);
    // Only content crosses views. Installation, task state and permissions remain with each snapshot.
    this.rememberContent(item, true);
    this.entries.forEach((entry: LibrarySnapshot) => { entry.items = this.hydrate(entry.items); });
  }
  get(op: string, key: string = ''): LibrarySnapshot | undefined {
    const entry = this.entries.find(entry => entry.op === op && (entry.key || '') === key);
    if (!entry || Date.now() - entry.at > MAX_AGE) return undefined;
    const copy = { ...entry, items: this.hydrate(entry.items) };
    return JSON.parse(JSON.stringify(copy)) as LibrarySnapshot;
  }
  fresh(op: string, key: string = '', ttl: number = 300000): boolean {
    const entry = this.get(op, key); return !!entry && !entry.stale && entry.at > 0 && Date.now() - entry.at < ttl;
  }
  invalidate(op: string = '', key?: string): void {
    this.entries.forEach((entry: LibrarySnapshot) => { if ((!op || entry.op === op) && (key === undefined || (entry.key || '') === key)) entry.stale = true; });
  }
  put(op: string, items: WorkspaceItem[], cursor: string, key: string = ''): void {
    if (!this.scope || OPS.indexOf(op) < 0 || items.length > 120) return;
    this.learnIcons(items);
    items.forEach((item: WorkspaceItem) => this.rememberInstallation(item));
    items.forEach((item: WorkspaceItem) => this.rememberContent(item));
    this.entries = this.entries.filter(entry => entry.op !== op || (entry.key || '') !== key);
    const at = Date.now();
    this.entries.push({ op: op, key: key, items: this.hydrate(JSON.parse(JSON.stringify(items)) as WorkspaceItem[]), cursor: cursor, at: at, readAt: at });
    this.entries = this.entries.slice(-32);
  }
  serialize(): string {
    const entries = this.entries.slice(), content = this.content.slice();
    let raw = '';
    do {
      const icons: CachedIcon[] = [];
      const compact = entries.map((entry: LibrarySnapshot): LibrarySnapshot => ({ ...entry,
        items: entry.items.map((item: WorkspaceItem): WorkspaceItem => {
          const copy = { ...item }, shared = content.find((value: WorkspaceItem) => contentKey(value) === contentKey(item));
          // Fixed-version material lives once in the content table; view-specific
          // installation/task facts remain in their original scoped snapshots.
          if (shared) {
            if (shared.presentation) delete copy.presentation;
            if (shared.iconDataUri || shared.presentation?.iconDataUri) delete copy.iconDataUri;
            if (shared.details) delete copy.details;
            if (shared.summary) delete copy.summary;
          }
          return this.packIcons(copy, icons);
        }) }));
      const packedContent=content.map((item: WorkspaceItem): WorkspaceItem => this.packIcons(item, icons));
      this.wireIcons.forEach((icon:WireIcon)=>{this.iconReference(icon.value,icons,icon.key);});
      const saved: SavedLibrary = { version: 7, scope: this.scope, entries: compact,
        content: packedContent, icons: icons };
      raw = JSON.stringify(saved);
      if (raw.length <= 3 * 1024 * 1024) break;
      if (entries.length) entries.shift(); else content.shift();
    } while (entries.length || content.length);
    return raw.length <= 3 * 1024 * 1024 ? raw : '';
  }
  private packIcons(item: WorkspaceItem, icons: CachedIcon[]): WorkspaceItem {
    const copy = { ...item };
    if (copy.presentation) copy.presentation = { ...copy.presentation };
    if (copy.iconDataUri) copy.iconDataUri = this.iconReference(copy.iconDataUri, icons);
    if (copy.presentation?.iconDataUri) copy.presentation.iconDataUri = this.iconReference(copy.presentation.iconDataUri, icons);
    return copy;
  }
  private iconReference(value: string, icons: CachedIcon[], key: string = ''): string {
    let icon = icons.find((entry: CachedIcon) => entry.value === value);
    if (!icon) { icon = { id: 'courier-icon:' + icons.length.toString(), value: value }; icons.push(icon); }
    if(key)icon.key=key;
    return icon.id;
  }
  private unpackIcons(item: WorkspaceItem, icons: CachedIcon[]): WorkspaceItem {
    const copy = { ...item };
    if (copy.presentation) copy.presentation = { ...copy.presentation };
    if (copy.iconDataUri?.startsWith('courier-icon:')) copy.iconDataUri = icons.find((icon: CachedIcon) => icon.id === copy.iconDataUri)?.value || '';
    if (copy.presentation?.iconDataUri?.startsWith('courier-icon:')) {
      const reference = copy.presentation.iconDataUri;
      copy.presentation.iconDataUri = icons.find((icon: CachedIcon) => icon.id === reference)?.value || '';
    }
    return copy;
  }
  restore(raw: string): void {
    if (!this.scope || raw.length > 3 * 1024 * 1024) return;
    const previousEntries = this.entries, previousContent = this.content, previousInstallations = this.installations, previousIcons=this.wireIcons;
    try {
      const saved = JSON.parse(raw) as SavedLibrary;
      if ([2, 3, 4, 5, 6, 7].indexOf(saved.version) < 0 || saved.scope !== this.scope || !Array.isArray(saved.entries)) return;
      this.installations = [];
      const icons = (saved.icons || []).filter((icon: CachedIcon) => !!icon && /^courier-icon:\d{1,4}$/.test(icon.id) && typeof icon.value === 'string').slice(0, 1024);
      this.wireIcons=[];
      if(saved.version===7)icons.forEach((icon:CachedIcon)=>{if(icon.key)this.learnIcons([{iconKey:icon.key,iconDataUri:icon.value}]);});
      const decode=(item:WorkspaceItem):WorkspaceItem=>{const copy=this.unpackIcons(item,icons);if(saved.version<7)delete copy.iconKey;return copy;};
      this.content = (saved.content || []).filter((item: WorkspaceItem) => !!item && typeof item === 'object' && !!contentKey(item)).slice(-120)
        .map(decode);
      this.entries = saved.entries.filter(entry => OPS.indexOf(entry.op) >= 0 &&
        Array.isArray(entry.items) && entry.items.length <= 120 && typeof entry.cursor === 'string' &&
        (entry.key === undefined || typeof entry.key === 'string' && entry.key.length <= 1600) &&
        Number.isFinite(entry.at) && entry.at > 0 && entry.at <= Date.now() && Date.now() - entry.at <= MAX_AGE &&
        entry.items.every(item => item && typeof item === 'object')).slice(-32).map((entry: LibrarySnapshot) => {
          // Disk snapshots describe content, never a current installation or authority to open it.
          entry.items = this.hydrate(entry.items.map(decode)).map((item: WorkspaceItem) => {
            if (!item.library) return item;
            return { ...item, lastKnownInstalled: item.library.installation.state === 'installed' || item.lastKnownInstalled,
              library: { ...item.library, canOpen: false,
              installation: { ...item.library.installation, state: 'unknown' } } };
          });
          entry.stale = true; return entry;
        });
      // Migrate detailed material already saved by earlier clients into the
      // shared content projection before any cached home/list is restored.
      this.entries.filter((entry: LibrarySnapshot) => entry.op === 'catalog.get')
        .forEach((entry: LibrarySnapshot) => entry.items.forEach((item: WorkspaceItem) => this.mergeDetails(item)));
    } catch (_) {
      this.entries = previousEntries; this.content = previousContent; this.installations = previousInstallations; this.wireIcons=previousIcons;
    }
  }
}
