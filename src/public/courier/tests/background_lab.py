"""Prepare an unsigned, standalone background-task observation project."""
import argparse
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
COURIER = ROOT / 'src' / 'public' / 'courier'
FIXTURE = Path(__file__).parent / 'fixtures' / 'background_lab'
WORKSPACES = ROOT / 'local' / 'workspaces'
BUNDLE = 'com.harmonyfactory.backgroundlab'
PUBLIC_FILES = ('hvigorfile.ts', 'hvigor/hvigor-config.json5', 'oh-package.json5',
                'entry/hvigorfile.ts', 'entry/oh-package.json5', 'entry/obfuscation-rules.txt',
                'AppScope/resources/base/media/app_icon.png',
                'entry/src/main/resources/base/media/app_icon.png')
FIXTURE_FILES = (
    'AppScope/app.json5', 'AppScope/resources/base/element/string.json',
    'entry/build-profile.json5', 'entry/src/main/module.json5',
    'entry/src/main/resources/base/profile/main_pages.json',
    'entry/src/main/resources/base/element/string.json',
    'entry/src/main/resources/base/element/color.json',
    'entry/src/main/ets/entryability/EntryAbility.ets',
    'entry/src/main/ets/service/Lab.ets', 'entry/src/main/ets/pages/Index.ets',
)


def validate_source(root, relative):
    current = root
    if any(part.is_symlink() for part in (current, *current.parents)):
        raise ValueError('E_LAB_SOURCE：来源包含符号链接，请恢复公开模板后重试。')
    for part in Path(relative).parts:
        current = current / part
        if current.is_symlink():
            raise ValueError('E_LAB_SOURCE：来源包含符号链接，请恢复公开模板后重试。')
    if not current.is_file():
        raise ValueError('E_LAB_SOURCE：缺少公开模板，请恢复后重试。')
    return current


def validate_fixture(root):
    allowed = {Path(name) for name in FIXTURE_FILES}
    directories = {parent for name in allowed for parent in name.parents if str(parent) != '.'}
    if any(part.is_symlink() for part in (root, *root.parents)) or not root.is_dir():
        raise ValueError('E_LAB_SOURCE：模板目录无效，请恢复后重试。')
    def walk(directory):
        for item in directory.iterdir():
            relative = item.relative_to(root)
            if item.is_symlink():
                raise ValueError('E_LAB_SOURCE：模板中不允许符号链接，请移除后重试。')
            if item.is_dir():
                if relative not in directories:
                    raise ValueError('E_LAB_SOURCE：模板存在未列入清单的内容，请检查后重试。')
                walk(item)
            elif not item.is_file() or relative not in allowed:
                raise ValueError('E_LAB_SOURCE：模板存在未列入清单的内容，请检查后重试。')
    walk(root)
    return [validate_source(root, name) for name in FIXTURE_FILES]


def prepare(output, bundle=BUNDLE, workspace_root=WORKSPACES, fixture_root=FIXTURE):
    output = Path(output).resolve()
    workspace_root = Path(workspace_root).resolve()
    if bundle != BUNDLE:
        raise ValueError('E_LAB_BUNDLE：只允许独立实验应用包名，请使用默认包名。')
    if output == workspace_root or workspace_root not in output.parents:
        raise ValueError('E_LAB_PATH：输出必须是 local/workspaces 下的新目录。')
    if output.exists():
        raise ValueError('E_LAB_EXISTS：输出目录已存在，请选择新的目录。')
    public_sources = [validate_source(COURIER, name) for name in PUBLIC_FILES]
    build_profile = validate_source(COURIER, 'build-profile.example.json5')
    fixture_root = Path(fixture_root)
    fixture_sources = validate_fixture(fixture_root)
    output.mkdir(parents=True, exist_ok=False)
    for relative, source in zip(PUBLIC_FILES, public_sources):
        target = output / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    for relative, source in zip(FIXTURE_FILES, fixture_sources):
        target = output / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    shutil.copyfile(build_profile, output / 'build-profile.json5')
    return output


def main():
    parser = argparse.ArgumentParser(description='生成独立、未签名的后台任务实验工程')
    parser.add_argument('command', choices=['prepare'])
    parser.add_argument('--output', type=Path, default=WORKSPACES / 'background-lab')
    parser.add_argument('--bundle', default=BUNDLE)
    args = parser.parse_args()
    try:
        output = prepare(args.output, args.bundle)
    except (ValueError, OSError) as error:
        print(str(error) if isinstance(error, ValueError) else 'E_LAB_PREPARE：生成失败，请检查输出目录和文件权限后重试。')
        return 1
    print('LAB_PREPARED：已生成独立未签名工程。下一步使用官方 DevEco CLI 单独配置获授权的实验签名及 ACL。')
    print('工程目录：' + str(output))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
