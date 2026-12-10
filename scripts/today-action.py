#!/usr/bin/env python3
"""Apply an explicit Board completion to an existing Coach action, under its shared lock."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import time
import uuid
from datetime import datetime, timezone


class Refused(Exception):
    pass


def digest(value):
    return hashlib.sha256(value).hexdigest()


def read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 2 * 1024 * 1024:
            raise Refused('TODAY_ACTION_UNAVAILABLE')
        return file.read(), stat.S_IMODE(info.st_mode)


def main():
    root = Path(sys.argv[1]).resolve(strict=True)
    coach = root / 'coach'
    if coach.is_symlink() or not coach.is_dir():
        raise Refused('TODAY_ACTION_UNAVAILABLE')
    packet = json.load(sys.stdin)
    if packet['state'] not in ('open', 'done'):
        raise Refused('TODAY_ACTION_UNAVAILABLE')
    path, pending = coach / 'today.json', None
    fd = os.open(coach / '.request.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        deadline = time.monotonic() + 5
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise Refused('TODAY_ACTION_BUSY')
                time.sleep(0.025)
        previous, mode = read(path)
        document = json.loads(previous)
        if document.get('v') != 1 or not isinstance(document.get('items'), list):
            raise Refused('TODAY_ACTION_UNAVAILABLE')
        ids = [item.get('id') for item in document['items']]
        if len(ids) != len(set(ids)):
            raise Refused('TODAY_ACTION_UNAVAILABLE')
        action = next((item for item in document['items'] if item.get('id') == packet['id']), None)
        if action is None:
            raise Refused('TODAY_ACTION_NOT_FOUND')
        if action.get('state') not in ('open', 'done'):
            raise Refused('TODAY_ACTION_CONFLICT')
        # An acknowledged state is safe to repeat without another write.
        if action['state'] == packet['state']:
            print(json.dumps({'id': action['id'], 'state': action['state'], 'revision': digest(previous)}))
            return
        if digest(previous) != packet['expectedRevision']:
            raise Refused('TODAY_ACTION_CONFLICT')
        action['state'] = packet['state']
        document['updatedAt'] = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
        value = (json.dumps(document, ensure_ascii=False, indent=2) + '\n').encode()
        pending = coach / ('.today-' + str(uuid.uuid4()) + '.pending')
        temporary = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
        with os.fdopen(temporary, 'wb') as output:
            output.write(value)
            output.flush()
            os.fsync(output.fileno())
        # Also reject a writer that changed the source without taking the lock.
        current, _ = read(path)
        if digest(current) != digest(previous):
            raise Refused('TODAY_ACTION_CONFLICT')
        os.replace(pending, path)
        pending = None
        directory = os.open(coach, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        if read(path)[0] != value:
            raise Refused('TODAY_ACTION_UNAVAILABLE')
        print(json.dumps({'id': action['id'], 'state': action['state'], 'revision': digest(value)}))
    finally:
        if pending is not None:
            pending.unlink(missing_ok=True)
        os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except Refused as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print('TODAY_ACTION_UNAVAILABLE', file=sys.stderr)
        sys.exit(1)
