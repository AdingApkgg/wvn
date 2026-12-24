import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadEngineRegistry,validateEngineRegistry,engineSummary} from '../src/engines/registry.ts';
import {players} from '../public/player/registry.mjs';

test('every existing version retains its engine and save identity while releases group exact artifacts',()=>{
 const registry=loadEngineRegistry();assert.equal(registry.bindings.length,123);
 const converted=new Set(players.filter(p=>p.converted).map(p=>p.versionId));
 assert.equal(converted.size,29);
 assert.equal(registry.bindings.filter(b=>!converted.has(b.versionId)).length,94);
 for(const player of players){const binding=registry.bindings.find(b=>b.versionId===player.versionId)!;assert.equal(binding.playerId,player.id);assert.equal(binding.legacyEngine,player.engine);assert.equal(binding.saveCompatibilityId,`legacy:${player.versionId}:${player.engine}`);
  const release=registry.releases.find(r=>r.id===binding.releaseId)!;
  if(player.converted)assert.deepEqual(release,player.registeredEngineRelease);
  else assert.equal(release.sourceCapability,'imported-prebuilt');}
 const wasm=new Set(registry.releases.filter(r=>r.sourceCapability==='imported-prebuilt').flatMap(r=>r.files.filter(f=>f.path.endsWith('.wasm')).map(f=>f.sha256)));
 assert.equal(wasm.size,6);
 const built=registry.releases.filter(r=>r.sourceCapability==='source-build');
 assert.equal(built.length,1);
 assert.equal(built[0].kind,'ONS');
 assert.equal(built[0].files.filter(f=>f.path.endsWith('.wasm')&&!wasm.has(f.sha256)).length,1);
 assert.equal(registry.releases.filter(r=>r.kind==='Artemis').length,42);assert.equal(registry.releases.filter(r=>r.kind==='RenPy').length,2);
});
test('registry rejects missing, duplicate, mixed or relabelled legacy bindings',()=>{
 const original=loadEngineRegistry();
 for(const change of [(r:any)=>r.bindings.pop(),(r:any)=>r.bindings.push(r.bindings[0]),(r:any)=>r.bindings[0].releaseId=r.bindings.find((b:any)=>b.playerId.startsWith('artemis'))!.releaseId,(r:any)=>r.bindings[0].legacyEngine='a'.repeat(64),(r:any)=>r.bindings[0].saveCompatibilityId='shared']){
  const candidate=structuredClone(original);change(candidate);assert.throws(()=>validateEngineRegistry(candidate));
 }
 const candidate=structuredClone(original);candidate.releases[0].files[0].path='../private';assert.throws(()=>validateEngineRegistry(candidate));
});
test('private summary never claims imported engines have verified source builds',()=>{
 const summary=engineSummary();assert.equal(summary.versions,123);assert.equal(summary.emscriptenVersions,112);
 const imported=summary.releases.filter(r=>r.sourceCapability==='imported-prebuilt');
 assert.equal(imported.reduce((n,r)=>n+r.versions,0),94);
 assert.equal(imported.filter(r=>r.kind!=='Tyrano').reduce((n,r)=>n+r.versions,0),83);
 assert.deepEqual(summary.releases.filter(r=>r.sourceCapability==='source-build').map(r=>[r.kind,r.versions]),[['ONS',29]]);
 assert.doesNotMatch(JSON.stringify(summary),/\/home\/|token|secret|ssh/i);
});

test('release identity uses file paths and digests only, independent of inspection metadata',async()=>{
 const {releaseIdentity}=await import('../src/engines/registry.ts'),file={path:'engine.wasm',sha256:'a'.repeat(64)};
 assert.equal(releaseIdentity({kind:'ONS',mode:'factory',files:[file]}),releaseIdentity({kind:'ONS',mode:'factory',files:[{...file,bytes:123,wasm:{exports:[]}} as typeof file]}));
});
