"""Prepare a separate first-connect Courier identity on an owner's cloud node.

Input and output are bounded JSON on stdin/stdout. No production Courier signing
configuration or private key is read, copied, or used by this module.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import zipfile
from urllib.parse import urlsplit

from .agc_http import AGCError
from .project import read_json5

BUNDLE = 'com.harmonyfactory.courier.firstconnect'
BACKGROUND_ACL = 'ohos.permission.KEEP_BACKGROUND_RUNNING_SYSTEM'
_APP = re.compile(r'app-[a-f0-9]{16}\Z')
_SOURCE_FILES = (
    'AppScope/app.json5', 'entry/build-profile.json5', 'entry/hvigorfile.ts',
    'entry/oh-package.json5', 'entry/obfuscation-rules.txt',
    'hvigor/hvigor-config.json5', 'hvigorfile.ts', 'oh-package.json5',
    'official-version.json', 'scripts/package-gate.cjs', 'scripts/package_gate.py',
)
_SOURCE_TREES = ('AppScope/resources','entry/src')
_PRODUCTION = ('119.3.238.58', 'com.example.courier')


def _fail(code):
    raise AGCError(code)


def _artifact_digest(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


def _private_path(value):
    p = Path(value)
    if not p.is_absolute() or any(item.is_symlink() for item in (p, *p.parents)):
        _fail('E_FIRST_COURIER_PATH')
    return p


def _source_file(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_nlink != 1 or path.stat().st_size > 4*1024*1024:
        _fail('E_FIRST_COURIER_SOURCE')
    return path.read_bytes()


def _descriptor(value):
    if not isinstance(value, dict) or set(value) != {'version','kind','nodeId','name','apiBase','consoleUrl','relay'}:
        _fail('E_FIRST_COURIER_DESCRIPTOR')
    relay = value['relay']
    if (value['version'] != 1 or value['kind'] != 'harmony-node' or
        not isinstance(relay, dict) or set(relay) != {'host','port','serverName','caPem','certSha256'} or
        not isinstance(relay['host'], str) or not re.fullmatch(r'[A-Za-z0-9.-]{1,253}', relay['host']) or
        type(relay['port']) is not int or not 1 <= relay['port'] <= 65535 or
        not isinstance(relay['serverName'], str) or not re.fullmatch(r'[A-Za-z0-9.-]{1,253}', relay['serverName']) or
        not isinstance(relay['caPem'], str) or not relay['caPem'].startswith('-----BEGIN CERTIFICATE-----\n') or
        not relay['caPem'].rstrip().endswith('-----END CERTIFICATE-----') or
        len(relay['caPem']) > 8192 or not re.fullmatch(r'[a-f0-9]{64}', relay['certSha256'])):
        _fail('E_FIRST_COURIER_DESCRIPTOR')
    for key, suffix in (('apiBase','/console/api/v1'),('consoleUrl','/console/')):
        url = value[key]
        try: parsed = urlsplit(url)
        except Exception: _fail('E_FIRST_COURIER_DESCRIPTOR')
        if (not isinstance(url,str) or parsed.scheme != 'https' or parsed.username or parsed.password or
            parsed.hostname != relay['host'] or parsed.path != suffix or parsed.query or parsed.fragment or
            parsed.port not in (None,443,9443)):
            _fail('E_FIRST_COURIER_DESCRIPTOR')
    if any(marker in json.dumps(value) for marker in _PRODUCTION):
        _fail('E_FIRST_COURIER_PRODUCTION')
    return value


def _copy_source(source, project):
    source = _private_path(source)
    if not source.is_dir(): _fail('E_FIRST_COURIER_SOURCE')
    for rel in _SOURCE_FILES:
        src = source / rel
        data = _source_file(src)
        dest = project / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    for rel in _SOURCE_TREES:
        src = source / rel
        if src.is_symlink() or not src.is_dir(): _fail('E_FIRST_COURIER_SOURCE')
        for base, dirs, files in os.walk(src, followlinks=False):
            base = Path(base)
            if any((base/name).is_symlink() for name in dirs+files): _fail('E_FIRST_COURIER_SOURCE')
            dirs[:] = [name for name in dirs if name not in ('build','node_modules','.hvigor','.certs')]
            for name in files:
                item = base/name
                relative = item.relative_to(source)
                if relative.as_posix() == 'entry/src/main/resources/rawfile/relay-trust.json':
                    continue
                if name.lower().endswith(('.p12','.p7b','.pem','.key','.jks')): _fail('E_FIRST_COURIER_SOURCE')
                target = project/relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(_source_file(item))


def workshop_bundle(app_id):
    if not _APP.fullmatch(app_id):
        _fail('E_FIRST_COURIER_INPUT')
    return 'com.harmonyfactory.courier.n' + app_id[4:]


def project_bundle(project):
    bundle = read_json5(Path(project)/'AppScope/app.json5')['app']['bundleName']
    if bundle not in (BUNDLE, workshop_bundle(Path(project).name)):
        _fail('E_FIRST_COURIER_IDENTITY')
    return bundle


def stage(source, workspace_root, descriptor, app_id=None, workshop=False):
    """Copy only public Courier sources into a fresh runtime workspace."""
    descriptor = _descriptor(descriptor)
    workspace = _private_path(workspace_root)
    if not workspace.is_dir(): _fail('E_FIRST_COURIER_PATH')
    app_id = app_id or 'app-'+secrets.token_hex(8)
    if not _APP.fullmatch(app_id): _fail('E_FIRST_COURIER_INPUT')
    apps = workspace/'apps'
    apps.mkdir(mode=0o700, exist_ok=True)
    destination = apps/app_id
    relay = descriptor['relay']
    trust = {'version':2,'host':relay['host'],'port':relay['port'],'serverName':relay['serverName'],
             'ca':relay['caPem'],'serverCertSha256':relay['certSha256']}
    if workshop and destination.exists():
        # Recovery after staging finished but before the administrator recorded the path.
        FirstCourierSigningService(destination,None,workspace_root=workspace,node='unused')._lab(unsigned=True)
        saved = json.loads(_source_file(destination/'entry/src/main/resources/rawfile/relay-trust.json'))
        if saved != trust or project_bundle(destination) != workshop_bundle(app_id):
            _fail('E_FIRST_COURIER_EXISTS')
        return {'status':'staged','appId':app_id,'bundleName':workshop_bundle(app_id),'project':str(destination)}
    if workshop:
        project = Path(tempfile.mkdtemp(prefix='.stage-',dir=apps))
    else:
        project = destination
        try: project.mkdir(mode=0o700)
        except FileExistsError: _fail('E_FIRST_COURIER_EXISTS')
    try:
        _copy_source(source, project)
        app = read_json5(project/'AppScope/app.json5')
        if app.get('app',{}).get('bundleName') != BUNDLE: _fail('E_FIRST_COURIER_SOURCE')
        bundle = workshop_bundle(app_id) if workshop else BUNDLE
        app['app']['bundleName'] = bundle
        (project/'AppScope/app.json5').write_text(json.dumps(app,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        example = _source_file(Path(source)/'build-profile.example.json5')
        profile = json.loads(example)
        if profile.get('app',{}).get('signingConfigs') != [] or profile['app']['products'][0].get('signingConfig'):
            _fail('E_FIRST_COURIER_SOURCE')
        (project/'build-profile.json5').write_text(json.dumps(profile,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        node = project/'entry/src/main/ets/model/NodeManagement.ts'
        text = node.read_text(encoding='utf-8')
        for const, value in (('NODE_API_BASE',descriptor['apiBase']),('NODE_CONSOLE_URL',descriptor['consoleUrl'])):
            text, count = re.subn(r"(export const "+const+r": string = ')[^']+(';)",
                                  lambda m: m.group(1)+value+m.group(2), text)
            if count != 1: _fail('E_FIRST_COURIER_SOURCE')
        node.write_text(text,encoding='utf-8')
        for relative, key in (('AppScope/resources/base/element/string.json','app_name'),
                              ('entry/src/main/resources/base/element/string.json','EntryAbility_label')):
            string_file=project/relative
            strings=json.loads(string_file.read_text(encoding='utf-8'))
            matches=[item for item in strings.get('string',[]) if item.get('name')==key]
            if len(matches)!=1: _fail('E_FIRST_COURIER_SOURCE')
            matches[0]['value']='快递员' if workshop else '快递员·首连验证'
            string_file.write_text(json.dumps(strings,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        (project/'entry/src/main/resources/rawfile/relay-trust.json').write_text(
            json.dumps(trust,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        definition = {'version':1,'appId':app_id,'bundleName':bundle,'name':'Courier First Connect',
                      'createdAt':'2026-11-06T00:00:00Z'}
        (project/'app-definition.json').write_text(json.dumps(definition,indent=2)+'\n',encoding='utf-8')
        for file in project.rglob('*'):
            if file.is_file() and any(marker.encode() in file.read_bytes() for marker in _PRODUCTION):
                _fail('E_FIRST_COURIER_PRODUCTION')
        for base, dirs, files in os.walk(project):
            for name in dirs: (Path(base)/name).chmod(0o700)
            for name in files: (Path(base)/name).chmod(0o600)
        if workshop:
            project.rename(destination)
        return {'status':'staged','appId':app_id,'bundleName':bundle,'project':str(destination)}
    except Exception:
        shutil.rmtree(project)
        raise


class FirstCourierSigningService:
    """Narrow validator used by the existing AGC durable identity state machine."""
    def __init__(self, project, deveco_home, *, workspace_root, node):
        self.project=Path(project)
        self.workspace_root=Path(workspace_root)

    def _lab(self, *, unsigned):
        from .agc_http import AGCError
        project=self.project
        if (not _APP.fullmatch(project.name) or project.parent != self.workspace_root/'apps' or
            any(p.is_symlink() for p in (project,*project.parents))):
            raise AGCError('E_SIGNING_PROJECT')
        definition=read_json5(project/'app-definition.json')
        app=read_json5(project/'AppScope/app.json5')
        config=read_json5(project/'build-profile.json5')
        if (definition.get('appId')!=project.name or definition.get('bundleName')!=project_bundle(project) or
            definition.get('name')!='Courier First Connect' or app.get('app',{}).get('bundleName')!=definition.get('bundleName') or
            config.get('app',{}).get('products',[{}])[0].get('name')!='default' or
            (unsigned and (config['app'].get('signingConfigs') or config['app']['products'][0].get('signingConfig')))):
            raise AGCError('E_SIGNING_PROJECT')
        return project, config


def prepare(project, workspace_root, private_root, config_path, deveco_home, device_udid,
            *, recover_only=False, client=None):
    """Use fresh AGC credentials but never a Courier production signing identity."""
    from .agc_cli import _read_config, _device_allowed
    from .agc import prepare as agc_prepare, recover as agc_recover
    project=_private_path(project); workspace=_private_path(workspace_root)
    private=_private_path(private_root)
    if project.parent != workspace/'apps' or not _APP.fullmatch(project.name):
        _fail('E_FIRST_COURIER_PATH')
    FirstCourierSigningService(project,deveco_home,workspace_root=workspace,node='unused')._lab(unsigned=False)
    config=_read_config(str(config_path))
    bundle=project_bundle(project)
    common=dict(project=str(project),app_id=project.name,bundle_name=bundle,
                project_id=config['projectId'],device_udid=device_udid,deveco_home=deveco_home,
                private_root=str(private),workspace_root=str(workspace),
                client_id=config['clientId'],validator_factory=FirstCourierSigningService,required_bundle=bundle,
                required_acls=(BACKGROUND_ACL,) if bundle == BUNDLE else (),source={'kind':'courier'})
    if recover_only: return agc_recover(**common)
    return agc_prepare(**common,client_secret=config['clientSecret'],
        encryption_config_dir=str(private/'crypto'),client=client,
        allow_device_registration=_device_allowed(config,device_udid))


def _official_verify(hap, deveco_home, java_home, bundle, udid):
    """SDK signature/profile verification and independent package metadata read."""
    from ..sdk_layout import sdk_layout
    from .upgrade import _profile
    layout=sdk_layout(deveco_home,required=('sign','unpack'))
    java,sign,unpack=Path(java_home)/'bin/java',layout['sign'],layout['unpack']
    def run(jar, args, cwd):
        done=subprocess.run([str(java),'-jar',str(jar),*map(str,args)],cwd=cwd,
                            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,timeout=120,check=False)
        if done.returncode: _fail('E_FIRST_COURIER_VERIFY')
    with tempfile.TemporaryDirectory(prefix='first-courier-verify-') as folder:
        temp=Path(folder)
        chain=temp/'chain.cer'; profile=temp/'profile.p7b'
        run(sign,['verify-app','-inFile',hap,'-outCertChain',chain,'-outProfile',profile],temp)
        profile_json=temp/'profile.json'
        run(sign,['verify-profile','-inFile',profile,'-outFile',profile_json],temp)
        raw=profile_json.read_bytes()
        if len(raw)>2*1024*1024: _fail('E_FIRST_COURIER_VERIFY')
        value=_profile(json.loads(raw.decode('utf-8')))
        if bundle == BUNDLE and BACKGROUND_ACL not in value.get('acls',{}).get('allowed-acls',[]):
            _fail('E_FIRST_COURIER_BACKGROUND_ACL')
        if (value.get('type')!='debug' or value.get('bundle-info',{}).get('bundle-name')!=bundle or
            udid.lower() not in [str(item).lower() for item in value.get('debug-info',{}).get('device-ids',[])]):
            _fail('E_FIRST_COURIER_IDENTITY')
        unpacked=temp/'unpacked'
        run(unpack,['--mode','hap','--hap-path',hap,'--out-path',unpacked],temp)
        pack=json.loads((unpacked/'pack.info').read_text(encoding='utf-8'))
        module=json.loads((unpacked/'module.json').read_text(encoding='utf-8'))['module']
        if bundle == BUNDLE and (not any(p.get('name')==BACKGROUND_ACL for p in module.get('requestPermissions',[]) if isinstance(p,dict)) or
            not any('taskKeeping' in ability.get('backgroundModes',[]) for ability in module.get('abilities',[]) if isinstance(ability,dict))):
            _fail('E_FIRST_COURIER_BACKGROUND_ACL')
        app=pack['summary']['app']
        version=app['version']
        if (app.get('bundleName')!=bundle or type(version.get('code')) is not int or version['code']<1 or
            not isinstance(version.get('name'),str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}',version['name'])):
            _fail('E_FIRST_COURIER_IDENTITY')
        return version['name'],version['code']


def warmup(project, workspace_root, deveco_home, node_executable, java_home, home):
    """Compile the isolated Courier before a phone UDID or AGC identity exists."""
    from ..sdk_layout import sdk_layout
    project=_private_path(project); root=_private_path(workspace_root)
    node=_private_path(node_executable); java_home=_private_path(java_home); home=_private_path(home)
    if (project.parent!=root/'apps' or not node.is_file() or not home.is_dir() or
        not (java_home/'bin/java').is_file()): _fail('E_FIRST_COURIER_PATH')
    FirstCourierSigningService(project,deveco_home,workspace_root=root,node='unused')._lab(unsigned=True)
    layout=sdk_layout(deveco_home,required=('hvigor',))
    env={'PATH':str(node.parent)+os.pathsep+str(java_home/'bin')+os.pathsep+os.environ.get('PATH',''),
         'HOME':str(home),'JAVA_HOME':str(java_home),'DEVECO_HOME':str(deveco_home),
         'DEVECO_SDK_HOME':str(Path(deveco_home)/'sdk'),'LANG':'C.UTF-8','npm_config_offline':'true'}
    done=subprocess.run([str(node),str(layout['hvigor']),'assembleHap','--mode','module',
                         '-p','product=default','--no-daemon'],cwd=project,env=env,
                        stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,timeout=900,check=False)
    output=project/'entry/build/default/outputs/default/entry-default-unsigned.hap'
    signed=project/'entry/build/default/outputs/default/entry-default-signed.hap'
    if (done.returncode or signed.exists() or output.is_symlink() or not output.is_file() or
        output.stat().st_nlink!=1 or output.stat().st_size<22):
        _fail('E_FIRST_COURIER_WARMUP')
    _verify_packaged_trust(project, output)
    return {'status':'unsigned_ready','bundleName':project_bundle(project),'bytes':output.stat().st_size,
            'sha256':_artifact_digest(output)}


def _verify_packaged_trust(project, hap):
    try:
        expected = _source_file(Path(project)/'entry/src/main/resources/rawfile/relay-trust.json')
        if not 0 < len(expected) <= 16384:
            raise ValueError()
        with zipfile.ZipFile(hap) as archive:
            name = 'resources/rawfile/relay-trust.json'
            if archive.namelist().count(name) != 1 or archive.getinfo(name).file_size > 16384 or archive.read(name) != expected:
                raise ValueError()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile):
        _fail('E_FIRST_COURIER_TRUST')


def build(project, workspace_root, private_root, config_path, deveco_home, node_executable,
          java_home, home, device_udid):
    """Build once from the prepared identity and write a verified artifact receipt."""
    from ..sdk_layout import sdk_layout
    project=_private_path(project)
    root=_private_path(workspace_root)
    home=_private_path(home)
    private=_private_path(private_root)
    node=_private_path(node_executable)
    java_home=_private_path(java_home)
    if (project.parent!=root/'apps' or not home.is_dir() or not node.is_file() or
        not (java_home/'bin/java').is_file()): _fail('E_FIRST_COURIER_PATH')
    if prepare(project,root,private,config_path,deveco_home,device_udid,recover_only=True).get('status')!='prepared':
        _fail('E_FIRST_COURIER_NOT_PREPARED')
    FirstCourierSigningService(project,deveco_home,workspace_root=root,node='unused')._lab(unsigned=False)
    layout=sdk_layout(deveco_home,required=('hvigor','sign','unpack'))
    output=project/'entry/build/default/outputs/default/entry-default-signed.hap'
    if not output.exists():
        env={'PATH':str(node.parent)+os.pathsep+str(java_home/'bin')+os.pathsep+os.environ.get('PATH',''),
             'HOME':str(home),'JAVA_HOME':str(java_home),'DEVECO_HOME':str(deveco_home),
             'DEVECO_SDK_HOME':str(Path(deveco_home)/'sdk'),'LANG':'C.UTF-8',
             'npm_config_offline':'true'}
        done=subprocess.run([str(node),str(layout['hvigor']),'assembleHap','--mode','module',
                             '-p','product=default','--no-daemon'],cwd=project,env=env,
                            stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,timeout=900,check=False)
        if done.returncode: _fail('E_FIRST_COURIER_BUILD')
    if (output.is_symlink() or not output.is_file() or output.stat().st_nlink!=1 or
        output.stat().st_size<22): _fail('E_FIRST_COURIER_ARTIFACT')
    _verify_packaged_trust(project, output)
    bundle=project_bundle(project)
    version_name,version_code=_official_verify(output,deveco_home,java_home,bundle,device_udid)
    digest=_artifact_digest(output)
    receipt={'path':str(output),'bundleName':bundle,'versionCode':version_code,
             'versionName':version_name,'sha256':digest,
             'deviceUdIDHash':hashlib.sha256(device_udid.lower().encode()).hexdigest(),
             'verified':True}
    artifact=project/'artifact.json'
    if artifact.exists():
        if json.loads(artifact.read_text(encoding='utf-8'))!=receipt:
            _fail('E_FIRST_COURIER_ARTIFACT_CONFLICT')
    else:
        with artifact.open('x',encoding='utf-8') as stream:
            os.chmod(artifact,0o600)
            stream.write(json.dumps(receipt,ensure_ascii=False,separators=(',',':'))+'\n')
            stream.flush();os.fsync(stream.fileno())
    return receipt


def main():
    try:
        raw=sys.stdin.buffer.read(32769)
        if len(raw)>32768: _fail('E_FIRST_COURIER_INPUT')
        value=json.loads(raw)
        if not isinstance(value,dict): _fail('E_FIRST_COURIER_INPUT')
        op=value.get('op')
        if op=='stage' and set(value)<= {'op','source','workspaceRoot','descriptor','appId','workshop'} and {'source','workspaceRoot','descriptor'}<=set(value):
            if type(value.get('workshop', False)) is not bool: _fail('E_FIRST_COURIER_INPUT')
            result=stage(value['source'],value['workspaceRoot'],value['descriptor'],value.get('appId'),value.get('workshop',False))
        elif op in ('prepare','recover') and set(value)=={'op','project','workspaceRoot','privateRoot','configPath','devecoHome','deviceUdid'}:
            result=prepare(value['project'],value['workspaceRoot'],value['privateRoot'],value['configPath'],
                           value['devecoHome'],value['deviceUdid'],recover_only=op=='recover')
        elif op=='build' and set(value)=={'op','project','workspaceRoot','privateRoot','configPath','devecoHome',
                                          'nodeExecutable','javaHome','home','deviceUdid'}:
            result=build(value['project'],value['workspaceRoot'],value['privateRoot'],value['configPath'],
                         value['devecoHome'],value['nodeExecutable'],value['javaHome'],value['home'],value['deviceUdid'])
        elif op=='warmup' and set(value)=={'op','project','workspaceRoot','devecoHome','nodeExecutable','javaHome','home'}:
            result=warmup(value['project'],value['workspaceRoot'],value['devecoHome'],
                          value['nodeExecutable'],value['javaHome'],value['home'])
        else: _fail('E_FIRST_COURIER_INPUT')
        print(json.dumps({'ok':True,'data':result},ensure_ascii=False,separators=(',',':')))
        return 0
    except AGCError as error:
        print(json.dumps({'ok':False,'code':error.code},separators=(',',':')))
    except Exception:
        print('{"ok":false,"code":"E_FIRST_COURIER_INPUT"}')
    return 1


if __name__=='__main__': sys.exit(main())
