"""Write OUT_DIR/index.html from REPLAY_DIR/page.html with timing.json and the replay engine inlined.

Usage: inject.py REPLAY_DIR OUT_DIR
The page template must contain the placeholder __TIMING__ once
(in <script id="timing" type="application/json">__TIMING__</script>).
A page built on the replay engine links it as <link rel="stylesheet" href="engine.css"> and
<script src="engine.js"></script>. Both tags are replaced by the kit's replay/engine files, inline,
so the published page is one self-contained file. Pages without these tags are left as they are.
"""

import json
import re
import sys
from pathlib import Path

ENGINE = Path(__file__).resolve().parent / "engine"
CSS_TAG = re.compile(r'<link\b[^>]*\bhref="engine\.css"[^>]*>')
JS_TAG = re.compile(r'<script\b[^>]*\bsrc="engine\.js"[^>]*>\s*</script>')
ASSET_TAG = re.compile(r'<script\b[^>]*\bsrc="(scenes/[a-z-]+\.js)"[^>]*>\s*</script>|<link\b[^>]*\bhref="(calm\.css)"[^>]*>')

replay, out = Path(sys.argv[1]), Path(sys.argv[2])
timing = json.loads((replay / "timing.json").read_text())
html = (replay / "page.html").read_text()
if html.count("__TIMING__") != 1:
    sys.exit("page.html must contain the placeholder __TIMING__ exactly once")

n_css, n_js = len(CSS_TAG.findall(html)), len(JS_TAG.findall(html))
if (n_css, n_js) not in ((0, 0), (1, 1)):
    sys.exit(f"page.html must link engine.css and engine.js once each (found {n_css} and {n_js})")
if n_js:
    css, js = (ENGINE / "engine.css").read_text(), (ENGINE / "engine.js").read_text()
    # An inline block ends at the first closing tag, so the engine files must not contain one.
    if re.search(r"</style", css, re.I) or re.search(r"</script", js, re.I) or "__TIMING__" in css + js:
        sys.exit("engine.css or engine.js contains a closing </style> or </script> tag, or the timing placeholder")
    html = CSS_TAG.sub(lambda m: "<style>\n" + css + "</style>", html)
    html = JS_TAG.sub(lambda m: "<script>\n" + js + "</script>", html)

def inline_asset(match):
    name = match.group(1) or match.group(2)
    asset = ENGINE / name
    if not asset.is_file():
        sys.exit(f"unknown replay asset: {name}")
    content = asset.read_text()
    tag = "script" if name.endswith(".js") else "style"
    if re.search(r"</" + tag, content, re.I) or "__TIMING__" in content:
        sys.exit(f"unsafe inline delimiter in {name}")
    return f"<{tag}>\n{content}</{tag}>"

html = ASSET_TAG.sub(inline_asset, html)

out.mkdir(parents=True, exist_ok=True)
html = html.replace("__TIMING__", json.dumps(timing, separators=(",", ":")).replace("<", "\\u003c"))
# Product pages also inline the recorded clip's description (written by `video clip WORK`).
clip = replay / "clip.json"
if "__CLIP__" in html and clip.exists():
    html = html.replace("__CLIP__", json.dumps(json.loads(clip.read_text()), separators=(",", ":")))
(out / "index.html").write_text(html)
print(f"{out / 'index.html'} written" + (" (replay engine inlined)" if n_js else ""))
