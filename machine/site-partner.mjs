import {createHash} from "node:crypto";
import {join} from "node:path";
import {WebStandardStreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {bases,need,route,parse,errorCode} from "./contract.mjs";
import {createToolServer} from "./mcp-tools.mjs";
import {partnerReader} from "./partner.mjs";
import {secret} from "./settings.mjs";

const identity={role:"partner",scopes:["catalog:read"]};
const output=(status,body)=>Response.json(body,{status,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
export const fileFor=(dir,token)=>join(dir,createHash("sha256").update(token).digest("hex")+".json");

async function payload(req,url){
  const query=Object.fromEntries(url.searchParams);
  need(Object.keys(query).length===url.searchParams.size,"DUPLICATE_FIELD",400);
  if(req.method==="GET"){
    for(const k of ["limit","offset"])if(k in query){
      need(/^\d{1,6}$/.test(query[k]),"INVALID_PAGE",400);
      query[k]=Number(query[k]);
    }
    return query;
  }
  need(!url.search&&req.method==="POST","INVALID_QUERY",400);
  need(req.headers.get("content-type")?.split(";")[0].trim()==="application/json","INVALID_TYPE",415);
  need(req.body&&Number(req.headers.get("content-length")??0)<=16384,"TOO_LARGE",413);
  const reader=req.body.getReader(),buf=new Uint8Array(16384);
  let size=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    if(size+value.length>buf.length){await reader.cancel();need(false,"TOO_LARGE",413)}
    buf.set(value,size);size+=value.length;
  }
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf.subarray(0,size)))}
  catch{need(false,"INVALID_JSON",400)}
}

// 独立于登录 Cookie 的只读入口。管理操作及测试目录没有主站路由。
export async function sitePartner(dir,read=undefined){
  const lookup=read??await partnerReader(null);
  const limits=new Map();
  return async req=>{
    try{
      const url=new URL(req.url);
      need(!["cookie","origin","sec-fetch-site"].some(k=>req.headers.has(k)),"MACHINE_ONLY",403);
      const token=/^Bearer (wvnp_[a-zA-Z0-9_-]{43})$/.exec(req.headers.get("authorization")??"")?.[1];
      need(token,"UNAUTHORIZED",401);
      const key=fileFor(dir,token);
      async function auth(){
        const record=await secret(key).then(JSON.parse).catch(()=>null);
        need(record?.scope==="catalog:read"&&Number.isSafeInteger(record.expires)&&record.expires>Date.now(),"UNAUTHORIZED",401);
      }
      await auth();
      const now=Date.now();
      for(const [k,r]of limits)if(r.until<=now)limits.delete(k);
      const limit=limits.get(key)??{until:now+60000,count:0};
      limits.set(key,limit);
      need(++limit.count<=120,"RATE_LIMITED",429);
      if(url.pathname===bases.partner+"/identity"&&req.method==="GET")return output(200,identity);
      const invoke=async(op,p)=>{
        need(op.role==="partner"&&p.catalog==="public","NOT_ALLOWED",403);
        const data=await lookup(op.tool,p);
        await auth();
        return data;
      };
      if(url.pathname==="/mcp/partner"){
        need(req.method==="POST","POST_REQUIRED",405);
        const data=await payload(req,url);
        need(data&&!Array.isArray(data)&&typeof data==="object","INVALID_REQUEST",400);
        const server=createToolServer("partner",identity,invoke);
        const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
        try{
          await server.connect(transport);
          const response=await transport.handleRequest(req,{parsedBody:data});
          response.headers.set("cache-control","no-store");
          return response;
        }finally{await server.close()}
      }
      const {op}=route(req.method,url.pathname);
      need(op.role==="partner","NOT_FOUND",404);
      return output(200,await invoke(op,parse(op,await payload(req,url))));
    }catch(e){return output(e.publicCode?e.status:500,{error:errorCode(e)})}
  };
}
