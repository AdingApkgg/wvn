import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { need } from "./contract.mjs";
export async function secret(path) {
  const stat = await lstat(path);
  need(stat.isFile() && (stat.mode & 0o077) === 0, "PRIVATE_FILE_REQUIRED");
  return readFile(path, "utf8");
}
export function origin(s) {
  const u = new URL(s);
  need(u.protocol === "https:" && u.origin === s, "HTTPS_ORIGIN_REQUIRED");
  return s;
}
export async function settings(withKey = false) {
  const root = await realpath(process.env.WVN_MACHINE_ROOT);
  need(((await lstat(root)).mode & 0o077) === 0, "PRIVATE_DIRECTORY_REQUIRED");
  const api = origin(process.env.WVN_MACHINE_ORIGIN);
  need(new URL(api).hostname === "127.0.0.1", "LOOPBACK_REQUIRED");
  const assets = origin(process.env.WVN_MACHINE_ASSETS);
  const env = { root, api, assets };
  if (withKey) {
    const key = JSON.parse(await secret(join(root, "private.jwk")));
    const pub = JSON.parse(await readFile(join(root, "public.jwk")));
    need(!pub.d && key.x === pub.x && key.y === pub.y, "KEY_MISMATCH");
    const alg = { name: "ECDSA", namedCurve: "P-256" };
    env.key = await crypto.subtle.importKey("jwk", key, alg, false, ["sign"]);
    env.publicKey = await crypto.subtle.importKey("jwk", pub, alg, false, [
      "verify",
    ]);
  }
  return env;
}
