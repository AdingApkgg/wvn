import {
  partition,
  validateSnapshot,
  snapshotDigest,
} from "@web-visual-novel/player/saves";

function encode(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  const parts = [];
  for (let i = 0; i < bytes.length; i += 24576)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  return parts.join("");
}
function decode(text) {
  if (typeof text !== "string" || text.length > 44739244)
    throw Error("INVALID_BYTES");
  return Uint8Array.fromBase64
    ? Uint8Array.fromBase64(text, { lastChunkHandling: "strict" })
    : Uint8Array.from(atob(text), (x) => x.charCodeAt(0));
}
export function encodeSnapshot(snapshot) {
  return {
    ...snapshot,
    files: snapshot.files.map((f) => ({ ...f, data: encode(f.data) })),
  };
}
export async function verifySnapshot(raw, key, digest) {
  if (!Array.isArray(raw?.files) || raw.files.length > 512)
    throw Error("INVALID_FILES");
  const copy = validateSnapshot(
    { ...raw, files: raw.files.map((f) => ({ ...f, data: decode(f.data) })) },
    key,
  );
  if (
    !copy.files.some((f) => f.data.length) ||
    (await snapshotDigest(copy)) !== digest
  )
    throw Error("DIGEST_MISMATCH");
  return copy;
}

export function httpCloud() {
  async function request(action, key, data, signal) {
    const res = await fetch("/_wvn/" + action, {
      method: "POST",
      redirect: "error",
      mode: "same-origin",
      // 页面可禁发 Referer。Firefox 和 WebKit 在该策略下会把同源 POST 的
      // Origin 也变成 null。仅为同源云存档请求指定策略，仍拒绝重定向。
      referrerPolicy: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-WVN-Version": encodeURIComponent(key.versionId),
      },
      body: JSON.stringify({ key, ...data }),
      signal,
    });
    if (!res.ok) throw Error("CLOUD_HTTP_" + res.status);
    return res.json();
  }
  return {
    head: (key, signal) => request("head", key, {}, signal),
    async read(key, id, signal) {
      const { cursor, snapshot } = await request("read", key, { id }, signal);
      if (cursor.partition !== partition(key) || cursor.head !== id)
        throw Error("WRONG_REVISION");
      return {
        cursor,
        snapshot: await verifySnapshot(snapshot, key, cursor.digest),
      };
    },
    commit: (key, input, signal) =>
      request(
        "commit",
        key,
        { ...input, snapshot: encodeSnapshot(input.snapshot) },
        signal,
      ),
  };
}
