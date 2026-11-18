"""Workspace-local configuration without exposing secret values."""
import os
from pathlib import Path

WORKSPACE_ROOT = Path(__file__).resolve().parents[4]


def load_config():
    path = Path(os.environ.get('FACTORY_DELIVERY_ENV_FILE') or os.environ.get('FACTORY_ENV_FILE') or WORKSPACE_ROOT / 'local/config/factory.env')
    values = {}
    if path.is_file():
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            text = line.strip()
            if text and not text.startswith('#') and '=' in text:
                key, value = text.split('=', 1)
                values[key.strip()] = value.strip()
    for key in ('SERVER_HOST', 'SERVER_PORT', 'SERVER_USER', 'SERVER_PW', 'SERVER_KNOWN_HOSTS',
                'SERVER_HOST_KEY_SHA256', 'REG_PORT', 'SIGNING_DIR'):
        if key in os.environ:
            values[key] = os.environ[key]
    return values
