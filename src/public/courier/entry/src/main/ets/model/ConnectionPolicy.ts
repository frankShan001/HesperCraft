export const HEARTBEAT_INTERVAL_MS = 25000;
export const HEARTBEAT_TIMEOUT_MS = 70000;
export const FOREGROUND_PROBE_TIMEOUT_MS = 8000;
export const FOREGROUND_DEFER_LIMIT_MS = 30000;
export const MAX_RECONNECT_DELAY_MS = 30000;

export function heartbeatExpired(now: number, lastPong: number): boolean {
  return lastPong > 0 && now - lastPong > HEARTBEAT_TIMEOUT_MS;
}

export function foregroundProbeExpired(probePongCount: number, currentPongCount: number): boolean {
  return currentPongCount <= probePongCount;
}

export function foregroundProbeDecision(pendingFrames: number, sending: boolean,
                                        deferElapsedMs: number): string {
  if (pendingFrames <= 0 && !sending) return 'probe';
  return deferElapsedMs >= FOREGROUND_DEFER_LIMIT_MS ? 'reconnect' : 'defer';
}

export function resumeSyncIsCurrent(doneSocketEpoch: number, doneRecoveryEpoch: number,
                                    doneOffline: boolean, doneOnline: boolean,
                                    currentSocketEpoch: number, currentRecoveryEpoch: number,
                                    foremanReady: boolean): boolean {
  return !doneOffline && doneOnline && foremanReady &&
    doneSocketEpoch === currentSocketEpoch && doneRecoveryEpoch === currentRecoveryEpoch;
}

export function nextReconnectDelay(current: number): number {
  return Math.min(Math.max(current, 1000) * 2, MAX_RECONNECT_DELAY_MS);
}
