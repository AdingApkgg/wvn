// 主站合作方只读当前发行包。此模块不处理远程 URL，不允许缺件时回源。
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  check,
  digest,
  sha,
} from "../player-kit/packages/player/src/bytes.mjs";
import {
  catalogLimit,
  signedBytes,
  validateCatalog,
} from "../player-kit/packages/player/src/static-catalog.mjs";

async function readIndex(file, signal) {
  signal?.throwIfAborted();
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    check(
      stat.isFile() && stat.size > 0 && stat.size <= catalogLimit,
      "INVALID_CATALOG_SIZE",
    );
    // 同一文件句柄按上限读取，多看一字节以识别核对长度后又增长的文件。
    const bytes = new Uint8Array(stat.size + 1);
    let total = 0;
    while (total < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(
        bytes,
        total,
        bytes.length - total,
        total,
      );
      if (!bytesRead) break;
      total += bytesRead;
    }
    check(total === stat.size, "INVALID_CATALOG_SIZE");
    return bytes.subarray(0, total);
  } finally {
    await handle.close();
  }
}

async function verify(doc, publicKey) {
  check(
    publicKey &&
      typeof publicKey === "object" &&
      !("d" in publicKey) &&
      typeof doc?.signature === "string" &&
      /^[A-Za-z0-9_-]{86}$/.test(doc.signature),
    "CATALOG_SIGNATURE",
  );
  const key = await crypto.subtle.importKey(
    "jwk",
    publicKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const signature = Buffer.from(doc.signature, "base64url");
  check(
    signature.toString("base64url") === doc.signature &&
      (await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        signature,
        signedBytes(doc),
      )),
    "CATALOG_SIGNATURE",
  );
}

export async function loadLocalCatalog(
  file,
  { publicKey, assetOrigins, sha256, signal },
) {
  const raw = await readIndex(file, signal);
  signal?.throwIfAborted();
  if (sha256 !== undefined)
    check(digest(sha256) && sha(raw) === sha256, "CATALOG_DIGEST");
  const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  await verify(doc, publicKey);
  signal?.throwIfAborted();
  validateCatalog(doc);
  check(
    Array.isArray(assetOrigins) &&
      assetOrigins.every(
        (o) =>
          typeof o === "string" &&
          o.startsWith("https://") &&
          new URL(o).origin === o,
      ),
    "UNTRUSTED_ORIGIN",
  );
  const origins = [
    ...new Set(assetOrigins.filter((o) => doc.assetOrigins.includes(o))),
  ];
  check(origins.length, "UNTRUSTED_ORIGIN");
  const items = doc.items.map(
    ({ workId, editionLabel, externalIds, registration: { entry } }) =>
      Object.freeze({
        workId,
        editionLabel,
        externalIds: Object.freeze(externalIds),
        versionId: entry.versionId,
        title: entry.title,
        engine: entry.runtimeKind ?? "ONS",
      }),
  );
  return Object.freeze({
    generatedAt: doc.generatedAt,
    origins: Object.freeze(origins),
    items: Object.freeze(items),
    findAll(query) {
      const fields = Object.entries(query);
      check(
        fields.length &&
          fields.every(
            ([k, v]) =>
              ["workId", "versionId", "vndb", "bangumi"].includes(k) &&
              typeof v === "string" &&
              v.length > 0 &&
              v.length <= 512 &&
              !/\p{Cc}/u.test(v),
          ),
        "INVALID_QUERY",
      );
      return items.filter((row) =>
        fields.every(
          ([k, v]) =>
            (k === "vndb" || k === "bangumi"
              ? row.externalIds?.[k]
              : row[k]) === v,
        ),
      );
    },
  });
}
