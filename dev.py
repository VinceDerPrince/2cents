import functools
import http.server
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).parent
WATCHED = ["content", "drafts", "templates", "static", "build.py",
           "style.css", "theme.js", "nav.js", "dither.js", "robots.txt"]
BUILD = ["uv", "run", "--locked", "--script", "build.py", *sys.argv[2:]]


def snapshot():
    stamps = {}
    for name in WATCHED:
        path = ROOT / name
        for file in [path, *path.rglob("*")] if path.is_dir() else [path]:
            if file.is_file():
                stamps[file] = file.stat().st_mtime
    return stamps


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    port = int(sys.argv[1])
    subprocess.run(BUILD, cwd=ROOT)
    handler = functools.partial(Quiet, directory=str(ROOT / "dist"))
    server = http.server.ThreadingHTTPServer(("", port), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"watching on http://localhost:{port}/ — save a file, then refresh")

    seen = snapshot()
    while True:
        time.sleep(0.5)
        now = snapshot()
        if now != seen:
            seen = now
            subprocess.run(BUILD, cwd=ROOT)


try:
    main()
except KeyboardInterrupt:
    pass
