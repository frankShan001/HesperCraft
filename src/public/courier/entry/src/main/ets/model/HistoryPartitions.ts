export interface HistoryPartitionValue { key: string; value: string; }
export const HISTORY_PARTITIONS: string[] = ['chatHistory', 'requestOutbox', 'sessionDraftsV1', 'chatImageDraftsV1', 'agentConversationsV1'];

/** Acknowledgements follow a successful flush; a failed write remains dirty. */
export class HistoryPartitions {
  private dirty: string[] = [];
  private stored: Map<string,string> = new Map<string,string>();
  serialized: number = 0;
  written: number = 0;
  flushes: number = 0;
  characters: number = 0;

  mark(keys: string[]): void {
    for (const key of keys) if (HISTORY_PARTITIONS.includes(key) && !this.dirty.includes(key)) this.dirty.push(key);
  }
  hasDirty(): boolean { return this.dirty.length > 0; }
  capture(read: (key:string)=>string): HistoryPartitionValue[] {
    const keys = this.dirty.slice();
    // Do not clear dirty intent if a serializer fails.
    const values: HistoryPartitionValue[] = keys.map((key:string):HistoryPartitionValue=>({key,value:read(key)}));
    this.serialized += keys.length;
    this.dirty = this.dirty.filter((key:string)=>!keys.includes(key));
    return values.filter((item:HistoryPartitionValue)=>this.stored.get(item.key)!==item.value);
  }
  committed(values: HistoryPartitionValue[]): void {
    for (const item of values) { this.stored.set(item.key,item.value); this.characters+=item.value.length; }
    this.written+=values.length; if(values.length)this.flushes++;
  }
  failed(values: HistoryPartitionValue[]): void { this.mark(values.map((item:HistoryPartitionValue)=>item.key)); }
  summary(): string {return '本机记录：序列化 '+this.serialized+' 分区 · 写入 '+this.written+' 分区 · flush '+this.flushes+' 次 · '+this.characters+' 字符';}
}
