// 正式版本来自当前发行目录和仓库公钥，机器接口不能提供清单、地址或公钥。
// 此处只核验登记和清单。对象正文、实际游玩及主站数据库状态是独立条件。
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { players } from "../public/player/registry.mjs";
import { check } from "../player-kit/packages/player/src/bytes.mjs";
import { createSession } from "../player-kit/packages/player/src/resources.mjs";
import { catalogLimit } from "../player-kit/packages/player/src/static-catalog.mjs";
import { loadLocalCatalog } from "./local-catalog.mjs";

const root = new URL("../build/client/assets/wvn-player/catalog/v1/", import.meta.url);
const origin = "https://cdn.galgame.ing";
// 与 accounts-server.ts 的 CasManifestService、converted-registration.mjs 一致。
const packNamespace = "b2/web-visual-novel/snapshot-20261028";
const packInventory = "fbdfcc49da7b16325482f82657cf7720454c43a03e67fed462386ba824daca01";
const index = new URL("catalog.json", root);
const key = new URL("../player-kit/catalog-public.jwk", import.meta.url);
const byVersion = new Map(players.map((p) => [p.versionId, p]));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const parse = (raw) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));

async function read(file, limit, expected) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    check(
      stat.isFile() && stat.size > 0 && stat.size <= limit &&
        (expected === undefined || expected === stat.size),
      "LIVE_FILE_SIZE",
    );
    const bytes = new Uint8Array(stat.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    check(used === stat.size, "LIVE_FILE_SIZE");
    return bytes.subarray(0, used);
  } finally {
    await handle.close();
  }
}

async function signedItems(publicKey) {
  // 公开查询只给出投影。将原始登记行与它验签的同一份字节绑定，防止换档。
  const raw = await read(index, catalogLimit);
  await loadLocalCatalog(index, { publicKey, assetOrigins: [origin], sha256: digest(raw) });
  const doc = parse(raw);
  check(
    doc.assetOrigins.length === 1 && doc.assetOrigins[0] === origin &&
      doc.objectUrlTemplate === "{origin}/{sha256}.bin",
    "LIVE_ORIGIN",
  );
  return doc.items;
}

function identity(item) {
  const { entry, engineReleaseId, saveCompatibilityId } = item.registration;
  const player = byVersion.get(entry.versionId);
  check(
    player && item.workId === player.workId &&
      (player.converted || item.registration.inventorySha256 === packInventory) &&
      ["id", "title", "engine", "runtimeKind", "mount", "extraMount", "legacyDirectory", "sourceImport", "engineFiles"]
        .every((k) => isDeepStrictEqual(player[k], entry[k])) &&
      // Artemis 导出器可从 Pack 补出旧登记未写入的启动文件摘要。
      Object.entries(player.packageFiles ?? {}).every(([path, sha]) => entry.packageFiles?.[path] === sha) &&
      (entry.runtimeKind === "RenPy" || engineReleaseId === (player.registeredEngineRelease?.id ?? player.engine)) &&
      saveCompatibilityId === "wvn-v1-" + player.versionId,
    "LIVE_REGISTRATION",
  );
  // 只绑定目标，目录重新生成时间和其他作品的变化不影响同一版本的任务。
  return { player, artifactDigest: digest(JSON.stringify(["wvn-live-v1", player, item])) };
}

async function verifyManifest(registration, player) {
  const { entry: { versionId }, manifest } = registration;
  const file = new URL(manifest.sha256 + ".bin", root);
  // 使用 SDK 的严格解码路径：先对原始字节核 SHA，再校验逻辑地址与
  // Pack 分页、条目、偏移和引擎绑定。只初始化，不读取对象或预载正文。
  const session = await createSession({
    ref: { versionId },
    policy: { versions: [registration], assetOrigins: [origin], cache: false },
    catalog: {
      resolve: async () => ({
        versionId, profileKey: "inventory-check", manifestSha256: manifest.sha256,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
      readManifest: () => read(file, manifest.bytes, manifest.bytes),
    },
    objects: { locate() { throw Error("UNEXPECTED_OBJECT_READ"); } },
  });
  try {
    check(session.cas.resources.length > 0, "LIVE_EMPTY_MANIFEST");
    if (player.converted) {
      const release = player.registeredEngineRelease;
      const { engineResources, ons } = session.cas;
      check(
        ons?.engineRelease?.id === release?.id && ons.engine === player.engine &&
          engineResources.files.length === 2 &&
          ["onsyuri.js", "onsyuri.wasm"].every((path) =>
            [release.files, engineResources.files, ons.engineRelease.files].every((files) =>
              files.some((f) => f.path === path && f.sha256 === player.engineFiles[path]))),
        "LIVE_CONVERTED_ENGINE",
      );
    } else {
      check(session.cas.packManifest, "LIVE_PACK_REQUIRED");
    }
    for (const [path, sha] of Object.entries(registration.entry.packageFiles ?? {}))
      check(session.rows.get(path)?.sha256 === sha, "LIVE_BOOTSTRAP_MISMATCH");
    // 仅从已验签并解码的 Pack 计算指针字段。引擎依赖不计入游戏条目数。
    if (!player.converted) {
      const { pageBytes, smallFileMaxBytes, packs } = session.cas.packManifest;
      return { pageBytes, smallFileMaxBytes, packCount: packs.length, entryCount: session.cas.resources.length };
    }
  } finally {
    session.close();
  }
}

export async function loadLiveInventory() {
  const publicKey = parse(await read(key, 4096));
  const inventory = new Map();
  for (const item of await signedItems(publicKey)) {
    const { player, artifactDigest } = identity(item);
    const { workId, versionId, slot } = player;
    const { manifest, inventorySha256, engineReleaseId } = item.registration;
    inventory.set(versionId, Object.freeze({
      workId, versionId, slot, pilot: player.id, engine: player.runtimeKind ?? "ONS",
      namespace: player.converted ? "converted/" + versionId : packNamespace,
      converted: !!player.converted, artifactDigest, inventorySha256, engineReleaseId,
      manifestSha256: manifest.sha256, manifestBytes: manifest.bytes,
      async verify() {
        const current = (await signedItems(publicKey)).find((r) => r.registration.entry.versionId === versionId);
        check(current && identity(current).artifactDigest === artifactDigest, "LIVE_INVENTORY_CHANGED");
        return verifyManifest(current.registration, player);
      },
    }));
  }
  return inventory;
}
