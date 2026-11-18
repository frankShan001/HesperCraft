"""Pure AGC management labels; device names and signing identities stay separate."""

import hashlib
import re
import unicodedata

DEFAULT_PREFIX = "HC"
DEFAULT_PROJECT_NAME = "HesperCraft-个人工厂-调试"
MAX_NAME_LENGTH = 60
_APP_TYPES = {"app": "应用", "atomic_service": "元服务", "atomicService": "元服务", "courier": "Courier"}


def validate_prefix(prefix: str) -> str:
    if not isinstance(prefix, str) or re.fullmatch(r"[A-Za-z0-9]{2,12}", prefix, flags=re.ASCII) is None:
        raise ValueError("prefix must be 2 to 12 ASCII letters or digits")
    return prefix


def stable_short_id(app_id: str) -> str:
    """Derive the first eight SHA-256 hex digits from the exact stable app ID."""
    if not isinstance(app_id, str) or not app_id or app_id != app_id.strip():
        raise ValueError("app_id must be a nonempty stable identifier without outer whitespace")
    if any(unicodedata.category(c).startswith("C") for c in app_id):
        raise ValueError("app_id must not contain control or formatting characters")
    return hashlib.sha256(app_id.encode("utf-8")).hexdigest()[:8]


def agc_app_name(app_id: str, original_name: str, app_type: str, prefix: str = DEFAULT_PREFIX) -> str:
    """Build an AGC management label without modifying the original name."""
    prefix = validate_prefix(prefix)
    if app_type not in _APP_TYPES:
        raise ValueError("unsupported application type")
    if not isinstance(original_name, str):
        raise ValueError("original_name must be a string")
    clean_name = "".join(c for c in original_name if not unicodedata.category(c).startswith("C")).strip()
    if not clean_name:
        raise ValueError("original_name must contain visible characters")
    head = f"{prefix}-{_APP_TYPES[app_type]}-"
    tail = f"-{stable_short_id(app_id)}"
    available = MAX_NAME_LENGTH - len(head) - len(tail)
    return head + clean_name[:available].rstrip() + tail


def agc_profile_name(app_id: str, prefix: str = DEFAULT_PREFIX) -> str:
    return f"{validate_prefix(prefix).lower()}-{stable_short_id(app_id)}-debug"
