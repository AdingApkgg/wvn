import fs from'node:fs';import path from'node:path';import{spawnSync}from'node:child_process';import{createHash}from'node:crypto';import{parseArgs}from'node:util';
const {values}=parseArgs({options:{format:{type:'string',default:'mp4'}}});
const format=values.format==='webm'?'webm':'mp4';
if(!['mp4','webm'].includes(values.format))throw Error('Unsupported target format: '+values.format);
const gameRoot='H:/wg',root='H:/wg-player-media-20261020',floor=66571993088;
const ffmpeg='C:/Program Files/ffmpeg/bin/ffmpeg.exe',ffprobe='C:/Program Files/ffmpeg/bin/ffprobe.exe';
const audit=JSON.parse(fs.readFileSync('reports/player-media/audit.json')),rows=[];
fs.mkdirSync(root,{recursive:true});
// 流式计算视频 SHA-256，避免将大型源文件或转码产物整包读入内存。
async function hash(file){const digest=createHash('sha256');for await(const chunk of fs.createReadStream(file))digest.update(chunk);return digest.digest('hex')}
for(const row of audit.filter(row=>row.needsFallback)){
 const disk=fs.statfsSync(root);if(disk.bavail*disk.bsize<floor+Math.max(row.bytes*4,256*1024*1024))throw Error('space_stop');
 const source=path.join(gameRoot,row.directory,row.file),sourceSHA256=await hash(source),file=sourceSHA256+'.'+format,target=path.join(root,file),temporary=target+'.part.'+format;
 if(!fs.existsSync(target)){
  if(fs.existsSync(temporary))throw Error('Partial conversion exists; inspect before retry');
  if(format==='mp4'&&row.hasAlpha)throw Error('Alpha channel video requires --format webm: '+row.file);
  const log=fs.openSync('reports/player-media/'+sourceSHA256+'.log','a');
  const pixFmt=format==='webm'&&row.hasAlpha?'yuva420p':'yuv420p';
  const decodeArgs=row.hasAlpha&&row.codec==='vp9'?['-c:v','libvpx-vp9']:row.hasAlpha&&row.codec==='vp8'?['-c:v','libvpx']:[];
  const encodeArgs=format==='webm'
   ?['-c:v','libvpx-vp9','-pix_fmt',pixFmt,...(row.hasAlpha?['-auto-alt-ref','0']:[]),'-fps_mode','passthrough','-b:v','0','-crf','30','-deadline','good','-cpu-used','2','-row-mt','1','-tile-columns','2','-threads','4','-c:a','libopus','-b:a','128k','-f','webm']
   :['-c:v','libx264','-threads','4','-pix_fmt','yuv420p','-fps_mode','passthrough','-bf','0','-preset','medium','-crf','19','-c:a','aac','-b:a','160k','-movflags','+faststart'];
  const result=spawnSync(ffmpeg,['-nostdin','-hide_banner','-v','error','-n',...decodeArgs,'-i',source,'-map','0:v:0','-map','0:a:0?',...encodeArgs,temporary],{stdio:['ignore',log,log]});fs.closeSync(log);if(result.status!==0)throw Error('Conversion failed '+row.id+' '+row.file);
  const probeArgs=format==='webm'&&row.hasAlpha?['-v','error','-c:v','libvpx-vp9','-show_streams','-show_format','-of','json',temporary]:['-v','error','-show_streams','-show_format','-of','json',temporary];
  const probe=spawnSync(ffprobe,probeArgs,{encoding:'utf8'});if(probe.status!==0)throw Error('Output probe failed');const doc=JSON.parse(probe.stdout),video=doc.streams.find(s=>s.codec_type==='video'),audio=doc.streams.find(s=>s.codec_type==='audio');
  const expectedVideo=format==='webm'?'vp9':'h264',expectedAudio=format==='webm'?'opus':'aac';
  const alphaOk=!row.hasAlpha||video?.pix_fmt==='yuva420p'||String(video?.tags?.alpha_mode??'')==='1';
  const pixFmtOk=video?.pix_fmt==='yuv420p'||(format==='webm'&&row.hasAlpha&&video?.pix_fmt==='yuva420p');
  if(video?.codec_name!==expectedVideo||!pixFmtOk||!alphaOk||video.width!==row.width||video.height!==row.height||Math.abs(Number(doc.format.duration)-row.duration)>.25)throw Error('Output differs in dimensions or duration '+row.file);
  if(row.audio&&audio?.codec_name!==expectedAudio)throw Error('Audio missing or unexpected codec');
  fs.renameSync(temporary,target);
 }
 rows.push({id:row.id,path:row.file,file,sourceSHA256,sourceBytes:row.bytes,sha256:await hash(target),bytes:fs.statSync(target).size});
 fs.writeFileSync('reports/player-media/overrides.json',JSON.stringify({schema:1,entries:rows},null,2));
 console.log(JSON.stringify({id:row.id,path:row.file,format,converted:rows.length,total:audit.filter(r=>r.needsFallback).length,bytes:fs.statSync(target).size}));
}
console.log('MEDIA_PREPARED '+rows.length);
