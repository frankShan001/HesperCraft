export const DEFAULT_DEBUG_PORT: number = 50001;

export function parseDebugPort(value: string): number {
  const text = value.trim();
  if (!/^[0-9]{1,5}$/.test(text)) {
    throw new Error('E_DEBUG_PORT：请输入系统无线调试页面显示的端口（1024–65535）。');
  }
  const port = Number(text);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    throw new Error('E_DEBUG_PORT：请输入系统无线调试页面显示的端口（1024–65535）。');
  }
  return port;
}

// This is a protocol label, not the actual user-configured local port.
export function isHdcdRoute(value: string): boolean {
  return value === '127.0.0.1:50001';
}
