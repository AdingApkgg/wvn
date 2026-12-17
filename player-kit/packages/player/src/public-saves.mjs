import {check,digest,sha,readBounded} from './bytes.mjs';
import {publicGet} from './public-get.mjs';

function https(value){
  const u=new URL(value);
  check(u.protocol==='https:'&&u.origin===value,'INVALID_ORIGIN');
  return value;
}
function id(value){
  check(typeof value==='string'&&/^[a-zA-Z0-9_:-]{1,160}$/.test(value),'INVALID_ID');
  return encodeURIComponent(value);
}
async function get(url,signal,limit){
  const r=await publicGet(url,{signal,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'},'SAVE_HTTP_');
  if(r.status!==200){await r.body?.cancel();throw Error('SAVE_HTTP_'+r.status)}
  return readBounded(r,limit);
}

// 只读取用户已知摘要对应的正文。目录不包含玩家身份、存档清单或指向个人进度的索引。
export async function readPublicSaveFile({origin,sha256,bytes,signal}){
  check(digest(sha256)&&Number.isSafeInteger(bytes)&&bytes>=0&&bytes<=32*1024*1024,'INVALID_FILE');
  const data=await get(https(origin)+'/'+sha256+'.bin',signal,Math.max(1,bytes));
  check(data.length===bytes&&sha(data)===sha256,'SAVE_INTEGRITY');
  return data;
}

export function createPublicSaves(origin){
  https(origin);
  const read=async(url,signal)=>JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(await get(url,signal,8*1024*1024)));
  function card(row){
    check(row?.mode==='public','SAVE_NOT_PUBLIC');
    const url=origin+'/s/'+id(row.id);
    id(row.work?.id);id(row.version?.id);
    check(typeof row.title==='string'&&typeof row.description==='string'&&typeof row.spoiler==='boolean'
      &&typeof row.progress==='string'&&Number.isSafeInteger(row.bytes)&&row.bytes>=0,'INVALID_SHARE');
    return {id:row.id,workId:row.work.id,versionId:row.version.id,title:row.title,description:row.description,
      progress:row.progress,spoiler:row.spoiler,bytes:row.bytes,url};
  }
  return Object.freeze({
    async get(shareId,{signal}={}){
      const item=card(await read(origin+'/api/public/save-shares/'+id(shareId),signal));
      check(item.id===shareId,'SAVE_MISMATCH');
      return item;
    },
    async list(workId,{versionId,cursor,signal}={}){
      const url=new URL(origin+'/api/public/works/'+id(workId)+'/save-shares');
      if(versionId!==undefined){id(versionId);url.searchParams.set('versionId',versionId)}
      if(cursor!==undefined){id(cursor);url.searchParams.set('cursor',cursor)}
      const page=await read(url,signal);
      check(Array.isArray(page?.items),'INVALID_LIST');
      if(page.next!==null)id(page.next);
      const items=page.items.map(card);
      check(items.every(x=>x.workId===workId&&(versionId===undefined||versionId===x.versionId)),'SAVE_MISMATCH');
      return {items,next:page.next};
    }
  });
}
