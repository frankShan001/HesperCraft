"""Explicit-target Courier phone UI smoke test; importing has no device effects.

Run with ``--capture`` for a read-only screen/layout export. ``--run`` starts
Courier, submits exactly one create or improve task, checks its UI state and installed package,
then opens the generated lab app unless ``--leave-courier-open`` is set.
All evidence remains under local/.
"""

import argparse
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import time
import uuid


ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'src/public/courier/tests'))
sys.path.insert(0, str(ROOT / 'src/public/delivery'))
from ui_driver import flatten  # noqa: E402
from harmony_delivery.secure_install import _installed_identity  # noqa: E402


COURIER_BUNDLE = 'com.harmonyfactory.courier.firstconnect'
LAB_BUNDLE = 'com.harmonyfactory.personallab'
STAGE_LABELS = ('排队中', '准备工程', '生成源码', '检查文件', '构建应用',
                '修正编译问题', '校验签名', '传输安装包', '安装到手机', '核对实际版本')


class TargetUi:
    def __init__(self, hdc, target):
        if not hdc or not target or not re.fullmatch(r'[A-Za-z0-9_.:-]+', target):
            raise RuntimeError('E_HDC_TARGET_REQUIRED')
        self.hdc = hdc
        self.target = target
        self.nonce = uuid.uuid4().hex[:12]

    def run(self, *args):
        result = subprocess.run([self.hdc, '-t', self.target, *args], capture_output=True,
                                text=True, encoding='utf-8', errors='replace', timeout=30)
        if result.returncode or '[Fail]' in result.stdout:
            raise RuntimeError('E_HDC_COMMAND')
        return result.stdout

    def shell(self, command):
        return self.run('shell', command)

    def close(self):
        pass

    def _remote(self, name):
        return '/data/local/tmp/courier-ui-' + self.nonce + '-' + name

    def layout(self, output=None):
        remote = self._remote('layout.json')
        with tempfile.TemporaryDirectory(prefix='courier-ui-layout-') as directory:
            local = output or Path(directory) / 'layout.json'
            try:
                self.shell('uitest dumpLayout -p ' + remote)
                self.run('file', 'recv', remote, str(local))
                raw = json.loads(local.read_text(encoding='utf-8'))
                return list(flatten(raw))
            finally:
                try: self.shell('rm -f ' + remote)
                except RuntimeError: pass

    def screenshot(self, output):
        remote = self._remote('screen.jpeg')
        try:
            self.shell('snapshot_display -f ' + remote)
            self.run('file', 'recv', remote, str(output))
            if output.read_bytes()[:3] != b'\xff\xd8\xff':
                raise RuntimeError('E_SCREENSHOT_FORMAT')
        finally:
            try: self.shell('rm -f ' + remote)
            except RuntimeError: pass

    def capture(self, output_dir, label):
        rows = self.layout(output_dir / (label + '.layout.json'))
        self.screenshot(output_dir / (label + '.jpeg'))
        return rows

    def wait(self, predicate, timeout):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            rows = self.layout()
            if predicate(rows): return rows
            time.sleep(.75)
        raise RuntimeError('E_UI_TIMEOUT')

    def click(self, identifier):
        rows = self.layout()
        row = next((value for value in rows if value.get('id') == identifier), None)
        if not row: raise RuntimeError('E_UI_CONTROL')
        self.click_row(row)

    def click_row(self, row):
        bounds = [int(value) for value in re.findall(r'\d+', row.get('bounds', ''))]
        if len(bounds) != 4: raise RuntimeError('E_UI_BOUNDS')
        left, top, right, bottom = bounds
        self.shell(f'uitest uiInput click {(left + right) // 2} {(top + bottom) // 2}')

    def fill(self, identifier, value):
        self.click(identifier)
        self.shell('uitest uiInput keyEvent 2072 2017')
        self.shell('uitest uiInput keyEvent 2055')
        self.shell('uitest uiInput text ' + shlex.quote(value))
        self.shell('uitest uiInput keyEvent Back')


class SshTargetUi(TargetUi):
    """Use the already authorized cloud HDC host without enrolling another host."""
    def __init__(self, target):
        from harmony_delivery import ssh
        from harmony_delivery.upgrade_courier import HDC, HDC_TARGET
        if target != HDC_TARGET:
            raise RuntimeError('E_HDC_TARGET_REQUIRED')
        super().__init__(HDC, target)
        self.client = ssh.connect()

    def _command(self, args):
        from harmony_delivery.upgrade_courier import _remote_hdc, UpgradeError
        try:
            return _remote_hdc(self.client, ['-t', self.target, *args])
        except UpgradeError as error:
            raise RuntimeError(error.code) from None

    def run(self, *args):
        if len(args) == 4 and args[:2] == ('file', 'recv'):
            server = '/tmp/courier-ui-' + self.nonce + '-' + uuid.uuid4().hex
            sftp = self.client.open_sftp()
            try:
                self._command(['file', 'recv', args[2], server])
                sftp.chmod(server, 0o600)
                sftp.get(server, args[3])
                return 'received'
            finally:
                try: sftp.remove(server)
                except Exception: pass
                sftp.close()
        return self._command(args)

    def close(self):
        self.client.close()


def text_rows(rows):
    return [row.get('text', '') for row in rows if isinstance(row.get('text'), str)]


def new_reply(rows, prompt, previous_count):
    texts = text_rows(rows)
    indices = [index for index, value in enumerate(texts) if value == prompt]
    if len(indices) <= previous_count: return ''
    after_prompt = texts[indices[-1] + 1:]
    try:
        assistant = after_prompt.index('工厂助手')
    except ValueError:
        return ''
    for value in after_prompt[assistant + 1:]:
        if value and not re.fullmatch(r'\d{2}:\d{2}', value):
            return value
    return ''


def installed_identity(device, bundle):
    try:
        return _installed_identity(device.shell('bm dump -n ' + bundle), bundle)
    except Exception:
        return None


def improve_button_for_version(rows, version):
    marker = '（版本 ' + version + '）'
    role = ''
    candidates = []
    for index, row in enumerate(rows):
        value = row.get('text', '')
        if value in ('你', '工厂助手'):
            role = value
        if role != '工厂助手' or marker not in value:
            continue
        for following in rows[index + 1:]:
            text = following.get('text', '')
            if text in ('你', '工厂助手'):
                break
            if text == '修改这个应用':
                candidates.append(following)
                break
    if len(candidates) != 1:
        raise RuntimeError('E_IMPROVE_BASE_UI')
    return candidates[0]


def output_directory(path):
    root = (ROOT / 'local').resolve()
    output = path.resolve()
    if not output.is_relative_to(root):
        raise RuntimeError('E_OUTPUT_LOCAL_REQUIRED')
    output.mkdir(parents=True, exist_ok=True)
    return output


def run_task(device, args, output):
    if not args.prompt or not args.prompt.strip() or len(args.prompt) > 300:
        raise RuntimeError('E_PROMPT_REQUIRED')
    if not args.version_code or not args.version_name or args.max_wait < 1 or \
            args.courier_version_code < 1:
        raise RuntimeError('E_EXPECTED_VERSION_REQUIRED')
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+', args.courier_bundle) or \
            not re.fullmatch(r'[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)+', args.lab_bundle) or \
            not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', args.version_name) or \
            not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', args.courier_version) or \
            (args.improve_from_version and not re.fullmatch(
                r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', args.improve_from_version)):
        raise RuntimeError('E_EXPECTED_IDENTITY')
    if installed_identity(device, args.courier_bundle) != \
            (args.courier_bundle, args.courier_version_code, args.courier_version):
        raise RuntimeError('E_COURIER_VERSION')
    before = installed_identity(device, args.lab_bundle)
    if args.improve_from_version and (not before or before[2] != args.improve_from_version):
        raise RuntimeError('E_IMPROVE_BASE_VERSION')
    if before and before[1] >= args.version_code:
        raise RuntimeError('E_EXPECTED_VERSION_NOT_NEW')
    if 'success' not in device.shell(f'aa start -b {args.courier_bundle} -a EntryAbility').lower():
        raise RuntimeError('E_COURIER_START')
    device.wait(lambda rows: any(row.get('id') == 'nav-connection' for row in rows), 20)
    device.click('nav-connection')
    rows = device.layout()
    if '设备通道已连接' not in text_rows(rows):
        device.click('connect-button')
    device.wait(lambda value: '设备通道已连接' in text_rows(value) and
                '执行端在线，可以提交应用任务。' in text_rows(value), 45)
    device.capture(output, 'connected')
    device.click('nav-create')
    if args.improve_from_version:
        button = improve_button_for_version(device.layout(), args.improve_from_version)
        device.click_row(button)
        device.wait(lambda rows: any(row.get('id') == 'improve-context' for row in rows) and
                    '正在修改已安装应用' in text_rows(rows), 10)
        device.capture(output, 'improve-context')
    previous_count = text_rows(device.layout()).count(args.prompt)
    device.fill('prompt-input', args.prompt)
    device.capture(output, 'before-send')
    device.click('send-button')
    device.capture(output, 'submitted')
    deadline = time.monotonic() + args.max_wait
    observed = []
    while time.monotonic() < deadline:
        rows = device.layout()
        reply = new_reply(rows, args.prompt, previous_count)
        if reply.startswith(('未完成 · E_', '执行中断 · E_')):
            device.capture(output, 'failed')
            code = re.search(r'E_[A-Z0-9_]+', reply)
            raise RuntimeError(code.group(0) if code else 'E_TASK_FAILED')
        for stage in STAGE_LABELS:
            if reply.startswith(stage + ' ·') and stage not in observed:
                observed.append(stage)
        if '（版本 ' + args.version_name + '）' in reply and '工厂任务正在继续' not in reply:
            identity = installed_identity(device, args.lab_bundle)
            if identity != (args.lab_bundle, args.version_code, args.version_name):
                raise RuntimeError('E_INSTALLED_VERSION_MISMATCH')
            device.capture(output, 'completed')
            if not args.leave_courier_open:
                if 'success' not in device.shell(f'aa start -b {args.lab_bundle} -a EntryAbility').lower():
                    raise RuntimeError('E_LAB_START')
                time.sleep(2)
                device.capture(output, 'lab-opened')
            print('PASS: Courier task completed; installed bundle and version match' +
                  ('; Courier left open' if args.leave_courier_open else '; lab app opened'))
            print('observed_stages=' + ','.join(observed))
            print('evidence=' + str(output))
            return
        time.sleep(1)
    device.capture(output, 'timeout')
    raise RuntimeError('E_TASK_TIMEOUT')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    transport = parser.add_mutually_exclusive_group(required=True)
    transport.add_argument('--hdc', help='Local HDC executable path')
    transport.add_argument('--ssh-node', action='store_true', help='Use configured SSH node and its HDC host')
    parser.add_argument('--target', required=True, help='Exact HDC target; never auto-selected')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--capture', action='store_true', help='Read-only current screen/layout')
    mode.add_argument('--run', action='store_true', help='Submit exactly one create or improve task')
    parser.add_argument('--prompt', help='Task text for --run; not printed')
    parser.add_argument('--lab-bundle', default=LAB_BUNDLE)
    parser.add_argument('--courier-bundle', default=COURIER_BUNDLE)
    parser.add_argument('--courier-version', default='1.7.1')
    parser.add_argument('--courier-version-code', type=int, default=1000017)
    parser.add_argument('--version-code', type=int)
    parser.add_argument('--version-name')
    parser.add_argument('--improve-from-version',
                        help='Improve the installed lab app from this exact version')
    parser.add_argument('--leave-courier-open', action='store_true',
                        help='Keep Courier visible after verifying the installed lab app')
    parser.add_argument('--max-wait', type=int, default=600)
    parser.add_argument('--output', type=Path,
                        default=ROOT / 'local/generated/courier/phone-ui-smoke')
    args = parser.parse_args()
    if args.improve_from_version and not args.run:
        parser.error('--improve-from-version requires --run')
    device = None
    try:
        output = output_directory(args.output)
        device = SshTargetUi(args.target) if args.ssh_node else TargetUi(args.hdc, args.target)
        if args.capture:
            device.capture(output, 'current')
            print('PASS: screen and layout captured under ' + str(output))
        else:
            run_task(device, args, output)
    except Exception as error:
        if device and args.run:
            try: device.capture(output, 'error')
            except Exception: pass
        code = str(error)
        print(code if re.fullmatch(r'E_[A-Z0-9_]+', code) else 'E_PHONE_SMOKE',
              file=sys.stderr)
        raise SystemExit(1)
    finally:
        if device:
            device.close()


if __name__ == '__main__':
    main()
