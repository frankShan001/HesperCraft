"""Native HUKS enrollment interoperability on an explicitly selected emulator.

Network transport is replaced only inside an isolated unsigned test package.
The actual Relay enrollment helper produces the envelopes with fake registry I/O.
"""
import base64, hashlib, json, os, subprocess, tempfile, threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from cryptography.hazmat.primitives import serialization
from market_emulator import exclusive
from node_onboarding_emulator import fixture_project, build, DEVECO, DESCRIPTOR
from ui_driver import Emulator

BUNDLE='com.example.couriernodefixture'
TARGET='127.0.0.1:5555'
PORT=19383
NODE='12345678-1234-4234-8234-123456789abc'
OTHER='87654321-1234-4234-8234-123456789abc'
REQUEST='22345678-1234-4234-8234-123456789abc'
HELPER=Path('src/public/control-plane/scripts/relay-enrollment.cjs').resolve()
JS="""const h=require(process.argv[1]);let x=JSON.parse(process.argv[2]);const c={relayEnrollment:{directory:'/opt/harmony-factory/relay/private',journalDir:x.dir,nodeId:x.node,ownerId:'fixture',deviceId:'fixture'}};const i={op:'relay.enroll',nodeId:x.node,requestId:x.request,publicKeyPem:x.pem,fingerprint:x.fp};const r=h.enroll(c,i,{securePath:()=>{},mutate:()=>{}});process.stdout.write(JSON.stringify(r.envelope));"""
BAD_SCOPE_JS="""const c=require('node:crypto'),x=JSON.parse(process.argv[1]);const aes=c.randomBytes(32),iv=c.randomBytes(12),g=c.createCipheriv('aes-256-gcm',aes,iv);const p={version:1,nodeId:x.node,requestId:x.mode==='wrong-request'?'32345678-1234-4234-8234-123456789abc':x.request,fingerprint:x.mode==='wrong-fingerprint'?'SHA256:'+('a'.repeat(43)):x.fp,credential:{version:2,role:'courier',credentialId:'fixture',ownerId:'fixture',deviceId:'fixture',token:'x'.repeat(43)}};const ciphertext=Buffer.concat([g.update(JSON.stringify(p)),g.final()]);process.stdout.write(JSON.stringify({version:1,algorithm:'RSA-OAEP-256+A256GCM',keyCiphertext:c.publicEncrypt({key:x.pem,oaepHash:'sha256'},aes).toString('base64'),iv:iv.toString('base64'),ciphertext:ciphertext.toString('base64'),tag:g.getAuthTag().toString('base64')}));"""

def main():
 with exclusive(), tempfile.TemporaryDirectory(prefix='native-envelope-fixture-',ignore_cleanup_errors=True) as temp:
  root=Path(temp); state={}; desc=json.loads(json.dumps(DESCRIPTOR));desc['nodeId']=NODE
  class Handler(BaseHTTPRequestHandler):
   def log_message(self,*args): pass
   def do_POST(self):
    try:
     body=json.loads(self.rfile.read(min(int(self.headers.get('Content-Length','0')),16384)))
     if self.path=='/device-requests':
      pem=body['publicKeyPem'];key=serialization.load_pem_public_key(pem.encode());der=key.public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
      fp='SHA256:'+base64.urlsafe_b64encode(hashlib.sha256(der).digest()).decode().rstrip('=');state.update(pem=pem,fp=fp)
      result={'requestId':REQUEST,'nodeId':NODE,'claimToken':'a'*43,'fingerprint':fp,'expiresAt':(datetime.now(timezone.utc)+timedelta(minutes=10)).isoformat()}
     elif self.path.startswith('/device-requests/relay-claim/'):
      mode=self.path.rsplit('/',1)[1]; assert body['requestId']==REQUEST
      node=OTHER if mode=='wrong' else NODE;directory=root/('wrong' if mode=='wrong' else 'valid');directory.mkdir(exist_ok=True)
      args={'node':node,'request':REQUEST,'pem':state['pem'],'fp':state['fp'],'dir':str(directory),'mode':mode}
      command=['node','-e',BAD_SCOPE_JS,json.dumps(args)] if mode in ('wrong-request','wrong-fingerprint') else ['node','-e',JS,str(HELPER),json.dumps(args)]
      run=subprocess.run(command,capture_output=True,text=True,timeout=20,check=True)
      envelope=json.loads(run.stdout)
      if mode=='tampered':
       raw=bytearray(base64.b64decode(envelope['ciphertext']));raw[0]^=1;envelope['ciphertext']=base64.b64encode(raw).decode()
      result={'state':'approved','envelope':envelope}
     else: raise ValueError('path')
     encoded=json.dumps(result).encode();self.send_response(200);self.send_header('Content-Length',str(len(encoded)));self.end_headers();self.wfile.write(encoded)
    except Exception:
     self.send_response(500);self.end_headers()
  server=HTTPServer(('127.0.0.1',PORT),Handler);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
  device=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=TARGET)
  if BUNDLE in device.shell('bm dump -a'): raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
  installed=False;forward=False
  try:
   project,_=fixture_project(root,False)
   service=project/'entry/src/main/ets/service/NodeManagementService.ets';s=service.read_text(encoding='utf8')
   start=s.index('  private async request(');end=s.index('  private async ensureKey()',start)
   replacement="""  private async request(path: string, method: http.RequestMethod, body?: Object, token?: string, idempotencyKey?: string): Promise<string> {
    const request=http.createHttp();
    try {
      const mode=AppStorage.get<string>('fixtureMode') || 'valid';
      const suffix=path==='/device-requests/relay-claim' ? '/'+mode : '';
      const res=await request.request('http://127.0.0.1:19383'+path+suffix,{method:method,header:{'Content-Type':'application/json'},extraData:JSON.stringify(body)});
      if(res.responseCode!==200)throw new Error('fixture-network');
      return res.result as string;
    } finally { request.destroy(); }
  }

"""
   service.write_text(s[:start]+replacement+s[end:],encoding='utf8')
   page=project/'entry/src/main/ets/pages/Index.ets'
   page.write_text("""import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { NodeManagementService } from '../service/NodeManagementService';
@Entry @Component struct Index {
 @State result:string='RUNNING';
 async run():Promise<void> {
  try {
   const ctx=this.getUIContext().getHostContext() as common.UIAbilityContext;
   const pref=await preferences.getPreferences(ctx,'factory');
   await pref.put('nodeDescriptorV1',DESC);await pref.flush();
   const service=new NodeManagementService(pref);await service.load();await service.createDeviceRequest();
   for (const mode of ['tampered','wrong','wrong-request','wrong-fingerprint']) {
    AppStorage.setOrCreate('fixtureMode',mode);AppStorage.set('fixtureMode',mode);
    let rejected=false;try { await service.claimRelay(); } catch { rejected=true; }
    if(!rejected || await pref.get('courierCredential','')) throw new Error('fixture-'+mode);
   }
   AppStorage.set('fixtureMode','valid');const credential=await service.claimRelay();
   if(!credential || credential.role!=='courier' || await pref.get('nodeCredentialNodeIdV1','')!==NODE) throw new Error('fixture-valid');
   this.result='PASS';
  } catch(e) { this.result='FAIL '+(e instanceof Error ? e.message : 'unknown'); }
 }
 build() { Column() { Text(this.result).id('native-result') }.onAppear(()=>{void this.run();}) }
}
""".replace('DESC',json.dumps(json.dumps(desc,separators=(',',':')))).replace('NODE',json.dumps(NODE)),encoding='utf8')
   hap=build(project);device.run('rport',f'tcp:{PORT}',f'tcp:{PORT}');forward=True
   if 'success' not in device.run('install','-r',str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
   installed=True;device.shell('aa start -b '+BUNDLE+' -a EntryAbility')
   rows=device.wait(lambda rs:any(r.get('id')=='native-result' and r.get('text','').startswith(('PASS','FAIL')) for r in rs),45)
   result=next(r['text'] for r in rows if r.get('id')=='native-result')
   if result!='PASS': raise RuntimeError(result)
   print(json.dumps({'nativeHuks':True,'nodeHelperEnvelope':True,'tamperedRejected':True,'wrongNodeRejected':True,'wrongRequestRejected':True,'wrongFingerprintRejected':True,'realHttps':False,'registryMutation':False}))
  finally:
   if installed: device.run('uninstall',BUNDLE)
   if forward: device.run('fport','rm',f'tcp:{PORT}',f'tcp:{PORT}')
   server.shutdown();server.server_close();thread.join(timeout=5)

if __name__=='__main__': main()
