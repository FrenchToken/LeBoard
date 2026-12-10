#!/bin/sh
# Compatibility entry point. The Python host owns all configuration and locking.
set -eu
exec python3 "$(dirname "$0")/memory.py" "$@" run --scheduled
