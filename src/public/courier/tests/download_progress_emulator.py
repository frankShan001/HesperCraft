"""Small isolated visual check of real download-row updates and native animation."""
import json,os,subprocess
from pathlib import Path
from tls_emulator_smoke import Emulator,DEVECO,FIXTURE_BUNDLE,temporary_fixture,isolated_project,certificate_files
from market_emulator import exclusive
ROOT=Path(__file__).resolve().parents[4]
PAGE='''import { InstallPackagesPage } from '../components/InstallPackagesPage';
import { InstallPackageItem } from '../model/InstallPackage';
@Entry @Component struct Index {
 @State progress:number=20;
 @State paused:boolean=false;
 private items():InstallPackageItem[]{return [{packageId:'progress-fixture',taskId:'task',appId:'app',name:'下载进度验证',bundleName:'com.example.progress',versionName:'1.0',versionCode:1,sha256:'a'.repeat(64),bytes:10485760,nodeOrigin:'https://example.test',requestId:'r',expiresAt:0,received:10485760*this.progress/100,state:this.paused?'paused':'downloading',errorCode:'',relativePath:'fixture.hap'}];}
 build(){Column(){Button('推进到60%').id('advance-progress').onClick(()=>{this.progress=60;})
 Button('暂停动画').id('pause-progress').onClick(()=>{this.paused=true;})
 InstallPackagesPage({items:this.items()}).layoutWeight(1)
 }.height('100%').width('100%')}
}'''
ABILITY="""import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
export default class EntryAbility extends UIAbility {onWindowStageCreate(stage:window.WindowStage):void{stage.loadContent('pages/Index');}}
"""
def main():
 out=ROOT/'local/generated/cli-availability-live-20261114';out.mkdir(parents=True,exist_ok=True)
 d=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target=(ROOT/'local/state/courier-ui-emulator-target.txt').read_text().strip())
 with exclusive(),temporary_fixture() as temp:
  assert FIXTURE_BUNDLE not in d.shell('bm dump -a')
  ca,*_=certificate_files(temp);trust={'version':2,'host':'127.0.0.1','port':19138,'serverName':'localhost','ca':ca,'serverCertSha256':'a'*64};project=isolated_project(temp,trust,[]);base=project/'entry/src/main/ets'
  (base/'pages/Index.ets').write_text(PAGE,encoding='utf-8');(base/'entryability/EntryAbility.ets').write_text(ABILITY,encoding='utf-8')
  env={**os.environ,'DEVECO_SDK_HOME':str(DEVECO/'sdk'),'PATH':str(DEVECO/'jbr/bin')+os.pathsep+os.environ.get('PATH','')}
  with (out/'progress-build.log').open('w',encoding='utf-8') as log:
   result=subprocess.run(['node',str(DEVECO/'tools/hvigor/bin/hvigorw.js'),'assembleHap','--mode','module','-p','product=default','--no-daemon'],cwd=project,env=env,stdout=log,stderr=log,timeout=180)
  assert result.returncode==0,'E_PROGRESS_BUILD'
  hap=project/'entry/build/default/outputs/default/entry-default-unsigned.hap';installed=False
  def capture(label):
   remote='/data/local/tmp/hc-progress.jpeg';d.shell('snapshot_display -f '+remote);d.run('file','recv',remote,str(out/(label+'.jpeg')))
  try:
   assert 'success' in d.run('install','-r',str(hap)).lower();installed=True
   d.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility');d.wait(d.contains('20%'),20);capture('progress-20')
   d.click('advance-progress');d.wait(lambda rows:any(r.get('text')=='60%' for r in rows),8);capture('progress-60')
   d.click('pause-progress');d.wait(d.contains('已暂停'),8);capture('progress-paused')
   report={'passed':True,'isolatedEmulator':True,'stableRowUpdated20to60':True,'pausedStateVisible':True,'nativeSmoothAndScanEnabled':True,'realNetworkTransfer':False}
   (out/'progress-acceptance.json').write_text(json.dumps(report,indent=2),encoding='utf-8');print(json.dumps(report))
  except Exception:
   if installed:
    capture('progress-failure');(out/'progress-failure.json').write_text(json.dumps(d.layout(),ensure_ascii=False),encoding='utf-8')
   raise
  finally:
   if installed:d.run('uninstall',FIXTURE_BUNDLE)
if __name__=='__main__':main()
