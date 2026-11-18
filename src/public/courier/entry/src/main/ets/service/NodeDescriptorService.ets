import { http } from '@kit.NetworkKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { NodeDescriptor, parseDescriptorReference, parseNodeDescriptor } from '../model/NodeDescriptor';

/** HTTPS verification remains enabled; the QR digest is an additional binding. */
export async function fetchNodeDescriptor(code: string): Promise<NodeDescriptor> {
  const reference=parseDescriptorReference(code);
  const request=http.createHttp();
  try {
    const response=await request.request(reference.url, { method:http.RequestMethod.GET, header:{'Accept-Encoding':'identity'}, usingCache:false,
      usingProxy:false, maxRedirects:0, maxLimit:16384, expectDataType:http.HttpDataType.ARRAY_BUFFER,
      connectTimeout:8000, readTimeout:12000 });
    if (response.responseCode!==200 || !(response.result instanceof ArrayBuffer) ||
        response.result.byteLength<1 || response.result.byteLength>16384) throw new Error('E_NODE_DESCRIPTOR_HTTP');
    const bytes=new Uint8Array(response.result);
    const md=cryptoFramework.createMd('SHA256');
    await md.update({data:bytes});
    const digest=(await md.digest()).data;
    let actual='';for (let i=0;i<digest.length;i++) actual+=digest[i].toString(16).padStart(2,'0');
    if (actual!==reference.sha256) throw new Error('E_NODE_DESCRIPTOR_HASH');
    const decoded=util.TextDecoder.create('utf-8',{fatal:true}).decodeToString(bytes);
    return parseNodeDescriptor(decoded);
  } finally { request.destroy(); }
}
