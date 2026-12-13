// 仅用于空的测试工作目录，不携带作品或真实身份。
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha } from "../db.mjs";
export async function fixture(root) {
  const path = join(root, "inputs", "v112233");
  await mkdir(join(path, "game"), { recursive: true });
  const rows = [];
  for (const [name, data] of [
    ["index.html", Buffer.from("fixture")],
    ["scene.txt", Buffer.alloc(16384, 67)],
    ["large.bin", Buffer.alloc(400000, 17)],
  ]) {
    await writeFile(join(path, "game", name), data, { flag: "wx" });
    rows.push({
      path: name,
      bytes: data.length,
      sha256: sha(data),
      contentType: "application/octet-stream",
      lazyload: true,
    });
  }
  const metadata = {
    workId: "v112233",
    externalIds: { vndb: "v112233" },
    editionLabel: "QA",
    publicDistribution: true,
    entry: {
      id: "test-tyrano",
      title: "Fixture",
      versionId: crypto.randomUUID(),
      runtimeKind: "Tyrano",
      engine: "test",
    },
    engineResources: { id: "fixture", files: [] },
    saveCompatibilityId: "test",
    files: rows,
  };
  await writeFile(join(path, "source.json"), JSON.stringify(metadata), {
    flag: "wx",
  });
  return metadata;
}
