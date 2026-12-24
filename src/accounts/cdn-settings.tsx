import { NativeSelect } from "../components/ui/native-select";
import {useEffect,useState} from 'react';
import { ArrowUpIcon, ArrowDownIcon, PlusIcon, TrashIcon } from "@phosphor-icons/react";
import type {ReaderAccount} from './account-consumer';
import {Button} from '../components/ui/button';
import {Card,CardContent,CardHeader,CardTitle} from '../components/ui/card';
import {Input} from '../components/ui/input';
import {createCdnRouter} from '../../public/cache/cdn.mjs';

import {normalizeSettings,lineTemplate,type StorageSource,type DeliveryLine,type DeliverySettings,type CredentialChange} from './storage-lines.mjs';

function ObjectCheck({account,store,revision,dirty}:{account:ReaderAccount;store:StorageSource;revision:number;dirty:boolean}){
  const [digest,change]=useState(""),[pending,setPending]=useState(false),[result,report]=useState("");
  async function check(){
    if(pending||dirty||!/^[0-9a-f]{64}$/.test(digest))return;
    setPending(true);report("");
    try{
      const r=await account.api.dashCdnProbe({body:{id:store.id,revision,sha256:digest}},{context:{owner:account.me?.user.id}});
      report("HTTP "+r.status+" · "+r.elapsedMs+" ms · "+(r.status===200?
        "对象可读"+(r.bytes===null?"":"，"+r.bytes.toLocaleString()+" 字节"):
        [429,503].includes(r.status)?"已暂停核对 5 分钟，不会自动重试":"未确认可读，请核对对象路径、凭据和区域"));
    }catch(e){
      const reason=(e as {code?:string}).code;
      report(reason==="PROBE_COOLDOWN"?"请求过于频繁，请稍后再试。":reason==="CDN_CONFLICT"?"配置已更新，请重新加载。":"未确认可读，请核对存储参数和管理权限。");
    }finally{setPending(false)}
  }
  return <details className="sm:col-span-2"><summary>核对已存对象</summary>
    <p className="my-2 text-kumo-subtle">仅对官方区域端点发送一次已签名的 HEAD 请求。不会取回正文或修改对象。</p>
    {dirty||!store.region?<p>请先填写区域并保存配置。</p>:<>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="min-w-0 flex-1" aria-label="对象 SHA-256" placeholder="输入 64 位 SHA-256" autoComplete="off"
          maxLength={64} disabled={pending} value={digest} onChange={e=>{change(e.target.value.trim().toLowerCase());report("")}}/>
        <Button type="button" variant="outline" disabled={pending||!/^[0-9a-f]{64}$/.test(digest)} onClick={check}>{pending?"核对中…":"只读核对"}</Button>
      </div><p role="status">{result}</p></>}
  </details>
}
const providers={b2:'Backblaze B2',oss:'阿里云 OSS',s3:'S3 兼容',custom:'自定义'};
type KeyInput={keyId:string;secret:string;clear:boolean};
const blank:KeyInput={keyId:'',secret:'',clear:false};
const sample='https://wvn-s3-zi0.saop.cc/'+'a1'.repeat(32)+'.bin';
function preview(item:DeliveryLine,stores:StorageSource[]) {
  try {
    const line={...item,template:lineTemplate(item,stores.find(s=>s.id===item.storeId))};
    const router=createCdnRouter({revision:0,defaultId:line.id,lines:[{...line,enabled:true}]});
    if(line.match && !new RegExp(line.match).test(sample))return '示例未命中正则，将保留原始地址';
    return router.resolve(sample);
  } catch(error) { return (error as Error).message; }
}

export function CdnSettings({account}:{account:ReaderAccount}) {
  const [draft,setDraft]=useState<DeliverySettings>(),[saved,setSaved]=useState<DeliverySettings>();
  const [keyInputs,setKeyInputs]=useState<Record<string,KeyInput>>({}),[configured,setConfigured]=useState<string[]>([]),[canEncrypt,setCanEncrypt]=useState(false);
  function receive(data:DeliverySettings&{credentialedIds:string[];canEncrypt:boolean}){
    const {credentialedIds,canEncrypt,...settings}=data;
    setDraft(settings);setSaved(settings);setKeyInputs({});setConfigured(credentialedIds);setCanEncrypt(canEncrypt);
  }
  function keyInput(id:string,patch:Partial<KeyInput>){
    setKeyInputs(prev=>({...prev,[id]:{...(prev[id]??blank),...patch}}));setNotice('');setError('');
  }
  function storesChanged(stores:StorageSource[]){
    setDraft({...draft!,stores});setNotice('');setError('');
  }
  function modifyStore(id:string,patch:Partial<StorageSource>){
    storesChanged(draft!.stores.map(s=>s.id===id?{...s,...patch}:s));
  }
  const [reload,setReload]=useState(0),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  useEffect(()=>{
    let valid=true;
    setBusy(true);setError('');setNotice('');
    void account.api.dashCdn({}).then(data=>{
      if(valid)receive(data)
    }).catch(()=>{if(valid)setError('线路读取失败，请重新加载')})
      .finally(()=>{if(valid)setBusy(false)});
    return ()=>{valid=false};
  },[account.api,reload]);

  function edit(lines:DeliveryLine[],defaultId=draft!.defaultId){
    setError('');setNotice('');
    if(!lines.some(l=>l.enabled&&l.id===defaultId)){
      const replacement=lines.find(l=>l.enabled);
      if(!replacement){setError('至少保留一条启用的线路');return}
      defaultId=replacement.id;
      setNotice('默认线路已调整为「'+replacement.name+'」，保存后生效');
    }
    setDraft({...draft!,lines,defaultId});
  }
  function change(id:string,patch:Partial<DeliveryLine>){
    edit(draft!.lines.map(line=>line.id===id?{...line,...patch}:line));
  }
  function move(from:number,to:number){
    const lines=draft!.lines.slice();
    lines.splice(to,0,...lines.splice(from,1));edit(lines);
  }
  async function save(){
    setError('');setNotice('');
    let body:DeliverySettings;
    try{body=normalizeSettings(draft)}catch(e){setError((e as Error).message);return}
    const credentials:CredentialChange[]=[];
    for(const {id,name} of body.stores){
      const pair=keyInputs[id];
      if(!pair)continue;
      if(pair.clear){credentials.push({id,clear:true});continue}
      if(!pair.keyId&&!pair.secret)continue;
      if(!/^[!-~]{1,256}$/.test(pair.keyId)||!/^[!-~]{1,512}$/.test(pair.secret)){
        setError('请同时填写「'+name+'」的 Key ID 和 Secret，不含空格');return;
      }
      credentials.push({id,keyId:pair.keyId,secret:pair.secret});
    }
    setBusy(true);
    try{
      const result=await account.api.dashSetCdn({body:{...body,credentials}},{context:{owner:account.me?.user.id}});
      receive(result);setNotice('存储和线路已保存。玩家下次打开播放器时生效。');
    }catch(e){
      const reasons:Record<string,string>={CDN_CONFLICT:'已有管理员更新了线路，请重新加载后再编辑。',STORAGE_REBIND_REQUIRED:'更换存储端点、类型、区域或桶时，请同时替换或清除对应的密钥。',STORAGE_KEY_UNAVAILABLE:'服务器未配置有效的加密密钥，未保存更改。'};
      setError(reasons[(e as {code?:string}).code??'']??'未能保存，请确认管理权限并重新加载。');
    }finally{setBusy(false)}
  }

  const lines=draft?.lines??[],stores=draft?.stores??[];
  return <main className="mx-auto max-w-5xl space-y-5 px-4 sm:px-6">
    <header className="space-y-2"><h1 className="text-2xl font-semibold">对象存储与 CDN</h1>
      <p className="text-sm text-kumo-subtle">顺序与播放器一致。默认线路用于未指定线路的玩家。启用前请确认镜像文件齐全，并支持跨域和 Range 请求。</p>
      <p className="text-sm text-kumo-subtle">模板支持 <code>{'{sha256}'}</code> 文件摘要、<code>{'{bucket}'}</code> 桶名和 <code>{'{key}'}</code> 完整对象路径。正则匹配原始 HTTPS 地址，留空匹配全部，未命中则使用原地址。请勿填写密钥或签名参数。</p>
    </header>
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <h2 className="text-lg font-semibold">对象存储</h2>
      <p className="text-sm text-kumo-subtle">每个存储可关联多个 CDN。凭据只供服务端使用，直连需要可公开读取的端点。留空保留已有凭据，更换时同时填两项。</p>
      {draft&&!canEncrypt&&<p role="status" className="text-sm">服务器尚未配置 WVN_STORAGE_CREDENTIAL_KEY，暂不能保存新凭据。公开线路仍可配置。</p>}
      {stores.map(store=>{
        const {id}=store,keys=keyInputs[id]??blank,hasKey=configured.includes(id);
        const inUse=lines.some(l=>l.storeId===id);
        return <Card key={id} data-store={id}>
          <CardHeader><div className="flex flex-wrap items-center gap-2">
            <CardTitle>{store.name||'新存储'}</CardTitle>
            <span className="rounded-full bg-kumo-tint px-2 py-1 text-xs">{hasKey?'凭据已配置':'未配置凭据'}</span>
            <Button className="ml-auto" type="button" variant="ghost" size="sm" disabled={inUse||hasKey||stores.length<2}
              title={inUse?'请先移除关联线路':hasKey?'请先清除凭据并保存':'仅从列表移除，不修改桶'}
              onClick={()=>{storesChanged(stores.filter(s=>s.id!==id));keyInput(id,blank)}}>移除存储配置</Button>
          </div></CardHeader>
          <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
            <label className="grid gap-1">存储名称<Input maxLength={36} value={store.name} onChange={e=>modifyStore(id,{name:e.target.value})}/></label>
            <label className="grid gap-1">存储类型<NativeSelect value={store.provider} onChange={e=>modifyStore(id,{provider:e.target.value as StorageSource['provider']})}>
              {Object.entries(providers).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </NativeSelect></label>
            <label className="grid gap-1">桶名<Input maxLength={63} value={store.bucket} onChange={e=>modifyStore(id,{bucket:e.target.value})}/></label>
            <label className="grid gap-1">区域（可选）<Input maxLength={63} placeholder="cn-hongkong" value={store.region} onChange={e=>modifyStore(id,{region:e.target.value})}/></label>
            <label className="grid gap-1">公开读取端点（仅使用 CDN 可留空）<Input maxLength={250} placeholder="https://{bucket}.oss-cn-hongkong.aliyuncs.com" value={store.endpoint} onChange={e=>modifyStore(id,{endpoint:e.target.value})}/></label>
            <label className="grid gap-1">对象路径<Input maxLength={230} placeholder="{sha256}.bin" value={store.objectPath} onChange={e=>modifyStore(id,{objectPath:e.target.value})}/></label>
            <label className="grid gap-1">Key ID<Input type="password" autoComplete="new-password" maxLength={256} disabled={!canEncrypt||keys.clear} value={keys.keyId} onChange={e=>keyInput(id,{keyId:e.target.value})}/></label>
            <label className="grid gap-1">Secret<Input type="password" autoComplete="new-password" maxLength={512} disabled={!canEncrypt||keys.clear} value={keys.secret} onChange={e=>keyInput(id,{secret:e.target.value})}/></label>
            {hasKey&&store.provider!=="custom"&&<ObjectCheck key={draft!.revision} account={account} store={store} revision={draft!.revision} dirty={draft!==saved||!!keyInputs[id]}/>}
            {hasKey&&<label className="inline-flex items-center gap-2"><input type="checkbox" checked={keys.clear} onChange={e=>keyInput(id,{...blank,clear:e.target.checked})}/>保存时清除此存储的凭据</label>}
          </CardContent>
        </Card>;
      })}
      {draft&&<Button type="button" variant="outline" disabled={stores.length>=16} onClick={()=>storesChanged([...stores,{id:crypto.randomUUID(),name:'',provider:'s3',bucket:'',region:'',endpoint:'',objectPath:'{sha256}.bin'}])}><PlusIcon size={15}/>添加对象存储</Button>}
      <h2 className="pt-3 text-lg font-semibold">CDN 与直连线路</h2>
      {lines.map((line,index)=><Card key={line.id} data-line={line.id}>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-3">
            <CardTitle>线路 {index+1}</CardTitle>
            <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={line.enabled} onChange={e=>change(line.id,{enabled:e.target.checked})}/>启用</label>
            <label className="inline-flex items-center gap-1.5"><input name="cdn-default" type="radio" disabled={!line.enabled} checked={draft?.defaultId===line.id} onChange={()=>edit(lines,line.id)}/>默认线路</label>
            <div className="ml-auto flex gap-1">
              <Button type="button" variant="outline" shape="square" size="sm" aria-label={'上移'+line.name} disabled={index===0} onClick={()=>move(index,index-1)}><ArrowUpIcon size={16}/></Button>
              <Button type="button" variant="outline" shape="square" size="sm" aria-label={'下移'+line.name} disabled={index+1===lines.length} onClick={()=>move(index,index+1)}><ArrowDownIcon size={16}/></Button>
              <Button type="button" variant="ghost" shape="square" size="sm" aria-label={'移除'+line.name} disabled={lines.length<=1} onClick={()=>edit(lines.filter(l=>l.id!==line.id))}><TrashIcon size={16}/></Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <label className="grid gap-1">关联存储<NativeSelect value={line.storeId} onChange={e=>change(line.id,{storeId:e.target.value})}>
              {stores.map(s=><option key={s.id} value={s.id}>{s.name||'新存储'}</option>)}
            </NativeSelect></label>
            <label className="grid gap-1">读取方式<NativeSelect value={line.kind} onChange={e=>change(line.id,e.target.value==='direct'?{kind:'direct',template:''}:{kind:'cdn',template:''})}>
              <option value="cdn">CDN 加速</option><option value="direct">对象存储直连</option>
            </NativeSelect></label>
          </div>
          <div className={line.kind==='direct'?'grid':'grid gap-3 md:grid-cols-[minmax(8rem,1fr)_minmax(0,3fr)]'}>
            <label className="grid gap-1 text-sm">显示名称<Input value={line.name} maxLength={36} onChange={e=>change(line.id,{name:e.target.value})}/></label>
            {line.kind==='cdn'&&<label className="grid min-w-0 gap-1 text-sm">URL 模板<Input className="font-mono" value={line.template} maxLength={512} spellCheck={false} placeholder="cdn.example.com/{sha256}.bin" onChange={e=>change(line.id,{template:e.target.value})}/></label>}
          </div>
          <label className="grid gap-1 text-sm">匹配正则（可选）<Input value={line.match} maxLength={180} spellCheck={false} placeholder={'^https://wvn-s3-zi0\\.saop\\.cc/[a-f0-9]{64}\\.bin$'} onChange={e=>change(line.id,{match:e.target.value})}/></label>
          <p className="break-all rounded-md bg-kumo-tint p-2 text-xs text-kumo-subtle">地址预览　<code>{preview(line,stores)}</code></p>
        </CardContent>
      </Card>)}
      {draft&&<Button type="button" variant="outline" disabled={lines.length>=16} onClick={()=>edit([...lines,{id:crypto.randomUUID(),storeId:stores[0].id,kind:'cdn',name:'',template:'',enabled:false,match:''}])}><PlusIcon size={15}/>添加线路</Button>}
    </fieldset>
    <footer className="sticky bottom-0 z-10 space-y-2 border-t bg-kumo-canvas py-3">
    {error&&<p role="alert" className="text-kumo-danger">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" disabled={busy||!draft||(draft===saved&&!Object.keys(keyInputs).length)} onClick={save}>保存存储与线路</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={()=>setReload(x=>x+1)}>重新加载</Button>
      <span className="text-sm text-kumo-subtle">{busy?'正在处理…':draft?lines.filter(l=>l.enabled).length+' 条启用 · '+lines.length+' / 16':''}</span>
    </div>
    </footer>
  </main>;
}
