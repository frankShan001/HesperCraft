import { hiTraceMeter } from '@kit.PerformanceAnalysisKit';

/** Anonymous application markers to correlate with native input, ArkUI and compositor tracks. */
interface NativeTrace { name:string; timer:number; }
export class ExperienceTrace {
  private serial: number = 0;
  private active: Map<number,NativeTrace> = new Map<number,NativeTrace>();
  begin(phase: string): number {
    if(!/^[a-zA-Z.]{1,96}$/.test(phase))return 0;
    if(this.active.size>=64)this.active.forEach((trace:NativeTrace,id:number)=>this.finish(id));
    const id=++this.serial,name='Courier.'+phase;
    try {hiTraceMeter.startAsyncTrace(hiTraceMeter.HiTraceOutputLevel.COMMERCIAL,name,id,'courier');this.active.set(id,{name,timer:setTimeout(()=>this.finish(id),180000)});}
    catch {return 0;}
    return id;
  }
  finish(id: number): void {
    const trace=this.active.get(id);if(!trace)return;this.active.delete(id);clearTimeout(trace.timer);
    try {hiTraceMeter.finishAsyncTrace(hiTraceMeter.HiTraceOutputLevel.COMMERCIAL,trace.name,id);}catch{}
  }
  counter(phase:string,value:number):void {
    if(!/^[a-zA-Z.]{1,96}$/.test(phase)||!Number.isSafeInteger(value)||value<0)return;
    try {hiTraceMeter.traceByValue(hiTraceMeter.HiTraceOutputLevel.COMMERCIAL,'Courier.'+phase,value);}catch{}
  }
}
