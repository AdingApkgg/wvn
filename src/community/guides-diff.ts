import type {GuideContent} from "../api/contracts/guides.ts";
export const kinds = {guide:"路线攻略",aliases:"作品别名",language:"版本语言",tags:"版本标签"};

// 结构相同才显示为未改。显示层另行转义，避免正文里的换行或分隔符冒充另一个选项。
export function guideRows(data:GuideContent|null) {
  const out=new Map<string,{identity:string,label:string}>();
  if(!data)return out;
  if(data.kind!=="guide"){
    out.set(data.kind,{identity:JSON.stringify(data.values),label:kinds[data.kind]+" · "+
      (data.values.length?data.values.map(v=>JSON.stringify(v)).join("、"):"清空")});
    return out;
  }
  out.set("标题",{identity:data.title,label:"标题 · "+JSON.stringify(data.title)});
  const ref=(id:string)=>"#"+(data.nodes.findIndex(n=>n.id===id)+1)+" ["+id+"]";
  for(const node of data.nodes){
    const label=[ref(node.id)+(node.ending?" 结局 · ":" 提示 · ")+JSON.stringify(node.text),
      ...node.choices.map(c=>"选项 "+JSON.stringify(c.label)+" → "+ref(c.to)+(c.requires.length?"（需 "+c.requires.map(ref).join("、")+"）":""))
    ].join("\n");
    out.set(node.id,{identity:JSON.stringify([node.id,node.text,node.ending,node.choices.map(c=>[c.label,c.to,c.requires])]),label});
  }
  return out;
}
