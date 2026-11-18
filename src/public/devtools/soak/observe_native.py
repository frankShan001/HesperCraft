"""Read-only memory samples for an explicitly selected emulator test app."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import time

ROOT = Path(__file__).resolve().parents[4]
BUNDLE = 'com.harmonyfactory.personallab'


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hdc',required=True)
    parser.add_argument('--target',required=True)
    parser.add_argument('--seconds',type=int,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args();output=args.output.resolve()
    if not output.is_relative_to((ROOT/'local/soak').resolve()) or args.seconds<1:
        raise SystemExit('E_NATIVE_OBSERVE_SCOPE')
    def shell(command):
        value=subprocess.run([args.hdc,'-t',args.target,'shell',command],capture_output=True,
            text=True,encoding='utf-8',errors='replace',timeout=15)
        if value.returncode or '[Fail]' in value.stdout:raise RuntimeError('E_NATIVE_OBSERVE_HDC')
        return value.stdout.strip()
    if shell('param get const.product.model')!='emulator':raise SystemExit('E_NATIVE_OBSERVE_DEVICE')
    output.parent.mkdir(parents=True,exist_ok=True)
    if output.exists():raise SystemExit('E_NATIVE_OBSERVE_EXISTS')
    started=time.monotonic();prior=None;samples=[];changes=0;errors=0
    while time.monotonic()-started<args.seconds:
        try:
            pid=shell('pidof '+BUNDLE)
            if not re.fullmatch(r'[0-9]+',pid):raise RuntimeError('E_NATIVE_OBSERVE_PROCESS')
            if prior is not None and prior!=pid:changes+=1
            prior=pid
            fields={line.split(':')[0]:line.split(':',1)[1].strip()
                    for line in shell('/bin/cat /proc/'+pid+'/status').splitlines() if ':' in line}
            samples.append({'elapsedSeconds':round(time.monotonic()-started,1),
                'rssKiB':int(fields['VmRSS'].split()[0]),
                'highWaterKiB':int(fields['VmHWM'].split()[0]),'threads':int(fields['Threads'])})
        except Exception:errors+=1
        report={'status':'running','device':'emulator','readOnly':True,'processChanges':changes,
                'errors':errors,'elapsedSeconds':round(time.monotonic()-started,1),'samples':samples}
        temporary=output.with_suffix('.tmp')
        temporary.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8');temporary.replace(output)
        time.sleep(min(30,max(0,args.seconds-(time.monotonic()-started))))
    report['status']='completed';report['elapsedSeconds']=round(time.monotonic()-started,1)
    temporary.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8');temporary.replace(output)


if __name__=='__main__':main()
