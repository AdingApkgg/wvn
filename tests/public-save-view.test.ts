import {test} from "node:test";
import assert from "node:assert/strict";
import {createContentFetch} from "../src/content/http.server.ts";
import {PUBLIC_CONTENT_ACCESS} from "../src/content/policy.ts";
import type {Store} from "../src/server/store.ts";

const evidence={reason:"fixture",source:"fixture",reviewedAt:"2026-11-03T00:00:00Z",revision:1};
const work={id:"v4",title:"公开作品",originalTitle:"",aliases:[],revision:1,url:"/4/",classification:{...evidence,pageSuitability:"sfw"},
 versions:[{id:"demo",number:1,title:"标题",engine:"ONS",workId:"v4",url:"/4/1/",classification:{...evidence,sexualContent:"unknown",titleSafe:false}}]};
const store={list:async()=>[work]} as unknown as Store;
const review={suitability:"sfw" as const,title:"完成",description:"测试",progress:"complete",spoiler:false};
const item={...review,id:"demo",mode:"public",work:{id:"v4"},version:{id:"demo"},files:[{name:"hidden.dat"}]};
function call(path:string,headers:Record<string,string>={},row=item) {
 const run=createContentFetch(async()=>Response.json(path.includes("works/")?{items:[row],next:null}:row),store,
  {enabled:true,access:async()=>({...PUBLIC_CONTENT_ACCESS}),shareReview:async()=>review});
 return run(new Request("https://wg.example"+path,{headers}));
}
test("第三方只读公开且过审的匿名分享卡片，不返回文件名",async()=>{
 for(const path of ["/api/public/save-shares/demo","/api/public/works/v4/save-shares"]){
  const res=await call(path);
  assert.equal(res.status,200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"),"*");
  assert.equal(res.headers.get("Access-Control-Allow-Credentials"),null);
  assert.match(res.headers.get("Cache-Control")!,/no-store/);
  assert.doesNotMatch(await res.text(),/hidden[.]dat/);
 }
});
test("带登录凭据、链接分享、审核后变更及账号接口不额外开放跨域",async()=>{
 const p="/api/public/save-shares/demo";
 for(const res of [await call(p,{cookie:"qa=1"}),await call(p,{authorization:"synthetic"}),
  await call(p,{},{...item,mode:"link"}),await call(p,{},{...item,title:"审核后变化"}),await call("/api/me/export")]){
  assert.equal(res.headers.get("Access-Control-Allow-Origin"),null);
 }
});
