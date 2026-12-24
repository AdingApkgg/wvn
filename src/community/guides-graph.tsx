import { NativeSelect } from "../components/ui/native-select";
import { Label } from "../components/ui/label";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Button } from "../components/ui/button";
import { useEffect, useId, useState } from "react";
import type { GuideGraph, GuideNode } from "../api/contracts/guides";

const number = (graph:GuideGraph,id:string) => graph.nodes.findIndex(n => n.id===id)+1;
const short = (s:string) => Array.from(s.replaceAll("\n"," ")).slice(0,11).join("")+(Array.from(s).length>11?"…":"");

// 静态图已通过无环校验。按距起点的最长路径分层，汇合的分支只画一次。
function MapView({graph,current,done}:{graph:GuideGraph,current:string,done:Set<string>}) {
  const prefix = useId().replace(/[^A-Za-z0-9_-]/g,"");
  const layers = new Map<string,number>([[graph.nodes[0].id,0]]);
  for (let i=0; i<graph.nodes.length; i++) {
    let changed=false;
    for (const n of graph.nodes) {
      const level=layers.get(n.id);
      if (level===undefined) continue;
      for (const {to} of n.choices) if ((layers.get(to)??-1)<=level) {
        layers.set(to,level+1);
        changed=true;
      }
    }
    if (!changed) break;
  }
  const counts = new Map<number,number>();
  const points = new Map(graph.nodes.map(n => {
    const depth=layers.get(n.id)!, col=counts.get(depth)??0;
    counts.set(depth,col+1);
    return [n.id,{x:col*220+116,y:depth*122+42,depth}];
  }));
  const width=Math.max(...counts.values())*220+36, height=counts.size*122;
  for (const point of points.values()) point.x+=(width-36-counts.get(point.depth)!*220)/2;
  return <div className="community-stack">
    <div className="guide-canvas" role="region" aria-label="路线图，可滚动查看" tabIndex={0}>
      <svg width={width} height={height} aria-label="全部分支和结局，箭头序号对应下方选项" role="img">
        <defs><marker id={prefix+"-arrow"} orient="auto" refX="7" refY="4" markerWidth="8" markerHeight="8">
          <path d="M0 0L8 4L0 8Z" fill="currentColor"/>
        </marker></defs>
        {graph.nodes.map(n=>n.choices.map((c,i)=>{
          const from=points.get(n.id)!,to=points.get(c.to)!;
          const x=from.x+150*((i+1)/(n.choices.length+1)-0.5);
          const y=from.y+32,end=to.y-34;
          // 跨层连线从右侧经过，避免线条穿过中间节点。
          const d=to.depth===from.depth+1?
            "M"+x+" "+y+" C"+x+" "+(y+34)+","+to.x+" "+(end-30)+","+to.x+" "+end:
            "M"+x+" "+y+" V"+(y+23)+" H"+(width-12)+" V"+(end-22)+" H"+to.x+" V"+end;
          return <g key={n.id+"-"+i}>
            <path d={d} stroke="currentColor" fill="none" strokeWidth={1.4}
              strokeDasharray={c.requires.length?"4 3":undefined} markerEnd={"url(#"+prefix+"-arrow)"}/>
            <text x={x-6} y={y+13}>{i+1}</text>
          </g>;
        }))}
        {graph.nodes.map((n,i)=>{
          const p=points.get(n.id)!;
          return <g key={n.id} transform={"translate("+p.x+" "+p.y+")"}>
            <rect x={-100} y={-31} width="200" height="62" rx={n.ending?30:11}
              stroke={current===n.id?"var(--primary)":"currentColor"} strokeWidth={current===n.id?3:1}
              fill="var(--background)"/>
            <text y="-7" textAnchor="middle">#{i+1} {n.ending?"结局":"选项"}{done.has(n.id)?" · 已达成":current===n.id?" · 当前":""}</text>
            <text y="14" textAnchor="middle">{short(n.text)}</text>
          </g>;
        })}
      </svg>
    </div>
    <small>虚线代表锁线。箭头旁的序号对应各节点下的选项。</small>
    <ol className="guide-map-key">
      {graph.nodes.map((n,i)=><li key={n.id}>
        <strong>#{i+1} {n.ending?"结局 · ":""}{n.text}</strong>
        {n.choices.map((c,j)=><p key={j}>{j+1}. {c.label} → #{number(graph,c.to)}
          {!!c.requires.length && "（需达成 "+c.requires.map(r=>"#"+number(graph,r)).join("、")+"）"}</p>)}
      </li>)}
    </ol>
  </div>;
}

function restore(graph:GuideGraph,key?:string){
  if(!key)return;
  try{
    const text=localStorage.getItem(key);
    if(!text||text.length>16000)return;
    const v:unknown=JSON.parse(text);
    if(!v||typeof v!=="object"||!("path" in v)||!("done" in v)||!Array.isArray(v.path)||!Array.isArray(v.done))return;
    const path=v.path,done=v.done;
    if(path[0]!==graph.nodes[0].id||path.length>graph.nodes.length||done.length>graph.nodes.length)return;
    if(done.some(id=>!graph.nodes.some(n=>n.id===id&&n.ending)))return;
    if(path.slice(1).some((id,i)=>!graph.nodes.find(n=>n.id===path[i])?.choices.some(c=>c.to===id&&c.requires.every(r=>done.includes(r)))))return;
    return {path:path as string[],done:new Set<string>(done)};
  }catch{return}
}

export function Walkthrough({graph,storageKey}:{graph:GuideGraph,storageKey?:string}) {
  const [saved]=useState(()=>restore(graph,storageKey));
  const [path,setPath]=useState(saved?.path??[graph.nodes[0].id]);
  const [done,finish]=useState(saved?.done??new Set<string>());
  const [remember,toggle]=useState(!!saved);
  const [storageError,failed]=useState(false);
  useEffect(()=>{
    if(!storageKey||!remember)return;
    try{localStorage.setItem(storageKey,JSON.stringify({path,done:[...done]}));failed(false)}
    catch{failed(true);toggle(false)}
  },[path,done,remember,storageKey]);
  const [map,showMap]=useState(false);
  const current=graph.nodes.find(n=>n.id===path.at(-1))!;
  const endings=graph.nodes.filter(n=>n.ending);
  function restart(clear:boolean) {
    setPath([graph.nodes[0].id]);
    if (clear) finish(new Set());
    showMap(false);
  }
  return <div className="guide-reader community-stack">
    <div className="community-row">
      <strong>第 {path.length} 步</strong>
      <progress aria-label="结局进度" value={done.size} max={endings.length}/>
      <span>已达成 {done.size} / {endings.length} 个结局</span>
    </div>
    {storageKey&&<label><input type="checkbox" checked={remember} onChange={e=>{
      const on=e.target.checked;
      if(!on){
        try{localStorage.removeItem(storageKey);failed(false)}catch{failed(true);return}
      }
      toggle(on);
    }}/> 在此设备记住本版攻略进度，取消即清除</label>}
    {storageError&&<small role="alert">浏览器无法更新本机进度，请检查站点存储权限。</small>}
    <div key={current.id} className="community-stack">
      <p aria-live="polite" className="guide-prompt">{current.ending?"结局 · ":""}{current.text}</p>
      {current.choices.map((c,i)=>{
        const missing=c.requires.filter(id=>!done.has(id));
        return <div key={i} className="guide-choice">
          <Button variant="secondary" type="button" disabled={!!missing.length} onClick={()=>{
            setPath([...path,c.to]);
            if (endings.some(n=>n.id===c.to)) finish(new Set([...done,c.to]));
          }}>{i+1}. {c.label}</Button>
          {!!missing.length&&<details><summary>锁定 · 查看 {missing.length} 个前置结局（剧透）</summary>
            {missing.map(id=><p key={id}>{endings.find(e=>e.id===id)?.text}</p>)}</details>}
        </div>;
      })}
      {current.ending&&<Button variant="secondary" type="button" className="primary" onClick={()=>restart(false)}>从头走另一条线，保留已达成结局</Button>}
    </div>
    <div className="community-row">
      <Button variant="secondary" type="button" disabled={path.length<2} onClick={()=>setPath(path.slice(0,-1))}>上一步</Button>
      <Button variant="secondary" type="button" disabled={path.length<2&&!done.size} onClick={()=>restart(true)}>重置进度</Button>
      <Button variant="secondary" type="button" aria-expanded={map} onClick={()=>showMap(!map)}>{map?"收起全图":"展开全图（剧透）"}</Button>
    </div>
    {map&&<MapView graph={graph} current={current.id} done={done}/>}
    <small>仅记录这里点过的选项。切换攻略或版本会重置进度，不会读取或修改游戏存档。</small>
  </div>;
}

const option = (to=""): GuideNode["choices"][number] => ({label:"",to,requires:[]});
const node = (id:string): GuideNode => ({id,text:"",ending:true,choices:[]});
export function blankGraph(): GuideGraph {
  return {kind:"guide",title:"",nodes:[
    {id:"start",text:"",ending:false,choices:[option("one"),option("two")]},node("one"),node("two"),
  ]};
}

export function GraphEditor({graph,change}:{graph:GuideGraph,change:(v:GuideGraph)=>void}) {
  const {nodes}=graph;
  const endings=nodes.filter(n=>n.ending);
  function update(id:string, next:GuideNode|null) {
    const changed=nodes.flatMap(n=>n.id!==id?[n]:next?[next]:[]);
    change({...graph,nodes:changed.map(n=>({...n,choices:n.choices.map(c=>({...c,
      to:!next&&c.to===id?"":c.to,
      requires:next?.ending?c.requires:c.requires.filter(r=>r!==id),
    }))}))});
  }
  return <div className="community-stack">
    <Label>攻略标题<Input value={graph.title} required maxLength={72} onChange={e=>change({...graph,title:e.target.value})}/></Label>
    <small>从节点 1 开始。按游戏原文填写选项。每个选项可跳到任一后续节点，也可要求先达成指定结局。请勿把结局写入标题或开场提示。</small>
    {nodes.map((n,index)=>{
      function edit(i:number, part:Partial<GuideNode["choices"][number]>) {
        update(n.id,{...n,choices:n.choices.map((c,j)=>j===i?{...c,...part}:c)});
      }
      return <fieldset key={n.id} className="guide-node community-stack">
        <legend>节点 {index+1}{index===0?" · 起点":""}</legend>
        {index>0&&<div className="community-row">
          <label><input type="checkbox" checked={n.ending} onChange={e=>{
            const ending=e.target.checked;
            if (ending&&n.choices.length&&!confirm("设为结局会清空此节点的选项，继续吗？")) return;
            update(n.id,{...n,ending,choices:ending?[]:[option()]});
          }}/> 结局</label>
          <Button variant="secondary" type="button" disabled={nodes.length<=2} onClick={()=>{
            if (confirm("移除此节点，并清除引用它的跳转和锁线条件？")) update(n.id,null);
          }}>移除节点</Button>
        </div>}
        <Label>{n.ending?"结局名称和提示":"当前场景和提示"}
          <Textarea required rows={2} maxLength={500} value={n.text} onChange={e=>update(n.id,{...n,text:e.target.value})}/>
        </Label>
        {n.choices.map((c,i)=><div className="guide-option community-stack" key={i}>
          <div className="community-row">
            <Label>选项 {i+1}<Input required maxLength={140} value={c.label} onChange={e=>edit(i,{label:e.target.value})}/></Label>
            <label>下一步<NativeSelect required value={c.to} onChange={e=>edit(i,{to:e.target.value})}>
              <option value="">请选择节点</option>
              {nodes.map((other,j)=>j>0&&other.id!==n.id&&<option key={other.id} value={other.id}>#{j+1} {short(other.text)}</option>)}
            </NativeSelect></label>
            <Button variant="secondary" type="button" disabled={n.choices.length<=1} onClick={()=>update(n.id,{...n,choices:n.choices.filter((_,j)=>j!==i)})}>移除选项</Button>
          </div>
          {!!endings.length&&<details>
            <summary>锁线前置 · {c.requires.length?c.requires.map(r=>"#"+number(graph,r)).join("、"):"无限制"}</summary>
            <div className="community-row">
              {endings.map(end=><label key={end.id}>
                <input type="checkbox" checked={c.requires.includes(end.id)}
                  onChange={e=>edit(i,{requires:e.target.checked?[...c.requires,end.id]:c.requires.filter(r=>r!==end.id)})}/>
                #{number(graph,end.id)} {short(end.text)}
              </label>)}
            </div>
          </details>}
        </div>)}
        {!n.ending&&<Button variant="secondary" type="button" disabled={n.choices.length>=12} onClick={()=>update(n.id,{...n,choices:[...n.choices,option()]})}>添加选项</Button>}
      </fieldset>;
    })}
    <div className="community-row">
      <Button variant="secondary" type="button" disabled={nodes.length>=100} onClick={()=>change({...graph,nodes:[...nodes,
        {...node(crypto.randomUUID()),ending:false,choices:[option()]}]})}>添加选项节点</Button>
      <Button variant="secondary" type="button" disabled={nodes.length>=100} onClick={()=>change({...graph,nodes:[...nodes,node(crypto.randomUUID())]})}>添加结局</Button>
      <span>{nodes.length} / 100 个节点</span>
    </div>
  </div>;
}
