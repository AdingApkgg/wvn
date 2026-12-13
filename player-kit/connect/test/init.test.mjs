import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  symlink,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const bin = fileURLToPath(new URL("../bin/wvn-init.mjs", import.meta.url));
const run = (to, fw) =>
  promisify(execFile)(process.execPath, [bin, to, "--framework", fw]);
test("创建独立站点，未知框架、同名目录和符号链接均拒绝写入", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "wvn-init-"));
  t.after(() => rm(root, { recursive: true }));
  await assert.rejects(run(join(root, "bad"), "constructor"));
  assert.deepEqual(await readdir(root), []);
  for (const fw of ["vanilla", "react", "vue", "svelte"]) {
    const dir = join(root, "test " + fw);
    await run(dir, fw);
    const app = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    assert.equal(app.dependencies["@web-visual-novel/player"], "0.1.0-alpha.6");
    if (process.versions.bun) {
      assert.match(app.scripts.start, /^bun run build/);
      assert.match(app.scripts.build, /bun --bun/);
      assert.equal(app.scripts.serve, "bun serve.mjs");
    } else {
      assert.equal(app.scripts.serve, "node serve.mjs");
    }
    assert.equal(Boolean(app.dependencies.react), fw === "react");
    await writeFile(join(dir, "config.mjs"), "mine");
    await assert.rejects(run(dir, fw));
    assert.equal(await readFile(join(dir, "config.mjs"), "utf8"), "mine");
  }
  const link = join(root, "linked");
  await symlink(root, link);
  await assert.rejects(run(link, "vanilla"));
  assert(!(await readdir(root)).includes("config.mjs"));
});
