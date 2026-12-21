import {validateSnapshot as verify,snapshotDigest} from '../runtime/ons/protocol.mjs';
import {openSaveStore} from '../runtime/ons/storage.mjs';
import {sha,bytesOf,check} from './bytes.mjs';
export {snapshotDigest};
export function validateSnapshot(raw,key){return verify(raw,key.pilotId)}
// 预编译只改变加载布局。仅固定发行对及原目录的兼容标识共用历史，权限仍按实际发行版核对。
const sourceRelease='renpy-5b572ebfa6248cac249cab61f698c967cac82b7d225da7515971b383d0f0a3cf';
const compiledRelease='renpy-522620bcf2d9f049d14f91fb17392e01b95e3e27f634422e0de5f92f02d0667d';
const compatiblePilots=new Map([
  ['legacy-163db5b7a02c581d83d546aa','renpy-v8038-1'],
  ['legacy-2bc9744f4a39fda45c162027','renpy-v1286-1'],
  ['legacy-31cf96913037760bf3f22036','renpy-v44184-4'],
  ['legacy-34a982d43f20824c615aa356','renpy-v14240-1'],
  ['legacy-51fb3bbaebe819639e1b00cb','renpy-v8038-2'],
  ['legacy-55842667e349faaaad5daae5','renpy-v10597-1'],
  ['legacy-5e3dbea8bde738028caa826d','renpy-v50789-1'],
  ['legacy-6eafd4436274aae8762dc65e','renpy-v3144-1'],
  ['legacy-91cbd8b181dfcf0b753c104d','renpy-v14240-2'],
  ['legacy-acdb13048e0f27deca44a5ea','renpy-v562-2'],
  ['legacy-ad49d61a350643ebf45d85b5','renpy-v44184-3'],
  ['legacy-b6cc5da681fc717131109dfb','renpy-v562-1'],
  ['legacy-c193d7dd6680727121b1f9d6','renpy-v44184-2'],
  ['legacy-ece0d0fae22a134abcbf8b22','renpy-v7738-1'],
  ['legacy-fe2406e269b2dc19be3a75ba','renpy-v44184-1'],
]);
export function partition(key){
  const parts=[key.profileKey,key.versionId,key.pilotId,key.engineReleaseId,key.saveCompatibilityId];
  check(parts.every(v=>typeof v==='string'&&v.length>0&&v.length<=256),'INVALID_SAVE_KEY');
  if(key.engineReleaseId===compiledRelease&&key.saveCompatibilityId==='wvn-v1-'+key.versionId&&
      compatiblePilots.get(key.versionId)===key.pilotId)parts[3]=sourceRelease;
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
