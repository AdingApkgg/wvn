#!/usr/bin/env python3
"""Unit tests for scripts/slim-renpy-game-zip.py."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import struct
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parents[1] / "scripts" / "slim-renpy-game-zip.py"
SPEC = importlib.util.spec_from_file_location("slim_renpy_game_zip", MODULE_PATH)
assert SPEC and SPEC.loader
MOD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)


def make_png(w: int, h: int, pad: int = 0) -> bytes:
    def chunk(ctype: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", zlib.crc32(ctype + data) & 0xFFFFFFFF)
    body = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
    if pad:
        body += chunk(b"tEXt", b"p" * pad)
    return body + chunk(b"IEND", b"")


def make_jpeg(w: int, h: int) -> bytes:
    # Standard SOF0: precision(1) + height(2) + width(2) + components(1) + comp spec(3) = 9 bytes payload
    payload = struct.pack(">BHHBBBB", 8, h, w, 1, 1, 0x11, 0)
    return b"\xff\xd8\xff\xc0" + struct.pack(">H", len(payload) + 2) + payload + b"\xff\xd9"


def make_webp_vp8x(w: int, h: int) -> bytes:
    vp8x = b"VP8X" + struct.pack("<I", 10) + b"\x00\x00\x00\x00" + (w - 1).to_bytes(3, "little") + (h - 1).to_bytes(3, "little")
    return b"RIFF" + struct.pack("<I", len(vp8x) + 4) + b"WEBP" + vp8x


def make_webp_vp8l(w: int, h: int) -> bytes:
    bits = ((h - 1) << 14) | (w - 1)
    payload = b"\x2f" + struct.pack("<I", bits)
    chunk = b"VP8L" + struct.pack("<I", len(payload)) + payload + (b"\x00" if len(payload) % 2 else b"")
    return b"RIFF" + struct.pack("<I", len(chunk) + 4) + b"WEBP" + chunk


def make_rpyc2(slot1: bytes, slot2: bytes, trailer: bytes) -> bytes:
    c1 = zlib.compress(slot1)
    c2 = zlib.compress(slot2)
    off1 = 10 + 12 * 3
    off2 = off1 + len(c1)
    header = (
        b"RENPY RPC2"
        + struct.pack("<III", 1, off1, len(c1))
        + struct.pack("<III", 2, off2, len(c2))
        + b"\x00" * 12
    )
    return header + c1 + c2 + trailer


class SlimRenpyGameZipTest(unittest.TestCase):
    def test_image_dimension_parsers(self) -> None:
        self.assertEqual(MOD.parse_image_size(make_png(320, 240), ".png"), (320, 240))
        self.assertEqual(MOD.parse_image_size(make_jpeg(640, 480), ".jpg"), (640, 480))
        self.assertEqual(MOD.parse_image_size(make_webp_vp8x(1280, 720), ".webp"), (1280, 720))
        self.assertEqual(MOD.parse_image_size(make_webp_vp8l(800, 600), ".webp"), (800, 600))
        self.assertIsNone(MOD.parse_image_size(b"not an image", ".png"))

    def test_end_to_end_slim_and_determinism(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "game.zip"
            rpy_same = b"define gui.text_font = 'used.ttf'\n"
            rpy_diff = b"label diff: pass\n"
            rpyc_same = make_rpyc2(b"slot1-old" * 20, b"used.ttf mixed.ttf slot2" * 5, hashlib.md5(rpy_same).digest())
            rpyc_diff = make_rpyc2(b"slot1-diff", b"slot2-diff", b"\x01" * 16)
            big_png = make_png(100, 80, pad=4096)
            ui_png = make_png(64, 64, pad=4096)
            big_wav = b"RIFF" + b"0" * 4096
            big_voice = b"OggS" + b"1" * 4096

            with zipfile.ZipFile(src, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("renpy/bootstrap.py", b"legacy engine")
                zf.writestr("pygame_sdl2/init.py", b"legacy sdl")
                zf.writestr("lib/python3.11/os.pyc", b"legacy stdlib")
                zf.writestr("_placeholders/images/bg.png", b"tiny")
                zf.writestr("game/cache/bytecode-39.rpyb", b"old")
                zf.writestr("game/cache/bytecode-311.rpyb", b"keep")
                zf.writestr("game/script.rpy", rpy_same)
                zf.writestr("game/script.rpyc", rpyc_same)
                zf.writestr("game/diff.rpy", rpy_diff)
                zf.writestr("game/diff.rpyc", rpyc_diff)
                zf.writestr("game/fonts/used.ttf", b"T" * 1024)
                zf.writestr("game/fonts/mixed.TTF", b"M" * 1024)
                zf.writestr("game/fonts/unused.otf", b"O" * 1024)
                zf.writestr("game/bgm/theme.wav", big_wav)
                zf.writestr("game/voice/line01.ogg", big_voice)
                zf.writestr("game/images/bg.png", big_png)
                zf.writestr("game/gui/button.png", ui_png)
                zf.writestr("game/images/corrupt.png", b"bad" * 1500)
                zf.writestr("game/renpyweb_remote_files.txt", "existing/a.ogg\nmusic -\n")

            out1 = root / "out1"
            out2 = root / "out2"
            r1 = MOD.slim_game_zip(src, out1, audio_threshold_kb=2, image_threshold_kb=2, do_strip_rpyc_slot1=True)
            r2 = MOD.slim_game_zip(src, out2, audio_threshold_kb=2, image_threshold_kb=2, do_strip_rpyc_slot1=True)

            # Bit-for-bit deterministic output
            self.assertEqual(r1["output"]["sha256"], r2["output"]["sha256"])

            with zipfile.ZipFile(out1 / "game.zip", "r") as zout:
                names = set(zout.namelist())
                self.assertNotIn("renpy/bootstrap.py", names)
                self.assertNotIn("pygame_sdl2/init.py", names)
                self.assertNotIn("lib/python3.11/os.pyc", names)
                self.assertNotIn("_placeholders/images/bg.png", names)
                self.assertNotIn("game/cache/bytecode-39.rpyb", names)
                self.assertIn("game/cache/bytecode-311.rpyb", names)
                self.assertNotIn("game/script.rpy", names)
                self.assertIn("game/script.rpyc", names)
                self.assertIn("game/diff.rpy", names)
                self.assertNotIn("game/bgm/theme.wav", names)
                self.assertNotIn("game/voice/line01.ogg", names)
                self.assertNotIn("game/images/bg.png", names)
                self.assertIn("game/gui/button.png", names)
                self.assertIn("game/images/corrupt.png", names)

                # Smart compression: .rpyc stored, .ttf deflated
                self.assertEqual(zout.getinfo("game/script.rpyc").compress_type, zipfile.ZIP_STORED)
                self.assertEqual(zout.getinfo("game/fonts/used.ttf").compress_type, zipfile.ZIP_DEFLATED)

                # Strip slot 1 preserved slot 2 and MD5 trailer
                stripped_rpyc = zout.read("game/script.rpyc")
                slots, trailer = MOD.parse_rpyc2_slots(stripped_rpyc)
                self.assertEqual([s for s, _ in slots], [2])
                self.assertEqual(zlib.decompress(slots[0][1]), b"used.ttf mixed.ttf slot2" * 5)
                self.assertEqual(trailer, hashlib.md5(rpy_same).digest())

                remote = MOD.parse_remote_files(zout.read("game/renpyweb_remote_files.txt").decode("utf-8"))
                self.assertEqual(remote["existing/a.ogg"], ("music", "-"))
                self.assertEqual(remote["bgm/theme.wav"], ("music", "-"))
                self.assertEqual(remote["voice/line01.ogg"], ("voice", "-"))
                self.assertEqual(remote["images/bg.png"], ("image", "100,80"))

            self.assertEqual((out1 / "game/bgm/theme.wav").read_bytes(), big_wav)
            self.assertEqual((out1 / "game/voice/line01.ogg").read_bytes(), big_voice)
            self.assertEqual((out1 / "game/images/bg.png").read_bytes(), big_png)
            self.assertEqual(r1["skippedUnparseableImages"], ["game/images/corrupt.png"])
            self.assertEqual([f["path"] for f in r1["referencedFonts"]], ["game/fonts/mixed.TTF", "game/fonts/used.ttf"])
            self.assertEqual([f["path"] for f in r1["unreferencedFonts"]], ["game/fonts/unused.otf"])
            self.assertTrue((out1 / "slim-report.json").is_file())
            self.assertEqual(json.loads((out1 / "slim-report.json").read_text())["stats"]["rpycSlot1Stripped"], 2)


if __name__ == "__main__":
    unittest.main()
