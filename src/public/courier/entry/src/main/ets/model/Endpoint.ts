export interface Endpoint {
  host: string;
  port: number;
}

export function parseEndpoint(hostValue: string, portValue: string): Endpoint {
  const host = hostValue.trim();
  const portText = portValue.trim();
  if (!host) throw new Error('E_HOST_EMPTY：请填写工厂服务器的 IP 或域名。');
  if (host.includes('://') || /[\s/\\?#]/.test(host)) throw new Error('E_HOST_FORMAT：只填写 IP 或域名，不要包含协议、路径或空格。');
  if (host.includes(':')) throw new Error('E_HOST_FAMILY：当前请使用 IPv4 地址或域名，端口单独填写。');
  if (/^[0-9.]+$/.test(host)) {
    const values = host.split('.');
    if (values.length !== 4 || values.some(value => !/^\d{1,3}$/.test(value) || Number(value) > 255)) {
      throw new Error('E_HOST_FORMAT：IPv4 地址应为四段 0–255 的数字。');
    }
  } else if (host !== 'localhost' && !/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host)) {
    throw new Error('E_HOST_FORMAT：请检查域名格式。');
  }
  if (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    throw new Error('E_PORT_RANGE：端口应为 1–65535 之间的整数。');
  }
  return { host: host, port: Number(portText) };
}
