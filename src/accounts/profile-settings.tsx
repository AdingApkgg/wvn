import { NativeSelect } from "../components/ui/native-select";
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ReaderAccount } from './account-consumer';
import { AccountClientError } from './client';
import { useContentAccess } from '../content/client';
import type { OwnProfileEnhancement, PublicProfileShowcase } from '../api/contracts/profile-enhancements';
import { ProfileAvatar, ProfileShowcase } from './profile-avatar';
import { applyAvatarResult } from './avatar-state';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Label } from '../components/ui/label';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
export type OwnProfile={uid:string;name:string;bio:string;published:boolean;revision:number;joinedAt:string};
type Choices={works:{id:string;title:string;url:string}[];shares:{id:string;title:string}[]};
const presetNames={indigo:'靛蓝',jade:'翡翠',sunset:'落日',rose:'蔷薇'} as const;
export function ProfileSettings({account}:{account:ReaderAccount}){
  return <ProfileSettingsForm key={account.me?.user.id??'anonymous'} account={account}/>;
}
function ProfileSettingsForm({account}:{account:ReaderAccount}){
  const content=useContentAccess(),scope=content.access,ready=!content.enabled||(!content.loading&&!content.pendingPublic);
  const owner=account.me?.user.id;
  const [loaded,setLoaded]=useState<{profile:OwnProfile}|null>(null);
  const [choiceSnapshot,setChoiceSnapshot]=useState<{value:Choices;scope:typeof scope}|null>(null),[choicesError,setChoicesError]=useState('');
  const [name,setName]=useState(''),[bio,setBio]=useState(''),[published,setPublished]=useState(false);
  const [settings,setSettings]=useState<OwnProfileEnhancement|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[reload,setReload]=useState(0),[search,setSearch]=useState('');
  const [preview,setPreview]=useState<{value:PublicProfileShowcase;scope:typeof scope}|null>(null);
  const generation=useRef(0),dirty=useRef({basic:false,showcase:false});
  const profile=loaded?.profile??null;
  const choices=ready&&choiceSnapshot?.scope===scope?choiceSnapshot.value:null;
  useEffect(()=>{
    if(!owner)return;
    let active=true;const start=++generation.current;
    setLoaded(null);setSettings(null);setPreview(null);setNotice('');setBusy(false);dirty.current={basic:false,showcase:false};
    const controller=new AbortController();
    void Promise.all([account.api.profileGet({},{signal:controller.signal}),account.api.profileEnhancementGet({},{signal:controller.signal})]).then(([profile,next])=>{
      if(!active||generation.current!==start)return;
      setLoaded({profile});setName(profile.name);setBio(profile.bio);setPublished(profile.published);setSettings(next);
    }).catch(()=>{if(active)setNotice('资料加载失败，请重试。')});
    return()=>{active=false;generation.current++;controller.abort()};
  },[account.api,owner,reload]);
  // 基础资料和头像只绑定账号身份；权限复查只撤下目录选项，不能卸载原生文件输入框或丢弃草稿。
  useEffect(()=>{
    if(!ready||!owner)return;
    let active=true;const controller=new AbortController();setChoiceSnapshot(null);setChoicesError('');
    void account.api.profileEnhancementChoices({},{signal:controller.signal}).then(value=>{
      if(active)setChoiceSnapshot({value,scope});
    }).catch(()=>{if(active)setChoicesError('展示选项暂时无法读取，请重新加载资料。')});
    return()=>{active=false;controller.abort()};
  },[account.api,owner,reload,scope,ready]);
  useEffect(()=>{
    const protect=(event:BeforeUnloadEvent)=>{if(dirty.current.basic||dirty.current.showcase){event.preventDefault();event.returnValue=''}};
    window.addEventListener('beforeunload',protect);return()=>window.removeEventListener('beforeunload',protect);
  },[]);
  const message=(error:unknown)=>error instanceof AccountClientError&&error.code==='PROFILE_CONFLICT'?'资料已在其他页面修改。请先复制当前输入，再重新加载资料。':error instanceof AccountClientError&&error.code==='PROFILE_SELECTION_INVALID'?'精选中有作品或分享已不可用，请重新加载选项后选择。':'保存失败，请检查输入后重试；当前输入已保留。';
  async function run(fn:()=>Promise<void>){
    const start=generation.current,check=account.guard();setBusy(true);setNotice('');
    try{await fn();check();if(start!==generation.current)return;account.announce()}
    catch(error){if(start===generation.current)setNotice(message(error))}
    finally{if(start===generation.current)setBusy(false)}
  }
  async function saveBasic(){if(!profile||!owner)return;const check=account.guard(),start=generation.current;
    await run(async()=>{const value=await account.api.profileUpdate({body:{name,bio,published,revision:profile.revision}},{context:{owner}});check();if(start!==generation.current)return;
      setLoaded(current=>current?{...current,profile:value}:current);setName(value.name);setBio(value.bio);setPublished(value.published);setPreview(null);dirty.current.basic=false;setNotice('个人资料已保存');await account.refresh();});
  }
  async function saveShowcase(){if(!settings||!owner||!choices)return;const check=account.guard(),start=generation.current;
    await run(async()=>{const value=await account.api.profileEnhancementUpdate({body:{revision:settings.revision,preset:settings.avatar.preset,featuredWorkIds:settings.featuredWorkIds,featuredShareIds:settings.featuredShareIds,libraryPublic:settings.libraryPublic,statisticsPublic:settings.statisticsPublic}},{context:{owner}});check();if(start!==generation.current)return;setSettings(value);setPreview(null);dirty.current.showcase=false;setNotice('主页展示配置已保存');});
  }
  function avatarSaved(next:OwnProfileEnhancement,success:string){
    const result=applyAvatarResult(settings,next);
    setSettings(current=>applyAvatarResult(current,next).settings);
    setPreview(null);
    setNotice(result.conflict?'头像已保存，但主页展示配置已在其他页面修改。请先复制未保存内容，再重新加载资料；当前输入不会覆盖其他页面的设置。':success);
  }
  async function upload(file:File){if(!owner)return;if(file.size>=2*1024**2){setNotice('头像必须严格小于 2 MiB。');return}
    // 浏览器可能不提供 AVIF 的 MIME；实际格式由服务端签名及解码共同判定。
    const start=generation.current,check=account.guard();
    await run(async()=>{try{await account.upload('/api/me/profile/avatar',file,owner)}catch(error){
      if(error instanceof AccountClientError&&['AVATAR_TOO_LARGE','AVATAR_DIMENSIONS_INVALID','AVATAR_FORMAT_INVALID','AVATAR_DECODE_FAILED','AVATAR_ANIMATION_INVALID','AVATAR_OUTPUT_TOO_LARGE','AVATAR_BUSY'].includes(error.code)){
        if(start===generation.current)setNotice('头像未保存，旧头像仍保留。请使用小于 2 MiB、尺寸不超过 4096 像素的有效图片；动画仅接受最多 24 帧的 GIF。');return;
      }throw error;
    }
      const next=await account.api.profileEnhancementGet({});check();if(start!==generation.current)return;
      avatarSaved(next,'头像已重新编码并保存');});
  }
  async function removeAvatar(){if(!owner)return;const check=account.guard(),start=generation.current;
    await run(async()=>{const next=await account.api.profileAvatarRemove({},{context:{owner}});check();if(start!==generation.current)return;avatarSaved(next,'已恢复预设头像');});
  }
  async function visitorPreview(){if(!owner||!ready)return;const check=account.guard(),start=generation.current;
    await run(async()=>{const value=await account.api.profileVisitorPreview({});check();if(start!==generation.current)return;setPreview({value,scope});setNotice('以下为已保存资料的未登录访客视角；主页未公开时仅你可预览。');});
  }
  function changeSettings(patch:Partial<OwnProfileEnhancement>){dirty.current.showcase=true;setSettings(current=>current?{...current,...patch}:current);setPreview(null)}
  function toggle(kind:'featuredWorkIds'|'featuredShareIds',id:string){if(!settings)return;const selected=settings[kind];changeSettings({[kind]:selected.includes(id)?selected.filter(value=>value!==id):[...selected,id]})}
  const shown=choices?.works.filter(work=>work.title.toLocaleLowerCase().includes(search.toLocaleLowerCase())).slice(0,30)??[];
  return <Card><CardHeader><CardTitle><h2>个人资料与主页</h2></CardTitle><CardDescription>主页总开关与公开书架、统计开关分别保存；私人笔记、游玩会话和私人存档始终不在主页展示。</CardDescription></CardHeader><CardContent className="space-y-8">
    <p role="status">{notice||(!profile?'正在读取资料…':'')}</p>
    {profile&&settings&&loaded?<>
      <form className="space-y-4" onSubmit={event=>{event.preventDefault();void saveBasic()}}>
        <div className="flex items-center gap-4"><ProfileAvatar uid={profile.uid} name={profile.name} avatar={settings.avatar} owner/><p className="text-sm">UID {profile.uid}</p></div>
        <Label htmlFor="profile-name">昵称</Label><Input id="profile-name" value={name} onChange={event=>{dirty.current.basic=true;setName(event.target.value)}} required maxLength={80}/>
        <Label htmlFor="profile-bio">个人简介</Label><Textarea id="profile-bio" value={bio} onChange={event=>{dirty.current.basic=true;setBio(event.target.value)}} maxLength={400} placeholder="介绍一下自己，最多 200 字"/>
        <Label className="profile-publish" htmlFor="profile-published"><input id="profile-published" type="checkbox" checked={published} onChange={event=>{dirty.current.basic=true;setPublished(event.target.checked)}}/>公开我的主页</Label>
        <p className="text-sm text-kumo-subtle">关闭并保存后，公开资料和头像立即不可访问。公开后显示昵称、简介、加入时间及已审核有效的公开分享。</p>
        <div className="flex flex-wrap gap-2"><Button disabled={busy}>保存个人资料</Button>{profile.published&&<Button asChild variant="outline"><Link to={'/u/'+profile.uid}>查看我的主页</Link></Button>}</div>
      </form>
      <section className="space-y-4"><h3>头像</h3>
        <Label htmlFor="profile-avatar-file">上传头像</Label><Input id="profile-avatar-file" type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/gif" disabled={busy} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void upload(file)}}/>
        <p className="text-sm text-kumo-subtle">JPG、PNG、WebP、AVIF、GIF，严格小于 2 MiB。上传后统一以质量 70 重新编码，不保留原件；GIF 转为动画 WebP。最大边长 4096 像素、最多 24 帧且总像素受限。</p>
        {settings.avatar.version&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void removeAvatar()}>恢复预设头像</Button>}
      </section>
      <form className="space-y-4" onSubmit={event=>{event.preventDefault();void saveShowcase()}}>
        <h3>主页展示</h3>{!choices&&<p role={choicesError?'alert':'status'}>{choicesError||'正在复查可展示的作品与分享…'}</p>}<Label htmlFor="profile-avatar-preset">预设头像配色</Label><NativeSelect id="profile-avatar-preset" value={settings.avatar.preset} onChange={event=>changeSettings({avatar:{...settings.avatar,preset:event.target.value as keyof typeof presetNames}})}>{Object.entries(presetNames).map(([id,label])=><option key={id} value={id}>{label}</option>)}</NativeSelect>
        <p className="text-sm text-kumo-subtle">预设图形仅以公开 UID 生成。自定义图片需先恢复预设头像，配色才会显示。</p>
        <fieldset className="space-y-2"><legend>展示作品（{settings.featuredWorkIds.length}/6）</legend>
          <Label htmlFor="profile-work-search">查找作品</Label><Input id="profile-work-search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="输入作品名称"/>
          {settings.featuredWorkIds.map(id=>{const work=choices?.works.find(work=>work.id===id);return <div key={id} className="flex items-center justify-between gap-2"><span>{work?.title??'当前不可用的展示作品'}</span><Button type="button" size="sm" variant="ghost" onClick={()=>toggle('featuredWorkIds',id)}>移除</Button></div>})}
          <div className="max-h-56 overflow-y-auto space-y-2">{shown.map(work=><Label key={work.id} className="flex items-center gap-2"><input type="checkbox" checked={settings.featuredWorkIds.includes(work.id)} disabled={!settings.featuredWorkIds.includes(work.id)&&settings.featuredWorkIds.length>=6} onChange={()=>toggle('featuredWorkIds',work.id)}/>{work.title}</Label>)}</div>
          {choices&&!shown.length&&<p className="text-sm text-kumo-subtle">没有匹配的可展示作品。</p>}
        </fieldset>
        <fieldset className="space-y-2"><legend>精选公开分享（{settings.featuredShareIds.length}/3）</legend>
          {(choices?.shares??[]).map(share=><Label key={share.id} className="flex items-center gap-2"><input type="checkbox" checked={settings.featuredShareIds.includes(share.id)} disabled={!settings.featuredShareIds.includes(share.id)&&settings.featuredShareIds.length>=3} onChange={()=>toggle('featuredShareIds',share.id)}/>{share.title}</Label>)}
          {choices&&settings.featuredShareIds.filter(id=>!choices.shares.some(share=>share.id===id)).map(id=><div key={id}>已不可用的精选分享 <Button type="button" variant="ghost" onClick={()=>toggle('featuredShareIds',id)}>移除</Button></div>)}
          <p className="text-sm text-kumo-subtle">只能选择本人已审核且有效的公开分享；撤回、下架或权限变化后会自动从主页排除。</p>
        </fieldset>
        <Label className="flex gap-2"><input type="checkbox" checked={settings.libraryPublic} onChange={event=>changeSettings({libraryPublic:event.target.checked})}/>公开书架的作品与阅读状态</Label>
        <Label className="flex gap-2"><input type="checkbox" checked={settings.statisticsPublic} onChange={event=>changeSettings({statisticsPublic:event.target.checked})}/>公开累计估算时长、作品数和标记已读数量</Label>
        <div className="flex flex-wrap gap-2"><Button disabled={busy||!choices}>保存主页展示</Button><Button type="button" variant="outline" disabled={busy||!ready} onClick={()=>void visitorPreview()}>访客视角预览</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{if(!(dirty.current.basic||dirty.current.showcase)||window.confirm('重新加载会放弃尚未保存的资料及展示配置，是否继续？'))setReload(value=>value+1)}}>重新加载资料</Button>{account.me?.admin&&<Button asChild variant="outline"><Link to="/dash">进入全站后台</Link></Button>}</div>
      </form>
      {ready&&preview?.scope===scope&&<section className="rounded-lg border p-4 space-y-4" aria-label="访客视角预览"><h3>访客视角 · 已保存资料</h3><ProfileShowcase profile={preview.value} preview/></section>}
    </>:<Button variant="outline" onClick={()=>setReload(value=>value+1)}>重试</Button>}
  </CardContent></Card>;
}
