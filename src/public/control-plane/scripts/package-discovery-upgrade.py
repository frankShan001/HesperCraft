"""Build a bounded discovery overlay over a hash-verified installed node release.

Preserves the baseline Control, Relay, signing and application pipeline sources.
Produces a normal per-file manifest accepted by the managed node upgrader.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile

ROOT = Path(__file__).resolve().parents[4]
OVERLAY = (
    'src/public/foreman/src/assistant-actions.js',
    'src/public/foreman/src/assistant-discovery.js',
    'src/public/foreman/src/client.js',
    'src/public/foreman/src/workspace-api.js',
    'src/public/foreman/src/library-state.js',
    'src/public/delivery/harmony_delivery/device_inventory.py',
    'src/public/foreman/src/tasks.js',
    'src/public/foreman/src/session-service.js',
    'src/public/catalog/src/index.js',
    'src/public/catalog/data/legacy-listings.json',
    'src/public/catalog/src/discovery.js',
    'src/public/catalog/src/presentation.js',
    'src/public/catalog/src/icon-thumbnail.js',
)


def sha(body):
    return hashlib.sha256(body).hexdigest()


def source_sha(files):
    return sha(''.join(f"{x['path']}\0{x['sha256']}\0{x['bytes']}\n" for x in files).encode())


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--baseline', type=Path, required=True)
    p.add_argument('--baseline-sha256', required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    if sha(a.baseline.read_bytes()) != a.baseline_sha256:
        raise ValueError('E_BASELINE_HASH')
    entries = {}
    with tarfile.open(a.baseline, 'r:gz') as archive:
        for member in archive:
            name = member.name
            if (not member.isfile() or member.uid or member.gid or member.mode != 0o644 or
                    not name.startswith('harmony-node/') or name in entries or
                    not re.fullmatch(r'[\x20-\x7e]+', name) or ':' in name or '\\' in name or
                    any(x in ('', '.', '..') for x in name.split('/')) or member.size > 8*1024*1024):
                raise ValueError('E_BASELINE_ENTRY')
            entries[name] = archive.extractfile(member).read()
    old = json.loads(entries.pop('harmony-node/MANIFEST.json'))
    files = [{'path': n, 'bytes': len(b), 'sha256': sha(b)} for n, b in sorted(entries.items())]
    if files != old['files'] or source_sha(files) != old['sourceSHA'] or old['archive'] != a.baseline.name:
        raise ValueError('E_BASELINE_MANIFEST')
    # An overlay cannot migrate an older installed layout: its services still
    # execute src/<module>, while these sources belong under src/public/.
    additions = {'src/public/catalog/data/legacy-listings.json'}
    if any('harmony-node/' + name not in entries for name in OVERLAY if name not in additions):
        raise ValueError('E_BASELINE_LAYOUT')
    before = dict(entries)
    for name in OVERLAY:
        file = ROOT / name
        if file.is_symlink() or not file.is_file():
            raise ValueError('E_OVERLAY_FILE')
        entries['harmony-node/' + name] = file.read_bytes()
    output = a.output.resolve()
    if (ROOT / 'local').resolve() not in output.parents or output.exists():
        raise ValueError('E_OUTPUT')
    output.mkdir(parents=True)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    name = f"harmony-node-{old['packageVersion']}-discovery-{stamp}.tar.gz"
    files = [{'path': n, 'bytes': len(b), 'sha256': sha(b)} for n, b in sorted(entries.items())]
    manifest = {**old, 'createdAt': datetime.now(timezone.utc).isoformat(), 'archive': name,
                'files': files, 'sourceSHA': source_sha(files)}
    body = (json.dumps(manifest, indent=2) + '\n').encode()
    entries['harmony-node/MANIFEST.json'] = body
    target = output / name
    with tarfile.open(target, 'w:gz', format=tarfile.USTAR_FORMAT) as archive:
        for n, data in sorted(entries.items()):
            info = tarfile.TarInfo(n)
            info.size, info.mode = len(data), 0o644
            archive.addfile(info, io.BytesIO(data))
    digest = sha(target.read_bytes())
    target.with_name(name+'.sha256').write_text(f'{digest}  {name}\n', encoding='utf8')
    target.with_name(name+'.manifest.json').write_bytes(body)
    changed = [n.removeprefix('harmony-node/') for n, b in sorted(entries.items())
               if n != 'harmony-node/MANIFEST.json' and before.get(n) != b]
    print(json.dumps({'archive': str(target), 'sha256': digest, 'sourceSHA': manifest['sourceSHA'],
                      'baselineSourceSHA': old['sourceSHA'], 'changed': changed}, indent=2))


if __name__ == '__main__':
    main()
