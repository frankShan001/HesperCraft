export class PendingByteBudget {
  private streams: Map<string, number> = new Map();
  private pending: number = 0;
  private readonly perStreamLimit: number;
  private readonly totalLimit: number;

  constructor(perStreamLimit: number, totalLimit: number) {
    this.perStreamLimit = perStreamLimit;
    this.totalLimit = totalLimit;
  }

  reserve(stream: string, bytes: number): boolean {
    if (!stream || !Number.isSafeInteger(bytes) || bytes < 0) return false;
    const previous = this.streams.get(stream) || 0;
    if (bytes > this.perStreamLimit - previous || bytes > this.totalLimit - this.pending) return false;
    this.streams.set(stream, previous + bytes);
    this.pending += bytes;
    return true;
  }

  release(stream: string, bytes: number): void {
    const previous = this.streams.get(stream) || 0;
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > previous) return;
    const next = previous - bytes;
    if (next === 0) this.streams.delete(stream);
    else this.streams.set(stream, next);
    this.pending -= bytes;
  }

  clearStream(stream: string): void {
    const previous = this.streams.get(stream) || 0;
    this.streams.delete(stream);
    this.pending -= previous;
  }

  reset(): void {
    this.streams.clear();
    this.pending = 0;
  }

  total(): number { return this.pending; }
  streamBytes(stream: string): number { return this.streams.get(stream) || 0; }
}
