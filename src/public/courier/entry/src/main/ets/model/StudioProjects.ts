export interface StudioProject { projectId:string; name:string; appId?:string; workspaceId:string; source?:StudioSource; }
export interface StudioSource { kind:string; repository?:string; commit?:string; subPath?:string; }
export interface StudioExecution { executionId:string; projectId:string; state:string; code?:string; }
export interface StudioPage { sessionId:string; projects?:StudioProject[]; executions?:StudioExecution[]; capacity?:number; parallel?:boolean; cursor?:number; nextCursor?:string; }
export function studioExecutionLabel(state:string):string {
  const labels:Record<string,string>={queued:'排队中',starting:'准备执行',running:'执行中',waiting_permission:'等待确认',stopping:'正在停止',
    completed:'本轮完成',failed:'执行未完成',cancelled:'已停止',interrupted:'执行已中断',quarantined:'执行状态待核对'};
  return labels[state]||'状态待核对';
}
export function studioExecutionActive(state:string):boolean {return ['queued','starting','running','waiting_permission','stopping'].indexOf(state)>=0;}
export function studioTargetLabel(projects:StudioProject[],ids:string[]):string {
  if(!ids.length)return '由助手安排';
  if(ids.length===1)return projects.find((p:StudioProject)=>p.projectId===ids[0])?.name||'目标工程待核对';
  return ids.length.toString()+' 个工程';
}
