import{test}from'node:test';import assert from'node:assert/strict';import{createHash}from'node:crypto';import{mkdtempSync,mkdirSync,writeFileSync,rmSync}from'node:fs';import{tmpdir}from'node:os';import{join}from'node:path';import{createMediaProjection}from'../src/player/media.server.ts';import{fileResponse,mediaMimeType}from'../src/server/resources.ts';
test('video projection preserves original bytes, verifies both artifacts and serves MP4 with ranges',async()=>{
 const root=mkdtempSync(join(tmpdir(),'wg-media-')),games=join(root,'games'),media=join(root,'media'),source=Buffer.from('original-codec'),converted=Buffer.from('compatible-video'),sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
 mkdirSync(join(games,'atri','movie'),{recursive:true});mkdirSync(media);writeFileSync(join(games,'atri/movie/logo.ogv'),source);const file=sha(source)+'.mp4';writeFileSync(join(media,file),converted);
 const doc={schema:1,entries:[{id:'artemis-v27448-1',path:'movie/logo.ogv',file,sourceSHA256:sha(source),sourceBytes:source.length,sha256:sha(converted),bytes:converted.length}]};
 try{const project=createMediaProjection(games,media,doc),r=(await project(new Request('https://localhost/a',{headers:{Range:'bytes=0-3'}}),'artemis-v27448-1','movie/logo.ogv'))!;assert.equal(r.status,206);assert.equal(r.headers.get('Content-Type'),'video/mp4');assert.equal(await r.text(),'comp');assert.equal(await project(new Request('https://localhost/a'),'artemis-v27448-1','unlisted.ogv'),null);
 writeFileSync(join(media,file),Buffer.from('tampered-content'));const changed=createMediaProjection(games,media,doc);assert.equal((await changed(new Request('https://localhost/a'),'artemis-v27448-1','movie/logo.ogv'))?.status,503);
 assert.throws(()=>createMediaProjection(games,undefined,doc));assert.throws(()=>createMediaProjection(games,media,{schema:1,entries:[{...doc.entries[0],path:'../private.ogv'}]}));
 }finally{rmSync(root,{recursive:true,force:true})}
});
test('media projection and static serving support WebM, Opus and WebP with strict family boundaries and transient recovery',async()=>{
 const root=mkdtempSync(join(tmpdir(),'wg-media-modern-')),games=join(root,'games'),media=join(root,'media'),sha=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
 mkdirSync(join(games,'atri','movie'),{recursive:true});mkdirSync(join(games,'atri','bgm'),{recursive:true});mkdirSync(join(games,'atri','cg'),{recursive:true});mkdirSync(media);
 const srcVid=Buffer.from('theora-video'),dstWebm=Buffer.from('webm-vp9-opus');
 const srcAud=Buffer.from('wav-audio'),dstOpus=Buffer.from('OggSOpusHead!');
 const srcImg=Buffer.from('raw-png-img'),dstWebp=Buffer.from('RIFFxxxxWEBPVP8 ');
 writeFileSync(join(games,'atri/movie/op.ogv'),srcVid);writeFileSync(join(games,'atri/bgm/theme.wav'),srcAud);writeFileSync(join(games,'atri/cg/hero.png'),srcImg);
 const fWebm=sha(srcVid)+'.webm',fOpus=sha(srcAud)+'.opus',fWebp=sha(srcImg)+'.webp';
 writeFileSync(join(media,fWebm),dstWebm);writeFileSync(join(media,fOpus),dstOpus);writeFileSync(join(media,fWebp),dstWebp);
 const doc={schema:1,entries:[
  {id:'artemis-v27448-1',path:'movie/op.ogv',file:fWebm,sourceSHA256:sha(srcVid),sourceBytes:srcVid.length,sha256:sha(dstWebm),bytes:dstWebm.length},
  {id:'artemis-v27448-1',path:'bgm/theme.wav',file:fOpus,sourceSHA256:sha(srcAud),sourceBytes:srcAud.length,sha256:sha(dstOpus),bytes:dstOpus.length},
  {id:'artemis-v27448-1',path:'cg/hero.png',file:fWebp,sourceSHA256:sha(srcImg),sourceBytes:srcImg.length,sha256:sha(dstWebp),bytes:dstWebp.length},
 ]};
 try{
  const project=createMediaProjection(games,media,doc);
  const rWebm=(await project(new Request('https://localhost/v',{headers:{Range:'bytes=0-3'}}),'artemis-v27448-1','movie/op.ogv'))!;
  assert.equal(rWebm.status,206);assert.equal(rWebm.headers.get('content-type'),'video/webm');assert.equal(await rWebm.text(),'webm');assert.match(rWebm.headers.get('cache-control')!,/no-transform/);
  const rOpus=(await project(new Request('https://localhost/a',{headers:{Range:'bytes=0-3'}}),'artemis-v27448-1','bgm/theme.wav'))!;
  assert.equal(rOpus.status,206);assert.equal(rOpus.headers.get('content-type'),'audio/ogg; codecs=opus');assert.equal(await rOpus.text(),'OggS');
  const rWebp=(await project(new Request('https://localhost/i'),'artemis-v27448-1','cg/hero.png'))!;
  assert.equal(rWebp.status,200);assert.equal(rWebp.headers.get('content-type'),'image/webp');assert.equal(await rWebp.text(),'RIFFxxxxWEBPVP8 ');

  // Cross-family or executable overrides are strictly refused.
  for(const bad of [
   {...doc.entries[0],file:fWebp},
   {...doc.entries[1],file:fWebp},
   {...doc.entries[2],file:fWebm},
   {...doc.entries[2],path:'index.html',file:fWebp},
  ])assert.throws(()=>createMediaProjection(games,media,{schema:1,entries:[bad]}),/Invalid media override/);

  // Transient verification failure is not cached forever once artifact is restored.
  writeFileSync(join(media,fWebm),Buffer.from('corrupt'));
  const recoverable=createMediaProjection(games,media,{schema:1,entries:[doc.entries[0]]});
  assert.equal((await recoverable(new Request('https://localhost/v'),'artemis-v27448-1','movie/op.ogv'))?.status,503);
  writeFileSync(join(media,fWebm),dstWebm);
  assert.equal((await recoverable(new Request('https://localhost/v'),'artemis-v27448-1','movie/op.ogv'))?.status,200);

  // Static fileResponse serves hidden .opus only when allowListedHiddenOgg=true.
  writeFileSync(join(media,'.secret.opus'),dstOpus);
  assert.equal((await fileResponse(new Request('https://localhost/x'),media,'/.secret.opus',undefined,false)).status,404);
  const allowed=await fileResponse(new Request('https://localhost/x'),media,'/.secret.opus',undefined,true);
  assert.equal(allowed.status,200);assert.equal(allowed.headers.get('content-type'),'audio/ogg; codecs=opus');
  assert.equal(mediaMimeType('a.webp'),'image/webp');assert.equal(mediaMimeType('a.opus'),'audio/ogg; codecs=opus');assert.equal(mediaMimeType('a.webm'),'video/webm');
 }finally{rmSync(root,{recursive:true,force:true})}
});
