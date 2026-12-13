"""仅验收从 player-kit/connect 构建的发布包。禁止夹带凭据或测试产物。"""
import json
import sys
import tarfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
expected = {"package.json", "LICENSE", "README.md", "bin/wvn-init.mjs"}
for directory in ("src", "starter"):
    for path in (root / directory).iterdir():
        if path.name in {"README.md", "LICENSE", "headers.txt", "index.html", "style.css", "Player.svelte"} or path.suffix in {".mjs", ".mts"}:
            expected.add(path.relative_to(root).as_posix())

with tarfile.open(sys.argv[1], "r:gz") as archive:
    for entry in archive:
        if not entry.isfile() or not entry.name.startswith("package/"):
            raise ValueError("Unexpected archive entry")
        key = entry.name.removeprefix("package/")
        expected.remove(key)
        src = (root / key).read_bytes()
        packed = archive.extractfile(entry).read()
        if key == "package.json":
            manifest = json.loads(packed)
            if manifest != json.loads(src) or manifest["name"] != "@web-visual-novel/connect" or manifest.get("private"):
                raise ValueError("Wrong package")
        elif src != packed:
            raise ValueError(f"Changed file: {key}")
        if key == "bin/wvn-init.mjs" and entry.mode & 0o111 == 0:
            raise ValueError("Missing executable bit")
if expected:
    raise ValueError(f"Missing files: {sorted(expected)}")
