"""Explicit Windows sharing-conflict smoke test in an isolated TaskStore."""
import argparse
import ctypes
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[4]

NODE = r"""
const fs = require('node:fs');
const { TaskStore } = require(process.argv[1]);
const store = new TaskStore(process.argv[2]);
const task = store.create({ownerId:'fixture-owner',deviceId:'fixture-device',requestId:'fixture-request',text:'sharing test',kind:'chat'}).task;
const rename = fs.renameSync;
let sharingConflicts = 0;
fs.renameSync = function(...args) {
  try { return rename.apply(this,args); }
  catch(error) { if(['EPERM','EACCES','EBUSY'].includes(error.code))sharingConflicts++; throw error; }
};
console.log('READY');
process.stdin.once('data', () => {
  try {
    const result = store.transition(task.taskId,{state:'running',stage:'preparing'});
    console.log(JSON.stringify({status:'passed',sharingConflicts,state:result.state}));
  } catch(error) {
    console.log(JSON.stringify({status:'failed',code:error.code,sharingConflicts}));
    process.exitCode=1;
  } finally { store.close(); process.stdin.destroy(); }
});
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    if os.name != 'nt' or not output.is_relative_to((ROOT/'local').resolve()):
        raise SystemExit('E_WINDOWS_SMOKE_CONFIG')
    output.parent.mkdir(parents=True, exist_ok=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32,
                                  ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p]
    kernel.CreateFileW.restype = ctypes.c_void_p
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    with tempfile.TemporaryDirectory(prefix='taskstore-sharing-') as directory:
        process = subprocess.Popen(['node','-e',NODE,str(ROOT/'src/public/foreman/src/tasks.js'),directory],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,
            creationflags=subprocess.CREATE_NO_WINDOW)
        handle = None; release = None
        try:
            if process.stdout.readline().strip() != 'READY': raise RuntimeError('E_WINDOWS_SMOKE_READY')
            # Allow readers/writers but deliberately deny FILE_SHARE_DELETE,
            # matching an external observer that temporarily blocks rename.
            handle = kernel.CreateFileW(str(Path(directory)/'tasks.json'),0x80000000,3,None,3,0,None)
            if handle in (None,ctypes.c_void_p(-1).value): raise RuntimeError('E_WINDOWS_SMOKE_HANDLE')
            release = threading.Timer(.06,kernel.CloseHandle,args=[handle]);release.start()
            process.stdin.write('GO\n');process.stdin.flush();process.stdin.close()
            line = process.stdout.readline().strip()
            process.wait(timeout=5)
            result = json.loads(line)
            if result.get('status')!='passed' or result.get('sharingConflicts',0)<1 or process.returncode:
                raise RuntimeError('E_WINDOWS_SMOKE_REPLACE')
            snapshot = json.loads((Path(directory)/'tasks.json').read_text(encoding='utf-8'))
            if snapshot['tasks'][0]['state']!='running': raise RuntimeError('E_WINDOWS_SMOKE_DURABILITY')
            result.update({'isolated':True,'realWindowsSharingHandle':True,'durableStateVerified':True})
            output.write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
            print(json.dumps(result))
        finally:
            if release: release.join()
            elif handle: kernel.CloseHandle(handle)
            if process.poll() is None: process.kill();process.wait(timeout=5)


if __name__=='__main__': main()
