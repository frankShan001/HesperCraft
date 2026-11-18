import { common } from '@kit.AbilityKit';
import { request } from '@kit.BasicServicesKit';
import type { BusinessError } from '@kit.BasicServicesKit';
import { fileIo, hash } from '@kit.CoreFileKit';
import { preferences } from '@kit.ArkData';
import { url } from '@kit.ArkTS';
import type { InstallPackageDescriptor, InstallPackageItem } from '../model/InstallPackage';
import { validInstallIdentity, validStoredPackage,
  rememberRemovedPackage, skipRemovedPackage, retainExistingDownload, savedFileTime } from '../model/InstallPackage';

const STORE = 'courier_install_packages';
const KEY = 'itemsV1';
const REMOVED_KEY = 'removedV1';
const ID = /^[a-f0-9]{64}$/;

export class InstallPackageService {
  private context?: common.UIAbilityContext;
  private origin: string = '';
  private items: InstallPackageItem[] = [];
  private removed: string[] = [];
  private tasks: Map<string, request.agent.Task> = new Map();
  private verifying: Set<string> = new Set();
  private creating: Set<string> = new Set();
  private removing: Set<string> = new Set();
  private recovering: Set<string> = new Set();
  private saving: Promise<void> = Promise.resolve();
  private removalTail: Promise<void> = Promise.resolve();
  onChanged: (items: InstallPackageItem[]) => void = () => {};
  onVerified: (item: InstallPackageItem) => void = () => {};

  private nodeOrigin(value: string): string {
    const parsed = url.URL.parseURL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash)
      throw new Error('E_DOWNLOAD_ORIGIN');
    return parsed.origin;
  }
  setNodeApiBase(value: string): void {
    this.origin = value ? this.nodeOrigin(value) : '';
    this.changed();
    if(this.context && this.origin)void this.recoverCurrent().catch(()=>{});
  }
  private copy(item: InstallPackageItem): InstallPackageItem {
    return {packageId:item.packageId,taskId:item.taskId,appId:item.appId,name:item.name,bundleName:item.bundleName,
      versionName:item.versionName,versionCode:item.versionCode,sha256:item.sha256,bytes:item.bytes,
      nodeOrigin:item.nodeOrigin,requestId:item.requestId,expiresAt:item.expiresAt,received:item.received,
      state:item.state,errorCode:item.errorCode,relativePath:item.relativePath,installed:item.installed===true,
      createdAt:item.createdAt,downloadedAt:item.downloadedAt,fileSavedAt:item.fileSavedAt,purpose:item.purpose};
  }
  private changed(): void { try {this.onChanged(this.list());} catch {} }
  list(): InstallPackageItem[] { return this.items.filter(item => item.nodeOrigin === this.origin).map((item: InstallPackageItem) => this.copy(item)); }
  private contextOrThrow(): common.UIAbilityContext {
    if (!this.context) throw new Error('E_DOWNLOAD_NOT_READY');
    return this.context;
  }
  private folder(): string { return this.contextOrThrow().filesDir + '/install-packages'; }
  private path(id: string): string {
    if (!ID.test(id)) throw new Error('E_DOWNLOAD_ID');
    const folder=this.folder(),stat=fileIo.lstatSync(folder);
    if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('E_DOWNLOAD_DIRECTORY');
    return folder + '/' + id + '.hap';
  }
  private item(id: string): InstallPackageItem {
    const found=this.items.find(item => item.packageId===id && item.nodeOrigin===this.origin);
    if(!found) throw new Error('E_DOWNLOAD_NOT_FOUND');
    return found;
  }
  private isInstalled(item: InstallPackageItem): boolean { return item.installed===true; }
  private async save(): Promise<void> {
    const context=this.contextOrThrow(),snapshot=JSON.stringify(this.items),removed=JSON.stringify(this.removed);
    this.saving=this.saving.catch(()=>{}).then(async()=>{
      const pref=await preferences.getPreferences(context,STORE);
      await pref.put(KEY,snapshot);await pref.put(REMOVED_KEY,removed);await pref.flush();
    });
    await this.saving;this.changed();
  }
  async initialize(context: common.UIAbilityContext,nodeApiBase: string = ''): Promise<void> {
    this.context=context;this.origin=nodeApiBase?this.nodeOrigin(nodeApiBase):'';
    if (!fileIo.accessSync(this.folder())) fileIo.mkdirSync(this.folder(),true);
    const directory=fileIo.lstatSync(this.folder());
    if(!directory.isDirectory() || directory.isSymbolicLink())throw new Error('E_DOWNLOAD_DIRECTORY');
    const pref=await preferences.getPreferences(context,STORE),raw=await pref.get(KEY,'') as string;
    if(raw) {
      const parsed=JSON.parse(raw) as InstallPackageItem[];
      if(!Array.isArray(parsed)||parsed.length>200||parsed.some(item=>!validStoredPackage(item) ||
        typeof item.nodeOrigin!=='string' || this.nodeOrigin(item.nodeOrigin)!==item.nodeOrigin))throw new Error('E_DOWNLOAD_STATE');
      if(new Set(parsed.map(item=>item.packageId)).size!==parsed.length)throw new Error('E_DOWNLOAD_STATE');
      this.items=parsed;
      for(const item of this.items) {
        if(item.state!=='verified'||item.downloadedAt!==undefined||item.fileSavedAt!==undefined)continue;
        try {
          const stat=fileIo.lstatSync(this.path(item.packageId));
          if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size===item.bytes)item.fileSavedAt=savedFileTime(stat.mtime);
        } catch {}
      }
    }
    const removedRaw=await pref.get(REMOVED_KEY,'') as string;
    if(removedRaw) {
      const removed=JSON.parse(removedRaw) as string[];
      if(!Array.isArray(removed)||removed.length>1000||removed.some(id=>typeof id!=='string'||!ID.test(id))||
        new Set(removed).size!==removed.length)throw new Error('E_DOWNLOAD_STATE');
      this.removed=removed;
    }
    // A persisted deletion intent survives a process exit between unlink and
    // metadata commit. Never resurrect a removed, finalized artifact.
    this.items=this.items.filter((item: InstallPackageItem)=>{
      if(!this.removed.includes(item.packageId)||item.state!=='verified')return true;
      return fileIo.accessSync(this.path(item.packageId));
    });
    await this.recoverCurrent();
    await this.save();
  }
  private async recoverCurrent(): Promise<void> {
    const context=this.contextOrThrow();
    for(const item of this.items) {
      if(item.nodeOrigin!==this.origin||this.removed.includes(item.packageId)||!item.requestId||item.state==='verified'||this.recovering.has(item.packageId))continue;
      this.recovering.add(item.packageId);
      try {
        let task=this.tasks.get(item.packageId);
        if(!task){task=await request.agent.getTask(context,item.requestId);this.attach(item,task);}
        if(item.nodeOrigin!==this.origin)continue;
        const info=await request.agent.show(item.requestId);
        if(item.nodeOrigin!==this.origin)continue;
        if(info.progress.state===request.agent.State.INITIALIZED) {
          if(item.expiresAt<=Date.now()){item.state='failed';item.errorCode='E_DOWNLOAD_REAUTHORIZE';continue;}
          await task.start();
        }
        await this.update(item,info.progress);
      } catch {if(item.nodeOrigin===this.origin){item.state='failed';item.errorCode='E_DOWNLOAD_REAUTHORIZE';}}
      finally {this.recovering.delete(item.packageId);}
    }
    await this.save();
  }
  async enqueue(d: InstallPackageDescriptor,manual: boolean = false): Promise<void> {
    this.contextOrThrow();
    if(!validInstallIdentity(d)||!this.origin||d.expiresAt<=Date.now())throw new Error('E_DOWNLOAD_DESCRIPTOR');
    const parsed=url.URL.parseURL(d.url);
    if(parsed.protocol!=='https:'||parsed.origin!==this.origin||parsed.username||parsed.password||parsed.search||parsed.hash||
      parsed.pathname!=='/console/api/v1/packages/'+d.packageId+'/content')throw new Error('E_DOWNLOAD_ORIGIN');
    if(this.removing.has(d.packageId)){if(manual)throw new Error('E_DOWNLOAD_BUSY');return;}
    if(skipRemovedPackage(this.removed,d.packageId,manual))return;
    if(this.creating.has(d.packageId))throw new Error('E_DOWNLOAD_BUSY');
    this.creating.add(d.packageId);const origin=this.origin;
    try {
      await this.enqueueChecked(d,origin,manual);
      if(manual && this.removed.includes(d.packageId)) {
        const previous=this.removed.slice();this.removed=this.removed.filter(id=>id!==d.packageId);
        try{await this.save();}catch{this.removed=previous;throw new Error('E_DOWNLOAD_STATE');}
      }
    } finally {this.creating.delete(d.packageId);}
  }
  private async discardTask(id: string): Promise<void> {
    if(!id)return;
    try {await request.agent.remove(id);}
    catch(error) {const code=Number((error as BusinessError).code);if(code!==21900006)throw new Error(code===13400003?'E_DOWNLOAD_TASK_SERVICE':'E_DOWNLOAD_REMOVE');}
  }
  private async enqueueChecked(d: InstallPackageDescriptor,origin: string,manual: boolean): Promise<void> {
    const context=this.contextOrThrow();
    const existing=this.items.find(item=>item.packageId===d.packageId);
    if(!existing && this.items.length>=200)throw new Error('E_DOWNLOAD_LIMIT');
    if(existing) {
      if(existing.nodeOrigin!==origin || existing.taskId!==d.taskId || existing.appId!==d.appId || existing.name!==d.name ||
        existing.bundleName!==d.bundleName || existing.versionName!==d.versionName || existing.versionCode!==d.versionCode ||
        existing.sha256!==d.sha256 || existing.bytes!==d.bytes ||
        (existing.purpose||'application')!==(d.purpose||'application'))throw new Error('E_DOWNLOAD_IDENTITY');
      if(existing.state==='verified'){const verified=await this.verifyForInstall(existing.packageId);this.onVerified(verified);return;}
      if(retainExistingDownload(existing,manual,Date.now()))return;
      await this.discardTask(existing.requestId);
      this.tasks.delete(existing.packageId);existing.requestId='';
      const previous=this.path(d.packageId);if(fileIo.accessSync(previous))fileIo.unlinkSync(previous);
    }
    if(this.origin!==origin)throw new Error('E_DOWNLOAD_ORIGIN');
    const destination=this.path(d.packageId);
    if(fileIo.accessSync(destination))throw new Error('E_DOWNLOAD_EXISTS');
    const config: request.agent.Config={action:request.agent.Action.DOWNLOAD,url:d.url,mode:request.agent.Mode.BACKGROUND,
      title:'下载 '+d.name,method:'GET',headers:{Authorization:'Bearer '+d.token},saveas:destination,
      overwrite:false,redirect:false,retry:true,network:request.agent.Network.ANY,metered:true,gauge:true};
    const task=await request.agent.create(context,config);
    const item: InstallPackageItem={packageId:d.packageId,taskId:d.taskId,appId:d.appId,name:d.name,bundleName:d.bundleName,
      versionName:d.versionName,versionCode:d.versionCode,sha256:d.sha256,bytes:d.bytes,nodeOrigin:origin,
      requestId:task.tid,expiresAt:d.expiresAt,received:0,state:'queued',errorCode:'',relativePath:'install-packages/'+d.packageId+'.hap',createdAt:Date.now(),purpose:d.purpose};
    if(existing)this.items=this.items.filter(x=>x!==existing);
    this.items.push(item);this.attach(item,task);
    try {await this.save();await task.start();}
    catch {item.state='failed';item.errorCode='E_DOWNLOAD_START';try{await this.save();}catch{}throw new Error('E_DOWNLOAD_START');}
  }
  private attach(item: InstallPackageItem,task: request.agent.Task): void {
    this.tasks.set(item.packageId,task);
    task.on('progress',(p: request.agent.Progress)=>{if(item.requestId===task.tid)void this.update(item,p).catch(()=>{});});
    task.on('completed',(p: request.agent.Progress)=>{if(item.requestId===task.tid)void this.update(item,p,Date.now()).catch(()=>{});});
    task.on('failed',(p: request.agent.Progress)=>{if(item.requestId===task.tid)void this.update(item,p).catch(()=>{});});
    task.on('pause',(p: request.agent.Progress)=>{if(item.requestId===task.tid)void this.update(item,p).catch(()=>{});});
    task.on('resume',(p: request.agent.Progress)=>{if(item.requestId===task.tid)void this.update(item,p).catch(()=>{});});
  }
  private async update(item: InstallPackageItem,p: request.agent.Progress,completedAt?: number): Promise<void> {
    if(!this.items.includes(item)||item.nodeOrigin!==this.origin||this.removing.has(item.packageId))return;
    if(p.state===request.agent.State.COMPLETED && completedAt!==undefined && item.downloadedAt===undefined) {
      item.downloadedAt=completedAt;
      if(item.state==='verified'||this.verifying.has(item.packageId)){await this.save();return;}
    }
    if(item.state==='verified')return;
    if(Number.isSafeInteger(p.processed))item.received=Math.max(0,Math.min(item.bytes,p.processed));
    if(p.state===request.agent.State.COMPLETED){await this.verify(item);return;}
    if(p.state===request.agent.State.PAUSED)item.state='paused';
    else if(p.state===request.agent.State.FAILED||p.state===request.agent.State.STOPPED||p.state===request.agent.State.REMOVED){item.state='failed';item.errorCode='E_DOWNLOAD_FAILED';}
    else item.state='downloading';
    this.changed();
  }
  private async verify(item: InstallPackageItem): Promise<void> {
    if(this.verifying.has(item.packageId))return;
    this.verifying.add(item.packageId);item.state='verifying';this.changed();
    try {
      const path=this.path(item.packageId),before=fileIo.lstatSync(path);
      if(!before.isFile()||before.isSymbolicLink()||before.size!==item.bytes)throw new Error('E_DOWNLOAD_SIZE');
      const digest=(await hash.hash(path,'sha256')).toLowerCase(),after=fileIo.lstatSync(path);
      if(!after.isFile()||after.isSymbolicLink()||after.size!==item.bytes||digest!==item.sha256)throw new Error('E_DOWNLOAD_VERIFY');
      if(!this.items.includes(item)||this.removing.has(item.packageId))return;
      if(item.downloadedAt===undefined)item.fileSavedAt=savedFileTime(after.mtime);
      item.state='verified';item.received=item.bytes;item.errorCode='';await this.save();
      if(item.nodeOrigin===this.origin)try{this.onVerified(this.copy(item));}catch{}
    } catch {item.state='failed';item.errorCode='E_DOWNLOAD_VERIFY';await this.save();}
    finally {this.verifying.delete(item.packageId);}
  }
  async pause(id: string): Promise<void> { const item=this.item(id),task=this.tasks.get(id);if(!task)throw new Error('E_DOWNLOAD_REAUTHORIZE');await task.pause();item.state='paused';await this.save(); }
  async resume(id: string): Promise<void> { const item=this.item(id),task=this.tasks.get(id);if(!task||item.expiresAt<=Date.now())throw new Error('E_DOWNLOAD_REAUTHORIZE');await task.resume();item.state='downloading';await this.save(); }
  async retry(id: string): Promise<void> { const item=this.item(id),task=this.tasks.get(id);if(!task||item.expiresAt<=Date.now())throw new Error('E_DOWNLOAD_REAUTHORIZE');await task.start();item.state='downloading';item.errorCode='';await this.save(); }
  async verifyForInstall(id: string): Promise<InstallPackageItem> {
    const item=this.item(id);if(this.isInstalled(item))throw new Error('E_DOWNLOAD_ALREADY_INSTALLED');
    if(item.state!=='verified'||this.removing.has(id)||this.verifying.has(id))throw new Error('E_DOWNLOAD_NOT_VERIFIED');
    this.verifying.add(id);
    try {
      const path=this.path(id),before=fileIo.lstatSync(path);
      if(!before.isFile()||before.isSymbolicLink()||before.size!==item.bytes || (await hash.hash(path,'sha256')).toLowerCase()!==item.sha256)
        throw new Error('E_DOWNLOAD_VERIFY');
      const after=fileIo.lstatSync(path);
      if(!after.isFile()||after.isSymbolicLink()||after.size!==item.bytes||this.removing.has(id))throw new Error('E_DOWNLOAD_VERIFY');
      if(item.nodeOrigin!==this.origin)throw new Error('E_DOWNLOAD_ORIGIN');
      if(this.isInstalled(item))throw new Error('E_DOWNLOAD_ALREADY_INSTALLED');
      return this.copy(item);
    } catch(error) {
      if((error as Error).message!=='E_DOWNLOAD_ORIGIN' && (error as Error).message!=='E_DOWNLOAD_ALREADY_INSTALLED') {
        item.state='failed';item.errorCode='E_DOWNLOAD_VERIFY';try{await this.save();}catch{}
      }
      const code=(error as Error).message;
      throw new Error(code==='E_DOWNLOAD_ORIGIN'||code==='E_DOWNLOAD_ALREADY_INSTALLED'?code:'E_DOWNLOAD_VERIFY');
    } finally {this.verifying.delete(id);}
  }
  async markInstalled(taskId: string): Promise<void> {
    const matching=this.items.filter(item=>item.nodeOrigin===this.origin && item.taskId===taskId &&
      item.state==='verified' && item.installed!==true);
    if(!matching.length)return;
    for(const item of matching)item.installed=true;
    try {await this.save();} catch {for(const item of matching)item.installed=false;throw new Error('E_DOWNLOAD_STATE');}
  }
  async remove(id: string): Promise<number> {
    const origin=this.origin;
    const operation=this.removalTail.then(()=>this.removeOwned(id,origin));
    this.removalTail=operation.then(()=>{},()=>{});return operation;
  }
  private async removeOwned(id: string, origin: string): Promise<number> {
    if(this.origin!==origin)throw new Error('E_DOWNLOAD_ORIGIN');
    const item=this.item(id);
    if(this.verifying.has(id)||this.creating.has(id)||this.removing.has(id))throw new Error('E_DOWNLOAD_BUSY');
    this.removing.add(id);
    const previous=this.removed.slice();let fileRemoved=false;
    try {
      this.removed=rememberRemovedPackage(this.removed,id);
      try{await this.save();}catch{throw new Error('E_DOWNLOAD_STATE');}
      // A verified, completed file has no live writer. Local cleanup must not
      // depend on the availability/retention of the OS download task history.
      if(item.state!=='verified'&&item.requestId)await this.discardTask(item.requestId);
      if(this.origin!==origin)throw new Error('E_DOWNLOAD_ORIGIN');
      const path=this.path(id);let bytes=0;
      if(fileIo.accessSync(path)) {
        const stat=fileIo.lstatSync(path);
        if(!stat.isFile()||stat.isSymbolicLink())throw new Error('E_DOWNLOAD_PATH');
        bytes=stat.size;
        try{fileIo.unlinkSync(path);}catch{throw new Error('E_DOWNLOAD_DELETE');}
      }
      fileRemoved=true;this.tasks.delete(id);this.items=this.items.filter(x=>x!==item);
      try{await this.save();}catch{this.changed();throw new Error('E_DOWNLOAD_STATE');}
      return bytes;
    } catch(error) {
      if(!fileRemoved){this.removed=previous;try{await this.save();}catch{}}
      const code=(error as Error).message;throw new Error(/^E_[A-Z0-9_]+$/.test(code)?code:'E_DOWNLOAD_DELETE');
    } finally {this.removing.delete(id);}
  }
}
