import { Textarea } from "../components/ui/textarea";
import { Button } from "../components/ui/button";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";

function Concealed({value}:{value:string}) {
  const [shown,reveal]=useState(false);
  return <span className="forum-mask">
    <Button variant="secondary" type="button" aria-expanded={shown} onClick={()=>reveal(!shown)}>{shown?"收起剧透":"展开剧透"}</Button>
    {shown&&<span>{inline(value)}</span>}
  </span>;
}

// 直接生成 React 文本节点。仅解析固定的格式标记，不解析 HTML、图片、外链或任意 URL。
function inline(value:string) {
  return value.split(/(\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`)/g).map((part,i)=>{
    if(i%2===0)return part;
    if(part.startsWith("**"))return <strong key={i}>{part.slice(2,-2)}</strong>;
    if(part.startsWith("~~"))return <s key={i}>{part.slice(2,-2)}</s>;
    return <code key={i}>{part.slice(1,-1)}</code>;
  });
}

function Line({value}:{value:string}){
  const list=/^\/community\?tab=lists&list=([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i.exec(value);
  if(list) return <Link className="forum-reference" to={"/community?tab=lists&list="+list[1]}>查看关联书单 →</Link>;
  const prefix=value.slice(0,2);
  const body=["> ","# ","- "].includes(prefix)?value.slice(2):value;
  const content=body.split("||").map((part,i)=>i%2
    ? <Concealed key={i+":"+part} value={part}/> : <Fragment key={i}>{inline(part)}</Fragment>);
  if(prefix==="> ")return <blockquote>{content}</blockquote>;
  if(prefix==="# ")return <strong className="forum-heading">{content}</strong>;
  return <div>{prefix==="- "?"• ":""}{value?content:<br/>}</div>;
}

export function ForumText({body,spoiler=false}:{body:string,spoiler?:boolean}){
  // 先消除跨行剧透的歧义。缺少闭合符时保守隐藏剩余正文。
  const value=body.split("||").map((part,i)=>i%2 ? "||"+part.replaceAll("\n","||\n||")+"||" : part).join("");
  const text=<div className="forum-body">{value.split("\n").map((line,i)=>
    <Line value={line} key={i+":"+line}/>)}</div>;
  return spoiler?<details className="forum-spoiler" key={body}><summary>含剧透，点击查看</summary>{text}</details>:text;
}

const tools=[
  ["加粗","**","**"],["删除线","~~","~~"],["代码","`","`"],["局部剧透","||","||"],
  ["小标题","# ",""],["引用","> ",""],["列表","- ",""],
] as const;

// 把重叠或相邻的遮挡范围并成一对标记。重复点击不会把旧标记变成两对空标记。
export function formatSpoiler(value:string,start:number,end:number) {
  let cursor=0;
  while(cursor<value.length){
    const open=value.indexOf("||",cursor);
    if(open<0 || open>end)break;
    const close=value.indexOf("||",open+2);
    cursor=close<0?value.length:close+2;
    if(cursor<start)continue;
    start=Math.min(start,open);
    end=Math.max(end,cursor);
  }
  const content=value.slice(start,end).replaceAll("||","");
  return {value:value.slice(0,start)+"||"+content+"||"+value.slice(end),
    start:start+2,end:start+2+content.length};
}

type FieldProps={value:string,write:(next:string)=>void,spoiler:boolean,toggle:(flag:boolean)=>void,review?:boolean};
export function ForumField({value,write,spoiler,toggle,review}:FieldProps) {
  const ref=useRef<HTMLTextAreaElement>(null);
  const [range,select]=useState<[number,number]>();
  useLayoutEffect(()=>{
    if(!range||!ref.current)return;
    ref.current.focus();
    ref.current.setSelectionRange(...range);
  },[range]);
  const [preview,show]=useState(false);
  const limit=review?500:4000;
  function format(before:string,after:string) {
    const field=ref.current;
    if(!field)return;
    const start=after?field.selectionStart:value.slice(0,field.selectionStart).lastIndexOf("\n")+1;
    const end=field.selectionEnd;
    if(before==="||"){
      const next=formatSpoiler(value,start,end);
      if(next.value.length>limit)return;
      write(next.value);
      select([next.start,next.end]);
      return;
    }
    const selection=value.slice(start,end);
    const formatted=after ? before+selection+after : selection.split("\n").map(s=>before+s).join("\n");
    if(value.length+formatted.length-selection.length>limit)return;
    write(value.slice(0,start)+formatted+value.slice(end));
    select([start+before.length,start+formatted.length-after.length]);
  }
  return <div className="forum-field">
    <div className="community-row forum-tools" role="group" aria-label="正文格式">
      {tools.map(([name,left,right])=><Button variant="secondary" type="button" key={name}
        disabled={preview||value.length+left.length+right.length>limit}
        onClick={()=>format(left,right)}>{name}</Button>)}
      <Button variant="secondary" type="button" aria-pressed={preview} onClick={()=>show(!preview)}>{preview?"继续编辑":"预览"}</Button>
    </div>
    {preview?<div className="forum-preview"><ForumText body={value||"还没有填写内容。"} spoiler={spoiler}/></div>
      :<Textarea ref={ref} aria-label={review?"短评":"正文"} rows={review?4:7} value={value} maxLength={limit}
        placeholder={review?"分享感受或推荐理由（选填）":"写下想聊的话题，或者单独粘贴一行站内书单路径。"}
        onChange={e=>write(e.target.value)}/>}
    <div className="community-row">
      <label><input type="checkbox" checked={spoiler} onChange={e=>toggle(e.target.checked)}/> 全文含剧透</label>
      <small>{value.length} / {limit}</small>
    </div>
    <small>选中文字添加格式。每行可贴一个 /community?tab=lists&amp;list=… 书单路径。外链和 HTML 仅按文字显示。</small>
  </div>;
}
