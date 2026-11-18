import { common } from '@kit.AbilityKit';
import { fileIo, picker, fileUri, hash } from '@kit.CoreFileKit';
import { request, BusinessError } from '@kit.BasicServicesKit';
import { systemShare } from '@kit.ShareKit';
import { util, url } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';

export interface SourceExport {
  fileName: string; sha256: string; downloadToken: string; totalBytes: number;
}
export interface SourceChunk {
  contentBase64: string; offset: number; nextOffset: number; hasMore: boolean;
  sha256: string; fileName: string; totalBytes: number;
}

/** Each reply is bound to a requested token, exact byte offset and final digest. */
export class SourceDownload {
  private info?: SourceExport;
  private file?: fileIo.File;
  private path: string = '';
  private offset: number = 0;
  private md?: cryptoFramework.Md;
  private httpTask?: request.agent.Task;
  private generation: number = 0;
  private rejectHttp?: (reason: Error) => void;

  async receiveHttp(context: common.UIAbilityContext, address: string, id: string, origin: string,
    progress: (received: number, total: number) => void): Promise<void> {
    const info=this.info, generation=this.generation;
    const base=url.URL.parseURL(origin), parsed=url.URL.parseURL(address);
    if(!info || !/^[a-f0-9]{64}$/.test(id) || parsed.protocol!=='https:' || parsed.origin!==base.origin ||
      base.protocol!=='https:' || parsed.username || parsed.password || parsed.search || parsed.hash ||
      parsed.pathname!=='/console/api/v1/packages/source/'+id+'/content')throw new Error('E_EXPORT_ORIGIN');
    if(this.file){await fileIo.close(this.file);this.file=undefined;}
    await fileIo.unlink(this.path);
    const config: request.agent.Config={action:request.agent.Action.DOWNLOAD,url:address,mode:request.agent.Mode.FOREGROUND,
      title:'下载应用源码',method:'GET',headers:{Authorization:'Bearer '+info.downloadToken},saveas:this.path,
      overwrite:false,redirect:false,retry:true,network:request.agent.Network.ANY,metered:true,gauge:false};
    const task=await request.agent.create(context,config);
    if(generation!==this.generation){await request.agent.remove(task.tid);throw new Error('E_EXPORT_CANCELLED');}
    this.httpTask=task;
    await new Promise<void>((resolve,reject)=>{
      let finished=false;
      const finish=(error?:Error):void=>{if(finished)return;finished=true;clearTimeout(timer);this.rejectHttp=undefined;error?reject(error):resolve();};
      const timer=setTimeout(()=>finish(new Error('E_EXPORT_TIMEOUT')),180000);
      this.rejectHttp=(error:Error)=>finish(error);
      task.on('progress',(p:request.agent.Progress)=>{
        if(generation!==this.generation)return;
        if(p.processed>info.totalBytes){finish(new Error('E_EXPORT_SIZE'));return;}
        if(Number.isSafeInteger(p.processed))progress(Math.max(0,p.processed),info.totalBytes);
      });
      task.on('completed',()=>finish());
      task.on('failed',()=>finish(new Error('E_EXPORT_DOWNLOAD')));
      task.start().catch(()=>finish(new Error('E_EXPORT_START')));
    });
    if(generation!==this.generation)throw new Error('E_EXPORT_CANCELLED');
    const before=fileIo.lstatSync(this.path);
    if(!before.isFile()||before.isSymbolicLink()||before.size!==info.totalBytes)throw new Error('E_EXPORT_SIZE');
    const digest=(await hash.hash(this.path,'sha256')).toLowerCase();
    if(generation!==this.generation||digest!==info.sha256)throw new Error('E_EXPORT_HASH');
    const after=fileIo.lstatSync(this.path);
    if(!after.isFile()||after.isSymbolicLink()||after.size!==info.totalBytes)throw new Error('E_EXPORT_SIZE');
    await request.agent.remove(task.tid);this.httpTask=undefined;this.offset=info.totalBytes;
  }

  cacheSummary(context: common.UIAbilityContext): string {
    try {
      const names=fileIo.listFileSync(context.cacheDir).filter((name:string)=>/^courier-source-[0-9]+-[0-9]+\.zip$/.test(name));
      let bytes=0;for(const name of names){const st=fileIo.lstatSync(context.cacheDir+'/'+name);if(!st.isFile()||st.isSymbolicLink())return '源码临时文件状态需核对';bytes+=st.size;}
      return '源码临时副本：'+names.length+' 份 · '+bytes+' 字节';
    } catch {return '源码临时副本状态暂不可读';}
  }
  getToken(): string { return this.info?.downloadToken || ''; }
  getOffset(): number { return this.offset; }
  isVerified(): boolean { return !!this.info && !this.file && this.offset === this.info.totalBytes; }

  async begin(context: common.UIAbilityContext, info: SourceExport): Promise<void> {
    await this.cancel();
    if (!/^[a-f0-9]{64}$/.test(info.downloadToken) || !/^[a-f0-9]{64}$/.test(info.sha256) ||
        info.fileName !== 'harmony-source.zip' || !Number.isSafeInteger(info.totalBytes) ||
        info.totalBytes < 1 || info.totalBytes > 10 * 1024 * 1024) throw new Error('E_EXPORT_FORMAT');
    this.info = info; this.offset = 0;
    this.path = context.cacheDir + '/courier-source-' + Date.now() + '-' + Math.floor(Math.random() * 1000000) + '.zip';
    this.file = await fileIo.open(this.path, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
    this.md = cryptoFramework.createMd('SHA256');
  }

  async append(chunk: SourceChunk): Promise<boolean> {
    if (!this.file || !this.info || !this.md || chunk.sha256 !== this.info.sha256 ||
        chunk.totalBytes !== this.info.totalBytes || chunk.fileName !== this.info.fileName ||
        chunk.offset !== this.offset || typeof chunk.contentBase64 !== 'string' || chunk.contentBase64.length > 13000)
      throw new Error('E_EXPORT_CHUNK');
    const bytes = new util.Base64Helper().decodeSync(chunk.contentBase64);
    if (!bytes.length || bytes.length > 9216 || chunk.nextOffset !== this.offset + bytes.length ||
        chunk.nextOffset > this.info.totalBytes || chunk.hasMore !== (chunk.nextOffset < this.info.totalBytes))
      throw new Error('E_EXPORT_CHUNK');
    let written = 0;
    while (written < bytes.length) {
      const buffer = bytes.buffer.slice(bytes.byteOffset + written, bytes.byteOffset + bytes.length) as ArrayBuffer;
      const count = await fileIo.write(this.file.fd, buffer);
      if (count < 1) throw new Error('E_EXPORT_WRITE');
      written += count;
    }
    await this.md.update({ data: bytes });
    this.offset = chunk.nextOffset;
    if (chunk.hasMore) return false;
    const digest = (await this.md.digest()).data;
    let hash = '';
    for (let i = 0; i < digest.length; i++) hash += digest[i].toString(16).padStart(2, '0');
    if (hash !== this.info.sha256) throw new Error('E_EXPORT_HASH');
    await fileIo.fsync(this.file.fd); await fileIo.close(this.file); this.file = undefined;
    return true;
  }

  async save(context: common.UIAbilityContext): Promise<boolean> {
    if (!this.info || this.file || this.offset !== this.info.totalBytes) throw new Error('E_EXPORT_INCOMPLETE');
    const generation=this.generation,total=this.info.totalBytes,sourcePath=this.path;
    const uris = await new picker.DocumentViewPicker(context).save({ newFileNames: [this.info.fileName] });
    if(generation!==this.generation)throw new Error('E_EXPORT_CANCELLED');
    if (!uris.length) { try{await this.cancel();}catch{throw new Error('E_EXPORT_CANCELLED_CLEANUP');} return false; }
    const source = await fileIo.open(sourcePath, fileIo.OpenMode.READ_ONLY);
    try {
      if(generation!==this.generation)throw new Error('E_EXPORT_CANCELLED');
      const target = await fileIo.open(uris[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
      let copied = 0;
      while (copied < total) {
        if(generation!==this.generation)throw new Error('E_EXPORT_CANCELLED');
        const buffer = new ArrayBuffer(Math.min(24576, total - copied));
        const count = await fileIo.read(source.fd, buffer);
        if (count < 1) throw new Error('E_EXPORT_READ');
        let written = 0;
        while (written < count) {
          const size = await fileIo.write(target.fd, buffer.slice(written, count));
          if (size < 1) throw new Error('E_EXPORT_WRITE');
          written += size;
        }
        copied += count;
      }
      if(generation!==this.generation)throw new Error('E_EXPORT_CANCELLED');
      await fileIo.fsync(target.fd);
      if(generation!==this.generation)throw new Error('E_EXPORT_CANCELLED');
      } finally { await fileIo.close(target); }
    } finally { await fileIo.close(source); }
    try { await this.cancel(); } catch { throw new Error('E_EXPORT_SAVED_CLEANUP'); }
    return true;
  }

  async share(context: common.UIAbilityContext): Promise<void> {
    if (!this.info || this.file || this.offset !== this.info.totalBytes) throw new Error('E_EXPORT_INCOMPLETE');
    const record: systemShare.SharedRecord = { utd: 'general.file', uri: fileUri.getUriFromPath(this.path),
      title: '鸿蒙应用源码工程' };
    const controller = new systemShare.ShareController(new systemShare.SharedData(record));
    await controller.show(context, {});
    // Keep the verified cache until the next export; the receiving app may still be reading it.
  }

  async cancel(): Promise<void> {
    this.generation++;
    if(this.rejectHttp)this.rejectHttp(new Error('E_EXPORT_CANCELLED'));
    if(this.httpTask){
      try {await request.agent.remove(this.httpTask.tid);}
      catch(error){if((error as BusinessError).code!==21900006)throw new Error('E_EXPORT_CANCEL');}
      this.httpTask=undefined;
    }
    if (this.file) { try { await fileIo.close(this.file); } catch {} }
    if (this.path) { try { await fileIo.unlink(this.path); } catch { if(fileIo.accessSync(this.path))throw new Error('E_EXPORT_CLEANUP'); } }
    this.file = undefined; this.path = ''; this.info = undefined; this.md = undefined; this.offset = 0;
  }
}
