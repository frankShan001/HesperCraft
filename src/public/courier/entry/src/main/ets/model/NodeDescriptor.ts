export interface DescriptorReference { url: string; sha256: string; }
export interface DescriptorRelay { host: string; port: number; serverName: string; caPem: string; certSha256: string; }
export interface NodeDescriptor {
  version: number; kind: string; nodeId: string; name: string;
  apiBase: string; consoleUrl: string; relay: DescriptorRelay;
}
export interface LegacyNodeData {
  credential: string; grant: string; history: string; drafts: string; outbox: string; appOutbox: string;
  cursor: number; sessionId: string; draft: string;
}
interface EmptyHistory { version?: number; messages?: Object[]; installedVersions?: Object[]; deletedSessionIds?: string[]; }
interface EmptyDrafts { version: number; entries: Object[]; }

export function canImportFirstNode(state: LegacyNodeData): boolean {
  if (state.credential || state.grant || state.cursor!==0 || (state.sessionId && state.sessionId!=='default') || state.draft ||
      state.outbox!=='null' || state.appOutbox!=='null') return false;
  try {
    const history=JSON.parse(state.history) as EmptyHistory | Object[];
    const drafts=JSON.parse(state.drafts) as EmptyDrafts;
    const emptyHistory=Array.isArray(history) ? history.length===0 : !!history && history.version===1 &&
      Array.isArray(history.messages) && history.messages.length===0 && Array.isArray(history.installedVersions) &&
      history.installedVersions.length===0 && (!history.deletedSessionIds || history.deletedSessionIds.length===0);
    return emptyHistory && !!drafts && drafts.version===1 && Array.isArray(drafts.entries) && drafts.entries.length===0;
  } catch { return false; }
}

function validHost(host: string): boolean {
  if (!host || host.length > 253 || !/^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$/.test(host)) return false;
  if (/^[0-9.]+$/.test(host)) {
    const parts=host.split('.');
    return parts.length===4 && parts.every((part: string): boolean => /^\d{1,3}$/.test(part) && Number(part)<=255);
  }
  return host.split('.').every((part: string): boolean => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part));
}

export function safeNodeHttps(value: string, exactPath: string = ''): boolean {
  if (typeof value!=='string' || value.length>2048 || /[\s\\#@]/.test(value)) return false;
  const match=/^https:\/\/([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?(\/[A-Za-z0-9._~%/-]*)$/.exec(value);
  if (!match || !validHost(match[1]) || (match[2] && (Number(match[2])<1 || Number(match[2])>65535))) return false;
  if (/%(?:2e|2f|5c)/i.test(match[3]) || match[3].split('/').some((part: string): boolean => part==='.' || part==='..')) return false;
  return !exactPath || match[3]===exactPath;
}

export function parseDescriptorReference(value: string): DescriptorReference {
  if (typeof value!=='string' || value.length>4096 || !value.startsWith('harmony-factory://connect?')) throw new Error('E_NODE_CODE');
  const query=value.slice('harmony-factory://connect?'.length).split('&');
  if (query.length!==2) throw new Error('E_NODE_CODE');
  let url='', hash='';
  for (const item of query) {
    const index=item.indexOf('=');
    if (index<1) throw new Error('E_NODE_CODE');
    const key=item.slice(0,index); let data='';
    try { data=decodeURIComponent(item.slice(index+1)); } catch { throw new Error('E_NODE_CODE'); }
    if (key==='descriptor' && !url) url=data;
    else if (key==='sha256' && !hash) hash=data;
    else throw new Error('E_NODE_CODE');
  }
  if (!safeNodeHttps(url) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('E_NODE_CODE');
  return {url,sha256:hash};
}

export function parseNodeDescriptor(value: string): NodeDescriptor {
  let data: NodeDescriptor;
  try { data=JSON.parse(value) as NodeDescriptor; } catch { throw new Error('E_NODE_DESCRIPTOR'); }
  if (!data || typeof data!=='object' || Array.isArray(data) ||
      Object.keys(data).sort().join(',')!=='apiBase,consoleUrl,kind,name,nodeId,relay,version' ||
      data.version!==1 || data.kind!=='harmony-node' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(data.nodeId) ||
      typeof data.name!=='string' || data.name.trim()!==data.name || data.name.length<1 || data.name.length>80 || /[\u0000-\u001f\u007f]/.test(data.name) ||
      !safeNodeHttps(data.apiBase,'/console/api/v1') || !safeNodeHttps(data.consoleUrl,'/console/')) throw new Error('E_NODE_DESCRIPTOR');
  const relay=data.relay;
  if (!relay || typeof relay!=='object' || Array.isArray(relay) ||
      Object.keys(relay).sort().join(',')!=='caPem,certSha256,host,port,serverName' ||
      typeof relay.host!=='string' || !validHost(relay.host) || typeof relay.serverName!=='string' || !validHost(relay.serverName) ||
      !Number.isInteger(relay.port) || relay.port<1 || relay.port>65535 ||
      typeof relay.caPem!=='string' || relay.caPem.length>8192 ||
      !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----\r?\n?$/.test(relay.caPem) ||
      typeof relay.certSha256!=='string' || !/^[a-f0-9]{64}$/.test(relay.certSha256)) throw new Error('E_NODE_DESCRIPTOR');
  return data;
}
