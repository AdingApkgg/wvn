import {activationPatch} from './activation-patch.mjs';
// 只提取固定的公共驱动和校验器，不复制站点目录、游戏或业务代码。
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const base=resolve(process.argv[2],'public');
const out=fileURLToPath(new URL('../packages/player/runtime/',import.meta.url));
const logical='https://objects.wvn.invalid';
const hashes={};
// 预先比对，拒绝用不同版本的网页源码覆盖已验证的运行时。
const lock=JSON.parse(await readFile(new URL('./upstream-sha256.json',import.meta.url),'utf8'));
for(const [file,expected] of Object.entries(lock)){
  const actual=createHash('sha256').update(await readFile(resolve(base,file))).digest('hex');
  if(actual!==expected)throw Error('上游源码版本不符 '+file);
}
const read=async file=>{
  const source=await readFile(resolve(base,file),'utf8');
  hashes[file]=createHash('sha256').update(source).digest('hex');
  if(hashes[file]!==lock[file])throw Error('未登记上游源码 '+file);
  return source.replaceAll('https://wvn-s3-zi0.saop.cc',logical);
};
function once(txt,from,to){
  if(txt.split(from).length!==2)throw Error('提取锚点缺失或重复 '+from);
  return txt.replace(from,()=>to);
}
async function emit(file,data){
  await mkdir(dirname(resolve(out,file)),{recursive:true});
  await writeFile(resolve(out,file),data);
}
for(const name of 'adapters cas-dom cas-legacy-audio cas-resources content-visibility emscripten local-resources local-worker native-input pack-manifest renpy-audio renpy-resources resource-download resource-location resource-port script-preload webgal-artemis webgal-shaders'.split(' ')){
  const file='player/'+name+'.mjs';
  let source=activationPatch(name,await read(file));
  if(name==='emscripten'){
    source=once(source,"kind,status=()=>{}","kind,onExit=()=>{},status=()=>{}");
    source=once(source,"let state='waiting',module={}","let exited=false,state='waiting',module={}");
    source=once(source,"hook(value,'onExit',()=>change('stopped'));","hook(value,'onExit',code=>{\n   if(exited||state==='failed')return;\n   exited=true;change('stopped');onExit(code);\n  });");
  }
  await emit(file,source);
}
for(const name of ['loading','resource-loading','cache-client','sdl']){
  const file='ons/'+name+'.mjs';
  await emit(file,await read(file));
}
const hashLock={"_md.js": "60cf3010fda89e3e4d3f0e7ff1ce249e9c467f34b4fd41b6fd6101d9f69be763", "_u64.js": "b09da8c07fe8187c07649494cdb7cd0bcf13df90b506a9473d19e4d5f8c2e102", "utils.js": "037ad49adb78168b6b699598fd33f85f7877456b1d28b4d032e2a1a16807947c", "sha2.js": "471746bba6ec4c6238ca41358d1d3b40b6ff31cf3363f0b4d550c649c1a8e83b"};
for(const name of ['LICENSE','UPSTREAM.md']) await emit('hash/'+name,await readFile(new URL(name,import.meta.url),'utf8'));
for(const name of ['sha2.js','utils.js','_u64.js','_md.js']){
  const file='cache/vendor/noble-hashes/'+name;
  const code=await read(file);
  if(hashes[file]!==hashLock[name])throw Error('哈希库变更，请核对归属');
  await emit('hash/'+name,code);
}
const pilotCheck="typeof pilot !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(pilot)";
let code=await read('ons/protocol.mjs');
code=once(code,'import { findPlayer as findPilot } from "../player/registry.mjs";','');
code=once(code,'!findPilot(pilot)',pilotCheck);
await emit('ons/protocol.mjs',code);
code=await read('ons/storage.mjs');
code=code.slice(code.indexOf('export async function openSaveStore'),code.indexOf('export async function readLegacy'));
if(!code.includes('拒绝用空存档覆盖已有进度'))throw Error('存档事务变更');
code=code.replace(/export async function openSaveStore[^\n]*\n[^\n]*/,`export async function openSaveStore(database, boundPilot) {
  if (!/^wvn-kit-v1-[a-f0-9]{64}$/.test(database)) throw Error('INVALID_PARTITION');
  function scope(pilot){ if(pilot!==boundPilot)throw Error('WRONG_PILOT'); return pilot; }`);
await emit('ons/storage.mjs','import { validateSnapshot, snapshotDigest } from "./protocol.mjs";\nconst budget=512*1024*1024;\n'+code);
code=await read('ons/runtime.js');
code=once(code,'const pilot = location.pathname.split("/").pop();','const pilot = new URL(location.href).searchParams.get("pilot");\n  const root = new URL("../runtime/",location.href).href.slice(0,-1);');
code=code.replace(/import\(origin\s*\+\s*(["']\/(?:player|ons)\/)/g,'import(root+$1');
if(code.includes('import(origin'))throw Error('ONS 模块路径变更');
code=once(code,"createEmscriptenDriver({kind:","createEmscriptenDriver({onExit:exitCode=>send({type:'ended',exitCode}),kind:");
await emit('ons/runtime.js',code);
code=await read('player/runtime.mjs');
code=once(code,"import {findPlayer} from './registry.mjs';",'');
code=once(code,code.split('\n').find(line=>line.startsWith('const origin=new URL(location.href).origin,id=')),
 "const origin=new URL(location.href).origin,id=new URL(location.href).searchParams.get('pilot');");
code=once(code,'const init=event.data;','const init=event.data,entry=init?.entry;');
code=once(code,'||!entry?.runtimeKind)return;', '||!entry?.runtimeKind||entry.id!==id)return;');
code=once(code,'const snapshot=validateSnapshot(init.snapshot,id);',`const snapshot=validateSnapshot(init.snapshot,id);
    const base=document.createElement('base');
    base.href='https://objects.wvn.invalid/__player/resource/'+id+'/';
    document.head.prepend(base);
    const carrier=document.createElement('script');
    carrier.type='application/json';carrier.id='wg-cas-document';
    carrier.textContent=JSON.stringify(init.documentSource);
    document.body.append(carrier);`);
await emit('player/empty-texture.mjs',await readFile(new URL('empty-texture.mjs',import.meta.url),'utf8'));
code=once(code,'if(browser)await browser.restoreDocument();',`if(browser)await browser.restoreDocument();
    if(entry.runtimeKind==='RenPy')installEmptyTextureGuard(document.getElementById('canvas'));`);
await emit('player/ninnin-input.mjs',await readFile(new URL('ninnin-input.mjs',import.meta.url),'utf8'));
code=once(code,"createEmscriptenDriver({kind:","createEmscriptenDriver({onExit:exitCode=>send({type:'ended',exitCode}),kind:");
code=activationPatch('runtime',code);
await emit('player/runtime.mjs',"import {installEmptyTextureGuard} from './empty-texture.mjs';\n"+code);
await emit('source-lock.json',JSON.stringify(hashes,null,2)+'\n');
console.log('提取完成',Object.keys(hashes).length);
