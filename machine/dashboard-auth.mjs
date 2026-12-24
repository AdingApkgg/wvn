import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { link, lstat, realpath, unlink } from "node:fs/promises";
import { createServer, request } from "node:http";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fail, need } from "./contract.mjs";

const unavailable = "ADMIN_CHECK_UNAVAILABLE";
const timeout = 2000;
async function privateDirectory(path) {
  need(
    typeof path === "string" &&
      isAbsolute(path) &&
      path === resolve(path) &&
      !path.includes("\0") &&
      Buffer.byteLength(path) <= 100,
    unavailable,
    503,
  );
  const dir = dirname(path);
  const info = await lstat(dir);
  need(
    info.isDirectory() &&
      info.uid === process.geteuid() &&
      (info.mode & 0o777) === 0o700 &&
      (await realpath(dir)) === dir,
    unavailable,
    503,
  );
  return dir;
}

// 仅在同用户的私有目录监听。短连接只传账号标识，不传令牌或账号详情。
export async function startDashboardAuth(path, active) {
  const dir = await privateDirectory(path);
  const server = createServer({ maxHeaderSize: 4096 }, async (req, res) => {
    res.setHeader("Connection", "close");
    res.setHeader("X-WVN-Auth", "admin-v1");
    const encoded = req.headers["x-wvn-account"];
    if (
      req.method !== "POST" ||
      req.url !== "/check" ||
      typeof encoded !== "string" ||
      !/^[A-Za-z0-9_-]{1,1366}$/.test(encoded)
    )
      return res.writeHead(400).end();
    const id = Buffer.from(encoded, "base64url").toString("utf8");
    if (
      !id ||
      id.length > 256 ||
      Buffer.from(id).toString("base64url") !== encoded
    )
      return res.writeHead(400).end();
    try {
      res.writeHead((await active(id)) === true ? 204 : 403).end();
    } catch {
      res.writeHead(503).end();
    }
  });
  server.setTimeout(timeout);
  // Node 在 close 时会自动 unlink 监听路径。使用独占的临时名监听，再原子
  // 绑定配置名，既不覆盖已有文件，也不在退出时误删后来替换的配置名。
  const local = join(dir, `.${randomBytes(8).toString("hex")}`);
  need(Buffer.byteLength(local) <= 100, unavailable, 503);
  server.listen(local);
  await once(server, "listening");
  const closeServer = () =>
    new Promise((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  let owned;
  try {
    owned = await lstat(local);
    await link(local, path);
  } catch (error) {
    await closeServer();
    throw error;
  }
  return async () => {
    if (!server.listening) return;
    await closeServer();
    const current = await lstat(path).catch(() => null);
    if (current?.dev === owned.dev && current.ino === owned.ino)
      await unlink(path);
  };
}

export async function checkDashboardAuth(path, accountId) {
  let status;
  try {
    await privateDirectory(path);
    const info = await lstat(path);
    need(info.isSocket() && info.uid === process.geteuid(), unavailable, 503);
    status = await new Promise((done, reject) => {
      const req = request(
        {
          socketPath: path,
          path: "/check",
          method: "POST",
          agent: false,
          headers: {
            "X-WVN-Account": Buffer.from(accountId).toString("base64url"),
          },
          signal: AbortSignal.timeout(timeout),
        },
        (res) => {
          res.resume();
          done(res.headers["x-wvn-auth"] === "admin-v1" ? res.statusCode : 503);
        },
      );
      req.on("error", reject);
      req.end();
    });
  } catch {
    fail(unavailable, 503);
  }
  need(status !== 403, "ADMIN_REQUIRED", 403);
  need(status === 204, unavailable, 503);
}
