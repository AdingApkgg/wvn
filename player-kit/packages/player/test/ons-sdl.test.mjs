import assert from "node:assert/strict";
import test from "node:test";
import { mountMidi, syncMousePosition } from "../runtime/ons/sdl.mjs";

test("stationary primary click resets stale SDL hover at the actual pointer, without extra clicks", (t) => {
  const events = [];
  const canvas = {
    ownerDocument: {},
    addEventListener(name, handler, capture) {
      assert.equal(name, "mousedown");
      assert.equal(capture, true);
      this.press = handler;
    },
    dispatchEvent(event) {
      events.push(event);
    },
  };
  const original = globalThis.MouseEvent;
  t.after(() => {
    if (original) globalThis.MouseEvent = original;
    else delete globalThis.MouseEvent;
  });
  globalThis.MouseEvent = class {
    constructor(type, position) {
      this.type = type;
      Object.assign(this, position);
    }
  };
  syncMousePosition(canvas);
  const point = { clientX: 121.5, clientY: 19, buttons: 1 };
  canvas.press({ ...point, button: 2 });
  canvas.ownerDocument.pointerLockElement = canvas;
  canvas.press({ ...point, button: 0 });
  canvas.ownerDocument.pointerLockElement = null;
  assert.equal(events.length, 0);
  for (let i = 0; i < 2; i++) canvas.press({ ...point, button: 0 });
  assert.deepEqual(
    events.map((e) => e.type),
    ["mouseleave", "mouseenter", "mouseleave", "mouseenter"],
  );
  for (const event of events)
    assert.deepEqual({ ...event }, { type: event.type, ...point });
});

function mount(files = [], legacy = true) {
  const data = new Map();
  mountMidi(
    {
      mkdirTree() {},
      writeFile(path, bytes) {
        data.set(path, bytes);
      },
      symlink(target, path) {
        data.set(path, target);
      },
    },
    files,
    legacy,
  );
  return data;
}

test("only legacy builds alias the MIDI scratch file and never shadow game files", () => {
  const alias = "/game/save/tmp.mus";
  assert.equal(mount().get(alias), "/save/tmp.mus");
  assert.equal(mount([], false).has(alias), false);
  for (const path of ["SAVE/tmp.mus", "save"])
    assert.equal(mount([{ path }]).has(alias), false);
});

test("TiMidity bank and drumset cover all programs with playable GF1 samples and safe release tails", () => {
  const data = mount();
  const [bank, drums] = data
    .get("/etc/timidity.cfg")
    .split("bank 0\n")[1]
    .split("drumset 0\n");
  for (const section of [bank, drums]) {
    const rows = section.trim().split("\n");
    assert.equal(rows.length, 128);
    for (const [index, row] of rows.entries()) {
      const [program, name] = row.split(" ");
      assert.equal(Number(program), index);
      const bytes = data.get("/etc/timidity/" + name + ".pat");
      assert.equal(new TextDecoder().decode(bytes.slice(0, 11)), "GF1PATCH110");
      const wave = new DataView(bytes.buffer, 239);
      const size = wave.getUint32(8, true);
      assert.equal(size, wave.byteLength - 96);
      assert.ok(bytes.subarray(335).some(Boolean));
      if (section === bank) {
        const end = wave.getUint32(16, true);
        assert.ok(wave.getUint8(55) & 4);
        assert.ok(end > 0 && end + 256 <= size);
        assert.equal(
          (wave.getUint16(20, true) * 2000) / end,
          wave.getUint32(30, true),
        );
      }
    }
  }
  assert.notDeepEqual(
    data.get("/etc/timidity/tone0.pat"),
    data.get("/etc/timidity/tone1.pat"),
  );
});

import { captureFilesystem } from "../runtime/player/emscripten.mjs";

test("MIDI scratch bytes cannot exhaust snapshot limits or hide nested saves", () => {
  const fs = {
    readdir: (path) => (path === "/save" ? ["tmp.mus", "slot"] : ["tmp.mus"]),
    lstat: (path) => ({
      mode: path === "/save/slot" ? "dir" : "file",
      size: path === "/save/tmp.mus" ? 4096 : 1,
      mtime: 0,
    }),
    isFile: (mode) => mode === "file",
    isDir: (mode) => mode === "dir",
    readFile(path) {
      assert.equal(path, "/save/slot/tmp.mus");
      return [42];
    },
  };
  const mounts = [{ path: "/save", prefix: "" }];
  const limits = { files: 1, fileBytes: 1, totalBytes: 1 };
  assert.throws(() => captureFilesystem(fs, mounts, limits), /limit/);
  const files = captureFilesystem(
    fs,
    mounts,
    limits,
    new Set(["/save/tmp.mus"]),
  );
  assert.deepEqual(files, [
    { path: "slot/tmp.mus", data: new Uint8Array([42]), mtime: 0 },
  ]);
});
