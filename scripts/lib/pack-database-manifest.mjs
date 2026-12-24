import {createHash} from 'node:crypto';
import {validatePackManifest,MAX_MANIFEST_BYTES} from '../../public/player/pack-manifest.mjs';
// 存储原始UTF-8正文，避免JSONB重排字段使既有清单摘要改变。
export function prepareDatabasePackManifest(body,expected){
 if(typeof body!=='string')throw Error('Invalid manifest body');
 const bytes=Buffer.byteLength(body);
 if(bytes<1||bytes>MAX_MANIFEST_BYTES||bytes!==expected.manifestBytes)throw Error('Manifest size mismatch');
 const sha256=createHash('sha256').update(body).digest('hex');
 if(sha256!==expected.manifestSha256)throw Error('Manifest digest mismatch');
 const document=JSON.parse(body);
 validatePackManifest(document,{...expected,pilot:expected.pilot??document.pilot});
 return {body,bytes,sha256};
}
