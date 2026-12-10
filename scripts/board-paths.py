"""Resolve configured personal roots without importing the optional Reader."""
import json
import os
from pathlib import Path

def personal_roots(home, data_directory=None):
    home = Path(home)
    data = data_directory if data_directory is not None else os.environ.get("MASTER_BOARD_DATA_DIR")
    if not data and os.environ.get("NODE_TEST_CONTEXT"):
        # Under node --test with no explicit folder, no file of a default location is read (#511).
        return (home / "Regie/learning").absolute(), (home / "Regie/memory").absolute()
    if not data:
        pointer = Path.cwd() / ".local/service-data.json"
        if pointer.exists():
            data = json.loads(pointer.read_text())["directory"]
    config_file = Path(data or Path.cwd() / ".local") / "config.json"
    config = json.loads(config_file.read_text()) if config_file.exists() else {}
    personal = config.get("personal", {})
    return (Path(personal.get("learningRoot", home / "Regie/learning")).absolute(),
            Path(personal.get("memoryRoot", home / "Regie/memory")).absolute())
