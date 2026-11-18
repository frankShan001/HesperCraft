"""Write a deterministic public project archive from explicitly supplied bytes."""
import base64
import json
import os
from pathlib import Path
import re
import sys
import zipfile


def main():
    if len(sys.argv) != 2:
        return 2
    try:
        raw = sys.stdin.buffer.read(16 * 1024 * 1024 + 1)
        if len(raw) > 16 * 1024 * 1024:
            return 2
        data = json.loads(raw)
        files = data['files']
        if not isinstance(files, list) or not 1 <= len(files) <= 500:
            return 2
        seen = set()
        with open(sys.argv[1], 'xb') as stream:
            try:
                os.chmod(sys.argv[1], 0o600)
                with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
                    for item in sorted(files, key=lambda x: x['path']):
                        name = item['path']
                        if (not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_./-]+', name) or
                                name.startswith('/') or any(x in ('', '.', '..') for x in name.split('/')) or name in seen):
                            raise ValueError()
                        seen.add(name)
                        blob = base64.b64decode(item['base64'], validate=True)
                        if len(blob) > 2 * 1024 * 1024:
                            raise ValueError()
                        info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                        info.create_system = 3
                        info.external_attr = (0o100644 << 16)
                        info.compress_type = zipfile.ZIP_DEFLATED
                        archive.writestr(info, blob)
                stream.flush()
                os.fsync(stream.fileno())
            except Exception:
                try: Path(sys.argv[1]).unlink()
                except OSError: pass
                return 2
        if Path(sys.argv[1]).stat().st_size > 10 * 1024 * 1024:
            Path(sys.argv[1]).unlink()
            return 2
        return 0
    except (KeyError, ValueError, TypeError, OSError, json.JSONDecodeError):
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
