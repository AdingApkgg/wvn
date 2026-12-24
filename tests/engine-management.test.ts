import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { managementSummary } from "../src/engines/status.ts";
import { managementContract } from "../src/api/contracts/admin.ts";
import { EngineReleaseTable } from "../src/engines/management.tsx";
import { testStore } from "./helpers/catalog.ts";
import {test} from 'node:test';import assert from'node:assert/strict';
import{Auth}from'../src/server/auth.ts';import{createAdminApp,createPublicApp}from'../src/server/http.ts';

test('engine management is private, authenticated and exposes no execution endpoint',async()=>{
 const store=await testStore(),auth=new Auth('engine-qa-token');
 try{
  const app=createAdminApp(store,auth,{}),pub=createPublicApp(store,'.');
  assert.equal((await pub.request('/api/manage/engines')).status,404);assert.equal((await app.request('/api/manage/engines')).status,401);
  const session=auth.login('engine-qa-token')!,headers={Cookie:'wg_session='+session};
  const response=await app.request('/api/manage/engines',{headers});assert.equal(response.status,200);const data=await response.json();assert.equal(data.versions,123);assert.equal(data.emscriptenVersions,112);
  const registered=managementSummary();
  assert.deepEqual(data.releases,registered.releases);
  assert.deepEqual(data.bindings,registered.bindings);
  assert.doesNotMatch(JSON.stringify(data),/\/home\/|secret|token|ssh/i);
  assert.equal((await app.request('https://localhost/api/manage/engines/build',{method:'POST',headers:{...headers,Origin:'https://localhost'}})).status,404);
 }finally{await store.close();}
});

test('management accepts registered ONS builds and rejects fabricated engine provenance',()=>{
 const schema=managementContract().manageEngines['~orpc'].outputSchema;
 assert.ok(schema);
 const summary=managementSummary();
 const built=summary.releases.find(r=>r.sourceCapability==='source-build')!;
 assert.ok(built);
 assert.equal(schema.safeParse(summary).success,true);
 for(const mutation of [{kind:'Artemis'},{mode:'javascript'},{files:built.files.slice(1)},{sourceCapability:'unverified'}]){
  assert.equal(schema.safeParse({...summary,releases:[{...built,...mutation}]}).success,false);
 }
});

test('engine table labels source builds separately from imported artifacts',()=>{
 const releases=managementSummary().releases;
 for(const source of ['imported-prebuilt','source-build'] as const){
  const item=releases.find(r=>r.sourceCapability===source)!;
  const html=renderToStaticMarkup(createElement(EngineReleaseTable,{releases:[item]}));
  if(source==='source-build'){
   assert.match(html,/源码构建/);assert.doesNotMatch(html,/预编译包/);
  }else{
   assert.match(html,/预编译包/);assert.doesNotMatch(html,/源码构建/);
  }
 }
});
