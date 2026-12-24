import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {sitePartner,fileFor} from "../site-partner.mjs";
test("主站合作方只读、独立撤销，MCP 仅列出三条签名目录工具",async()=>{
 const d=await mkdtemp(join(tmpdir(),"partner-"));
 try{
 const token="wvnp_"+"a".repeat(43),path=fileFor(d,token);
 let reads=0;
 const fetch=await sitePartner(d,async(tool,p)=>{reads++;return {tool,limit:p.limit}});
 const get=(url,cookie=false)=>fetch(new Request("https://unit.invalid"+url,{headers:{authorization:"Bearer "+token,...(cookie?{cookie:"fixture=a"}:{})}}));
 const mcp=(method,params)=>fetch(new Request("https://unit.invalid/mcp/partner",{method:"POST",body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),headers:{accept:"application/json, text/event-stream","content-type":"application/json",authorization:"Bearer "+token}}));
 const api="/partner-api/v1/works";
 assert.equal((await get(api)).status,401);
 const set=expires=>writeFile(path,JSON.stringify({expires,scope:"catalog:read"}),{mode:0o600});
 await set(Date.now()+60000);
 assert.equal((await get(api,true)).status,403);
 assert.equal((await get(api+"?catalog=staging")).status,403);
 assert.equal((await get(api+"?limit=1&limit=2")).status,400);
 assert.equal((await get("/api/publishing/v1/identity")).status,404);
 assert.equal(reads,0);
 assert.equal((await (await get(api+"?limit=3")).json()).limit,3);
 const tools=await (await mcp("tools/list",{})).json();
 assert.deepEqual(tools.result.tools.map(t=>t.name).sort(),["wg_capabilities","wg_list_works","wg_resolve_work"]);
 const call=await (await mcp("tools/call",{name:"wg_capabilities",arguments:{}})).json();
 assert.equal(call.result.structuredContent.tool,"wg_capabilities");
 await set(1);
 assert.equal((await mcp("tools/list",{})).status,401);
 assert.equal(reads,2);
 }finally{await rm(d,{recursive:true,force:true})}
});
