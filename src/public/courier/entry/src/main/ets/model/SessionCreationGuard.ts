interface PendingSessionCreation {
  requestId: string;
  sourceSessionId: string;
  generation: number;
}

/** Prevents a late create response from taking over a newer user selection. */
export class SessionCreationGuard {
  private generation: number = 0;
  private pending: PendingSessionCreation | undefined;

  selectionChanged(): void { this.generation++; }

  begin(requestId: string, sourceSessionId: string): void {
    this.pending = { requestId, sourceSessionId, generation: this.generation };
  }

  cancel(requestId: string): void {
    if (this.pending?.requestId === requestId) this.pending = undefined;
  }

  isPending(requestId: string): boolean { return this.pending?.requestId === requestId; }

  finish(requestId: string, currentSessionId: string): boolean {
    const pending = this.pending;
    if (!pending || pending.requestId !== requestId) return false;
    this.pending = undefined;
    return pending.generation === this.generation && pending.sourceSessionId === currentSessionId;
  }
}
