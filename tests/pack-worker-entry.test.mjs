import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cacheBridgeModules} from '../src/player/cache-bridge.server.mjs';

test('every shipped cache Worker module parses before browser startup',()=>{
 const parser=new Bun.Transpiler({loader:"js",target:"browser"});
 for(const name of cacheBridgeModules){
  const file=new URL(`../public/${name}`,import.meta.url);
  assert.doesNotThrow(()=>parser.transformSync(readFileSync(file,'utf8')),name);
 }
});
