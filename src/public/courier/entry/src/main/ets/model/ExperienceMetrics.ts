export interface ExperienceSample { op:string; phase:string; ms:number; ok:boolean; }
interface WireSample { op:string; bytes:number; references:number; bodies:number; }
export class ExperienceMetrics {
  private wires:WireSample[]=[];
  wire(op:string,raw:string):void {
    if(!/^[a-zA-Z.]{1,64}$/.test(op)||raw.length>65536)return;
    let bytes=0;for(const ch of raw){const n=ch.codePointAt(0)||0;bytes+=n<=127?1:n<=2047?2:n<=65535?3:4;}
    this.wires=[...this.wires,{op,bytes,references:(raw.match(/"iconKey"\s*:/g)||[]).length,bodies:(raw.match(/data:image\//g)||[]).length}].slice(-256);
  }
  private samples:ExperienceSample[]=[];
  record(op:string,phase:string,ms:number,ok:boolean=true):void {
    if(!/^[a-zA-Z.]{1,64}$/.test(op)||!['cache','roundtrip','serverQueue','serverWork','nextFrame','layoutReady','launchAccepted','serialize','flush'].includes(phase)||!Number.isFinite(ms)||ms<0||ms>1800000)return;
    this.samples=[...this.samples,{op,phase,ms:Math.round(ms),ok}].slice(-512);
  }
  summary():string[] {
    const labels:string[]=[];for(const sample of this.samples){const key=sample.op+'|'+sample.phase;if(!labels.includes(key))labels.push(key);}
    return labels.slice(-12).map((key:string)=>{
      const group=this.samples.filter((s:ExperienceSample)=>s.op+'|'+s.phase===key),values=group.filter((s:ExperienceSample)=>s.ok).map((s:ExperienceSample)=>s.ms).sort((a:number,b:number)=>a-b);
      const percentile=(p:number):number=>values.length?values[Math.max(0,Math.ceil(values.length*p)-1)]:0;
      return key+' · n='+values.length+(values.length>=100?' · P50/P95/P99 '+percentile(.5)+'/'+percentile(.95)+'/'+percentile(.99):' · 中位 '+percentile(.5)+' · 范围 '+(values[0]||0)+'–'+(values[values.length-1]||0)+'（不足100例，不估尾部分位）')+' ms · 失败 '+(group.length-values.length);
    }).concat([...new Set(this.wires.map((s:WireSample)=>s.op))].slice(-6).map((op:string)=>{const rows=this.wires.filter((s:WireSample)=>s.op===op);return op+' · 正文字节 '+rows.reduce((n:number,s:WireSample)=>n+s.bytes,0)+' · 响应 '+rows.length+' 次 · 图标引用/正文 '+rows.reduce((n:number,s:WireSample)=>n+s.references,0)+'/'+rows.reduce((n:number,s:WireSample)=>n+s.bodies,0);}));
  }
}
