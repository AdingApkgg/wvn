import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { ProfileAvatarValue, PublicProfileShowcase } from '../api/contracts/profile-enhancements';
import { SHARE_PROGRESS } from './share-metadata';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
const colors={indigo:['#4f46e5','#c7d2fe'],jade:['#047857','#a7f3d0'],sunset:['#c2410c','#fed7aa'],rose:['#be185d','#fbcfe8']} as const;

/** 图形的唯一身份种子为公开 UID；图片 URL 每次请求仍由服务端检查权限。 */
export function ProfileAvatar({uid,name,avatar,owner=false}:{uid:string;name:string;avatar?:ProfileAvatarValue;owner?:boolean}){
  const [failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[avatar?.version,uid,owner]);
  const palette=colors[avatar?.preset??'indigo'];
  const seed=Array.from(uid).reduce((value,char)=>(value*31+char.charCodeAt(0))>>>0,0);
  const base=avatar?.version?(owner?'/api/me/profile/avatar/':'/api/public/users/'+encodeURIComponent(uid)+'/avatar/')+avatar.version+'/':null;
  return <span className="profile-avatar shrink-0" style={{display:'inline-flex',width:80,height:80,borderRadius:'50%',overflow:'hidden',background:palette[1]}}>
    {base&&!failed?<picture style={{width:'100%',height:'100%'}}>
      {!avatar?.animated&&<source type="image/avif" srcSet={base+'avif'}/>}
      <source type="image/webp" srcSet={base+'webp'}/>
      <img src={base+(avatar?.fallback??'jpeg')} alt={name+'的头像'} width={80} height={80} style={{width:'100%',height:'100%',objectFit:'cover'}} onError={()=>setFailed(true)}/>
    </picture>:<svg viewBox="0 0 80 80" role="img" aria-label={name+'的预设头像'}><rect width="80" height="80" fill={palette[1]}/><g fill={palette[0]} transform={`rotate(${seed%4*90} 40 40)`}><circle cx={20+seed%13} cy="26" r="17"/><path d={seed%2?'M8 78Q40 14 72 78Z':'M4 72L40 34L76 72Z'}/></g></svg>}
  </span>;
}
const statuses:Record<string,string>={wanted:'想读',playing:'在读',completed:'已读',paused:'搁置',dropped:'放弃'};
export function ProfileShowcase({profile,preview=false}:{profile:PublicProfileShowcase;preview?:boolean}){
  return <div className="space-y-8">
    <section className="profile-heading"><ProfileAvatar uid={profile.uid} name={profile.name} avatar={profile.avatar} owner={preview}/><div><p className="eyebrow">读者主页 · UID {profile.uid}</p><h1>{profile.name}</h1><p className="text-kumo-subtle">{new Date(profile.joinedAt).toLocaleDateString('zh-CN')} 加入</p></div></section>
    <p className="profile-bio">{profile.bio||'这位读者还没有填写简介。'}</p>
    {profile.featuredWorks.length>0&&<section><h2>展示作品</h2><div className="dashboard-users">{profile.featuredWorks.map(work=><Card key={work.id}><CardContent className="pt-6"><Link to={work.url}>{work.title}</Link></CardContent></Card>)}</div></section>}
    {profile.featuredShares.length>0&&<section><h2>精选公开分享</h2><div className="dashboard-users">{profile.featuredShares.map(share=><Card key={share.id}><CardHeader><CardTitle><Link to={'/s/'+encodeURIComponent(share.id)}>{share.title}</Link></CardTitle><p>{share.work.title} · {SHARE_PROGRESS[share.progress]}{share.spoiler?' · 含剧透说明':''}</p></CardHeader><CardContent>{!share.spoiler&&<p className="whitespace-pre-wrap break-words">{share.description}</p>}</CardContent></Card>)}</div></section>}
    {profile.statistics&&<section><h2>公开阅读统计</h2><p className="text-kumo-subtle">累计估算 {Math.floor(profile.statistics.seconds/3600)} 小时 {Math.floor(profile.statistics.seconds%3600/60)} 分钟 · {profile.statistics.workCount} 部作品 · 标记已读 {profile.statistics.completed} 部</p></section>}
    {profile.library&&<section><h2>公开书架</h2>{profile.library.length?<ul className="space-y-2">{profile.library.map(entry=><li key={entry.work.id}><Link to={entry.work.url}>{entry.work.title}</Link><span className="text-kumo-subtle"> · {statuses[entry.status]??'已收藏'}</span></li>)}</ul>:<p className="text-kumo-subtle">暂时没有可展示的作品。</p>}</section>}
  </div>;
}
