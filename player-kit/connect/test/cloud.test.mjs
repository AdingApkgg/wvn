import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { snapshotDigest } from "@web-visual-novel/player/saves";
import { createCloudHandler } from "../src/server.mjs";
import { httpCloud, encodeSnapshot, verifySnapshot } from "../src/cloud.mjs";

test("宿主授权，断线重送，并发冲突，跨账号隔离及重启恢复", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cloud-"));
  const key = {
    profileKey: "test-A",
    versionId: "v1",
    pilotId: "pilot",
    engineReleaseId: "e",
    saveCompatibilityId: "s",
  };
  const second = { ...key, profileKey: "test-B" };
  let service;
  const server = createServer((req, res) => service.handle(req, res));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  let expiring = 0;
  const open = () =>
    createCloudHandler({
      filename: join(dir, "test.sqlite"),
      origin,
      maxRevisions: 2,
      authorize: (req, version) => {
        if (version !== "v1") return null;
        if (req.headers.cookie === "expires")
          return ++expiring === 1 ? key : null;
        return { a: key, b: second }[req.headers.cookie];
      },
    });
  service = open();
  t.after(async () => {
    server.close();
    service.close();
    await rm(dir, { recursive: true });
  });
  async function call(method, data = {}, status = 200, headers = {}) {
    const res = await fetch(origin + "/_wvn/" + method, {
      method: "POST",
      headers: {
        origin,
        cookie: "a",
        "X-WVN-Version": "v1",
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ key, ...data }),
    });
    assert.equal(res.status, status);
    return res.json();
  }
  await call("head", {}, 403, { cookie: "guest" });
  await call("head", {}, 403, { origin: "null" });
  await call("head", {}, 403, { origin: "https://foreign.invalid" });
  await call("head", {}, 403, { cookie: "b" });
  await call("head", { key: { ...key, saveCompatibilityId: "x" } }, 403);
  const expected = await call("head");
  const snapshot = {
    schema: 1,
    pilot: "pilot",
    files: [{ path: "save/1", mtime: 10, data: Uint8Array.of(0, 12, 255) }],
  };
  const digest = await snapshotDigest(snapshot);
  const input = {
    expected,
    captureId: "a".repeat(64),
    digest,
    snapshot: encodeSnapshot(snapshot),
  };
  await call("commit", { ...input, digest: "0".repeat(64) }, 422);
  await call("commit", input, 403, { cookie: "expires" });
  assert.equal(expiring, 2);
  const invalid = structuredClone(input);
  invalid.snapshot.files[0].path = "../escape";
  await call("commit", invalid, 422);
  assert.deepEqual(await call("head"), expected);
  const attempts = [input, { ...input, captureId: "b".repeat(64) }];
  const answers = await Promise.all(attempts.map((x) => call("commit", x)));
  const win = answers.findIndex((x) => x.status === "committed");
  assert.notEqual(win, -1);
  const { cursor } = answers[win];
  assert.deepEqual(answers[1 - win], { status: "conflict", current: cursor });
  assert.equal(cursor.generation, 1);
  service.close();
  service = open();
  assert.deepEqual(await call("commit", attempts[win]), answers[win]);
  await call("commit", { ...attempts[win], expected: cursor }, 409);
  const next = await call("commit", {
    ...input,
    expected: cursor,
    captureId: "c".repeat(64),
  });
  assert.equal(next.cursor.generation, 2);
  assert.deepEqual(await call("head"), next.cursor);
  await call("read", { id: cursor.head, key: second }, 404, { cookie: "b" });
  const other = {
    key: second,
    expected: await call("head", { key: second }, 200, { cookie: "b" }),
  };
  const otherAck = await call("commit", { ...input, ...other }, 200, {
    cookie: "b",
  });
  assert.equal(otherAck.cursor.generation, 1);
  assert.notEqual(otherAck.cursor.head, cursor.head);
  await call("read", { id: otherAck.cursor.head }, 404);
  await call(
    "commit",
    { ...input, expected: next.cursor, captureId: "d".repeat(64) },
    507,
  );
  assert.deepEqual(await call("head"), next.cursor);
  const historic = await call("read", { id: cursor.head });
  assert.deepEqual(
    await verifySnapshot(historic.snapshot, key, digest),
    snapshot,
  );
  await assert.rejects(verifySnapshot(historic.snapshot, key, "1".repeat(64)));
  const inspect = new DatabaseSync(join(dir, "test.sqlite"));
  try {
    assert.equal(
      inspect.prepare("SELECT count(*) n FROM snapshots").get().n,
      1,
    );
    assert.equal(
      inspect.prepare("SELECT count(*) n FROM revisions").get().n,
      3,
    );
    inspect.exec("UPDATE snapshots SET body='{}'");
    await call("read", { id: cursor.head }, 500);
  } finally {
    inspect.close();
  }
});

test("云存档仅在宿主同源发送，显式保留同源 POST 的 Origin", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(url);
    assert.equal(init.mode, "same-origin");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.referrerPolicy, "same-origin");
    return Response.json({ generation: 0 });
  };
  await httpCloud().head({ versionId: "demo" });
  assert.deepEqual(calls, ["/_wvn/head"]);
});
