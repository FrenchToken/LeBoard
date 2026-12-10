#!/usr/bin/env python3
"""Capture one explicit note with the same config and privacy policy as the reader."""
import sys
from memory import main

if __name__ == "__main__":
    # Keep global --config ahead of the subcommand.
    args = sys.argv[1:]
    prefix = []
    if args[:1] == ["--config"]:
        prefix, args = args[:2], args[2:]
    raise SystemExit(main([*prefix, "note", *args]))
