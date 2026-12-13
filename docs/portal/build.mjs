import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { fileURLToPath } from "node:url"
import { resolve } from "node:path"
import { evaluate } from "@mdx-js/mdx"
import { createElement as h } from "react"
import * as runtime from "react/jsx-runtime"
import { renderToStaticMarkup } from "react-dom/server"
import { build } from "vite"
import { commands, frameworks } from "./examples.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const here = name => fileURLToPath(new URL(name, import.meta.url))
const output = resolve(root, "build/client/assets/wvn-player/docs")
const prefix = "/assets/wvn-player/docs/"
const pkg = async folder => JSON.parse(await readFile(resolve(root,"player-kit",folder,"package.json"), "utf8"))
const connect = await pkg("connect")
const player = await pkg("packages/player")
if (connect.dependencies[player.name] !== player.version) throw Error("SDK_VERSION_MISMATCH")
const github = "https://github.com/AdingApkgg/wvn"
const tag = "connect-v" + connect.version
const links = [
  ["start", "快速开始", "M4 13 14 3v7h6L10 21v-8Z"],
  ["frameworks", "框架接入", "m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16"],
  ["playground", "目录试验台", "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm5 4 6 4-6 4Z"],
  ["catalog", "目录与资源", "m2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5"],
  ["player", "播放器 API", "M3 4h18v13H3zM8 21h8m-4-4v4m-2-9 4-2-4-2Z"],
  ["saves", "云存档", "M6 18a4 4 0 0 1-1-7.87A7 7 0 0 1 18.8 9a4.6 4.6 0 0 1-.8 9H6Zm6-5v8m-3-3 3 3 3-3"],
  ["mcp", "MCP 与 API", "M9 3h6v6H9zm-7 12h6v6H2zm14 0h6v6h-6zM12 9v3m-7 3v-3h14v3"],
  ["releases", "版本与下载", "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"],
]
const icon = (path, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${path}"/></svg>`
const copy = icon("M9 9h12v12H9zM5 15H3V3h12v2",16)
const code = (content, label) => h("div", {className:"code"},
  h("div",{className:"bar"},h("span",null,label),
    h("button",{type:"button",className:"copy","aria-label":"复制代码"},
      h("i",{dangerouslySetInnerHTML:{__html:copy}}),h("span",null,"复制"))),
  h("pre",{tabIndex:0},h("code",null,label==="终端 · Bun" ? content.split(/( --\w+)/).map((v,i)=> i%2 ? h("span",{key:i},v) : v) : content)))
const choose = init => h("div",{className:"example","data-kind":init?"init":"adapter"},
  h("div",{className:"selector",role:"group","aria-label":"选择前端框架"},
    Object.entries(frameworks).map(([id,fw])=>h("button",{type:"button",key:id,"data-fw":id,"aria-pressed":id==="react"},fw.title))),
  code(init?commands("react"):frameworks.react.snippet,init?"终端 · Bun":frameworks.react.file))

// 只编译仓库内这一份受审阅的 MDX，文档目录中的运维与内部笔记不会进入构建。
const mdx = (await readFile(here("index.mdx"),"utf8"))
  .replaceAll("CONNECT_VERSION",connect.version).replaceAll("PLAYER_VERSION",player.version)
const {default:Content} = await evaluate(mdx,{...runtime,baseUrl:import.meta.url})
const art = await readFile(here("visual.svg"),"utf8")
const components = {
  Setup: () => choose(true),
  Adapters: () => choose(false),
  Art: () => h("div",{className:"art","aria-hidden":true,dangerouslySetInnerHTML:{__html:art}}),
  pre: ({children}) => code(children.props.children.trimEnd(),children.props.className?.replace("language-","") || "代码"),
  h3: ({children}) => h("h3",{id:children},h("a",{href:"#"+children},children)),
  Downloads: () => h("div",{className:"downloads"},...[connect,player].map(p=>
    h("a",{key:p.name,href:github+"/releases/download/"+tag+"/"+p.name.slice(1).replace("/","-")+"-"+p.version+".tgz"},
      h("b",null,p.name.split("/")[1]),h("small",null,p.version),h("span",null,"↓ .tgz"))),
    h("a",{href:github+"/releases/download/"+tag+"/SHA256SUMS"},"SHA256SUMS ↗")),
  Playground: () => h("div",{className:"lab"},
    h("button",{id:"verify",type:"button"},"验证签名并读取目录"),
    h("p",{role:"status",id:"result"},"等待验证 · ECDSA P-256"),
    h("div",{hidden:true,id:"options"},
      h("div",{className:"fields"},
        h("label",null,"引擎",h("select",{id:"engine"})),
        h("label",null,"作品版本",h("select",{id:"version"}))),
      code("", "config.mjs · 替换版本行"))),
}
const body = renderToStaticMarkup(h(Content,{components})).replace(/(\w)@(?=\d)/g,"$1<span>@</span>")
if (links.map(([k])=>k).join()!==Array.from(body.matchAll(/<section id="([^"]+)"/g),m=>m[1]).join()) throw Error("DOCS_NAV")
const groups = {0:"入门",3:"开发参考",7:"发行"}
const nav = links.map(([id,title,path],i)=>
  (groups[i] ? `<strong>${groups[i]}</strong>` : "")+
  `<a href="#${id}">${icon(path)}${title}</a>`).join("")
const toc = Array.from(body.matchAll(/<h3 id="([^"]+)"/g),m=>`<a href="#${m[1]}">${m[1]}</a>`).slice(0,3).join("")
await mkdir(output,{recursive:true})
const [bundle] = await build({configFile:false,envDir:false,publicDir:false,
  build:{write:false,lib:{entry:here("browser.mjs"),formats:["es"],fileName:()=>"docs.js"}}})
if (bundle.output.length!==1 || bundle.output[0].type!=="chunk") throw Error("DOCS_CHUNKS")
async function asset(ext,body){
  const hash=createHash("sha256").update(body).digest("hex").slice(0,12)
  const name=`docs-${hash}.${ext}`
  await writeFile(resolve(output,name),body)
  return prefix+name
}
const style = await asset("css",await readFile(here("docs.css")))
const script = await asset("js",bundle.output[0].code)
const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>WVN 开发文档 · 播放器与站点接入</title>
<meta name="description" content="用 Bun 创建视觉小说站点，接入 Player、React、Vue、Svelte、Web Component、云存档和 MCP。">
<link rel="canonical" href="https://wg.saop.cc/docs">
<link rel="stylesheet" href="${style}"><script type="module" src="${script}"></script>
</head><body>
<header class="top"><div class="wrap">
<button id="menu" aria-label="文档目录" aria-expanded="false" aria-controls="nav">${icon("M3 6h18M3 12h18M3 18h18",21)}</button>
<a class="brand" href="/" aria-label="WVN 首页">${icon("M2 6l5 13 5-10 5 10 5-13M9 5h6",30)}WVN</a>
<a class="home" href="#start">开发文档</a>
<button id="search">${icon("M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 6 5 5")}<span>搜索文档</span><kbd>⌘ K</kbd></button>
<a class="repo" href="${github}">GitHub ↗</a><a class="back" href="/">返回主站 ↗</a>
</div></header>
<div class="wrap layout">
<nav id="nav" aria-label="开发文档">${nav}<a class="edit" href="${github}/blob/main/docs/portal/index.mdx">查看 MDX 源码 ↗</a></nav>
<main><noscript>静态正文可直接阅读。切换示例和验证公开目录需要启用 JavaScript。</noscript>${body}
<footer>WVN · Web Visual Novel <a href="#start">回到顶部 ↑</a></footer></main>
<aside><b>本节目录</b><div id="toc">${toc}</div><div class="versions"><b>当前示例</b><a href="#releases">Connect <span>${connect.version}</span></a><a href="#releases">Player <span>${player.version}</span></a></div></aside>
</div>
<dialog aria-label="搜索文档"><form method="dialog"><input type="search" placeholder="搜索 API、示例或关键词" aria-label="关键词" autofocus><button>关闭</button></form><div id="matches"></div></dialog>
</body></html>`
await writeFile(resolve(output,"index.html"),html)
console.log("Static MDX",output,style,script)
