"""核对 Player 归档、源码和接入方的锁文件，不解压外部路径。"""
import base64
import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile

kit = Path(__file__).resolve().parents[2] / "player-kit"
root = kit / "packages/player"
archive = Path(sys.argv[1])
manifest = json.loads((root / "package.json").read_text())
name = "@web-visual-novel/player"
version = manifest["version"]
if (manifest["name"] != name or manifest.get("private")
        or not re.fullmatch(r"\d+\.\d+\.\d+-alpha\.\d+", version)
        or manifest["publishConfig"] != {"access": "public", "registry": "https://registry.npmjs.org/", "tag": "alpha"}
        or manifest["repository"]["url"] != "git+https://github.com/AdingApkgg/wvn.git"):
    raise ValueError("Unexpected package or registry")
expected = {"package.json", "LICENSE", "NOTICE.md", "README.md", "index.d.ts", "resources.d.ts", "saves.d.ts"}
for folder in ("src", "runtime", "shell"):
    for f in (root / folder).rglob("*"):
        if f.is_symlink():
            raise ValueError(f)
        if f.is_file():
            expected.add(f.relative_to(root).as_posix())

with tarfile.open(archive, "r:gz") as tgz:
    for entry in tgz:
        key = entry.name.removeprefix("package/")
        if not entry.isfile() or entry.name == key or key not in expected:
            raise ValueError(entry.name)
        expected.remove(key)
        if tgz.extractfile(entry).read() != (root / key).read_bytes():
            raise ValueError(f"Archive content mismatch: {key}")
if expected:
    raise ValueError(f"Missing files: {sorted(expected)}")

sri = "sha512-" + base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
lock = json.loads((kit / "connect/package-lock.json").read_text())["packages"]["node_modules/" + name]
if lock["version"] != version or lock["integrity"] != sri:
    raise ValueError("npm lock mismatch")
for app in (kit / "connect", kit / "examples/static-site"):
    if json.loads((app / "package.json").read_text())["dependencies"][name] != version:
        raise ValueError(f"Player pin: {app.name}")
    rows = [s for s in (app / "bun.lock").read_text().splitlines() if f'"{name}": [' in s]
    if len(rows) != 1 or f'"{name}@{version}"' not in rows[0] or f'"{sri}"' not in rows[0]:
        raise ValueError(f"Bun lock mismatch: {app.name}")
print(f"{name}@{version} verified {sri}")
