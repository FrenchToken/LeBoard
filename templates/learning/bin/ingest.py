#!/usr/bin/env python3
"""Store user-supplied source text. No model, scheduler, network or private imports."""
import argparse
import fcntl
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
import sys
from urllib.parse import urlsplit


def store(args):
    url = urlsplit(args.url)
    if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password:
        raise ValueError('Invalid source URL')
    text = Path(args.file).read_text(encoding='utf-8')
    if len(text.encode('utf-8')) > 8 * 1024 * 1024 or len(text.strip()) < 40:
        raise ValueError('Source text must contain 40 characters to 8 MiB')
    root = Path(os.environ.get('INGEST_LEARNING_ROOT', Path(__file__).resolve().parents[1])).resolve()
    folder = root / 'knowledge' / 'sources'
    folder.mkdir(parents=True, exist_ok=True)
    if not folder.resolve().is_relative_to(root):
        raise ValueError('Source folder escapes the learning root')
    source_id = 'source-' + hashlib.sha256(args.url.encode()).hexdigest()[:24]
    digest = hashlib.sha256(text.encode()).hexdigest()
    target = folder / source_id
    target.mkdir(exist_ok=True)
    if target.is_symlink():
        raise ValueError('Source folder must not be a link')
    with (folder / '.ingest.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        meta_file = target / 'meta.json'
        if meta_file.is_symlink():
            raise ValueError('Source metadata must not be a link')
        meta = json.loads(meta_file.read_text()) if meta_file.exists() else {
            'id': source_id, 'title': args.title, 'kind': args.kind, 'url': args.url,
            'author': args.author, 'date': args.date, 'versions': [],
        }
        added = []
        if not any(version['sha256'] == digest for version in meta['versions']):
            versions = target / 'versions'
            versions.mkdir(exist_ok=True)
            if versions.is_symlink():
                raise ValueError('Source versions must not be a link')
            version = versions / (digest + '.md')
            if version.is_symlink():
                raise ValueError('Source version must not be a link')
            version.write_text(text)
            meta['versions'].append({'sha256': digest, 'file': 'versions/' + version.name,
                                     'added': datetime.now(timezone.utc).isoformat(), 'supersedes': meta.get('current')})
            added.append('version')
        meta['current'] = digest
        temp = target / '.meta.tmp'
        with temp.open('x') as output:
            output.write(json.dumps(meta, indent=2) + '\n')
        temp.replace(meta_file)
    return {'id': source_id, 'added': added, 'tutor_event': None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    add = commands.add_parser('add')
    for name in ('url', 'title', 'kind', 'file'):
        add.add_argument('--' + name, required=True)
    for name in ('author', 'date'):
        add.add_argument('--' + name)
    args = parser.parse_args()
    try:
        print(json.dumps(store(args)))
    except (ValueError, OSError, KeyError, TypeError):
        print('Invalid source input or unavailable local storage', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
