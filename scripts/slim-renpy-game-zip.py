#!/usr/bin/env python3
"""精简 Ren'Py Web game.zip：移除重复引擎/占位图/过期字节码，按阈值外置大音画并生成 renpyweb_remote_files.txt。"""
from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import struct
import sys
import zipfile
import zlib
from pathlib import Path

LEGACY_ENGINE_ROOTS = frozenset(("renpy", "pygame_sdl2", "lib"))
AUDITED_BGI_GAME_ZIP_SHA256 = "ab74270feae3e1bc1f836044bb1987ec5c54c05ef57d885ab72a2d390a8baee2"
AUDIO_EXTS = frozenset((".wav", ".ogg", ".mp3", ".opus", ".m4a", ".flac"))
IMAGE_EXTS = frozenset((".png", ".webp", ".jpg", ".jpeg"))
FONT_EXTS = frozenset((".ttf", ".otf", ".ttc"))
STORE_EXTS = frozenset((
    ".rpyc", ".rpymc", ".rpyb", ".png", ".webp", ".jpg", ".jpeg",
    ".ogg", ".opus", ".mp3", ".mp4", ".webm", ".woff2",
))
UI_KEEP_TOKENS = frozenset(("gui", "presplash", "splash", "icon", "cursor", "window_icon", "font"))
VOICE_TOKENS = frozenset(("voice", "vo", "cv", "seiyu"))
FIXED_ZIP_TIME = (2024, 1, 1, 0, 0, 0)
RPYC2_HEADER = b"RENPY RPC2"


def normalize_arcname(name: str) -> str:
    parts = [p for p in name.replace("\\", "/").split("/") if p not in ("", ".", "..")]
    return "/".join(parts)


def file_ext(path: str) -> str:
    dot = path.rfind(".")
    slash = path.rfind("/")
    if dot <= slash:
        return ""
    return path[dot:].lower()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_image_size(data: bytes, ext: str) -> tuple[int, int] | None:
    """纯 Python 解析 PNG/JPEG/WebP 像素尺寸；无法可靠识别时返回 None（调用方保留在包内）。"""
    if ext == ".png":
        if len(data) >= 24 and data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR":
            w, h = struct.unpack(">II", data[16:24])
            return (w, h) if w > 0 and h > 0 else None
        return None

    if ext in (".jpg", ".jpeg"):
        if len(data) < 4 or data[:2] != b"\xff\xd8":
            return None
        pos = 2
        n = len(data)
        while pos + 4 <= n:
            if data[pos] != 0xFF:
                pos += 1
                continue
            while pos < n and data[pos] == 0xFF:
                pos += 1
            if pos >= n:
                break
            marker = data[pos]
            pos += 1
            if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
                continue
            if pos + 2 > n:
                break
            seg_len = struct.unpack(">H", data[pos:pos + 2])[0]
            if seg_len < 2 or pos + seg_len > n:
                break
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                if seg_len >= 7:
                    h, w = struct.unpack(">HH", data[pos + 3:pos + 7])
                    return (w, h) if w > 0 and h > 0 else None
                return None
            pos += seg_len
        return None

    if ext == ".webp":
        if len(data) < 16 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            return None
        chunk = data[12:16]
        if chunk == b"VP8X" and len(data) >= 30:
            w = int.from_bytes(data[24:27], "little") + 1
            h = int.from_bytes(data[27:30], "little") + 1
            return (w, h) if w > 0 and h > 0 else None
        if chunk == b"VP8L" and len(data) >= 25 and data[20] == 0x2F:
            bits = struct.unpack("<I", data[21:25])[0]
            w = (bits & 0x3FFF) + 1
            h = ((bits >> 14) & 0x3FFF) + 1
            return (w, h) if w > 0 and h > 0 else None
        if chunk == b"VP8 " and len(data) >= 30 and data[23:26] == b"\x9d\x01\x2a":
            w, h = struct.unpack("<HH", data[26:30])
            w &= 0x3FFF
            h &= 0x3FFF
            return (w, h) if w > 0 and h > 0 else None
        return None

    return None


def parse_rpyc2_slots(data: bytes) -> tuple[list[tuple[int, bytes]], bytes] | None:
    if not data.startswith(RPYC2_HEADER) or len(data) < len(RPYC2_HEADER) + 12 + 16:
        return None
    entries: list[tuple[int, int, int]] = []
    pos = len(RPYC2_HEADER)
    max_end = 0
    while pos + 12 <= len(data):
        slot, offset, length = struct.unpack_from("<III", data, pos)
        pos += 12
        if slot == 0:
            break
        if offset < pos or offset + length > len(data):
            return None
        entries.append((slot, offset, length))
        max_end = max(max_end, offset + length)
    if not entries or len(data) - max_end != 16:
        return None
    chunks = [(slot, data[offset:offset + length]) for slot, offset, length in entries]
    return chunks, data[max_end:]


def strip_rpyc_slot1(data: bytes) -> tuple[bytes, bool]:
    parsed = parse_rpyc2_slots(data)
    if not parsed:
        return data, False
    chunks, trailer = parsed
    slots = {slot: body for slot, body in chunks}
    if 1 not in slots or 2 not in slots:
        return data, False
    body = slots[2]
    offset = len(RPYC2_HEADER) + 12 * 2
    out = RPYC2_HEADER + struct.pack("<III", 2, offset, len(body)) + (b"\x00" * 12) + body + trailer
    reparsed = parse_rpyc2_slots(out)
    if not reparsed or reparsed[0] != [(2, body)] or reparsed[1] != trailer:
        raise ValueError("RPYC slot1 strip verification failed")
    return out, True


def extract_script_search_blob(arcname: str, data: bytes) -> bytes:
    ext = file_ext(arcname)
    if ext in (".rpyc", ".rpymc"):
        parsed = parse_rpyc2_slots(data)
        if parsed:
            chunks, _ = parsed
            slots = dict(chunks)
            raw = slots.get(2) or slots.get(1)
            if raw:
                try:
                    return zlib.decompress(raw)
                except zlib.error:
                    return b""
        return b""
    if ext in (".rpy", ".rpym", ".py"):
        return data
    return b""


def is_ui_keep_image(relpath: str) -> bool:
    parts = [p.lower() for p in relpath.split("/")]
    for part in parts:
        stem = part.rsplit(".", 1)[0]
        if part in UI_KEEP_TOKENS or stem in UI_KEEP_TOKENS:
            return True
        if any(tok in part for tok in ("presplash", "window_icon", "cursor", "splash")):
            return True
    return False


def classify_audio_type(relpath: str) -> str:
    parts = [p.lower() for p in relpath.split("/")[:-1]]
    for part in parts:
        if part in VOICE_TOKENS:
            return "voice"
        if any(part.startswith(tok + "_") or part.endswith("_" + tok) for tok in VOICE_TOKENS):
            return "voice"
    return "music"


def parse_remote_files(text: str) -> dict[str, tuple[str, str]]:
    lines = text.splitlines()
    entries: dict[str, tuple[str, str]] = {}
    i = 0
    while i + 1 < len(lines):
        rel = lines[i].strip()
        meta = lines[i + 1].strip()
        i += 2
        if not rel or not meta:
            break
        parts = meta.split(" ", 1)
        if len(parts) == 2:
            entries[rel] = (parts[0], parts[1])
    return entries


def format_remote_files(entries: dict[str, tuple[str, str]]) -> bytes:
    lines: list[str] = []
    for rel in sorted(entries):
        rtype, size_meta = entries[rel]
        lines.append(rel)
        lines.append(f"{rtype} {size_meta}")
    return ("\n".join(lines) + ("\n" if lines else "")).encode("utf-8")


def should_drop_font(arcname: str, patterns: list[str]) -> bool:
    if not patterns:
        return False
    base = arcname.rsplit("/", 1)[-1]
    return any(fnmatch.fnmatch(arcname, p) or fnmatch.fnmatch(base, p) for p in patterns)


def slim_game_zip(
    input_zip: Path,
    output_dir: Path,
    *,
    audio_threshold_kb: int = 256,
    image_threshold_kb: int = 256,
    keep_placeholders: bool = False,
    keep_legacy_engine: bool = False,
    keep_stale_bytecode: bool = False,
    keep_redundant_rpy: bool = False,
    do_strip_rpyc_slot1: bool = False,
    drop_fonts: list[str] | None = None,
    dry_run: bool = False,
) -> dict:
    drop_fonts = drop_fonts or []
    audio_threshold = max(0, audio_threshold_kb) * 1024
    image_threshold = max(0, image_threshold_kb) * 1024

    input_bytes = input_zip.stat().st_size
    input_sha256 = sha256_file(input_zip)
    warnings: list[str] = []
    if input_sha256 == AUDITED_BGI_GAME_ZIP_SHA256:
        warnings.append(
            "Input game.zip matches renpy-v3144-1 audited save-state pin "
            f"({AUDITED_BGI_GAME_ZIP_SHA256}); verify renpy-resources.mjs before replacing."
        )

    remote_entries: dict[str, tuple[str, str]] = {}
    stats = {
        "legacyEngineDropped": 0,
        "legacyEngineBytes": 0,
        "placeholdersDropped": 0,
        "placeholdersBytes": 0,
        "staleBytecodeDropped": 0,
        "staleBytecodeBytes": 0,
        "redundantRpyDropped": 0,
        "redundantRpyBytes": 0,
        "rpycSlot1Stripped": 0,
        "rpycSlot1SavedBytes": 0,
        "fontsDropped": 0,
        "fontsDroppedBytes": 0,
        "audioExternalized": 0,
        "audioExternalizedBytes": 0,
        "imagesExternalized": 0,
        "imagesExternalizedBytes": 0,
    }
    externalized: list[dict] = []
    font_entries: list[tuple[str, int]] = []
    script_blobs: list[bytes] = []
    kept_entries: dict[str, bytes] = {}
    skipped_unparseable_images: list[str] = []
    input_entry_count = 0

    with zipfile.ZipFile(input_zip, "r") as zin:
        infos = zin.infolist()
        raw_map: dict[str, zipfile.ZipInfo] = {}
        for zi in infos:
            if zi.is_dir():
                continue
            norm = normalize_arcname(zi.filename)
            if not norm:
                continue
            input_entry_count += 1
            raw_map[norm] = zi

        existing_remote = raw_map.get("game/renpyweb_remote_files.txt")
        if existing_remote is not None:
            remote_entries = parse_remote_files(zin.read(existing_remote).decode("utf-8", errors="replace"))

        for norm in sorted(raw_map):
            zi = raw_map[norm]
            top = norm.split("/", 1)[0]
            if not keep_legacy_engine and top in LEGACY_ENGINE_ROOTS:
                stats["legacyEngineDropped"] += 1
                stats["legacyEngineBytes"] += zi.file_size
                continue
            if not keep_placeholders and top == "_placeholders":
                stats["placeholdersDropped"] += 1
                stats["placeholdersBytes"] += zi.file_size
                continue
            if (
                not keep_stale_bytecode
                and norm.startswith("game/cache/bytecode-")
                and norm.endswith(".rpyb")
                and norm != "game/cache/bytecode-311.rpyb"
            ):
                stats["staleBytecodeDropped"] += 1
                stats["staleBytecodeBytes"] += zi.file_size
                continue

            ext = file_ext(norm)
            if ext in FONT_EXTS:
                if should_drop_font(norm, drop_fonts):
                    stats["fontsDropped"] += 1
                    stats["fontsDroppedBytes"] += zi.file_size
                    continue
                font_entries.append((norm, zi.file_size))

            data = zin.read(zi)

            if not keep_redundant_rpy and norm.startswith("game/") and ext in (".rpy", ".rpym"):
                compiled_name = norm + "c"
                compiled_info = raw_map.get(compiled_name)
                if compiled_info is not None:
                    compiled_bytes = zin.read(compiled_info)
                    if (
                        len(compiled_bytes) >= 16
                        and compiled_bytes.startswith(RPYC2_HEADER)
                        and hashlib.md5(data).digest() == compiled_bytes[-16:]
                    ):
                        stats["redundantRpyDropped"] += 1
                        stats["redundantRpyBytes"] += len(data)
                        continue

            if norm.startswith("game/") and ext in AUDIO_EXTS and len(data) >= audio_threshold:
                rel = norm[len("game/"):]
                rtype = classify_audio_type(rel)
                remote_entries[rel] = (rtype, "-")
                externalized.append({"path": norm, "relpath": rel, "type": rtype, "bytes": len(data)})
                stats["audioExternalized"] += 1
                stats["audioExternalizedBytes"] += len(data)
                if not dry_run:
                    out_file = output_dir / "game" / rel
                    out_file.parent.mkdir(parents=True, exist_ok=True)
                    out_file.write_bytes(data)
                continue

            if norm.startswith("game/") and ext in IMAGE_EXTS and len(data) >= image_threshold:
                rel = norm[len("game/"):]
                if not is_ui_keep_image(rel):
                    dims = parse_image_size(data, ext)
                    if dims is not None:
                        w, h = dims
                        remote_entries[rel] = ("image", f"{w},{h}")
                        externalized.append({"path": norm, "relpath": rel, "type": "image", "size": [w, h], "bytes": len(data)})
                        stats["imagesExternalized"] += 1
                        stats["imagesExternalizedBytes"] += len(data)
                        if not dry_run:
                            out_file = output_dir / "game" / rel
                            out_file.parent.mkdir(parents=True, exist_ok=True)
                            out_file.write_bytes(data)
                        continue
                    skipped_unparseable_images.append(norm)

            if do_strip_rpyc_slot1 and ext in (".rpyc", ".rpymc"):
                stripped, changed = strip_rpyc_slot1(data)
                if changed:
                    stats["rpycSlot1Stripped"] += 1
                    stats["rpycSlot1SavedBytes"] += len(data) - len(stripped)
                    data = stripped

            blob = extract_script_search_blob(norm, data)
            if blob:
                script_blobs.append(blob)

            kept_entries[norm] = data

    if remote_entries:
        kept_entries["game/renpyweb_remote_files.txt"] = format_remote_files(remote_entries)

    combined_scripts_lower = b"\n".join(script_blobs).lower()
    referenced_fonts: list[dict] = []
    unreferenced_fonts: list[dict] = []
    for font_path, font_bytes in sorted(font_entries):
        basename = font_path.rsplit("/", 1)[-1]
        needle = basename.lower().encode("utf-8")
        escaped_needle = basename.lower().encode("unicode_escape")
        entry = {"path": font_path, "bytes": font_bytes}
        if needle in combined_scripts_lower or escaped_needle in combined_scripts_lower:
            referenced_fonts.append(entry)
        else:
            unreferenced_fonts.append(entry)

    out_zip = output_dir / "game.zip"
    output_bytes = 0
    if not dry_run:
        output_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out_zip, "w") as zout:
            for arcname in sorted(kept_entries):
                payload = kept_entries[arcname]
                ext = file_ext(arcname)
                method = zipfile.ZIP_STORED if ext in STORE_EXTS else zipfile.ZIP_DEFLATED
                zinfo = zipfile.ZipInfo(arcname, date_time=FIXED_ZIP_TIME)
                zinfo.compress_type = method
                zinfo.external_attr = 0o644 << 16
                if method == zipfile.ZIP_DEFLATED:
                    zout.writestr(zinfo, payload, compress_type=method, compresslevel=6)
                else:
                    zout.writestr(zinfo, payload, compress_type=method)
        output_bytes = out_zip.stat().st_size

    report = {
        "schema": 1,
        "dryRun": dry_run,
        "input": {"path": str(input_zip), "bytes": input_bytes, "sha256": input_sha256, "entries": input_entry_count},
        "output": {
            "zip": str(out_zip),
            "bytes": output_bytes if not dry_run else None,
            "sha256": sha256_file(out_zip) if not dry_run else None,
            "entries": len(kept_entries),
        },
        "stats": stats,
        "externalized": externalized,
        "skippedUnparseableImages": skipped_unparseable_images,
        "referencedFonts": referenced_fonts,
        "unreferencedFonts": unreferenced_fonts,
        "warnings": warnings,
    }
    if not dry_run:
        (output_dir / "slim-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Slim a Ren'Py Web game.zip archive.")
    p.add_argument("input_zip", type=Path)
    p.add_argument("--output-dir", required=True, type=Path)
    p.add_argument("--audio-threshold-kb", type=int, default=256)
    p.add_argument("--image-threshold-kb", type=int, default=256)
    p.add_argument("--keep-placeholders", action="store_true")
    p.add_argument("--keep-legacy-engine", action="store_true")
    p.add_argument("--keep-stale-bytecode", action="store_true")
    p.add_argument("--keep-redundant-rpy", action="store_true")
    p.add_argument("--strip-rpyc-slot1", action="store_true")
    p.add_argument("--drop-font", action="append", default=[])
    p.add_argument("--dry-run", action="store_true")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.input_zip.is_file():
        print(f"Input zip not found: {args.input_zip}", file=sys.stderr)
        return 1
    report = slim_game_zip(
        args.input_zip,
        args.output_dir,
        audio_threshold_kb=args.audio_threshold_kb,
        image_threshold_kb=args.image_threshold_kb,
        keep_placeholders=args.keep_placeholders,
        keep_legacy_engine=args.keep_legacy_engine,
        keep_stale_bytecode=args.keep_stale_bytecode,
        keep_redundant_rpy=args.keep_redundant_rpy,
        do_strip_rpyc_slot1=args.strip_rpyc_slot1,
        drop_fonts=args.drop_font,
        dry_run=args.dry_run,
    )
    print(json.dumps({
        "inputBytes": report["input"]["bytes"],
        "outputBytes": report["output"]["bytes"],
        "inputEntries": report["input"]["entries"],
        "outputEntries": report["output"]["entries"],
        "stats": report["stats"],
        "warnings": report["warnings"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
