#!/usr/bin/env python3
"""Apply the configured owner's click (Done, Drop, Reopen, a new slot) to one step of the Coach's projects.json, under its shared lock.

The same lock, revision check and atomic replace as scripts/today-action.py. Every other field is kept as written.
"""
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
            raise Refused('FOCUS_UNAVAILABLE')
        return file.read(), stat.S_IMODE(info.st_mode)


def valid_slot(slot):
    return slot is None or (isinstance(slot, dict) and isinstance(slot.get('start'), str) and isinstance(slot.get('end'), str))


def main():
    root = Path(sys.argv[1]).resolve(strict=True)
    coach = root / 'coach'
    if coach.is_symlink() or not coach.is_dir():
        raise Refused('FOCUS_UNAVAILABLE')
    packet = json.load(sys.stdin)
    owner = packet.get('owner')
    if not isinstance(owner, str) or not owner.strip():
        raise Refused('FOCUS_UNAVAILABLE')
    if packet.get('state') not in ('open', 'done', 'dropped') or not isinstance(packet.get('expectedRevision'), str):
        raise Refused('FOCUS_UNAVAILABLE')
    has_slot = 'slot' in packet
    if has_slot and not valid_slot(packet['slot']):
        raise Refused('FOCUS_UNAVAILABLE')
    path, pending = coach / 'projects.json', None
    fd = os.open(coach / '.request.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        deadline = time.monotonic() + 5
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise Refused('FOCUS_BUSY')
                time.sleep(0.025)
        previous, mode = read(path)
        document = json.loads(previous)
        if document.get('v') != 1 or not isinstance(document.get('projects'), list):
            raise Refused('FOCUS_UNAVAILABLE')
        projects = [project for project in document['projects'] if isinstance(project, dict)]
        ids = [project.get('id') for project in projects]
        if len(ids) != len(set(ids)) or len(projects) != len(document['projects']):
            raise Refused('FOCUS_UNAVAILABLE')
        project = next((item for item in projects if item.get('id') == packet['projectId']), None)
        if project is None or not isinstance(project.get('steps'), list):
            raise Refused('FOCUS_STEP_NOT_FOUND')
        steps = [step for step in project['steps'] if isinstance(step, dict)]
        step_ids = [step.get('id') for step in steps]
        if len(step_ids) != len(set(step_ids)):
            raise Refused('FOCUS_UNAVAILABLE')
        step = next((item for item in steps if item.get('id') == packet['stepId']), None)
        if step is None:
            raise Refused('FOCUS_STEP_NOT_FOUND')
        # Only his own steps take his clicks; an agent's step is the agent's.
        if not isinstance(step.get('owner'), str) or step['owner'].strip().lower() != owner.strip().lower():
            raise Refused('FOCUS_STEP_NOT_YOURS')
        if step.get('state') not in ('open', 'done', 'dropped'):
            raise Refused('FOCUS_CONFLICT')

        def receipt(revision):
            return {'projectId': project['id'], 'stepId': step['id'], 'state': step['state'], 'slot': step.get('slot'),
                    'doneAt': step.get('doneAt'), 'revision': revision}

        # An acknowledged state is safe to repeat without another write.
        if step['state'] == packet['state'] and (not has_slot or step.get('slot') == packet['slot']):
            print(json.dumps(receipt(digest(previous))))
            return
        if digest(previous) != packet['expectedRevision']:
            raise Refused('FOCUS_CONFLICT')
        if step['state'] != packet['state']:
            step['state'] = packet['state']
            step['doneAt'] = packet.get('doneAt') if packet['state'] == 'done' else None
        if has_slot:
            step['slot'] = packet['slot']
        document['updatedAt'] = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
        value = (json.dumps(document, ensure_ascii=False, indent=2) + '\n').encode()
        pending = coach / ('.projects-' + str(uuid.uuid4()) + '.pending')
        temporary = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
        with os.fdopen(temporary, 'wb') as output:
            output.write(value)
            output.flush()
            os.fsync(output.fileno())
        # Also reject a writer that changed the source without taking the lock.
        current, _ = read(path)
        if digest(current) != digest(previous):
            raise Refused('FOCUS_CONFLICT')
        os.replace(pending, path)
        pending = None
        directory = os.open(coach, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
        if read(path)[0] != value:
            raise Refused('FOCUS_UNAVAILABLE')
        print(json.dumps(receipt(digest(value))))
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
        print('FOCUS_UNAVAILABLE', file=sys.stderr)
        sys.exit(1)
