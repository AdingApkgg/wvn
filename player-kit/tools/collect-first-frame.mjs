// 在离线验收机上运行。调用方传入本次已核图的校准回执，不扫描历史目录或访问资源节点。
import {readFile,realpath} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {check,sha} from '../packages/player/src/bytes.mjs';
import {firstFrameTrace} from './first-frame-trace.mjs';

export async function collectFirstFrameTraces(files){
  check(files.length>0,'FIRST_FRAME_REPORT_REQUIRED');
  const traces=[],seen=new Set();
  for(const file of files){
    const path=await realpath(file);
    check(!seen.has(path),'DUPLICATE_FIRST_FRAME_REPORT');
    seen.add(path);
    const r=JSON.parse(await readFile(path,'utf8'));
    check(r?.mode==='trace'&&r.passed===true&&!r.hints&&
      [r.errors,r.foreign,r.app?.errors].every(a=>Array.isArray(a)&&!a.length),'INVALID_FIRST_FRAME_REPORT');
    check(sha(await readFile(join(dirname(path),'first.png')))===r.firstSha256,'FIRST_FRAME_IMAGE_INTEGRITY');
    traces.push(firstFrameTrace({versionId:r.versionId,manifestSha256:r.manifestSha256,
      begin:r.app.times?.begin,frame:r.frame,reads:r.app.reads}));
  }
  return traces;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const traces=await collectFirstFrameTraces(process.argv.slice(2));
  process.stdout.write(JSON.stringify(traces)+'\n');
}
