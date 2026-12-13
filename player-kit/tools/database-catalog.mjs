import {exportCatalog} from './export-catalog.mjs';
import {check,sha} from '../packages/player/src/bytes.mjs';

// 发布任务使用只读的数据库连接。只枚举已经发布且仍绑定到已发布资源快照的版本。
const query=`SELECT v.id,v.work_id,v.title,v.engine,r.namespace,r.inventory_sha256,r.path_prefix,
  p.manifest_sha256,p.manifest_bytes
  FROM catalog.versions v
  JOIN resources.wvn_version_resources r ON r.version_id=v.id
  JOIN resources.wvn_resource_snapshots s ON s.namespace=r.namespace
    AND s.inventory_sha256=r.inventory_sha256 AND s.published
  LEFT JOIN resources.wvn_version_pack_bindings p ON p.version_id=v.id AND p.enabled
    AND p.namespace=r.namespace AND p.inventory_sha256=r.inventory_sha256
  WHERE v.status='published' ORDER BY v.id`;

export async function exportDatabaseCatalog({client,players,allow,readCas,onVersion=()=>{},...options}){
  const registry=new Map(players.map(p=>[p.versionId,p]));
  check(registry.size===players.length,'DUPLICATE_REGISTRY');
  const select=async()=> (await client.query(query)).rows.filter(r=>allow(r)===true);
  const rows=await select();
  check(rows.length>0||options.allowEmpty===true,'EMPTY_PUBLICATION');
  if(options.expectedVersions!==undefined)check(rows.length===options.expectedVersions,'UNEXPECTED_VERSION_COUNT');
  async function* entries(){
    for(const row of rows){
      const entry=registry.get(row.id);
      check(entry&&entry.workId===row.work_id&&(entry.runtimeKind??'ONS')===row.engine,'UNREGISTERED_VERSION');
      let manifest;
      if(row.manifest_sha256){
        const result=await client.query('SELECT body FROM resources.wvn_pack_manifest_documents WHERE manifest_sha256=$1 AND bytes=$2',
          [row.manifest_sha256,row.manifest_bytes]);
        check(result.rows.length===1,'MISSING_PACK_MANIFEST');
        manifest=new TextEncoder().encode(result.rows[0].body);
        check(manifest.length===Number(row.manifest_bytes)&&sha(manifest)===row.manifest_sha256,'DATABASE_MANIFEST_INTEGRITY');
      }else manifest=await readCas(entry,row);
      const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifest));
      check(m.versionId===entry.versionId&&m.pilot===entry.id&&m.inventorySha256===row.inventory_sha256,'DATABASE_BINDING');
      const paths=m.entries?.map(t=>t[0])??m.resources.map(f=>f.path);
      let startupPaths=[];
      if(row.engine==='RenPy')startupPaths=paths.filter(p=>/^icons\/icon-\d+x\d+\.png$/.test(p));
      if(row.engine==='Tyrano')startupPaths=paths.filter(p=>/\.woff2?$/i.test(p));
      if(entry.id==='tyrano-b315601-1')startupPaths=paths.filter(p=>/^data\/(scenario|system)\/|^tyrano\/images\//.test(p));
      const workId=entry.workId;
      const externalIds=/^v[1-9]\d*$/.test(workId)?{vndb:workId}:/^b[1-9]\d*$/.test(workId)?{bangumi:workId.slice(1)}:{};
      onVersion({versionId:row.id,engine:row.engine,format:row.manifest_sha256?'pack':'cas',bytes:manifest.length});
      yield {publicDistribution:true,entry,workId,editionLabel:row.title,externalIds,manifest,
        manifestSha256:row.manifest_sha256??sha(manifest),saveCompatibilityId:'wvn-v1-'+row.id,
        sharedEngine:row.engine==='RenPy'&&m.engineResources.id.startsWith('renpy-'),startupPaths};
    }
    check(JSON.stringify(await select())===JSON.stringify(rows),'PUBLICATION_CHANGED');
  }
  return exportCatalog({...options,items:entries()});
}
