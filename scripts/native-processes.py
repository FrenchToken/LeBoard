#!/usr/bin/env python3
"""Read native process identities on macOS. Emit no prompts, environment values or credentials."""
import ctypes
import json
import os
import re
import subprocess
import sys

UUID = re.compile(r'^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$', re.I)


def reads_metadata_only(args):
    return len(args) > 1 and args[1] in ('agents', '--version', '-v', '--help', '-h')


def transport_only(args):
    """These native subcommands do not own a model conversation; the registry names their worker."""
    return (reads_metadata_only(args)
            or len(args) >= 3 and args[1:3] == ['daemon', 'run']
            # The background daemon's spare and terminal hosts. The worker they host is listed with its own arguments.
            or len(args) > 1 and args[1] in ('bg-spare', '--bg-spare', 'bg-pty-host', '--bg-pty-host')
            or len(args) == 3 and args[1] == 'attach' and re.fullmatch(r'[a-f0-9]{8}', args[2], re.I) is not None)


def arguments(pid):
    libc = ctypes.CDLL(None, use_errno=True)
    mib = (ctypes.c_int * 3)(1, 49, pid)  # CTL_KERN, KERN_PROCARGS2
    size = ctypes.c_size_t(0)
    if libc.sysctl(mib, 3, None, ctypes.byref(size), None, 0) != 0 or size.value > 2 * 1024 * 1024:
        raise OSError('Process arguments unavailable')
    buf = ctypes.create_string_buffer(size.value)
    if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) != 0:
        raise OSError('Process arguments unavailable')
    raw = buf.raw[:size.value]
    argc = int.from_bytes(raw[:4], sys.byteorder)
    at = raw.index(b'\0', 4) + 1
    while at < len(raw) and raw[at] == 0:
        at += 1
    # Stop at argc. Environment strings follow the argument vector and are never decoded.
    return [value.decode('utf-8', errors='replace') for value in raw[at:].split(b'\0', argc)[:argc]]



def session_of(value):
    """A session id, given as itself or as the path of its transcript (`--resume /path/<id>.jsonl`)."""
    name = os.path.basename(value)
    name = name[:-6] if name.endswith('.jsonl') else name
    return name if UUID.fullmatch(name) else None


def working_directories(pids):
    """The folder of each process. No answer: no folder, and the process keeps its full caution."""
    if not pids:
        return {}
    try:
        output = subprocess.check_output(['/usr/sbin/lsof', '-nP', '-a', '-d', 'cwd', '-p', ','.join(map(str, pids)), '-Fpn'], text=True, timeout=4, stderr=subprocess.DEVNULL)
    except (subprocess.SubprocessError, OSError) as error:
        output = getattr(error, 'output', None) or ''
    found, pid = {}, None
    for line in output.splitlines():
        if line.startswith('p'): pid = int(line[1:])
        elif line.startswith('n') and pid is not None: found[pid] = line[1:]
    return found


def owned_ids(args):
    """Session ids this process writes to, and whether it is a fork.
    `--resume <id>`, `-r <id>` and `--resume=<id>` name the session written to, unless
    `--fork-session` is present: a fork reads that session and writes a new one, so it
    owns only an explicit `--session-id`."""
    fork = '--fork-session' in args
    resumed, explicit = [], []
    for index, arg in enumerate(args[:-1]):
        if arg in ('--resume', '-r') and session_of(args[index + 1]): resumed.append(session_of(args[index + 1]))
        if arg == '--session-id' and UUID.fullmatch(args[index + 1]): explicit.append(args[index + 1])
    for arg in args:
        if arg.startswith('--resume=') and session_of(arg.split('=', 1)[1]): resumed.append(session_of(arg.split('=', 1)[1]))
        if arg.startswith('--session-id=') and UUID.fullmatch(arg.split('=', 1)[1]): explicit.append(arg.split('=', 1)[1])
    return (explicit if fork else resumed + explicit), fork


def main():
    if sys.platform != 'darwin':
        print(json.dumps({'available': False, 'processes': []})); return
    output = subprocess.check_output(['/bin/ps', '-U', str(os.getuid()), '-o', 'pid=,ppid=,comm='], text=True, timeout=4)
    rows = {}
    for line in output.splitlines():
        match = re.match(r'\s*(\d+)\s+(\d+)\s+(.+)$', line)
        if match:
            pid, parent, command = match.groups(); rows[int(pid)] = (int(parent), command)
    result = []
    for pid, (parent, command) in rows.items():
        if not (command in ('claude','claude-code') or command.endswith('/claude') or '/.local/share/claude/versions/' in command or command.endswith('/claude-code')):
            continue
        try:
            args = arguments(pid)
        except OSError:
            try: os.kill(pid, 0)
            except ProcessLookupError: continue
            result.append({'pid': pid, 'sessionId': None, 'surface': 'unknown', 'uncertain': True}); continue
        if transport_only(args):
            continue
        ids, fork = owned_ids(args)
        surface, seen, cursor = 'terminal', set(), pid
        while cursor in rows and cursor not in seen:
            seen.add(cursor); parent, path = rows[cursor]
            if '/Claude.app/' in path or '/Library/Application Support/Claude/claude-code/' in path:
                surface = 'desktop'; break
            cursor = parent
        # A headless fresh query without a resume flag creates a new session. An interactive
        # CLI may have resumed from its picker; the native agent registry must identify it.
        headless = any(a in ('-p', '--print') for a in args) or any(a == '--input-format' and i + 1 < len(args) and args[i + 1] == 'stream-json' for i, a in enumerate(args))
        # A fork without its own --session-id writes a brand-new session: it owns no existing one.
        uncertain = not ids and not fork and (not headless or any(a in ('-c','--continue','-r','--resume') or a.startswith('--resume=') for a in args))
        result.append({'pid': pid, 'sessionId': ids[0] if len(set(ids)) == 1 else None, 'surface': surface, 'uncertain': uncertain})
    folders = working_directories([item['pid'] for item in result if item['uncertain'] and not item['sessionId']])
    for item in result:
        if item['pid'] in folders: item['cwd'] = folders[item['pid']]
    print(json.dumps({'available': True, 'processes': result}))


if __name__ == '__main__':
    try: main()
    except Exception:
        print(json.dumps({'available': False, 'processes': []}))
