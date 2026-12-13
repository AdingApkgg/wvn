import {validateSnapshot as verify,snapshotDigest} from '../runtime/ons/protocol.mjs';
import {openSaveStore} from '../runtime/ons/storage.mjs';
import {sha,bytesOf,check} from './bytes.mjs';
export {snapshotDigest};
export function validateSnapshot(raw,key){return verify(raw,key.pilotId)}
export function partition(key){
  const parts=[key.profileKey,key.versionId,key.pilotId,key.engineReleaseId,key.saveCompatibilityId];
  check(parts.every(v=>typeof v==='string'&&v.length>0&&v.length<=256),'INVALID_SAVE_KEY');
  return 'wvn-kit-v1-'+sha(bytesOf(JSON.stringify(parts)));
}
export async function openLocalSaves(key){
  const id=key.pilotId, store=await openSaveStore(partition(key),id);
  const verified=async row=>{
    if(row){
      const copy=verify(row.snapshot,id);
      check(await snapshotDigest(copy)===row.digest,'CORRUPT_SAVE');
      return {...row,snapshot:copy};
    }
    return null;
  };
  return {
    close:()=>store.close(), read:async()=>verified(await store.get(id)),
    history:()=>store.history(id),
    commit:(base,snapshot,checkCurrent)=>store.commit(id,base,snapshot,'engine',checkCurrent),
    importSnapshot:(base,snapshot,checkCurrent)=>{
      const copy=verify(snapshot,id);
      check(copy.files.some(f=>f.data.byteLength),'EMPTY_RESTORE');
      return store.commit(id,base,copy,'restore',checkCurrent);
    },
    async restore(base,revision,checkCurrent){
      const source=await verified(await store.getRevision(revision,id));
      return store.commit(id,base,source.snapshot,'restore',checkCurrent);
    }
  };
}
