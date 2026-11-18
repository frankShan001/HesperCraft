"""Opt-in real Courier chat -> CodeBuddy -> GitCode -> personal source check.

Creates a new phone conversation and adds its second filtered candidate. Never
submits a build, install, signing request or center recommendation. Existing
conversations, drafts, sources and application records are retained.
"""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import shlex
import sys
import time

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from phone_ui_smoke import SshTargetUi, installed_identity
from harmony_delivery import ssh
from harmony_delivery.upgrade_courier import HDC_TARGET

PROMPTS = [
    '请只在 GitCode 搜索 HarmonyOS 开源应用或示例，按总 Star 排序，给我真实结果。先只搜索，不要添加来源，也不要制作新应用。',
    '在 GitCode 继续筛选有动画效果的 HarmonyOS 项目，功能或效果必须有资料依据；不限更新时间，按总 Star 排序。仍然只搜索，不要添加来源，不要创建应用。',
    '把刚才筛选结果中的第二个项目加入我的个人来源，固定到具体版本。不要构建、签名、安装或推荐到中心。',
]
REMOTE = r'''
import pathlib,json,hashlib
base=pathlib.Path('/opt/harmony-factory/node');directory=base/'local/jobs-v2'
digest=lambda x:hashlib.sha256(json.dumps(x,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
state=json.loads((directory/'tasks.json').read_text());tasks=state['tasks']
config=json.loads(pathlib.Path('/etc/harmony-node/executor.json').read_text())
profile=json.loads(pathlib.Path(config['activeProfileFile']).read_text())
status=json.loads(pathlib.Path('/etc/harmony-node/ai-status.json').read_text())
projects=[]
for file in (directory/'catalog').glob('*.json'):
 data=json.loads(file.read_text())
 for p in data.get('projects',[]):projects.append({'key':digest([file.name,p['id']]),'hash':digest(p),'name':p['name'],'repository':p['repository'],'commit':p['commit'],'subPath':p.get('subPath','')})
result={'tasks':{digest(t['taskId']):digest(t) for t in tasks},'projects':projects,
 'nonChatTasks':{digest(t['taskId']):digest(t) for t in tasks if t['kind']!='chat'},
 'activeTasks':sum(t['state'] in ('queued','running') for t in tasks),
 'toolId':profile.get('toolId'),'aiStatus':{k:status.get(k) for k in ['toolId','version','ready','authorized','checkedAt']},
 'applications':{str(f.relative_to(base)):hashlib.sha256(f.read_bytes()).hexdigest() for f in (base/'local').rglob('apps.json') if f.is_file()},
 'turns':[{'key':digest(t['taskId']),'session':digest(t.get('sessionId')),'text':t['text'],'state':t['state'],'kind':t['kind'],'stage':t.get('stage'),'result':t.get('result'),'error':t.get('error')} for t in tasks if t.get('text') in __PROMPTS__]}
print(json.dumps(result,ensure_ascii=False))
'''


def snapshot(ui):
    script = REMOTE.replace('__PROMPTS__', repr(PROMPTS))
    out, _ = ssh.run(ui.client, 'python3 -c ' + shlex.quote(script), timeout=20)
    return json.loads(out)


def require(value, code):
    if not value:
        raise RuntimeError(code)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--run', action='store_true', required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    output = a.output.resolve()
    require((ROOT / 'local').resolve() in output.parents and not output.exists(), 'E_OUTPUT')
    output.mkdir(parents=True)
    report = {'startedAt': datetime.now(timezone.utc).isoformat(), 'realPhone': True,
              'realCodeBuddy': True, 'turns': [], 'checks': {}}
    ui = SshTargetUi(HDC_TARGET)
    try:
        before = snapshot(ui)
        report['before'] = before
        require(before['activeTasks'] == 0 and before['toolId'] == 'codebuddy', 'E_BUSY_OR_PROVIDER')
        require(installed_identity(ui, 'com.example.courier') == ('com.example.courier', 1000040, '1.17.3'), 'E_PHONE_VERSION')
        rows = ui.layout()
        require(any(r.get('id') == 'nav-create' for r in rows), 'E_COURIER_FOREGROUND')
        ui.click('nav-create')
        ui.wait(lambda rows: any(r.get('id') == 'creation-new-session' for r in rows), 15)
        ui.click('creation-new-session')
        ui.wait(lambda rows: any(r.get('id') == 'prompt-input' for r in rows), 15)
        for index, prompt in enumerate(PROMPTS):
            ui.fill('prompt-input', prompt)
            rows = ui.layout()
            require(next((r.get('text') for r in rows if r.get('id') == 'prompt-input'), None) == prompt, 'E_INPUT_MISMATCH')
            ui.click('send-button')
            print(json.dumps({'sentTurn': index+1}), flush=True)
            deadline = time.monotonic() + 300
            seen_stages = set()
            while time.monotonic() < deadline:
                after = snapshot(ui)
                turns = [t for t in after['turns'] if t['key'] not in before['tasks'] and t['text'] == prompt]
                require(len(turns) <= 1, 'E_DUPLICATE_SUBMISSION')
                if turns:
                    turn = turns[0]
                    seen_stages.add(turn['stage'])
                    if turn['state'] in ('succeeded', 'failed', 'cancelled', 'interrupted'):
                        break
                time.sleep(4)
            else:
                raise RuntimeError('E_CHAT_TIMEOUT')
            turn.update(sourceCount=len(after['projects']), observedStages=sorted(seen_stages), aiStatus=after['aiStatus'])
            report['turns'].append(turn)
            require(turn['state'] == 'succeeded', 'E_CHAT_FAILED')
            ui.wait(lambda rows: any('查询主题' in r.get('text', '') or '已加入你的个人来源' in r.get('text', '') for r in rows), 25)
            ui.capture(output, 'turn-' + str(index+1))
            result = turn.get('result') or {}
            if index < 2:
                candidates = result.get('discovery', {}).get('candidates', [])
                require(len(candidates) >= (2 if index == 1 else 1), 'E_NO_SEARCH_RESULTS')
                require(all(c['origin'] == 'gitcode' for c in candidates), 'E_PLATFORM')
                require(after['projects'] == before['projects'], 'E_PREMATURE_WRITE')
                if index == 1:
                    require(all(any('动画' in m['feature'] or 'animation' in m['feature'].lower() for m in c['matches']) for c in candidates), 'E_EFFECT_EVIDENCE')
                    report['selected'] = candidates[1]
            else:
                added = result.get('sourceAdded') or {}
                require(added.get('repository') == report['selected']['repository'], 'E_WRONG_SELECTION')
                require(len(added.get('commit', '')) == 40, 'E_FIXED_COMMIT')
                old = {p['key']: p['hash'] for p in before['projects']}
                current = {p['key']: p['hash'] for p in after['projects']}
                require(all(current.get(k) == v for k, v in old.items()), 'E_EXISTING_SOURCE_CHANGED')
                fresh = [p for p in after['projects'] if p['key'] not in old]
                require(len(fresh) == 1 and fresh[0]['repository'] == added['repository'] and fresh[0]['commit'] == added['commit'], 'E_DISK_SOURCE')
                report['addedSource'] = fresh[0]
            print(json.dumps({'completedTurn': index+1, 'candidates': len(result.get('discovery', {}).get('candidates', [])), 'sourceCount': turn['sourceCount']}), flush=True)
        after = snapshot(ui)
        report['after'] = after
        checks = report['checks']
        checks['existingTasksPreserved'] = all(after['tasks'].get(k) == v for k, v in before['tasks'].items())
        checks['noBusinessTaskCreatedOrChanged'] = before['nonChatTasks'] == after['nonChatTasks']
        checks['existingApplicationsPreserved'] = before['applications'] == after['applications']
        checks['sameConversation'] = len({t['session'] for t in report['turns']}) == 1
        checks['realCodeBuddyReady'] = after['toolId'] == 'codebuddy' and after['aiStatus']['ready'] is True and after['aiStatus']['authorized'] is True
        ui.click('nav-discover')
        rows = ui.wait(lambda rows: any(r.get('text') == '我的来源' for r in rows), 20)
        ui.click_row(next(r for r in rows if r.get('text') == '我的来源'))
        rows = ui.wait(lambda rows: any(r.get('text') == report['addedSource']['name'] for r in rows), 25)
        ui.capture(output, 'personal-sources')
        checks['addedSourceVisibleOnPhone'] = True
        ui.click('nav-create')
        ui.wait(lambda rows: any(r.get('id') == 'creation-sessions' for r in rows), 15)
        ui.capture(output, 'final-chat')
        report['passed'] = all(checks.values())
        require(report['passed'], 'E_PRESERVATION')
    except Exception as error:
        report['passed'] = False
        report['errorCode'] = str(error) if str(error).startswith('E_') else type(error).__name__
        try:
            report['after'] = snapshot(ui)
            ui.capture(output, 'failure')
        except Exception:
            pass
        raise
    finally:
        report['endedAt'] = datetime.now(timezone.utc).isoformat()
        (output / 'receipt.json').write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
        ui.close()
    print(json.dumps({'passed': report['passed'], 'checks': report['checks']}))


if __name__ == '__main__':
    main()
