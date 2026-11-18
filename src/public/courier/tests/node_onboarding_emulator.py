"""Isolated API-26 UI acceptance; network/crypto fixture, never a real node."""
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from urllib.parse import quote

from market_emulator import exclusive
from tls_emulator_smoke import DEVECO, SOURCE
from ui_driver import Emulator

BUNDLE='com.example.couriernodefixture'
TARGET='127.0.0.1:5555'
DESCRIPTOR={'version':1,'kind':'harmony-node','nodeId':'12345678-1234-1234-1234-123456789abc',
    'name':'Fixture Node','apiBase':'https://node.example/console/api/v1',
    'consoleUrl':'https://node.example:9443/console/',
    'relay':{'host':'127.0.0.1','port':19149,'serverName':'node.example',
             'caPem':'-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n','certSha256':'a'*64}}


def fixture_project(root,legacy):
    project=root/'project';project.mkdir()
    for name in ('AppScope','hvigor'): shutil.copytree(SOURCE/name,project/name)
    for name in ('hvigorfile.ts','oh-package.json5'): shutil.copy2(SOURCE/name,project/name)
    shutil.copy2(SOURCE/'build-profile.example.json5',project/'build-profile.json5')
    entry=project/'entry';entry.mkdir()
    for name in ('hvigorfile.ts','oh-package.json5','build-profile.json5','obfuscation-rules.txt'):
        shutil.copy2(SOURCE/'entry'/name,entry/name)
    shutil.copytree(SOURCE/'entry/src/main',entry/'src/main')
    app_path=project/'AppScope/app.json5';app=json.loads(app_path.read_text(encoding='utf8'))
    app['app']['bundleName']=BUNDLE;app_path.write_text(json.dumps(app),encoding='utf8')
    raw=entry/'src/main/resources/rawfile/relay-trust.json'
    raw.write_text(json.dumps({'version':2,'host':'127.0.0.1','port':19149,'serverName':'node.example',
        'ca':DESCRIPTOR['relay']['caPem'],'serverCertSha256':'a'*64}),encoding='utf8')
    ability=entry/'src/main/ets/entryability/EntryAbility.ets'
    text=ability.read_text(encoding='utf8');needle='    void this.prepareAppearanceAndLoad(windowStage);'
    assert text.count(needle)==1
    seed="""import { preferences } from '@kit.ArkData';\n"""
    credential={'version':2,'credentialId':'fixture','token':'x'*43,'ownerId':'fixture','deviceId':'fixture','role':'courier'}
    put=("await pref.put('courierCredential',"+json.dumps(json.dumps(credential,separators=(',',':')))+");") if legacy else ''
    method="""
  private async nodeFixture(stage: window.WindowStage): Promise<void> {
    const pref=await preferences.getPreferences(this.context,'factory');
    await pref.put('autoConnect',false);
    PUT_CREDENTIAL
    await pref.flush();AppStorage.setOrCreate('courierSplashShown',true);
    await this.prepareAppearanceAndLoad(stage);
  }
""".replace('PUT_CREDENTIAL',put)
    text=seed+text.replace(needle,'    void this.nodeFixture(windowStage);')
    position=text.rfind('\n}');ability.write_text(text[:position]+method+text[position:],encoding='utf8')
    # Substitute only the HTTP transport with deterministic bytes; the real code
    # parser, SHA-256 comparison and native UI are still exercised.
    body=json.dumps(DESCRIPTOR,ensure_ascii=False,separators=(',',':'))
    service=entry/'src/main/ets/service/NodeDescriptorService.ets'
    service.write_text("""import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { NodeDescriptor, parseDescriptorReference, parseNodeDescriptor } from '../model/NodeDescriptor';
export async function fetchNodeDescriptor(code:string):Promise<NodeDescriptor> {
 const ref=parseDescriptorReference(code);const body=BODY;const bytes=new util.TextEncoder().encodeInto(body);
 const md=cryptoFramework.createMd('SHA256');await md.update({data:bytes});const digest=(await md.digest()).data;
 let actual='';for(let i=0;i<digest.length;i++)actual+=digest[i].toString(16).padStart(2,'0');
 if(actual!==ref.sha256)throw new Error('E_NODE_DESCRIPTOR_HASH');return parseNodeDescriptor(body);
}
""".replace('BODY',json.dumps(body,ensure_ascii=True)),encoding='utf8')
    return project,body


def build(project):
    env=os.environ.copy();env['DEVECO_SDK_HOME']=str(DEVECO/'sdk')
    env['PATH']=str(DEVECO/'jbr/bin')+os.pathsep+env.get('PATH','')
    result=subprocess.run(['node',str(DEVECO/'tools/hvigor/bin/hvigorw.js'),'assembleHap',
        '--mode','module','-p','product=default','--no-daemon'],cwd=project,env=env,
        capture_output=True,text=True,encoding='utf8',errors='replace',timeout=180)
    if result.returncode: raise RuntimeError('E_FIXTURE_BUILD')
    hap=project/'entry/build/default/outputs/default/entry-default-unsigned.hap'
    if not hap.is_file(): raise RuntimeError('E_FIXTURE_HAP')
    return hap


def main():
    checks={}
    with exclusive(),tempfile.TemporaryDirectory(prefix='node-onboarding-fixture-',ignore_cleanup_errors=True) as temp:
      device=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=TARGET)
      if BUNDLE in device.shell('bm dump -a'): raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
      installed=False
      def click_visible(identifier):
        for _ in range(6):
            rows=device.layout()
            screen=[int(v) for v in re.findall(r'\d+',rows[0].get('bounds',''))]
            if len(screen)!=4: raise AssertionError('E_FIXTURE_SCREEN')
            width,height=screen[2],screen[3]
            target=next((row for row in rows if row.get('id')==identifier),None)
            rect=[int(v) for v in re.findall(r'\d+',target.get('bounds',''))] if target else []
            if len(rect)==4 and 0<=rect[1]<rect[3]<=height-400:
                device.shell(f'uitest uiInput click {(rect[0]+rect[2])//2} {(rect[1]+rect[3])//2}');return
            device.shell(f'uitest uiInput swipe {width//2} {height*3//4} {width//2} {height//3} 400')
        raise AssertionError('E_FIXTURE_CONTROL_NOT_VISIBLE')
      try:
       for legacy in (False,True):
        root=Path(temp)/('legacy' if legacy else 'fresh');root.mkdir()
        project,body=fixture_project(root,legacy);hap=build(project)
        if 'success' not in device.run('install','-r',str(hap)).lower(): raise RuntimeError('E_FIXTURE_INSTALL')
        installed=True;device.shell('aa start -b '+BUNDLE+' -a EntryAbility')
        device.wait(lambda rows:any(row.get('id')=='nav-settings' for row in rows),30)
        device.click('nav-settings');device.click('settings-connection')
        device.wait(lambda rows:any(row.get('id')=='node-scan' for row in rows),15)
        checks['scan_entry']=True
        url='https://node.example/descriptor.json';digest=hashlib.sha256(body.encode()).hexdigest()
        prefix='harmony-factory://connect?descriptor='+quote(url,safe='')+'&sha256='
        device.fill('node-import-code',prefix+'0'*64);device.click('node-import-preview')
        device.wait(device.contains('E_NODE_IMPORT'),15);checks['hash_mismatch_rejected']=True
        device.fill('node-import-code',prefix+digest);device.click('node-import-preview')
        device.wait(lambda rows:any(row.get('id')=='node-import-fingerprint' for row in rows),15)
        checks['descriptor_confirmation_shown']=True
        click_visible('node-import-confirm')
        expected='E_NODE_SWITCH' if legacy else '节点已核对'
        time.sleep(1)
        click_visible('node-import-feedback')
        try: device.wait(device.contains(expected),15)
        except AssertionError:
            print('visible_feedback=',[(r.get('id',''),r.get('text','')) for r in device.layout()
                if r.get('id','') in ('node-import-feedback','connection-feedback','node-import-confirm')],flush=True)
            raise
        checks['legacy_blocked' if legacy else 'fresh_confirmed']=True
        device.run('uninstall',BUNDLE);installed=False
      finally:
       if installed: device.run('uninstall',BUNDLE)
    print(json.dumps({'checks':checks,'device':'emulator','fixtureNetwork':True,
        'realTls':False,'realEnrollment':False},ensure_ascii=False))


if __name__=='__main__': main()
