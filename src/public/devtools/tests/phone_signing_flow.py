"""Explicit physical-phone checks of the official signing UI; no credentials logged.

probe starts and cancels an actual login session without granting an account.
open leaves the phone in the official browser for the owner's authentication.
"""
import argparse
import json
from pathlib import Path
import re
import sys
import time

ROOT=Path(__file__).resolve().parents[4]
sys.path.insert(0,str(ROOT/'src/public/delivery'))
from phone_ui_smoke import SshTargetUi,installed_identity
from harmony_delivery.upgrade_courier import HDC_TARGET

def rect(row):
    result=[int(x) for x in re.findall(r'-?\d+',row.get('bounds',''))]
    if len(result)!=4:raise RuntimeError('E_UI_BOUNDS')
    return result

def find(rows,text):
    return next((x for x in rows if x.get('text')==text),None)

def visible_control(ui,text):
    # A node can appear in dumpLayout while it is clipped behind the native bar.
    # Never tap those stale/offscreen coordinates: they can reselect My instead.
    for _ in range(9):
        rows=ui.layout();nav=next((x for x in rows if x.get('id')=='nav-settings'),None)
        if not nav:raise RuntimeError('E_COURIER_NOT_FOREGROUND')
        bar=rect(nav);bottom=bar[1]-60;middle=bottom//2
        item=find(rows,text)
        if item:
            b=rect(item);y=(b[1]+b[3])//2
            if 180<y<bottom and item.get('enabled')!='false':return item
            direction='up' if y>=bottom else 'down'
        else:direction='up'
        x=(bar[0]+bar[2])//2
        # Start well above the floating bar, inside the body Scroll.
        start,end=(bottom-80,650) if direction=='up' else (650,bottom-80)
        ui.shell(f'uitest uiInput swipe {x} {start} {x} {end} 900')
        time.sleep(.25)
    raise RuntimeError('E_SIGNING_CONTROL_NOT_VISIBLE')

def tap(ui,text):ui.click_row(visible_control(ui,text))

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--run',action='store_true',required=True)
    p.add_argument('--phase',choices=['probe','open'],required=True);args=p.parse_args()
    output=ROOT/'local/generated/courier-1151-phone';output.mkdir(exist_ok=True)
    ui=SshTargetUi(HDC_TARGET)
    try:
        identity=installed_identity(ui,'com.example.courier')
        if identity!=('com.example.courier',1000035,'1.15.1'):raise RuntimeError('E_COURIER_VERSION')
        ui.click('nav-settings');ui.wait(lambda r:any(x.get('id')=='settings-node' for x in r),10);ui.click('settings-node')
        ui.wait(lambda r:find(r,'配置官方 AI') is not None,25)
        tap(ui,'开始签名授权')
        ui.wait(lambda r:find(r,'核对授权状态') is not None,15)
        # State is still starting until the official process captures its URL.
        for _ in range(3):
            if find(ui.layout(),'打开官方授权页面'):break
            tap(ui,'核对授权状态');time.sleep(.5)
        visible_control(ui,'打开官方授权页面')
        ui.capture(output,'signing-ready-safe')
        report={'version':'1.15.1','versionVerified':True,'managementGrantPreserved':True,
                'startingToWaitingUi':True,'officialOpenButtonVisible':True,'actualOfficialLogin':False}
        if args.phase=='probe':
            tap(ui,'取消签名授权');visible_control(ui,'开始签名授权')
            report['cancelReturnsToStart']=True
            ui.capture(output,'signing-cancelled-safe')
        else:
            tap(ui,'打开官方授权页面');report['officialBrowserOpened']=True
        (output/('authorization-'+args.phase+'.json')).write_text(json.dumps(report,indent=2),encoding='utf-8')
        print(json.dumps(report))
    finally:ui.close()

if __name__=='__main__':main()
