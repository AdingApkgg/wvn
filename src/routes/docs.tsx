import { Input } from "../components/ui/input";
import { NativeSelect } from "../components/ui/native-select";
import { Button } from "../components/ui/button";
import { useEffect, useRef, useState, createContext, useContext, type ReactElement } from "react";
import { Link } from "react-router";
import { LightningIcon, CodeIcon, PlayCircleIcon, StackIcon, MonitorIcon, CloudIcon, FlowArrowIcon, DownloadIcon, CopyIcon, MagnifyingGlassIcon, ListIcon, ArrowUpRightIcon } from "@phosphor-icons/react";
import Guide from "../../docs/portal/index.mdx";
import art from "../../docs/portal/visual.svg";
import { commands, frameworks, type Framework } from "../../docs/portal/examples.mjs";
import { version as connect } from "../../player-kit/connect/package.json";
import { version as player } from "../../player-kit/packages/player/package.json";
import type { StaticItem } from "../../player-kit/packages/player/index";
import "../../docs/portal/docs.css";

export function meta() {
  return [
    { title: "WVN 开发文档 · 播放器与站点接入" },
    { name: "description", content: "使用 Bun 接入 WVN 播放器、框架组件、签名目录、云存档与 MCP。" },
  ];
}

const github = "https://github.com/AdingApkgg/wvn";
const downloads = github + "/releases/download/connect-v" + connect + "/";
const sections = [
  ["start", "快速开始", LightningIcon], ["frameworks", "框架接入", CodeIcon],
  ["playground", "目录试验台", PlayCircleIcon], ["catalog", "目录与资源", StackIcon],
  ["player", "播放器 API", MonitorIcon], ["saves", "云存档", CloudIcon],
  ["mcp", "MCP 与 API", FlowArrowIcon], ["releases", "版本与下载", DownloadIcon],
] as const;

function Code({ text, label }: { text: string; label: string }) {
  const node = useRef<HTMLElement>(null);
  const [status, setStatus] = useState("复制");
  useEffect(() => {
    if (status === "复制") return;
    const timeout = setTimeout(() => setStatus("复制"), 2200);
    return () => clearTimeout(timeout);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("已复制");
    } catch {
      if (!node.current) return;
      const range = document.createRange();
      range.selectNodeContents(node.current);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      setStatus("已选中，请手动复制");
    }
  }
  // 分隔版本标记，避免边缘邮件保护改写可复制的固定版本命令。
  return <div className="code">
    <div className="bar"><span>{label}</span>
      <Button variant="ghost" size="sm" type="button" className="copy" onClick={copy} aria-label="复制代码">
        <CopyIcon size={15} /><span aria-live="polite">{status}</span>
      </Button>
    </div>
    <pre tabIndex={0}><code ref={node}>{text.split(/(@(?=\d)| --\w+)/).map((part,i) =>
      i%2 ? <span key={i}>{part}</span> : part)}</code></pre>
  </div>;
}

const Choice = createContext<{ framework: Framework; change: (name: Framework) => void }>({
  framework: "react", change() {},
});
function Example({ init = false }: { init?: boolean }) {
  const { framework, change } = useContext(Choice);
  const current = frameworks[framework];
  return <div className="example" data-kind={init ? "init" : "adapter"}>
    <div className="selector" role="group" aria-label="选择前端框架">
      {(Object.keys(frameworks) as Framework[]).map(id =>
        <Button type="button" variant="ghost" size="sm" key={id} data-fw={id} aria-pressed={framework===id} onClick={()=>change(id)}>
          {frameworks[id].title}
        </Button>)}
    </div>
    <Code label={init ? "终端 · Bun" : current.file} text={init ? commands(framework) : current.snippet} />
  </div>;
}

function Playground() {
  const [items,setItems] = useState<readonly StaticItem[]>([]);
  const [version,setVersion] = useState("");
  const [message,setMessage] = useState("等待验证 · ECDSA P-256");
  const [loading,setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  const engines = Array.from(new Set(items.map(item=>item.engine))).sort();
  const engine = items.find(item=>item.versionId===version)?.engine;
  async function verify() {
    pending.current?.abort();
    const job = new AbortController();
    pending.current = job;
    setLoading(true);
    setItems([]);
    setMessage("正在读取并验证签名…");
    try {
      const { loadCatalog } = await import("../../docs/portal/verify.mjs");
      const result = await loadCatalog(AbortSignal.any([job.signal, AbortSignal.timeout(15000)]));
      if (job.signal.aborted) return;
      setItems(result.items);
      setVersion(result.selected);
      setMessage(`签名有效 · ${result.items.length} 个版本 · ${new Set(result.items.map(i=>i.engine)).size} 个引擎`);
    } catch (error) {
      if (!job.signal.aborted) setMessage("目录验证未通过，已停止生成配置。"+(error instanceof Error ? error.message : "读取失败"));
    } finally {
      if (!job.signal.aborted) setLoading(false);
    }
  }
  return <div className="lab">
    <Button type="button" variant="primary" id="verify" disabled={loading} onClick={verify}>验证签名并读取目录</Button>
    <p id="result" role="status">{message}</p>
    {engine && <div id="options">
      <div className="fields">
        <label>引擎<NativeSelect id="engine" value={engine} onChange={e=>setVersion(items.find(i=>i.engine===e.target.value)!.versionId)}>
          {engines.map(name=><option key={name}>{name}</option>)}</NativeSelect></label>
        <label>作品版本<NativeSelect id="version" value={version} onChange={e=>setVersion(e.target.value)}>
          {items.filter(i=>i.engine===engine).map(i=><option key={i.versionId} value={i.versionId}>{i.title} · {i.versionId}</option>)}</NativeSelect></label>
      </div>
      <Code label="config.mjs · 替换版本行" text={`export const versionId = ${JSON.stringify(version)};`} />
    </div>}
  </div>;
}

const components = {
  Setup: () => <Example init />,
  Adapters: Example,
  Art: () => <img className="art" alt="" src={art} width="228" height="180" />,
  Playground,
  Downloads: () => <div className="downloads">
    {[["connect",connect],["player",player]].map(([name,v])=>
      <a key={name} href={downloads+"web-visual-novel-"+name+"-"+v+".tgz"}>
        <b>{name}</b><small>{v}</small><span>↓ .tgz</span>
      </a>)}
    <a href={downloads+"SHA256SUMS"}>SHA256SUMS ↗</a>
  </div>,
  pre: ({children}: {children:ReactElement<{children:string; className?:string}>}) =>
    <Code label={children.props.className?.replace("language-","") ?? "代码"} text={children.props.children.trimEnd()} />,
  h3: ({children}: {children:string}) => <h3 id={children}><a href={"#"+children}>{children}</a></h3>,
};

type Match = {id:string; title:string; body:string};

export default function Docs() {
  const [framework,change] = useState<Framework>("react");
  const [open,setOpen] = useState(false);
  const [active,setActive] = useState<string>("start");
  const [query,setQuery] = useState("");
  const [index,setIndex] = useState<Match[]>([]);
  const content = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const search = () => {
    setOpen(false);
    setQuery("");
    dialog.current?.showModal();
    dialog.current?.querySelector("input")?.focus();
  };
  useEffect(()=>{
    const elements = Array.from(content.current!.querySelectorAll("section"));
    setIndex(elements.map((el,i)=>({id:el.id,title:sections[i][1],body:(el.textContent??"").replace(/\s+/g," ")})));
    const scroll = () => {
      const last = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 3;
      setActive(last ? "releases" : elements.filter(el=>el.getBoundingClientRect().top<=150).at(-1)?.id ?? "start");
    };
    const keys = (event: KeyboardEvent) => {
      if ((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="k") {
        event.preventDefault();
        search();
      }
      if(event.key==="Escape")setOpen(false);
    };
    scroll();
    window.addEventListener("scroll",scroll,{passive:true});
    document.addEventListener("keydown",keys);
    return ()=>{
      window.removeEventListener("scroll",scroll);
      document.removeEventListener("keydown",keys);
    };
  },[]);
  const matches = index.filter(i=>(i.title+i.body).toLowerCase().includes(query.trim().toLowerCase()));
  return <main className="wvn-docs">
    <div className="tools">
      <Button type="button" variant="ghost" shape="square" id="menu" onClick={()=>setOpen(!open)} aria-label="文档目录" aria-expanded={open} aria-controls="docs-nav"><ListIcon size={20} /></Button>
      <Link to="/docs">开发文档</Link>
      <Button type="button" variant="outline" id="search" onClick={search}><MagnifyingGlassIcon size={17} />搜索文档<kbd>⌘ K</kbd></Button>
      <a href={github} className="repo">GitHub <ArrowUpRightIcon size={15}/></a>
    </div>
    <div className="layout">
      <nav id="docs-nav" aria-label="开发文档" className={open?"open":""}>
        {sections.map(([id,title,Icon])=><Link key={id} to={"#"+id} aria-current={id===active?"location":undefined}
          onClick={()=>setOpen(false)}><Icon size={17} />{title}</Link>)}
        <div className="versions">
          <Link to="#releases">Connect <span>{connect}</span></Link>
          <Link to="#releases">Player <span>{player}</span></Link>
        </div>
        <a className="edit" href={github+"/blob/main/docs/portal/index.mdx"}>查看 MDX 源码 ↗</a>
      </nav>
      <article ref={content} onClick={()=>setOpen(false)}>
        <Choice.Provider value={{framework,change}}><Guide components={components} /></Choice.Provider>
        <footer>WVN · Web Visual Novel <Link to="#start">回到顶部 ↑</Link></footer>
      </article>
    </div>
    <dialog ref={dialog} aria-label="搜索文档">
      <form onSubmit={event=>{
        event.preventDefault();
        dialog.current?.querySelector<HTMLAnchorElement>("#matches a")?.click();
      }}>
        <Input type="search" placeholder="搜索 API、示例或关键词" aria-label="关键词" value={query} onChange={e=>setQuery(e.target.value)} />
        <Button variant="ghost" size="sm" type="button" onClick={()=>dialog.current?.close()}>关闭</Button>
      </form>
      <div id="matches">{matches.length===0 && "没有匹配的内容，试试「存档」或「MCP」。"}
        {matches.map(item=>{
          const at=Math.max(0,item.body.toLowerCase().indexOf(query.trim().toLowerCase()));
          return <Link key={item.id} to={"#"+item.id} onClick={()=>dialog.current?.close()}>
            {item.title}<small>{item.body.slice(Math.max(0,at-15),at+45)}</small>
          </Link>;
        })}
      </div>
    </dialog>
  </main>;
}
