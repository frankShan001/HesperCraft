import type { ChatMessage } from './Conversation';
import type { ChatImageReference } from './ChatAttachments';
import type { AssistantSelection, ConversationAvailability } from './Workspace';
export interface AgentOption { optionId: string; name: string; kind: string; }
export interface AgentEvent {
  projectId?: string; projectName?: string; executionId?: string;
  seq: number; type: string; at: string; requestId?: string; text?: string; title?: string;
  toolCallId?: string; operationId?: string; status?: string; code?: string; permissionId?: string; options?: AgentOption[]; stopReason?: string;
  selectedOptionId?: string | null; selectedOptionName?: string; selectedOptionKind?: string;
}
export interface AgentPermissionRecord {
  permissionId: string; title: string; status: string; options: AgentOption[]; at: string; revision: number;
  choice?: string; choiceKind?: string;
}
export interface AgentPage { firstSeq?: number; snapshot?: boolean; hasEarlier?: boolean; sessionId: string; availability?: ConversationAvailability; permissionMode?: string; boundToolId?: string; sessionSeq?: number; selection?: AssistantSelection; toolBindingUnknown?: boolean; events?: AgentEvent[]; nextSeq?: number; hasMore?: boolean; running?: boolean; accepted?: boolean; requestId?: string; }
export interface AgentItem {
  eventSeq?: number;
  projectId?: string; projectName?: string; executionId?: string;
  id: string; type: string; requestId: string; text: string; title: string; status: string;
  revision: number; at: string; permissionId: string; options: AgentOption[]; operationId?: string; toolLabel?: string;
  toolCallId?: string; choice?: string; choiceKind?: string; permissions?: AgentPermissionRecord[];
}
export function agentPermissionPending(item: AgentPermissionRecord): boolean {
  return item.options.length > 0 && item.status !== 'resolved' && item.status !== 'ended';
}
export function agentPermissionResult(item: AgentPermissionRecord): string {
  if (item.status === 'ended') return '本轮已结束，授权请求已失效';
  if (item.status !== 'resolved') return '等待授权确认';
  if (item.choiceKind === 'allow_once') return '已允许本次操作';
  if (item.choiceKind === 'allow_always') return '已允许后续同类操作';
  if (item.choiceKind === 'reject_once') return '已拒绝本次操作';
  if (item.choiceKind === 'reject_always') return '已拒绝后续同类操作';
  if (item.choiceKind === 'cancelled') return '已取消本次授权';
  return item.choice ? '授权已处理：' + item.choice : '授权已处理';
}
function itemToolId(item: AgentItem): string {
  return item.toolCallId || (item.type === 'tool' && item.id.startsWith('tool-') ? item.id.slice(5) : '');
}
function toolCopy(item: AgentItem): AgentItem {
  return {id:item.id,type:'tool',requestId:item.requestId,text:item.text,title:item.title,status:item.status,
    revision:item.revision,at:item.at,permissionId:'',options:[],operationId:item.operationId,toolLabel:item.toolLabel,
    toolCallId:itemToolId(item),permissions:[],projectId:item.projectId,projectName:item.projectName,executionId:item.executionId};
}
/** Keep raw events intact; group only explicitly linked or unambiguous adjacent legacy permissions. */
export function agentDisplayItems(items: AgentItem[]): AgentItem[] {
  const tools=items.filter((item: AgentItem)=>item.type==='tool').map((item: AgentItem)=>toolCopy(item));
  const generated=new Map<number,AgentItem>();
  const histories: AgentItem[]=[];
  for(let index=0;index<items.length;index++) {
    const permission=items[index];if(permission.type!=='permission')continue;
    let target: AgentItem | undefined;
    if(permission.toolCallId) target=tools.find((item: AgentItem)=>item.requestId===permission.requestId&&item.toolCallId===permission.toolCallId);
    else if(permission.requestId&&permission.title) {
      let start=index,end=index;
      while(start>0&&['tool','permission'].indexOf(items[start-1].type)>=0)start--;
      while(end+1<items.length&&['tool','permission'].indexOf(items[end+1].type)>=0)end++;
      const at=Date.parse(permission.at);
      const candidates=items.slice(start,end+1).filter((item: AgentItem)=>item.type==='tool'&&
        item.requestId===permission.requestId&&item.title===permission.title&&Math.abs(Date.parse(item.at)-at)<=5000);
      if(candidates.length===1&&Math.abs(items.indexOf(candidates[0])-index)===1) {
        target=tools.find((item: AgentItem)=>item.id===candidates[0].id&&item.requestId===permission.requestId);
      }
    }
    if(!target&&(permission.toolCallId||agentPermissionPending(permission))) {
      target={id:'permission-tool-'+permission.id,type:'tool',requestId:permission.requestId,text:'',title:permission.title,
        status:'',revision:0,at:permission.at,permissionId:'',options:[],toolCallId:permission.toolCallId,
        toolLabel:agentToolTitle(permission.title),permissions:[]};
      tools.push(target);generated.set(index,target);
    }
    if(!target) {
      target=histories.find((item: AgentItem)=>item.requestId===permission.requestId);
      if(!target) {
        target={id:'permission-history-'+permission.id,type:'permissionHistory',requestId:permission.requestId,text:'',title:'授权记录',
          status:'',revision:0,at:permission.at,permissionId:'',options:[],permissions:[]};
        histories.push(target);generated.set(index,target);
      }
    }
    target.permissions?.push({permissionId:permission.permissionId,title:permission.title,status:permission.status,
      options:permission.options,at:permission.at,revision:permission.revision,choice:permission.choice,choiceKind:permission.choiceKind});
    target.revision+=permission.revision;
  }
  const visible: AgentItem[]=[];
  for(let index=0;index<items.length;index++) {
    const item=items[index];
    if(item.type==='permission') {const generatedItem=generated.get(index);if(generatedItem)visible.push(generatedItem);}
    else if(item.type==='tool') {const tool=tools.find((entry: AgentItem)=>entry.id===item.id&&entry.requestId===item.requestId);if(tool)visible.push(tool);}
    else visible.push(item);
  }
  return visible;
}
function knownToolLabel(name: string): string {
  const key = name.split('__').pop() || '';
  if (key === 'factory_applications') return '查询应用与版本';
  if (key === 'harmony_project_prepare') return '准备鸿蒙工程';
  if (key === 'harmony_project_install') return '签名并交付应用';
  return '';
}
/** The service resolves call inputs; display titles never infer actions from tool output. */
export function agentToolTitle(title: string): string {
  const direct = knownToolLabel(title);
  if (direct) return direct;
  if (title.startsWith('`')) return '运行命令';
  if (/^(Read|ReadFile|read_file)\b/i.test(title)) return '读取文件';
  if (/^(Write|WriteFile|write_file|Edit|edit_file|apply_patch)\b/i.test(title)) return '修改文件';
  if (/^(Bash|Shell|Execute|run_command)\b/i.test(title)) return '运行命令';
  if (/^(Search|Grep|Glob|ListDirectory|list_files)\b/i.test(title)) return '查找文件';
  if (title && ['DeferExecuteTool', '调用节点工具', '调用工作室工具', '工具操作'].indexOf(title) < 0) return title.replace(/节点/g, '工作室');
  return '调用工作室工具';
}
export interface AgentSubmission { sessionId: string; blocked?: boolean; requestId: string; text: string; attachments?: ChatImageReference[]; appId?: string; projectIds?: string[]; }
interface AgentCache { sessionId: string; cursor: number; running: boolean; items: AgentItem[]; firstSeq?: number; needsLatest?: boolean; }
interface AgentTarget { sessionId: string; projectIds: string[]; }
interface AgentSaved { version: number; scope?: string; sessions: AgentCache[]; pending: AgentSubmission[]; targets?: AgentTarget[]; }
export function agentMessage(item: AgentItem): ChatMessage {
  return {id:item.id,requestId:item.requestId,role:item.type==='user'?'user':'assistant',text:item.text,
    time:item.at,status:'received',revision:item.revision};
}
export class AgentConversation {
  private scope: string = '';
  sessions: AgentCache[] = [];
  pending: AgentSubmission[] = [];
  private targets: AgentTarget[] = [];
  bindScope(value: string): void {if(!value)return;if(this.scope&&this.scope!==value){this.sessions=[];this.pending=[];this.targets=[];}this.scope=value;}
  projectTargets(sessionId: string): string[] {return (this.targets.find((v:AgentTarget)=>v.sessionId===sessionId)?.projectIds||[]).slice();}
  setProjectTargets(sessionId:string,projectIds:string[]):void {
    if(projectIds.length>4||new Set(projectIds).size!==projectIds.length||projectIds.some((id:string)=>!/^prj-[a-f0-9]{24}$/.test(id)))return;
    this.targets=this.targets.filter((v:AgentTarget)=>v.sessionId!==sessionId);this.targets.push({sessionId,projectIds:projectIds.slice()});
  }
  session(sessionId: string): AgentCache {
    let found = this.sessions.find((s: AgentCache) => s.sessionId === sessionId);
    if (!found) { found = {sessionId:sessionId,cursor:0,running:false,items:[]}; this.sessions.push(found); }
    if(this.sessions[this.sessions.length-1]!==found)this.sessions=[...this.sessions.filter((s:AgentCache)=>s!==found),found];
    if(this.sessions.length>64){const victim=this.sessions.find((s:AgentCache)=>s!==found&&!s.running&&!this.pending.some((p:AgentSubmission)=>p.sessionId===s.sessionId)&&!s.items.some((i:AgentItem)=>i.type==='permission'&&agentPermissionPending(i)));if(victim)this.sessions=this.sessions.filter((s:AgentCache)=>s!==victim);}
    return found;
  }
  private trimMemory():void {
    let characters=this.sessions.reduce((sum:number,s:AgentCache)=>sum+s.items.reduce((n:number,i:AgentItem)=>n+(i.text||'').length+(i.title||'').length+128,0),0);
    const protectedRequests=this.pending.map((p:AgentSubmission)=>p.requestId);
    for(const cache of this.sessions) {
      const active=cache.items.filter((i:AgentItem)=>i.type==='permission'&&agentPermissionPending(i)).map((i:AgentItem)=>i.requestId);
      while(characters>2*1024*1024&&cache.items.length>1) {
        const first=cache.items[0];if(protectedRequests.includes(first.requestId)||active.includes(first.requestId))break;
        characters-=(first.text||'').length+(first.title||'').length+128;cache.items.shift();
      }
      const first=cache.items.find((i:AgentItem)=>Number.isSafeInteger(i.eventSeq));cache.firstSeq=first?.eventSeq||cache.firstSeq||1;
    }
  }
  snapshot(page: AgentPage): boolean {
    if (!Array.isArray(page.events) || !Number.isSafeInteger(page.firstSeq) || (page.firstSeq || 0) < 1 ||
      !Number.isSafeInteger(page.nextSeq) || page.nextSeq < (page.firstSeq || 1) - 1 ||
      page.events.some((e: AgentEvent, i: number) => e.seq !== (page.firstSeq || 1) + i) ||
      page.nextSeq !== (page.events.length ? page.events[page.events.length - 1].seq : (page.firstSeq || 1) - 1)) return false;
    const cache = this.session(page.sessionId);
    cache.items = []; cache.cursor = (page.firstSeq || 1) - 1; cache.running = false;
    cache.firstSeq = page.firstSeq; cache.needsLatest = false;
    if (!this.apply(page)) return false;
    for (const pending of this.pending.filter((p: AgentSubmission) => p.sessionId === page.sessionId)) {
      if (!cache.items.some((i: AgentItem) => i.id === 'user-' + pending.requestId)) cache.items.push({
        id: 'user-' + pending.requestId, type:'user', requestId:pending.requestId, text:pending.text,
        title:'', status:pending.blocked ? 'blocked' : 'sending', revision:1, at:'', permissionId:'', options:[] });
    }
    return true;
  }
  historyItems(page: AgentPage): AgentItem[] {
    const view = new AgentConversation();
    return view.snapshot({ ...page, running: false, hasMore: false }) ? view.session(page.sessionId).items : [];
  }
  apply(page: AgentPage): boolean {
    const cache=this.session(page.sessionId);
    if (!Array.isArray(page.events)||!Number.isSafeInteger(page.nextSeq)) return false;
    for(const event of page.events) {
      if (!Number.isSafeInteger(event.seq)||event.seq<=cache.cursor) continue;
      if(event.seq!==cache.cursor+1) return false;
      const request=event.requestId||'';
      if(event.type==='permissionResolved') {
        for(const item of cache.items) if(item.type==='permission'&&item.permissionId===event.permissionId&&(!request||item.requestId===request)) {
          const selected=item.options.find((option: AgentOption)=>option.optionId===event.selectedOptionId);
          item.choice=event.selectedOptionName||selected?.name||'';
          item.choiceKind=event.selectedOptionKind||selected?.kind||(event.selectedOptionId===null?'cancelled':'');
          item.status='resolved';item.options=[];item.revision++;
        }
      } else if(event.type==='complete'||event.type==='started') cache.running=event.type==='started';
      else {
        let existing: AgentItem | undefined;
        if(event.type==='execution'&&event.executionId)existing=cache.items.find((i:AgentItem)=>i.type==='execution'&&i.executionId===event.executionId);
        if(event.type==='tool'&&event.toolCallId) existing=cache.items.find((i: AgentItem)=>i.type==='tool'&&i.requestId===request&&itemToolId(i)===event.toolCallId);
        if(event.type==='permission') existing=cache.items.find((i: AgentItem)=>i.type==='permission'&&i.requestId===request&&i.permissionId===event.permissionId);
        if(event.type==='message'&&cache.items.length) {
          const last=cache.items[cache.items.length-1];if(last.type==='message'&&last.requestId===request&&last.text.length+(event.text||'').length<=16000) existing=last;
        }
        if(event.type==='user') existing=cache.items.find((i: AgentItem)=>i.id==='user-'+request);
        if(existing) {
          if(event.type==='message') existing.text+=event.text||'';
          else {if(event.text)existing.text=event.text;if(event.title)existing.title=event.title;}
          if(event.type==='tool') {
            const label=agentToolTitle(event.title||existing.title);
            if(label!=='调用工作室工具'||!existing.toolLabel)existing.toolLabel=label;
          }
          if(event.status)existing.status=event.status;else if(event.type==='user')existing.status='received';existing.revision++;
        } else if(event.type!=='configuration') cache.items.push({
          id:event.type==='tool'&&event.toolCallId?'tool-'+request.length+':'+request+':'+event.toolCallId:event.type==='user'?'user-'+request:'event-'+event.seq,
          eventSeq:event.seq,type:event.type,requestId:request,text:event.text||event.code||'',title:event.title||'',status:event.status||'',
          revision:1,at:event.at,permissionId:event.permissionId||'',options:event.options||[],operationId:event.operationId,
          toolLabel:event.type==='tool'?agentToolTitle(event.title||''):undefined,toolCallId:event.toolCallId,
          projectId:event.projectId,projectName:event.projectName,executionId:event.executionId});
        if(event.type==='failure'||event.type==='interrupted') cache.running=false;
      }
      cache.cursor=event.seq;
      if(['complete','failure','interrupted'].indexOf(event.type)>=0) {
        for(const item of cache.items) if(item.type==='permission'&&item.requestId===request&&item.status!=='resolved') {
          item.status='ended';item.options=[];item.revision++;
        }
      }
      if(event.type==='user')this.pending=this.pending.filter((p: AgentSubmission)=>p.requestId!==request);
    }
    if(cache.cursor!==page.nextSeq)return false;
    if(page.running!==undefined)cache.running=page.running;
    if(page.running===false&&!page.hasMore)for(const item of cache.items)if(item.type==='permission'&&agentPermissionPending(item)) {
      item.status='ended';item.options=[];item.revision++;
    }
    if (cache.items.length > 320) {
      const protectedRequests = this.pending.filter((p: AgentSubmission) => p.sessionId === page.sessionId).map((p: AgentSubmission) => p.requestId);
      const tail = cache.items.slice(-320);
      cache.items = [...cache.items.slice(0, -320).filter((i: AgentItem) => protectedRequests.indexOf(i.requestId) >= 0 || i.type === 'permission' && agentPermissionPending(i)), ...tail];
    }
    const first = cache.items.find((i: AgentItem) => Number.isSafeInteger(i.eventSeq));
    cache.firstSeq = first?.eventSeq || cache.firstSeq || 1;
    this.trimMemory();return true;
  }
  optimistic(value: AgentSubmission): void {
    if(this.pending.some((p: AgentSubmission)=>p.requestId===value.requestId))return;
    this.pending.push(value);this.session(value.sessionId).items.push({id:'user-'+value.requestId,type:'user',requestId:value.requestId,
      text:value.text,title:'',status:'sending',revision:1,at:new Date().toISOString(),permissionId:'',options:[]});
  }
  block(requestId: string): void {
    const p=this.pending.find((v: AgentSubmission)=>v.requestId===requestId);if(!p)return;p.blocked=true;
    const cache=this.session(p.sessionId);cache.running=false;for(const i of cache.items)if(i.id==='user-'+requestId){i.status='blocked';i.revision++;}
  }
  resume(requestId: string): void {const p=this.pending.find((v: AgentSubmission)=>v.requestId===requestId);if(p){p.blocked=false;for(const i of this.session(p.sessionId).items)if(i.id==='user-'+requestId){i.status='sending';i.revision++;}}}
  accepted(requestId: string): void {this.pending=this.pending.filter((p: AgentSubmission)=>p.requestId!==requestId);}
  cancelUnsent(requestId: string): void {this.accepted(requestId);for(const s of this.sessions)s.items=s.items.filter((i: AgentItem)=>i.id!=='user-'+requestId||i.status!=='sending');}
  serialize(): string {
    const protectedIds = this.pending.map((p: AgentSubmission) => p.requestId);
    const sessions = this.sessions.filter((s: AgentCache, index: number) => index >= this.sessions.length - 64 ||
      this.pending.some((p: AgentSubmission) => p.sessionId === s.sessionId)).map((s: AgentCache): AgentCache => {
      const items = s.items.filter((i: AgentItem, index: number) => index >= s.items.length - 240 || protectedIds.indexOf(i.requestId) >= 0);
      return { sessionId:s.sessionId, cursor:s.cursor, running:s.running, items:items,
        firstSeq:items.find((i: AgentItem) => Number.isSafeInteger(i.eventSeq))?.eventSeq || s.firstSeq || 1,
        needsLatest:s.needsLatest };
    });
    const saved: AgentSaved = {version:2,scope:this.scope,sessions:sessions,pending:this.pending,targets:this.targets.slice(-100)};
    let raw = JSON.stringify(saved);
    while (raw.length > 3 * 1024 * 1024) {
      const candidate = sessions.find((s: AgentCache) => s.items.some((i: AgentItem) => protectedIds.indexOf(i.requestId) < 0));
      if (!candidate) break;
      const remove = Math.max(1, Math.ceil(candidate.items.length / 2));
      candidate.items = candidate.items.filter((i: AgentItem, index: number) => index >= remove || protectedIds.indexOf(i.requestId) >= 0);
      candidate.firstSeq = candidate.items.find((i: AgentItem) => Number.isSafeInteger(i.eventSeq))?.eventSeq || candidate.cursor + 1;
      if (!candidate.items.length) candidate.needsLatest = true;
      raw = JSON.stringify(saved);
    }
    return raw;
  }
  restore(raw: string): boolean {
    try {
      if(raw.length>16*1024*1024)return false;
      const saved=JSON.parse(raw) as AgentSaved;
      if([1,2].indexOf(saved.version)<0||!Array.isArray(saved.sessions)||!Array.isArray(saved.pending))return false;
      if(saved.sessions.some((s: AgentCache)=>typeof s.sessionId!=='string'||!Number.isSafeInteger(s.cursor)||s.cursor<0||!Array.isArray(s.items)))return false;
      this.scope=saved.scope||'';this.sessions=saved.sessions;this.pending=saved.pending;this.targets=[];
      for (const s of this.sessions) { if (saved.version === 1) { s.needsLatest = s.cursor > 0; s.firstSeq = 0; } }
      for(const t of saved.targets||[])this.setProjectTargets(t.sessionId,t.projectIds);
      const bounded=JSON.parse(this.serialize()) as AgentSaved; this.sessions=bounded.sessions; this.trimMemory(); return true;
    }catch{return false;}
  }
  remove(sessionId: string): void {this.sessions=this.sessions.filter((s: AgentCache)=>s.sessionId!==sessionId);this.pending=this.pending.filter((p: AgentSubmission)=>p.sessionId!==sessionId);this.targets=this.targets.filter((v:AgentTarget)=>v.sessionId!==sessionId);}
}
