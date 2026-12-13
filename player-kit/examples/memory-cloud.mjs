// 仅供联调。进程退出数据即丢失。实际服务应在数据库事务中比较游标并保留历史。
import {partition,validateSnapshot,snapshotDigest} from '../packages/player/src/saves.mjs';

export function createMemoryCloud(authorizedProfile){
  const spaces=new Map();
  function space(key,signal){
    signal?.throwIfAborted();
    if(key.profileKey!==authorizedProfile(key.versionId))throw Error('UNAUTHORIZED');
    const id=partition(key);
    if(!spaces.has(id))spaces.set(id,{
      cursor:Object.freeze({partition:id,head:null,generation:0,digest:null}),
      history:new Map(),receipts:new Map()
    });
    return spaces.get(id);
  }
  return {
    async head(key,signal){return space(key,signal).cursor},
    async read(key,id,signal){
      const row=space(key,signal).history.get(id);
      if(!row)throw Error('UNKNOWN_REVISION');
      return structuredClone(row);
    },
    async commit(key,{expected,captureId,digest,snapshot},signal){
      space(key,signal);
      const copy=validateSnapshot(snapshot,key);
      if(!copy.files.some(f=>f.data.byteLength)||digest!==await snapshotDigest(copy))throw Error('INVALID_SNAPSHOT');
      // 鉴权、去重、比较及写入之间不能插入异步操作。
      const db=space(key,signal),current=db.cursor;
      const prior=db.receipts.get(captureId);
      if(prior){
        if(prior.digest!==digest||prior.generation!==expected.generation+1)throw Error('CAPTURE_REUSED');
        return {status:'committed',cursor:prior};
      }
      if(['partition','head','generation','digest'].some(k=>current[k]!==expected[k]))return {status:'conflict',current};
      const cursor=Object.freeze({partition:current.partition,head:crypto.randomUUID(),generation:current.generation+1,digest});
      db.history.set(cursor.head,{cursor,snapshot:copy});
      db.receipts.set(captureId,cursor);
      db.cursor=cursor;
      return {status:'committed',cursor};
    }
  };
}
