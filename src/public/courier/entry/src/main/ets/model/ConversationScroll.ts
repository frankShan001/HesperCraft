/** Separates deliberate reading position from message arrival. */
export class ConversationScroll {
  browsing: boolean = false;
  hasNew: boolean = false;
  reset(): void { this.browsing = false; this.hasNew = false; }
  userMoved(): void { this.browsing = true; }
  settledAtBottom(): void { this.reset(); }
  incoming(): void { if (this.browsing) this.hasNew = true; }
}

export interface ConversationPosition { anchor: string; index: number; itemY: number; atLatest: boolean; }
/** Bounded, process-local UI memory; keys include the connected factory and content identity. */
export class ReadingMemory {
  private positions: Map<string, ConversationPosition> = new Map();
  private offsets: Map<string, number> = new Map();
  private expanded: Map<string, string[]> = new Map();
  position(key: string): ConversationPosition {
    const p=this.positions.get(key);
    return p ? {anchor:p.anchor,index:p.index,itemY:p.itemY,atLatest:p.atLatest} : {anchor:'',index:0,itemY:0,atLatest:true};
  }
  save(key: string, p: ConversationPosition): void {
    if(!key||!Number.isSafeInteger(p.index)||p.index<0||!Number.isFinite(p.itemY)||Math.abs(p.itemY)>100000)return;
    this.positions.delete(key);this.positions.set(key,{anchor:p.anchor,index:p.index,itemY:p.itemY,atLatest:p.atLatest});
    if(this.positions.size>40)this.positions.delete(this.positions.keys().next().value as string);
  }
  follow(key: string): void {this.save(key,{anchor:'',index:0,itemY:0,atLatest:true});}
  offset(key: string): number {return this.offsets.get(key)||0;}
  saveOffset(key: string, offset: number): void {
    if(!key||!Number.isFinite(offset)||offset<0)return;
    this.offsets.delete(key);this.offsets.set(key,offset);
    if(this.offsets.size>80)this.offsets.delete(this.offsets.keys().next().value as string);
  }
  expandedIds(key: string): string[] {return (this.expanded.get(key)||[]).slice();}
  expand(key: string, id: string, value: boolean): void {
    const items=(this.expanded.get(key)||[]).filter((item: string)=>item!==id);if(value)items.push(id);
    this.expanded.delete(key);this.expanded.set(key,items.slice(-80));
    if(this.expanded.size>40)this.expanded.delete(this.expanded.keys().next().value as string);
  }
}
export function readingAnchorIndex(position: ConversationPosition, keys: string[]): number {
  const found=keys.indexOf(position.anchor);
  return found>=0?found:Math.max(0,Math.min(keys.length-1,position.index));
}
