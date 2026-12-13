import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { frameworks, commands } from "../docs/portal/examples.mjs"
import { catalogOptions } from "../player-kit/connect/starter/config.mjs"

// 先运行 npm run build:docs，下面核对实际交付的静态文件。
const dir = new URL("../build/client/assets/wvn-player/docs/", import.meta.url)
const html = await readFile(new URL("index.html", dir), "utf8")
const metadata = async path => JSON.parse(await readFile(new URL("../" + path, import.meta.url)))
const connect = await metadata("player-kit/connect/package.json")
const player = await metadata("player-kit/packages/player/package.json")

test("无需执行浏览器脚本即可阅读完整文档，锚点和资源有效", async () => {
  const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), m=>m[1])
  assert.equal(ids.length, new Set(ids).size)
  for (const [,anchor] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(anchor),anchor)
  for (const id of ["start","frameworks","playground","catalog","player","saves","mcp","releases"])
    assert.ok(html.includes(`<section id="${id}">`))
  const assets = [...html.matchAll(/(?:src|href)="\/assets\/wvn-player\/docs\/(docs-([a-f0-9]+)\.(?:css|js))"/g)]
  assert.equal(assets.length,2)
  for (const [,file,hash] of assets) {
    const raw = await readFile(new URL(file,dir))
    assert.equal(hash,createHash("sha256").update(raw).digest("hex").slice(0,12))
  }
  assert.equal((html.match(/<script\b/g)||[]).length,1)
  assert.doesNotMatch(html,/\/srv\/wvn|\/Users\/|\/home\/i\/|CONNECT_VERSION|PLAYER_VERSION/)
})

test("示例与发布包、SDK 固定依赖及目录公钥完全一致", async () => {
  assert.equal(connect.dependencies[player.name],player.version)
  assert.deepEqual(catalogOptions.publicKey,await metadata("player-kit/catalog-public.jwk"))
  const downloads = "https://github.com/AdingApkgg/wvn/releases/download/connect-v"+connect.version+"/"
  for (const pkg of [connect,player]) {
    assert.ok(html.includes(downloads+pkg.name.slice(1).replace("/","-")+"-"+pkg.version+".tgz"))
    assert.ok(html.includes(pkg.name+"<span>@</span>"+pkg.version))
  }
  assert.ok(html.includes(downloads+"SHA256SUMS"))
  assert.deepEqual(Object.keys(frameworks).sort(),["react","svelte","vanilla","vue"])
  for (const [id,fw] of Object.entries(frameworks)) {
    const suffix=id==="vanilla"?"":"/"+id
    assert.ok(connect.exports["."+suffix])
    assert.ok(fw.snippet.includes(connect.name+suffix+'"'))
    assert.ok(commands(id).includes("--framework "+id+" --install"))
  }
})
