"""Exercise the generated focus timer on one explicitly selected physical device."""
import argparse
import json
from pathlib import Path
import re
import sys
import time

from phone_ui_smoke import SshTargetUi, TargetUi, output_directory, text_rows


def timer(rows):
    value = next((text for text in text_rows(rows) if re.fullmatch(r'\d{2}:\d{2}', text)), None)
    if value is None:
        raise RuntimeError('E_TIMER_DISPLAY')
    return value


def click(device, text):
    row = next((row for row in device.layout() if row.get('text') == text), None)
    if row is None:
        raise RuntimeError('E_TIMER_CONTROL')
    numbers = [int(value) for value in re.findall(r'\d+', row.get('bounds', ''))]
    if len(numbers) != 4:
        raise RuntimeError('E_TIMER_BOUNDS')
    left, top, right, bottom = numbers
    device.shell(f'uitest uiInput click {(left+right)//2} {(top+bottom)//2}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    transport = parser.add_mutually_exclusive_group(required=True)
    transport.add_argument('--ssh-node', action='store_true')
    transport.add_argument('--hdc')
    parser.add_argument('--target', required=True)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--start-label', default='开始',
                        help='Exact initial start-button label in the generated app')
    parser.add_argument('--check-duration-options', action='store_true',
                        help='Check five- and twenty-five-minute options without waiting for completion')
    parser.add_argument('--complete-five-minute', action='store_true',
                        help='Exercise the real five-minute option through completion')
    args = parser.parse_args()
    output = output_directory(args.output)
    device = SshTargetUi(args.target) if args.ssh_node else TargetUi(args.hdc, args.target)
    try:
        if timer(device.layout()) != '25:00':
            raise RuntimeError('E_TIMER_INITIAL')
        click(device, args.start_label)
        device.wait(lambda rows: timer(rows) != '25:00', 10)
        running = timer(device.capture(output, 'running'))
        if running >= '25:00':
            raise RuntimeError('E_TIMER_COUNTDOWN')
        click(device, '暂停')
        paused = timer(device.layout())
        time.sleep(2)
        if timer(device.capture(output, 'paused')) != paused:
            raise RuntimeError('E_TIMER_PAUSE')
        click(device, '重置')
        if timer(device.capture(output, 'reset')) != '25:00':
            raise RuntimeError('E_TIMER_RESET')
        completed = False
        options_checked = False
        if args.check_duration_options or args.complete_five_minute:
            click(device, '5 分钟')
            if timer(device.capture(output, 'five-minute-option')) != '05:00':
                raise RuntimeError('E_TIMER_OPTION')
            options_checked = True
        if args.complete_five_minute:
            click(device, args.start_label)
            beginning = time.monotonic()
            deadline = beginning + 330
            while time.monotonic() < deadline:
                rows = device.layout()
                if timer(rows) == '00:00':
                    if time.monotonic() - beginning < 290 or not any('完成' in t for t in text_rows(rows)):
                        raise RuntimeError('E_TIMER_COMPLETION')
                    device.capture(output, 'completed-five-minute')
                    completed = True
                    break
                (output / 'progress.json').write_text(json.dumps({
                    'elapsedSeconds': round(time.monotonic()-beginning), 'remaining': timer(rows)
                }), encoding='utf-8')
                time.sleep(5)
            if not completed:
                raise RuntimeError('E_TIMER_COMPLETION_TIMEOUT')
        if options_checked:
            click(device, '25 分钟')
            if timer(device.capture(output, 'twenty-five-minute-option')) != '25:00':
                raise RuntimeError('E_TIMER_OPTION')
        (output / 'result.json').write_text(json.dumps({
            'status': 'passed', 'start': True, 'countdown': True,
            'pause': True, 'reset': True, 'completionAtZero': completed,
            'durationOptions': options_checked
        }, indent=2) + '\n', encoding='utf-8')
        print('PASS: timer start, countdown, pause and reset; five-minute completion=' + str(completed))
    finally:
        device.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        code = str(error)
        if not re.fullmatch(r'E_[A-Z0-9_]+', code):
            code = 'E_FOCUS_SMOKE'
        print(code + ': 请恢复快递员连接，再核对计时器界面。', file=sys.stderr)
        raise SystemExit(1)
