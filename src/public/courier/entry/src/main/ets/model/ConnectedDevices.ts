export interface ConnectedDevice {
  deviceId: string; name: string; type: string; current: boolean;
  connection: string; model?: string; createdAt?: string | null; lastSeenAt?: string | null;
}
export interface ConnectedDevicesPayload { devices?: ConnectedDevice[]; removed?: boolean; }
export function removableDevice(item: ConnectedDevice): boolean { return item.current !== true; }
export function deviceStatus(item: ConnectedDevice): string {
  return item.connection === 'connected' ? '已连接' : item.connection === 'offline' ? '离线' : '连接状态待确认';
}
export function deviceType(item: ConnectedDevice): string {
  return item.type === 'emulator' ? '模拟器' : item.type === 'phone' ? '手机' : item.type === 'tablet' ? '平板' : '设备类型待确认';
}
export function deviceName(item: ConnectedDevice): string {
  const name = (item.name || '').trim();
  return name && !['原有设备', '长庚开物 手机', '未命名设备'].includes(name) ? name :
    (item.model || '').trim() || '未提供名称 · ' + item.deviceId.slice(-6);
}
export function deviceDescription(item: ConnectedDevice): string {
  return (item.current ? '当前设备 · ' : '') + deviceType(item) +
    (item.model && item.model !== deviceName(item) ? ' · ' + item.model : '') + ' · ' + item.deviceId.slice(-6);
}
