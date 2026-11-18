"""Keep a Windows host awake only while selected local soak reports are running."""
import argparse
import ctypes
import json
import os
from pathlib import Path
import time

ROOT=Path(__file__).resolve().parents[4]


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--status',type=Path,action='append',required=True)
    parser.add_argument('--max-seconds',type=int,default=10800)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args();paths=[value.resolve() for value in args.status];output=args.output.resolve()
    if os.name!='nt' or not 1<=args.max_seconds<=14400 or any(
        not value.is_relative_to((ROOT/'local').resolve()) for value in [*paths,output]):
        raise SystemExit('E_HOST_AWAKE_CONFIG')
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.SetThreadExecutionState.argtypes=[ctypes.c_uint32]
    kernel.SetThreadExecutionState.restype=ctypes.c_uint32
    output.parent.mkdir(parents=True,exist_ok=True)
    started=time.monotonic();requested=False;reason='time_limit'
    try:
        requested=bool(kernel.SetThreadExecutionState(0x80000001)) # CONTINUOUS | SYSTEM_REQUIRED
        if not requested:raise RuntimeError('E_HOST_AWAKE_REQUEST')
        output.write_text(json.dumps({'status':'active','temporarySystemRequest':True,
            'displayRequest':False,'powerPlanChanged':False,'maxSeconds':args.max_seconds})+'\n',encoding='utf-8')
        while time.monotonic()-started<args.max_seconds:
            active=False
            for path in paths:
                try:active|=json.loads(path.read_text(encoding='utf-8-sig'))['status'] in ('running','starting')
                except (OSError,ValueError,KeyError):active=True
            if not active:reason='tests_finished';break
            time.sleep(min(15,max(0,args.max_seconds-(time.monotonic()-started))))
    finally:
        released=bool(kernel.SetThreadExecutionState(0x80000000)) if requested else False
        output.write_text(json.dumps({'status':'released' if released else 'not_active',
            'temporarySystemRequest':requested,'displayRequest':False,'powerPlanChanged':False,
            'elapsedSeconds':round(time.monotonic()-started,1),'reason':reason})+'\n',encoding='utf-8')


if __name__=='__main__':main()
