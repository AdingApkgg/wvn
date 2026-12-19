import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  detectOnsVideoType,
  installOnsVideoBridge,
  readOnsFile,
} from "../runtime/ons/video.mjs";

function element(tag) {
  return {
    tagName: tag.toUpperCase(),
    attributes: {},
    children: [],
    id: "",
    listeners: {},
    paused: true,
    playCalls: 0,
    loads: 0,
    style: {},
    append(child) {
      this.children.push(child);
    },
    addEventListener(type, listener) {
      this.listeners[type] ??= [];
      this.listeners[type].push(listener);
    },
    removeAttribute(name) {
      delete this.attributes[name];
      if (name === "src") this.src = "";
    },
    pause() {
      this.paused = true;
    },
    load() {
      this.loads += 1;
    },
    play() {
      this.playCalls += 1;
      this.paused = false;
      return this.playResult ?? Promise.resolve();
    },
  };
}

function fixture(readFileResult) {
  const canvas = element("canvas");
  canvas.id = "canvas";
  const body = element("body");
  const scope = {
    Blob,
    URL: {
      blobs: new Map(),
      next: 0,
      revoked: [],
      createObjectURL(blob) {
        const source = `blob:ons-test/${++this.next}`;
        this.blobs.set(source, blob);
        return source;
      },
      revokeObjectURL(source) {
        this.revoked.push(source);
        this.blobs.delete(source);
      },
    },
    document: {
      body,
      createElement: element,
      getElementById(id) {
        return id === "canvas" ? canvas : null;
      },
    },
    g_onsyuri_module: {
      FS: {
        readFile(path, options) {
          assert.equal(options.encoding, "binary");
          if (readFileResult instanceof Error) throw readFileResult;
          assert.equal(path, "/game/op.webm");
          return readFileResult;
        },
      },
      wait_video: false,
    },
  };
  const bridge = installOnsVideoBridge(scope);
  assert(bridge);
  return { ...scope, body, bridge, canvas, video: bridge.video };
}

const webm = () => new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);

test("ONS shell loads the video bridge before the engine runtime", async () => {
  const html = await readFile(
    new URL("../shell/ons.html", import.meta.url),
    "utf8",
  );
  assert.match(
    html,
    /<script type="module" src="\.\.\/runtime\/ons\/video\.mjs" crossorigin="anonymous"><\/script>/,
  );
  assert.notEqual(html.indexOf("../runtime/ons/video.mjs"), -1);
  assert(
    html.indexOf("../runtime/ons/video.mjs") <
      html.indexOf("../runtime/ons/runtime.js"),
  );
  const runtime = await readFile(
    new URL("../runtime/ons/runtime.js", import.meta.url),
    "utf8",
  );
  assert.match(runtime, /URL\.revokeObjectURL=localResources\.revokeURL/);
});

test("media type follows converted bytes first and falls back to the file extension", () => {
  assert.equal(detectOnsVideoType(webm(), "/game/op.mpg"), "video/webm");
  assert.equal(
    detectOnsVideoType(
      new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]),
      "/game/op",
    ),
    "video/mp4",
  );
  assert.equal(
    detectOnsVideoType(new Uint8Array([79, 103, 103, 83]), "/game/op"),
    "video/ogg",
  );
  assert.equal(
    detectOnsVideoType(new Uint8Array([0, 0, 1, 0xba]), "/game/op"),
    "video/mpeg",
  );
  assert.equal(
    detectOnsVideoType(new Uint8Array([9]), "/game/OP.MP4"),
    "video/mp4",
  );
  assert.equal(detectOnsVideoType(new Uint8Array([9]), "/game/op.unknown"), "");
});

test("movie file lookup keeps exact matches first and resolves casing per path segment", () => {
  const data = webm();
  const reads = [];
  const directories = [];
  const fs = {
    readFile(path, options) {
      reads.push(path);
      assert.deepEqual(options, { encoding: "binary" });
      if (path === "/game/exact.webm" || path === "/game/Movies/OP.WEBM")
        return data;
      throw Error(`missing ${path}`);
    },
    readdir(path) {
      directories.push(path);
      return (
        {
          "/": ["game"],
          "/game": ["Movies", "exact.webm"],
          "/game/Movies": ["OP.WEBM"],
        }[path] ?? []
      );
    },
  };

  assert.equal(
    readOnsFile(fs, "/game/exact.webm", { encoding: "binary" }),
    data,
  );
  assert.deepEqual(directories, []);
  assert.equal(
    readOnsFile(fs, "/game/movies/op.webm", { encoding: "binary" }),
    data,
  );
  assert.deepEqual(reads, [
    "/game/exact.webm",
    "/game/movies/op.webm",
    "/game/Movies/OP.WEBM",
  ]);
  assert.deepEqual(directories, ["/", "/game", "/game/Movies"]);
});

test("playing a video hides the canvas and ending restores the engine wait flag", () => {
  const {
    bridge,
    canvas,
    document,
    g_onsyuri_module,
    playVideo,
    URL: urls,
    video,
    videoEnded,
  } = fixture(webm());
  assert.equal(playVideo, bridge.playVideo);
  assert.equal(videoEnded, bridge.finish);
  assert.equal(video.playsInline, true);
  assert.equal(video.disablePictureInPicture, true);
  assert.equal(video.ariaHidden, "true");
  assert.equal(document.body.children[0], video);
  assert.equal(video.style.display, undefined);
  assert.match(video.style.cssText, /display:none/);

  bridge.playVideo("/game/op.webm", 1, 0);
  assert.equal(g_onsyuri_module.wait_video, true);
  assert.equal(video.playCalls, 1);
  assert.equal(canvas.style.display, "none");
  assert.equal(video.style.display, "block");
  assert.equal(video.loop, false);
  assert.equal(typeof video.onclick, "function");
  const source = video.src;
  assert(source.startsWith("blob:ons-test/"));
  assert.equal(urls.blobs.get(source).type, "video/webm");

  video.listeners.ended[0]();
  assert.equal(g_onsyuri_module.wait_video, false);
  assert.equal(canvas.style.display, "");
  assert.equal(video.style.display, "none");
  assert.equal(video.onclick, null);
  assert.equal(video.src, "");
  assert.deepEqual(urls.revoked, [source]);
  assert.equal(video.loads, 1);
});

test("click skip, loop playback and the videoEnded alias follow the ONS contract", () => {
  const { bridge, g_onsyuri_module, video } = fixture(webm());
  bridge.playVideo("/game/op.webm", 0, 1);
  assert.equal(video.onclick, null);
  assert.equal(video.loop, true);
  assert.equal(g_onsyuri_module.wait_video, true);
  bridge.finish();
  assert.equal(g_onsyuri_module.wait_video, false);
});

test("playback rejection, media errors and file-read failures cannot deadlock the engine", async (t) => {
  const logged = [];
  const error = console.error;
  console.error = (...args) => logged.push(args);
  t.after(() => {
    console.error = error;
  });
  {
    const { bridge, g_onsyuri_module, video } = fixture(webm());
    video.playResult = Promise.reject(Error("synthetic autoplay rejection"));
    bridge.playVideo("/game/op.webm", 1, 0);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(g_onsyuri_module.wait_video, false);
  }
  {
    const { bridge, g_onsyuri_module, video } = fixture(webm());
    bridge.playVideo("/game/op.webm", 1, 0);
    video.listeners.error[0]({ synthetic: true });
    assert.equal(g_onsyuri_module.wait_video, false);
  }
  {
    const { bridge, g_onsyuri_module } = fixture(Error("missing file"));
    bridge.playVideo("/game/op.webm", 1, 0);
    assert.equal(g_onsyuri_module.wait_video, false);
  }
  assert.equal(logged.length, 3);
});
