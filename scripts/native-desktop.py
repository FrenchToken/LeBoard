#!/usr/bin/env python3
"""Run Claude's fixed desktop-navigation command with its required terminal."""
import errno
import os
import pty
import re
import select
import signal
import sys
import time


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', sys.argv[1], re.I):
        return 2
    pid, master = pty.fork()
    if pid == 0:
        os.environ.setdefault('TERM', 'xterm-256color')
        os.execvp('claude', ['claude', '--desktop', '--resume', sys.argv[1]])
    ended, stopped, stream_ended = False, False, False
    def stop(_signal=None, _frame=None):
        nonlocal stopped
        stopped = True
        if not ended:
            try: os.kill(pid, signal.SIGTERM)
            except ProcessLookupError: pass
    signal.signal(signal.SIGTERM, stop)
    deadline, total = time.monotonic() + 12, 0
    try:
        while not stopped and time.monotonic() < deadline:
            if select.select([] if stream_ended else [master], [], [], 0.1)[0]:
                try: chunk = os.read(master, 4096)
                except OSError as error:
                    if error.errno != errno.EIO: raise
                    chunk = b''
                if not chunk: stream_ended = True
                total += len(chunk)
                if total > 64 * 1024: break
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
            done, code = os.waitpid(pid, os.WNOHANG)
            if done:
                ended = True
                # Drain the terminal before checking the exact opening receipt.
                while not stream_ended and select.select([master], [], [], 0)[0]:
                    try: chunk = os.read(master, 4096)
                    except OSError: break
                    if not chunk or total + len(chunk) > 64 * 1024: break
                    total += len(chunk)
                    sys.stdout.buffer.write(chunk)
                return os.waitstatus_to_exitcode(code)
        done, code = os.waitpid(pid, os.WNOHANG)
        if done:
            ended = True
            return os.waitstatus_to_exitcode(code)
        return 124
    finally:
        stop()
        os.close(master)
        if not ended:
            limit = time.monotonic() + 1
            while time.monotonic() < limit:
                done, _ = os.waitpid(pid, os.WNOHANG)
                if done: break
                time.sleep(0.05)
            else:
                try: os.kill(pid, signal.SIGKILL)
                except ProcessLookupError: pass
                os.waitpid(pid, 0)


if __name__ == '__main__':
    sys.exit(main())
