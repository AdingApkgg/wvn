import {check,bytesOf} from '../packages/player/src/bytes.mjs';

// 离线发布进程复用站内同一个清单生成器。只读取公开资源表，不启动账号服务或数据库迁移。
export function publishedCasReader({client,Service,document,namespace,inventorySha256,engineReleaseId,publicResource}){
  const fields=`r.key::text AS key,r.sha256,o.bytes,
    CASE WHEN starts_with(r.namespace,'converted/') THEN r.content_type
      ELSE COALESCE(o.http_content_type,r.content_type) END AS "contentType",r.original_path AS path
    FROM resources.wvn_resources r JOIN resources.wvn_resource_objects o ON o.sha256=r.sha256
    JOIN resources.wvn_resource_snapshots s ON s.namespace=r.namespace AND s.published`;
  const resources={
    async manifest({namespace,version}){
      return (await client.query('SELECT 1 FROM resources.wvn_resource_snapshots WHERE namespace=$1 AND inventory_sha256=$2 AND published',[namespace,version])).rows[0];
    },
    async findByOriginalPath(ns,path){
      const row=(await client.query('SELECT '+fields+' WHERE r.namespace=$1 AND r.original_path=$2',[ns,path])).rows[0];
      if(row)return publicResource({...row,bytes:Number(row.bytes)});
    }
  };
  return async(entry,binding)=>{
    const {path_prefix:prefix,inventory_sha256:inventory,namespace:ns}=binding;
    check(entry.versionId===binding.id&&prefix.endsWith('/'),'INVALID_BINDING');
    const versions={
      async manifest(versionId,{limit,cursor}){
        check(binding.id===versionId&&(!cursor||cursor.startsWith(prefix))&&limit>=1&&limit<=500,'INVALID_PAGE');
        const {rows}=await client.query('SELECT '+fields+` WHERE r.namespace=$1 AND s.inventory_sha256=$2
          AND r.original_path>$3 COLLATE "C" AND r.original_path<$4 COLLATE "C"
          ORDER BY r.original_path COLLATE "C" LIMIT $5`,[ns,inventory,cursor??prefix,prefix.slice(0,-1)+'0',limit+1]);
        return {versionId,inventorySha256:inventory,resources:rows.slice(0,limit).map(row=>({
          ...publicResource({...row,bytes:Number(row.bytes)}),path:row.path.slice(prefix.length)
        })),nextCursor:rows.length>limit?rows[limit-1].path:null};
      }
    };
    const service=new Service(versions,resources,{document,namespace,inventorySha256,engineReleaseId,packRollout:{disabled:true}},[entry]);
    const text=await service.manifest(entry.id);
    check(typeof text==='string'&&text.length>0,'MISSING_CAS_MANIFEST');
    return bytesOf(text);
  };
}
