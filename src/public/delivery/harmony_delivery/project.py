"""Application project inputs and delivery-owned generated data."""
import os
from pathlib import Path

from .config import WORKSPACE_ROOT

SOURCE_DIRS = {'AppScope', 'entry', 'hvigor', 'certs', 'material'}
SOURCE_FILES = {'build-profile.json5', 'hvigorfile.ts', 'oh-package.json5', 'oh-package-lock.json5'}
EXCLUDED_DIRS = {'build', '.git', '.idea', 'oh_modules', '.hvigor', '__pycache__'}
PROJECTS = {
    'courier': WORKSPACE_ROOT / 'src/public/courier',
    'dice': WORKSPACE_ROOT / 'src/public/examples/dice',
    'signing-demo': WORKSPACE_ROOT / 'src/public/examples/signing-demo',
}


def resolve_project(value):
    return PROJECTS[value] if value in PROJECTS else Path(value).resolve()


def iter_project_files(project_root):
    root = Path(project_root).resolve()
    if not (root / 'build-profile.json5').is_file():
        raise ValueError('E_PROJECT_PATH: 请选择含 build-profile.json5 的 HarmonyOS 工程目录')
    for directory, dirs, files in os.walk(root):
        relative = Path(directory).relative_to(root)
        dirs[:] = sorted(name for name in dirs if name not in EXCLUDED_DIRS
                         and (relative != Path('.') or name in SOURCE_DIRS))
        for name in sorted(files):
            if relative == Path('.') and name not in SOURCE_FILES:
                continue
            path = Path(directory) / name
            if path.suffix.lower() in {'.hap', '.app', '.log', '.flow'}:
                continue
            if root not in path.resolve().parents:
                raise ValueError('E_PROJECT_LINK: 工程文件链接指向工程外，请改用工程内文件')
            yield path, path.relative_to(root).as_posix()


def generated_path(name):
    directory = WORKSPACE_ROOT / 'local/generated/delivery'
    directory.mkdir(parents=True, exist_ok=True)
    return directory / name
