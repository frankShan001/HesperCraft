"""Isolated Courier library UI acceptance. Server states are fixtures; no real AI or app install."""
import json, os, subprocess, sys, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[4]
sys.path.insert(0,str(ROOT/'src/public/courier/tests'))
sys.path.insert(0,str(ROOT/'src/public/devtools/tests/integration'))
from tls_emulator_smoke import Emulator, DEVECO, FIXTURE_BUNDLE, temporary_fixture, bootstrap_files, isolated_project, build_fixture
from market_emulator import exclusive
from support import Relay, Wire, stop_process

def main():
    output=ROOT/os.environ.get('COURIER_LIBRARY_OUTPUT','local/generated/library-ux-20261108/emulator')
    output.mkdir(parents=True,exist_ok=True)
    report={'device':'isolated-emulator','data':'fixture','realAI':False,'realApplicationInstall':False,'checks':[]}
    device=Emulator(str(DEVECO/'sdk/default/openharmony/toolchains/hdc.exe'),target='127.0.0.1:15551')
    with exclusive(),Relay() as relay,temporary_fixture() as temp:
        if FIXTURE_BUNDLE in device.shell('bm dump -a'): raise RuntimeError('E_FIXTURE_ALREADY_INSTALLED')
        with Wire(relay) as wire: credential=wire.pair(relay.invite())
        trust=dict(relay.trust);trust['port']=19159
        project=isolated_project(temp,trust,bootstrap_files(temp,credential))
        # Seed a query only in this temporary fixture; do not accept the emulator IME's privacy agreement.
        page=project/'entry/src/main/ets/pages/WorkspacePage.ets';source=page.read_text(encoding='utf8')
        source=source.replace("this.page = 'search'; this.query = '';","this.page = 'search'; this.query = 'animation';")
        page.write_text(source,encoding='utf8');hap=build_fixture(project)
        trace=output/'workspace-trace.jsonl'
        env={**os.environ,'PYTHONUTF8':'1','FIXTURE_TRACE':str(trace),'FIXTURE_PROFILE':str(relay.foreman_profile),'FIXTURE_TASKS':str(temp/'jobs'),'FIXTURE_APPS':str(temp/'apps'),'FIXTURE_WORKSPACES':str(temp/'work'),'FIXTURE_DEVECO':str(DEVECO),'FIXTURE_LIBRARY':'1','COURIER_UPDATE_MANIFEST':str(output/'absent-update.json'),'COURIER_UPDATE_RECEIPT':str(output/'fixture-receipt.json')}
        serverlog=(output/'server.log').open('wb')
        server=subprocess.Popen(['node',str(ROOT/'src/public/devtools/tests/workspace-emulator-server.js')],cwd=ROOT,env=env,stdout=serverlog,stderr=serverlog)
        installed=False;mapping=False
        def capture(name):
            rows=device.layout();(output/(name+'.json')).write_text(json.dumps(rows,ensure_ascii=False),encoding='utf8')
            remote='/data/local/tmp/courier-library-ui.jpeg';device.shell('snapshot_display -f '+remote);device.run('file','recv',remote,str(output/(name+'.jpeg')));device.shell('rm -f '+remote)
        def texts():return [r.get('text','') for r in device.layout()]
        def check(name):report['checks'].append(name);print('PASS '+name,flush=True)
        def scroll_top():device.shell('uitest uiInput swipe 400 450 400 1100 300');time.sleep(.3)
        try:
            time.sleep(1)
            if server.poll() is not None: raise RuntimeError('E_FIXTURE_SERVER_EXIT')
            device.run('rport','tcp:19159','tcp:'+str(relay.reg_port));mapping=True
            if 'success' not in device.run('install','-r',str(hap)).lower():raise RuntimeError('E_FIXTURE_INSTALL')
            installed=True;device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-apps' for r in rows),30)
            if '先看看工作台' in texts():device.click(text='先看看工作台')
            device.click('nav-discover');device.wait(device.contains('动画示例'),20);capture('center-grid')
            assert '添加来源' not in texts() and '收藏仓库' not in texts();check('center_has_no_personal_add')
            device.click('library-collection-tab');device.wait(device.contains('动画示例'),10);capture('collection-grid')
            assert any('添加于' in t for t in texts());check('collection_date_on_grid')
            device.click('library-layout-toggle');device.wait(device.contains('▦ 图标'),10);capture('collection-list')
            assert any('添加于' in t for t in texts());check('collection_date_on_list')
            device.click('library-search-open');device.wait(lambda rows:any(r.get('id')=='library-search-input' for r in rows),10)
            device.click(text='搜索');device.wait(device.contains('动画示例'),10);capture('search')
            assert '待安装示例' not in texts();check('dedicated_search_filters')
            device.click(text='动画示例');device.wait(device.contains('收藏版本'),10);capture('source-version-detail')
            assert '手机安装' in texts() and '此版本的验证' in texts();check('three_version_facts_separate')
            device.click('nav-apps');device.wait(device.contains('已安装的示例'),10);capture('my-apps')
            assert 'Hello Example' not in texts() and '正在安装的示例' not in texts() and '全部记录' not in texts() and '本机与进行中' not in texts()
            check('only_local_installs_without_categories')
            device.click('nav-discover');device.wait(device.contains('动画示例'),1);check('collection_cache_visible_before_delayed_reply')
            before=device.layout();header=next(r for r in before if r.get('id')=='workspace-title')['bounds']
            count=sum(json.loads(line).get('op')=='projects.list' and json.loads(line).get('force') for line in trace.read_text(encoding='utf8').splitlines())
            device.shell('uitest uiInput swipe 500 800 500 1350 500');time.sleep(.5)
            after=device.layout();assert next(r for r in after if r.get('id')=='workspace-title')['bounds']==header
            check('pull_refresh_keeps_header_fixed')
            device.wait(lambda rows:sum(json.loads(line).get('op')=='projects.list' and json.loads(line).get('force') for line in trace.read_text(encoding='utf8').splitlines())>count,6)
            check('native_pull_sends_refresh')
            for identifier in ['library-center-tab','library-collection-tab','library-layout-toggle','library-collect-open']:
                row=next(r for r in device.layout() if r.get('id')==identifier)
                import re
                bounds=list(map(int,re.findall(r'\d+',row['bounds'])))
                assert bounds[3]-bounds[1]>=44
            check('controls_have_large_touch_bounds')
            assert '刷新' not in texts();check('no_crowded_refresh_text_action')
            device.shell('aa force-stop '+FIXTURE_BUNDLE)
            device.shell('aa start -b '+FIXTURE_BUNDLE+' -a EntryAbility')
            device.wait(lambda rows:any(r.get('id')=='nav-apps' for r in rows),20)
            device.click('nav-apps');device.wait(device.contains('已安装的示例'),1)
            check('persisted_cache_visible_after_restart')
            report['verified']=True
        except Exception as error:
            report['error']=str(error);capture('failure');raise
        finally:
            (output/'acceptance.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
            if installed:device.run('uninstall',FIXTURE_BUNDLE)
            if mapping:
                try:device.run('fport','rm','tcp:19159','tcp:'+str(relay.reg_port))
                except Exception:pass
            stop_process(server)
            serverlog.close()
if __name__=='__main__':main()
