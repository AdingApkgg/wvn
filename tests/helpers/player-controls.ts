import { createHash } from "node:crypto";
import { players } from "../../public/player/registry.mjs";
import type { Pilot } from "../../public/ons/registry.mjs";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

// 仅用于离线 HTTP 测试。沿用已登记的引擎身份，构造完整的单文件转换清单和测试回执。
function conversionFor(p: Pilot, source: string) {
  const engineRelease = p.registeredEngineRelease;
  if (!engineRelease || !p.runtimeSHA256) throw Error("Missing converted engine");
  const engineResources = engineRelease.files.map(({path, sha256}, index) => ({
    path, sha256, key: "00000000-0000-4000-8000-00000000000" + index,
    originalPath: "engine/" + path, bytes: 128,
    contentType: path === "onsyuri.js" ? "text/javascript" : "application/wasm",
    url: "https://wvn-s3-zi0.saop.cc/" + sha256 + ".bin",
  }));
  return {
    schema: 1, workId: p.workId, versionId: p.versionId, pilot: p.id,
    namespace: "converted/" + p.versionId, gamePrefix: "game/", enginePrefix: "engine/",
    inventorySha256: sha256(p.versionId), manifestSHA256: sha256(source),
    runtimeSHA256: p.runtimeSHA256, engineIdentity: p.engine, resourceCount: 1,
    engineRelease, engineResources,
    proof: { complete: true, expectedObjects: 3, verifiedObjects: 3, missingObjects: 0,
      differenceCount: 0, pendingVersionBindings: 0, receiptSHA256: sha256("test-receipt:"+p.id),
      nativeAcceptanceSHA256: sha256("test-acceptance:"+p.id) },
  };
}

export function controlDocument(roster = players) {
  const entries = Object.fromEntries(roster.map(p => {
    const source = "runtimeKind" in p
      ? '<html><head></head><body><script src="engine.js"></script></body></html>'
      : JSON.stringify({args:[],files:[{path:"nscript.dat",lazyload:true}]});
    return [p.id, { source, bytes: Buffer.byteLength(source),
      sha1: createHash("sha1").update(source).digest("hex"),
      ...(p.converted ? {conversion: conversionFor(p, source)} : {}),
    }] as const;
  }));
  return {schema: 1, entries};
}
