export interface InstallPackageDescriptor {
  purpose?: 'application' | 'courier-update';
  packageId: string; taskId: string; appId: string; name: string; bundleName: string;
  versionName: string; versionCode: number; url: string; sha256: string; bytes: number;
  token: string; expiresAt: number;
}

export type InstallPackageState = 'queued' | 'downloading' | 'paused' | 'verifying' | 'verified' | 'failed';

export interface InstallPackageItem {
  purpose?: 'application' | 'courier-update';
  packageId: string; taskId: string; appId: string; name: string; bundleName: string;
  versionName: string; versionCode: number; sha256: string; bytes: number;
  nodeOrigin: string; requestId: string; expiresAt: number; received: number;
  state: InstallPackageState; errorCode: string;
  relativePath: string; installed?: boolean;
  createdAt?: number; downloadedAt?: number; fileSavedAt?: number;
}

export function obsoleteClientUpdate(item: InstallPackageItem, ownBundle: string, ownVersion: number): boolean {
  return item.purpose === 'courier-update' && item.bundleName === ownBundle && item.versionCode <= ownVersion;
}

export function canInstallPackage(item: InstallPackageItem, ownBundle: string = '', ownVersion: number = 0): boolean {
  return item.state==='verified' && item.installed!==true && !obsoleteClientUpdate(item,ownBundle,ownVersion);
}

export function selectClientUpdate(items: InstallPackageItem[], bundle: string, installed: number,
  latest: number = 0, sha256: string = ''): InstallPackageItem | undefined {
  return items.filter((item: InstallPackageItem) => item.purpose === 'courier-update' &&
    item.bundleName === bundle && item.versionCode > installed &&
    (latest <= installed || (item.versionCode === latest && (!sha256 || item.sha256 === sha256))))
    .sort((a: InstallPackageItem, b: InstallPackageItem) => b.versionCode - a.versionCode)[0];
}

export function installPackageRenderKey(item: InstallPackageItem): string {
  return JSON.stringify([item.packageId,item.name,item.versionName,item.bytes,item.state,item.received,
    item.installed===true,item.errorCode,item.requestId,item.createdAt,item.downloadedAt,item.fileSavedAt,item.purpose]);
}

export function newestPackages(items: InstallPackageItem[]): InstallPackageItem[] {
  return items.slice().sort((left, right) =>
    (right.downloadedAt || right.fileSavedAt || right.createdAt || 0) -
    (left.downloadedAt || left.fileSavedAt || left.createdAt || 0));
}

/** Historical receipts are not proof of another application's current version. */
export function packageVersionStatus(item: InstallPackageItem, ownBundle: string, ownVersion: number): string {
  if (item.installed !== true) return '';
  if (item.bundleName === ownBundle && item.versionCode === ownVersion) return '当前使用';
  if (item.bundleName === ownBundle && item.versionCode < ownVersion) return '曾安装 · 已有新版本';
  return '曾安装';
}

export function downloadedPackageBytes(items: InstallPackageItem[]): number {
  return items.reduce((total: number, item: InstallPackageItem) => total + Math.max(0, Math.min(item.bytes, item.received)), 0);
}

/** Keep two most recent installed versions per bundle plus the running Courier. */
export function oldInstalledPackages(items: InstallPackageItem[], ownBundle: string, ownVersion: number): InstallPackageItem[] {
  return items.filter((item: InstallPackageItem) => {
    if (item.state !== 'verified' || item.installed !== true || item.bundleName === ownBundle && item.versionCode === ownVersion) return false;
    const versions = [...new Set(items.filter((other: InstallPackageItem) => other.bundleName === item.bundleName && other.state === 'verified' && other.installed === true)
      .map((other: InstallPackageItem) => other.versionCode))].sort((a: number, b: number) => b - a);
    return versions.indexOf(item.versionCode) >= 2;
  });
}

export function savedFileTime(mtimeSeconds: number): number | undefined {
  const millis=Math.floor(mtimeSeconds*1000);
  return Number.isSafeInteger(millis) && millis>0 ? millis : undefined;
}

function validOptionalTime(value: number | undefined): boolean {
  return value===undefined || (Number.isSafeInteger(value) && value>0);
}

export function retainExistingDownload(item: InstallPackageItem, manual: boolean, now: number): boolean {
  if(item.state==='verifying')return true;
  if(item.state==='failed')return !manual;
  if(item.state==='queued'||item.state==='downloading'||item.state==='paused')return !manual||item.expiresAt>now;
  return false;
}

export function rememberRemovedPackage(ids: string[], id: string): string[] {
  return [...ids.filter(value=>value!==id),id].slice(-1000);
}

export function skipRemovedPackage(ids: string[], id: string, manual: boolean): boolean {
  return !manual && ids.includes(id);
}

export function validInstallIdentity(d: InstallPackageDescriptor): boolean {
  return !!d && (d.purpose===undefined||d.purpose==='application'||d.purpose==='courier-update') &&
    /^[a-f0-9]{64}$/.test(d.packageId) && /^[a-f0-9]{64}$/.test(d.sha256) &&
    /^[a-f0-9]{64}$/.test(d.token) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.taskId) &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(d.appId) && typeof d.name==='string' && d.name.trim().length>0 && d.name.length<=100 &&
    /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(d.bundleName) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(d.versionName) &&
    Number.isSafeInteger(d.versionCode) && d.versionCode>0 && Number.isSafeInteger(d.bytes) && d.bytes>0 &&
    Number.isSafeInteger(d.expiresAt) && d.expiresAt>0 && typeof d.url==='string' && d.url.length<=2048;
}

export function validStoredPackage(item: InstallPackageItem): boolean {
  return !!item && (item.purpose===undefined||item.purpose==='application'||item.purpose==='courier-update') &&
    /^[a-f0-9]{64}$/.test(item.packageId) && /^[a-f0-9]{64}$/.test(item.sha256) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.taskId) &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.appId) && typeof item.name==='string' &&
    item.name.trim().length>0 && item.name.length<=100 && /^[A-Za-z][A-Za-z0-9_.]{2,255}$/.test(item.bundleName) &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(item.versionName) && Number.isSafeInteger(item.versionCode) && item.versionCode>0 &&
    Number.isSafeInteger(item.bytes) && item.bytes>0 && Number.isSafeInteger(item.received) && item.received>=0 && item.received<=item.bytes &&
    Number.isSafeInteger(item.expiresAt) && item.expiresAt>0 && typeof item.requestId==='string' && /^[A-Za-z0-9_-]{0,80}$/.test(item.requestId) &&
    ['queued','downloading','paused','verifying','verified','failed'].includes(item.state) &&
    (item.installed===undefined || typeof item.installed==='boolean') &&
    validOptionalTime(item.createdAt) && validOptionalTime(item.downloadedAt) && validOptionalTime(item.fileSavedAt) &&
    typeof item.errorCode==='string' && (item.errorCode==='' || /^E_[A-Z0-9_]{1,60}$/.test(item.errorCode)) &&
    item.relativePath==='install-packages/'+item.packageId+'.hap';
}

export function compatibleCourierVersion(current: string, target: string): boolean {
  const numeric = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.([1-9]\d*))?$/;
  if (!numeric.test(current) || !numeric.test(target)) return false;
  const from = current.split('.').map(Number);
  const to = target.split('.').map(Number);
  if (from.length === 4 && to.length !== 4) return false;
  // Initial adoption may migrate an older custom three-part name to the official base.
  // The separate installation code, original baseline and signature checks still apply.
  if (from.length === 3 && to.length === 4) return true;
  for (let index = 0; index < 4; index++) {
    const diff = (to[index] || 0) - (from[index] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

export function courierUpdateMessage(installed: string, officialStatus: string, officialVersion: string,
  packageStatus: string, availableVersion: string): string {
  if (packageStatus === 'dispatching' || packageStatus === 'dispatched' || packageStatus === 'verification_pending')
    return '正在确认安装结果。';
  if (packageStatus === 'failed') return '上次更新失败，请查看升级状态。';
  if (availableVersion) return '可更新到 ' + availableVersion;
  if (officialStatus === 'newer' && officialVersion) {
    const release = '官方已发布 ' + officialVersion + '。';
    if (installed.split('.').length === 4) return release + '要保留你的定制，请合并新版后重新构建。';
    if (packageStatus === 'unavailable') return release + '请稍后再检查安装包。';
    return release + '安装包尚未就绪。';
  }
  if (!packageStatus || packageStatus === 'unavailable') return '暂时无法确认可安装的版本，请稍后重试。';
  if (officialStatus === 'unavailable') return '暂无可安装的更新。官方版本检查失败，可稍后重试。';
  return '暂无可安装的更新';
}
