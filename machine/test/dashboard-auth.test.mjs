import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkDashboardAuth, startDashboardAuth } from "../dashboard-auth.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "wvn-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, "admin.sock") };
}

const unavailable = { publicCode: "ADMIN_CHECK_UNAVAILABLE" };
test("每次都核对现有管理员，撤权、异常、超时和断开都拒绝", {
  timeout: 8000,
}, async (t) => {
  const { path } = await fixture(t);
  let active = true;
  const close = await startDashboardAuth(path, async (id) => {
    if (id === "offline") throw new Error("private error");
    if (id === "timeout") return new Promise(() => {});
    return active && id === "管理员";
  });
  try {
    await checkDashboardAuth(path, "管理员");
    active = false;
    await assert.rejects(checkDashboardAuth(path, "管理员"), {
      publicCode: "ADMIN_REQUIRED",
    });
    await assert.rejects(checkDashboardAuth(path, "offline"), unavailable);
    await assert.rejects(checkDashboardAuth(path, "timeout"), unavailable);
  } finally {
    await close();
  }
  await assert.rejects(checkDashboardAuth(path, "管理员"), unavailable);
  await assert.rejects(checkDashboardAuth(undefined, "管理员"), unavailable);
});

test("拒绝不安全的父目录、现有入口，退出时保留被替换的文件", async (t) => {
  const { dir, path } = await fixture(t);
  await chmod(dir, 0o755);
  await assert.rejects(
    startDashboardAuth(path, () => true),
    unavailable,
  );
  await chmod(dir, 0o700);
  const close = await startDashboardAuth(path, () => true);
  try {
    await assert.rejects(
      startDashboardAuth(path, () => false),
      { code: "EEXIST" },
    );
    await checkDashboardAuth(path, "owner");
    await rename(path, `${path}.original`);
    await writeFile(path, "keep", { flag: "wx" });
    await assert.rejects(checkDashboardAuth(path, "owner"), unavailable);
  } finally {
    await close();
  }
  assert.equal(await readFile(path, "utf8"), "keep");
});
