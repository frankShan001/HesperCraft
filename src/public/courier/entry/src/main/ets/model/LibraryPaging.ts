/** Prevent repeated automatic requests for the same page while its cursor is current. */
export class LibraryPaging {
  private claimed: Map<string, string> = new Map<string, string>();

  claim(scope: string, cursor: string, loading: boolean, enabled: boolean, hasError: boolean): boolean {
    if (!enabled || loading || hasError || cursor.length === 0 || this.claimed.get(scope) === cursor) {
      return false;
    }
    this.claimed.set(scope, cursor);
    return true;
  }

  reset(): void {
    this.claimed.clear();
  }
}
