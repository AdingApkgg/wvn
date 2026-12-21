// 部署钩子。只允许在独立的待发布目录运行，失败时不能切换线上版本。
import pg from 'pg';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {players} from '../../public/player/registry.mjs';
import {CasManifestService,RENPY_RELEASE} from '../../src/player/cas-manifest.server.ts';
import {publicResource} from '../../src/resources/types.ts';
import {check} from '../packages/player/src/bytes.mjs';
import {publishedCasReader} from './published-cas.mjs';
import {exportDatabaseCatalog} from './database-catalog.mjs';

const env=process.env;
const read=async f=>JSON.parse(await readFile(f,'utf8'));
const config=await read(process.argv[2]);
const {dir,namespace,inventorySha256,assetOrigins,objectUrlTemplate,expectedVersions}=config;
check(Number.isSafeInteger(expectedVersions)&&expectedVersions>0,'EXPECTED_COUNT_REQUIRED');
check(config.allPublished===true||Array.isArray(config.versionIds),'EXPLICIT_PUBLIC_SCOPE_REQUIRED');
const ids=new Set(config.versionIds??[]);
const allow=row=>config.allPublished===true||ids.has(row.id);
check(env.WG_RESOURCE_DATABASE_URL&&env.WG_B2_CONTROL_FILE,'DATABASE_CONFIGURATION_REQUIRED');
const client=new pg.Client({connectionString:env.WG_RESOURCE_DATABASE_URL,connectionTimeoutMillis:5000,
  options:'-c default_transaction_read_only=on -c statement_timeout=15000'});
const doc=await read(env.WG_B2_CONTROL_FILE);
const readCas=publishedCasReader({client,Service:CasManifestService,document:doc,namespace,inventorySha256,engineReleaseId:RENPY_RELEASE,publicResource});
const key=await read(env.WVN_CATALOG_PRIVATE_JWK);
const signingKey=await crypto.subtle.importKey('jwk',key,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
const {x,y}=key;
const pub={kty:'EC',crv:'P-256',x,y};
await client.connect();
try{
  check((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only==='on','READ_ONLY_REQUIRED');
  const counts={pack:0,cas:0};
  const result=await exportDatabaseCatalog({client,players,firstFrameHints:config.firstFrameHints!==false,allow,dir,assetOrigins,objectUrlTemplate,signingKey,readCas,expectedVersions,
    onVersion({versionId,format,bytes}){counts[format]++;console.log(JSON.stringify({versionId,format,bytes}))}});
  await writeFile(join(dir,'public-key.json'),JSON.stringify(pub)+'\n');
  console.log(JSON.stringify({...result,...counts}));
}finally{await client.end()}
