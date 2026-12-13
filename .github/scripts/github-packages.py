"""从 npm 已公开的归档生成 GitHub Packages 版本，不在工作区改包名或安装依赖。"""

import base64
import gzip
import hashlib
import io
import json
import re
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "player-kit"
NPM = "https://registry.npmjs.org"
GH = "https://npm.pkg.github.com"
MIRRORS = {
    "@web-visual-novel/player": "@adingapkgg/wvn",
    "@web-visual-novel/connect": "@adingapkgg/wvn-connect",
}


def fetch(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read()


def source_files(root, folders, files):
    expected = set(files) | {"package.json", "README.md", "LICENSE"}
    for folder in folders:
        for path in (root / folder).rglob("*"):
            if path.is_symlink():
                raise ValueError(path)
            if path.is_file():
                expected.add(path.relative_to(root).as_posix())
    return expected


def checked_files(root, expected, manifest, archive_path=None):
    name, version = manifest["name"], manifest["version"]
    if name not in MIRRORS or not re.fullmatch(r"\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?", version):
        raise ValueError("Unexpected npm package or version")
    meta = json.loads(fetch(f"{NPM}/{name.replace('/', '%2f')}"))["versions"][version]
    archive = f"{NPM}/{name}/-/{name.split('/')[1]}-{version}.tgz"
    if meta["dist"]["tarball"] != archive:
        raise ValueError("Unexpected registry URL")
    data = fetch(archive)
    sri = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
    if meta["dist"]["integrity"] != sri:
        raise ValueError("Invalid npm archive integrity")
    # 不解压外部路径。每个条目都要在本地发布清单内、正文相同且只出现一次。
    files = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as package:
        for entry in package:
            path = entry.name.removeprefix("package/")
            if not entry.isfile() or not entry.name.startswith("package/") or path not in expected:
                raise ValueError(entry.name)
            expected.remove(path)
            body = package.extractfile(entry).read()
            if body != (root / path).read_bytes():
                raise ValueError(f"Different npm and Git files: {name}/{path}")
            files[path] = body
    if expected:
        raise ValueError(f"Missing files: {sorted(expected)}")
    print(f"{name}@{version}: {len(files)} files match Git, {sri}")
    if archive_path is not None:
        with archive_path.open("xb") as out:
            out.write(data)
    return files


def rename(path, body):
    if path == "package.json":
        pkg = json.loads(body)
        pkg["name"] = MIRRORS[pkg["name"]]
        pkg["publishConfig"] = {"registry": GH}
        if "dependencies" in pkg:
            pkg["dependencies"] = {MIRRORS.get(k, k): v for k, v in pkg["dependencies"].items()}
        return (json.dumps(pkg, ensure_ascii=False, indent=2) + "\n").encode()
    if path.endswith((".mjs", ".mts", ".svelte", "README.md")):
        for old, new in MIRRORS.items():
            body = body.replace(old.encode(), new.encode())
        if path == "README.md":
            body = body.replace("复用 npm 上的".encode(), "复用 GitHub Packages 上的".encode())
            body = body.replace(b"web-visual-novel-player-", b"adingapkgg-wvn-")
            note = (
                "> GitHub Packages 版需要为 @adingapkgg 配置 https://npm.pkg.github.com 并登录。"
                "如需直接使用 bunx，请看 [npm 公共版](https://github.com/AdingApkgg/wvn#readme)。"
            )
            body = body.replace(b"\n", b"\n\n" + note.encode() + b"\n", 1)
    return body


def write_package(target, files):
    # 排序并固定时间、权限，便于后续精确比较和跳过已发版本。
    with target.open("xb") as output, gzip.GzipFile(
        filename="", fileobj=output, mode="wb", mtime=0
    ) as compressed, tarfile.open(fileobj=compressed, mode="w") as package:
        for path in sorted(files):
            body = rename(path, files[path])
            entry = tarfile.TarInfo("package/" + path)
            entry.mode = 0o755 if path == "bin/wvn-init.mjs" else 0o644
            entry.size = len(body)
            package.addfile(entry, io.BytesIO(body))


def build(destination, originals=False):
    player = ROOT / "packages/player"
    connect = ROOT / "connect"
    a, b = [json.loads((root / "package.json").read_bytes()) for root in (player, connect)]
    if [a["name"], b["name"]] != list(MIRRORS) or b["dependencies"][a["name"]] != a["version"]:
        raise ValueError("Connect must pin the exact player release")
    destination.mkdir()
    sums = []
    for root, manifest, expected in [
        (player, a, source_files(player, ["src", "runtime", "shell"],
                                 ["index.d.ts", "resources.d.ts", "saves.d.ts", "NOTICE.md"])),
        (connect, b, source_files(connect, ["src", "starter"], ["bin/wvn-init.mjs"])),
    ]:
        if manifest["repository"]["url"] != "git+https://github.com/AdingApkgg/wvn.git":
            raise ValueError("Unexpected target repository")
        if originals:
            name = manifest["name"]
            target = destination / (name[1:].replace("/", "-") + "-" + manifest["version"] + ".tgz")
            checked_files(root, expected, manifest, target)
        else:
            files = checked_files(root, expected, manifest)
            name = MIRRORS[manifest["name"]]
            target = destination / (name.split("/")[1] + ".tgz")
            write_package(target, files)
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        sums.append(f"{digest}  {target.name}\n")
        print(f"{name}@{manifest['version']}: {digest}")
    (destination / "SHA256SUMS").write_text("".join(sums))


if __name__ == "__main__":
    if len(sys.argv) != 2 and sys.argv[2:] != ["--originals"]:
        raise SystemExit("usage: github-packages.py DEST [--originals]")
    build(Path(sys.argv[1]), originals=len(sys.argv) == 3)
