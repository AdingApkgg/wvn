import { frameworks, commands } from "./examples.mjs"
import { createStaticCatalog } from "../../player-kit/packages/player/src/static-catalog.mjs"
import { catalogOptions, versionId } from "../../player-kit/connect/starter/config.mjs"

const $ = selector => document.querySelector(selector)
const all = selector => Array.from(document.querySelectorAll(selector))
const sections = all("main section")
const nav = all("#nav a[href^='#']")
const menu = $("#menu")
function expand(open) {
  menu.setAttribute("aria-expanded", String(open))
  $("#nav").classList.toggle("open",open)
}
menu.onclick = () => expand(menu.getAttribute("aria-expanded") !== "true")
document.addEventListener("click",event=>{
  if (!event.target.closest("#menu")) expand(false)
})
function link(id,label){
  const a = document.createElement("a")
  a.href="#"+id
  a.textContent=label
  return a
}
function mark(anchor,selected){
  if(selected) anchor.setAttribute("aria-current","location")
  else anchor.removeAttribute("aria-current")
}
let active
function update(){
  const nearEnd = window.innerHeight+window.scrollY >= document.documentElement.scrollHeight-4
  const section = nearEnd ? sections.at(-1) : sections.filter(s=>s.getBoundingClientRect().top<=130).at(-1) || sections[0]
  const headings = Array.from(section.querySelectorAll("h3"))
  if(section !== active){
    active=section
    nav.forEach(a=>mark(a,a.hash==="#"+section.id))
    const items=headings.map(heading=>link(heading.id,heading.textContent))
    $("#toc").replaceChildren(...(items.length ? items : [link(section.id,section.querySelector("h2").textContent)]))
  }
  const current=headings.filter(h=>h.getBoundingClientRect().top<=132).at(-1) || headings[0]
  all("#toc a").forEach(a=>mark(a,!current||a.textContent===current.textContent))
}
let tick=false
addEventListener("scroll",()=>{
  if(!tick) requestAnimationFrame(()=>{update();tick=false})
  tick=true
},{passive:true})
addEventListener("resize",update)
addEventListener("load",update)
update()

for(const button of all("[data-fw]")) button.onclick=()=>{
  const name=button.dataset.fw
  const fw=frameworks[name]
  all("[data-fw]").forEach(b=>b.setAttribute("aria-pressed",String(name===b.dataset.fw)))
  const init=$('[data-kind="init"]')
  const adapter=$('[data-kind="adapter"]')
  const parts=commands(name).split(/( --\w+)/)
  init.querySelector("code").replaceChildren(...parts.map((text,i)=>{
    if(!(i%2))return text
    const word=document.createElement("span")
    word.textContent=text
    return word
  }))
  adapter.querySelector("code").textContent=fw.snippet
  adapter.querySelector(".bar > span").textContent=fw.file
  update()
}
for(const button of all(".copy")) button.onclick=async()=>{
  const code=button.closest(".code").querySelector("code")
  const label=button.querySelector("span")
  try{
    await navigator.clipboard.writeText(code.textContent)
    label.textContent="已复制"
  }catch{
    const range=document.createRange()
    range.selectNodeContents(code)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    label.textContent="已选中，请手动复制"
  }
  setTimeout(()=>{label.textContent="复制"},2400)
}

const dialog=$("dialog"), query=$("dialog input")
const searchText=sections.map((section,i)=>({
  title:nav[i].textContent, id:section.id, body:section.textContent.replace(/\s+/g," ")
}))
function results(){
  const term=query.value.trim().toLowerCase()
  const matches=[]
  for(const item of searchText){
    const at=item.body.toLowerCase().indexOf(term)
    if(at<0&&!item.title.toLowerCase().includes(term))continue
    const a=link(item.id,item.title)
    const preview=document.createElement("small")
    preview.textContent=item.body.slice(Math.max(0,at-15),Math.max(0,at)+45)
    a.append(preview)
    a.onclick=()=>dialog.close()
    matches.push(a)
  }
  $("#matches").replaceChildren(...(matches.length?matches:["没有匹配的内容，试试「存档」或「MCP」。"]))
}
query.oninput=results
$("dialog form").onsubmit=event=>{
  if(document.activeElement!==query)return
  event.preventDefault()
  $("#matches a")?.click()
}
$("#search").onclick=()=>{
  expand(false)
  query.value=""
  results()
  dialog.showModal()
  query.focus()
}
document.addEventListener("keydown",e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){
    e.preventDefault()
    $("#search").click()
  }
  if(e.key==="Escape")expand(false)
})

const verify=$("#verify"), engine=$("#engine"), version=$("#version")
const showSelection=()=>{
  $("#options code").textContent="export const versionId = "+JSON.stringify(version.value)+";"
}
verify.onclick=async()=>{
  verify.disabled=true
  $("#options").hidden=true
  $("#result").textContent="正在读取并验证签名…"
  try{
    const catalog=await createStaticCatalog({...catalogOptions,signal:AbortSignal.timeout(15000)})
    const engines=Array.from(new Set(catalog.items.map(row=>row.engine))).sort()
    if (!engines.length) throw Error("EMPTY_CATALOG")
    engine.replaceChildren(...engines.map(name=>new Option(name,name)))
    engine.value=catalog.find({versionId})?.engine || engines[0]
    engine.onchange=()=>{
      const rows=catalog.items.filter(item=>item.engine===engine.value)
      version.replaceChildren(...rows.map(row=>new Option(row.title+" · "+row.versionId,row.versionId,false,row.versionId===versionId)))
      showSelection()
    }
    version.onchange=showSelection
    engine.onchange()
    $("#result").textContent=`签名有效 · ${catalog.items.length} 个版本 · ${engines.length} 个引擎`
    $("#options").hidden=false
  }catch(err){
    $("#result").textContent="目录验证未通过，已停止生成配置。"+(err.code||err.message)
  }finally{
    verify.disabled=false
  }
}
