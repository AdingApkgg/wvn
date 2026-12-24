import {test} from "node:test";
import assert from "node:assert/strict";
import {probeStoredObject} from "../src/accounts/storage-probe.server.ts";
const store={id:"oss",name:"香港",provider:"oss" as const,bucket:"fixture",region:"cn-hongkong",endpoint:"https://{bucket}.oss-cn-hongkong.aliyuncs.com",objectPath:"public/{sha256}.bin"};
const credentials={keyId:"fixture-id",secret:"private-fixture-only"};
const digest="b".repeat(64);
test("存储核对仅签发 HEAD，拒绝未受信目的地，不泄漏签名，拒绝重定向和重试",async()=>{
 for(const [provider,region,host] of [["oss","cn-hongkong","fixture.oss-cn-hongkong.aliyuncs.com"],["b2","us-west-004","fixture.s3.us-west-004.backblazeb2.com"],["s3","us-east-1","fixture.s3.us-east-1.amazonaws.com"]] as const){
  for(const status of [200,403,404,429,503,302]){
   let calls=0;
   const result=await probeStoredObject({store:{...store,provider,region,endpoint:""},credentials},digest,async(u,init)=>{
    calls++;
    const url=new URL(u);
    assert.equal(url.host,host);assert.equal(url.pathname,"/public/"+digest+".bin");
    assert.ok(url.searchParams.has("X-Amz-Signature"));
    assert.equal(init.method,"HEAD");assert.equal(init.redirect,"error");
    return new Response(null,{status,headers:{"content-length":"192"}});
   });
   assert.equal(calls,1);assert.equal(result.status,status);
   assert.equal(result.bytes,status===200?192:null);
   assert.doesNotMatch(JSON.stringify(result),/fixture|Signature/);
  }
 }
 for (const patch of [{region:""},{provider:"custom" as const},{bucket:"x.y"},{region:"invalid.host"}]){
   let sent=false;
   await assert.rejects(probeStoredObject({store:{...store,...patch},credentials},digest,async()=>{sent=true;throw Error()}));
   assert.equal(sent,false);
 }
});
