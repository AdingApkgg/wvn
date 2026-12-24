import {deployedOssTicket} from './src/player/oss-ticket.server.ts';
import {readPlayerLines} from './src/accounts/cdn-settings.server.ts';
import {registerSameOriginResourceCache} from './src/player/cache-http.server.ts';
import { createLivePublishing, createSitePublishing } from "./src/accounts/publishing.server.ts";
import { mountDashboard } from "./src/accounts/dashboard.server.ts";
import {CasManifestService,createCasManifestApp,RENPY_RELEASE} from './src/player/cas-manifest.server.ts';
import { mountPublicPlatform } from './src/platform/public.server.ts';
import { mountAccountRooms } from './src/platform/rooms.server.ts';
import {registerDirectB2Resources} from './src/player/b2.server.ts';
import {configuredCloudRuntime} from './src/engines/cloud-runtime.ts';
import {configuredCandidate} from './src/engines/candidate.ts';
import {registerEngineArtifacts} from './src/engines/artifacts.ts';
import { serve } from "@hono/node-server";
import { createServer as createHttpsServer, Server as HttpsServer } from "node:https";
import { createServer as createHttpServer, Server as HttpServer } from "node:http";
import { createShareAdminApp } from "./src/accounts/share-admin.server.ts";
import { writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {configurePublicProjection}from"./src/accounts/public-projection.server.ts";
import { catalogProvider } from "./src/accounts/catalog-policy.server.ts";
import { createAccountService } from "./src/accounts/service.server.ts";
import { fileResponse } from "./src/server/resources.ts";
import { createRequestHandler, RouterContextProvider } from "react-router";
import { trustedOnsPaths } from './src/ons/pilots.server.ts';
import {getStore} from './src/server/runtime.ts';
import {registerTrustedCatalog} from './src/player/catalog.server.ts';
import {registerOtherPlayers,isPlayerResourcePath} from './src/player/http.server.ts';
import { registerOnsPilot, registerOnsModules } from './src/ons/http.server.ts';
import { registerRemotePlayerResources,previewResourceProjections } from './src/player/remote.server.ts';
import { isIP } from 'node:net';
import { configuredBlobBackend } from './src/accounts/blob-backend.server.ts';
import {configureResourceTimeout} from './src/server/resource-timeout.ts';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {configureContentAccess,contentGateEnabled} from './src/content/access.server.ts';
import {createContentFetch} from './src/content/http.server.ts';
import {registerPreviewManifests} from './src/content/preview-manifests.server.ts';
import {projectWork} from './src/content/policy.ts';
function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
const origin = required("WG_ACCOUNT_ORIGIN");
const engineCandidate=configuredCandidate(),engineRuntime=configuredCloudRuntime();
if(engineCandidate&&engineRuntime)throw Error("Select one engine preview policy");
const service = await createAccountService({
  visibleCatalog:async(_request,access)=>(await getStore().list()).flatMap(work=>{
    const safe=projectWork(work,access);if(!safe)return [];
    const versions=safe.versions.filter(v=>!v.contentRestricted).map(v=>({id:v.id,title:v.title,number:v.number,engine:v.engine,url:v.url}));
    return versions.length?[{id:safe.id,title:safe.title,url:safe.url,versions}]:[];
  }),
  origin,
  engineCloud:engineRuntime?.bindings.map(b=>({versionId:b.versionId,releaseId:engineRuntime.release.id})),
  isolated:process.env.WG_ALL_ENGINES==='1',
  deployment:process.env.WG_DEPLOYMENT_MODE === "production"?"production":"preview",
  publicResourcePreflight:process.env.WG_ALL_ENGINES==='1'?isPlayerResourcePath:undefined,
  cookiePrefix: process.env.WG_ACCOUNT_COOKIE_PREFIX,
  analytics:process.env.WG_UMAMI_WEBSITE_ID||process.env.WG_UMAMI_INTERNAL_URL?{websiteId:required('WG_UMAMI_WEBSITE_ID'),internalUrl:required('WG_UMAMI_INTERNAL_URL')}:undefined,
  revision: process.env.WG_ACCOUNT_REVISION,
  shareLedger: process.env.WG_ACCOUNT_SHARE_LEDGER,
  catalogOrigin: contentGateEnabled()?undefined:process.env.WG_ACCOUNT_CATALOG_ORIGIN,
  catalogProvider:!contentGateEnabled()&&process.env.WG_ACCOUNT_CATALOG_ORIGIN?catalogProvider(process.env.WG_ACCOUNT_CATALOG_ORIGIN):async()=>(await getStore().list()).filter(w=>w.versions.length).map(w=>({id:w.id,title:w.title,url:w.url,versions:w.versions.map(v=>({id:v.id,title:v.title,number:v.number,engine:v.engine,url:v.url}))})),
  database: process.env.WG_ACCOUNT_DATABASE_URL ?? required("WG_ACCOUNT_DATABASE"),
  databaseSchema: process.env.WG_ACCOUNT_DATABASE_SCHEMA,
  deletionLedger: required("WG_ACCOUNT_DELETION_LEDGER"),
  blobRoot: required("WG_ACCOUNT_BLOBS"),
  blobBackend: configuredBlobBackend(),
  secret: readFileSync(required("WG_ACCOUNT_SECRET_FILE"), "utf8").trim(),
});
const ticket=deployedOssTicket(origin,service.db);
if(ticket)service.app.all('/__wvn_cache/oss-hk/*', c=>ticket(c.req.raw));
registerSameOriginResourceCache(service.app,{origin,cacheOrigin:process.env.WG_RESOURCE_CACHE_ORIGIN,getLines:()=>readPlayerLines(service.db)});
const platform = await mountPublicPlatform(service.app, getStore());
if(process.env.WG_PREVIEW_CAS_MANIFEST_ORIGIN)registerPreviewManifests(service.app,{origin:process.env.WG_PREVIEW_CAS_MANIFEST_ORIGIN,deployment:process.env.WG_DEPLOYMENT_MODE??'preview',manifestDirectory:process.env.WG_PREVIEW_CAS_MANIFEST_DIRECTORY});
const liveTarget = process.env.WG_PUBLISHING_TARGET;
if (liveTarget && (liveTarget !== "production" || process.env.WG_PUBLISHING_DATABASE_URL ||
    process.env.WG_DEPLOYMENT_MODE !== "production" || !process.env.WG_B2_CONTROL_FILE))
  throw new Error("Invalid production publishing configuration");
const publishing = liveTarget
  ? await createLivePublishing(service, getStore(), platform.repository)
  : process.env.WG_PUBLISHING_DATABASE_URL
  ? await createSitePublishing(service, process.env.WG_PUBLISHING_DATABASE_URL) : undefined;
mountDashboard(service, {store:getStore(), sources:JSON.parse(readFileSync(process.env.WG_INVENTORY_FILE ?? "data/sources.json", "utf8"))}, publishing);
const rooms = await mountAccountRooms(service, getStore());
const moderation = service.sharing
  ? createShareAdminApp(service, required("WG_SHARE_ADMIN_ORIGIN"))
  : null;
if (moderation)
  writeFileSync(required("WG_SHARE_ADMIN_TOKEN_FILE"), moderation.token, {
    mode: 0o600,
  });
if(engineRuntime&&!process.env.WG_B2_CONTROL_FILE)registerEngineArtifacts(service.app,{root:required("WG_ENGINE_ARTIFACT_ROOT"),releases:[engineRuntime.release]});
if(engineCandidate&&!process.env.WG_B2_CONTROL_FILE)registerEngineArtifacts(service.app,{root:required("WG_ENGINE_ARTIFACT_ROOT"),releases:[engineCandidate.release]});
if (process.env.WG_ACCOUNT_UI === "1") {
  const buildPath = "./build/server/index.js";
  const handler = createRequestHandler(await import(buildPath), "production");
  for(const path of ['/dash','/dash/*','/dash.data','/u/:uid','/u/:uid.data','/u/:uid/*']) service.app.on(["GET","HEAD"],path,c=>handler(c.req.raw,new RouterContextProvider()));
  for(const path of ['/content','/content.data','/content/_.data'])service.app.get(path,c=>handler(c.req.raw,new RouterContextProvider()));
  // HTML 由同一份 React Router 构建预渲染。根 loader 带会话状态，数据请求仍走 RR。
  for (const path of ["/docs", "/docs/"]) {
    service.app.get(path, (c) =>
      fileResponse(c.req.raw, resolve("build/client"), "/docs/index.html"),
    );
  }
  for (const path of ["/docs.data", "/docs/_.data"]) {
    service.app.get(path, async (c) => {
      const result = await handler(c.req.raw, new RouterContextProvider());
      result.headers.set("Cache-Control", "private, no-store");
      return result;
    });
  }
  service.app.get("/assets/*", (c) =>
    fileResponse(c.req.raw, resolve("build/client"), c.req.path),
  );
  service.app.get("/account", (c) =>
    handler(c.req.raw, new RouterContextProvider()),
  );
  service.app.get("/account.data", (c) =>
    handler(c.req.raw, new RouterContextProvider()),
  );
  service.app.get("/account/*", (c) =>
    handler(c.req.raw, new RouterContextProvider()),
  );
  service.app.get("/s/:shareId", (c) =>
    handler(c.req.raw, new RouterContextProvider()),
  );
  if(process.env.WG_ONS_CLOUD==='1'){
    if(process.env.WG_ONS_PILOT!=='1')throw new Error('Cloud player requires the sandbox pilot');
    if(process.env.WG_B2_CONTROL_FILE){
      registerOnsModules(service.app);
      const document=JSON.parse(readFileSync(process.env.WG_B2_CONTROL_FILE,'utf8'));
      service.app.route('/',createCasManifestApp(new CasManifestService(platform.versions,platform.repository,{document,namespace:'b2/web-visual-novel/snapshot-20261028',inventorySha256:'fbdfcc49da7b16325482f82657cf7720454c43a03e67fed462386ba824daca01',engineReleaseId:RENPY_RELEASE})));
      registerDirectB2Resources(service.app,{document,origin,engineReleaseId:engineRuntime?.release.id??engineCandidate?.release.id,cas:true});
    } else if (process.env.WG_RESOURCE_UPSTREAM) {
      registerOnsModules(service.app);
      registerRemotePlayerResources(service.app, { upstream: process.env.WG_RESOURCE_UPSTREAM,projections:process.env.WG_PREVIEW_RESOURCE_PROJECTIONS?previewResourceProjections(JSON.parse(readFileSync(process.env.WG_PREVIEW_RESOURCE_PROJECTIONS,'utf8')),process.env.WG_DEPLOYMENT_MODE??'preview'):undefined });
    } else {
      registerOnsPilot(service.app,required('WG_RESOURCE_ROOT'));
      if(process.env.WG_ALL_ENGINES==='1')registerOtherPlayers(service.app,required('WG_RESOURCE_ROOT'));
    }
    service.app.get('/__manifest',c=>handler(c.req.raw,new RouterContextProvider()));
    // This credentialed listener never mounts the legacy static-game server.
    // Only the audited sandbox versions and their trusted work pages are allowed.
    for(const path of trustedOnsPaths())service.app.get(path,c=>handler(c.req.raw,new RouterContextProvider()));
    service.app.get('/media/*',c=>fileResponse(c.req.raw,required('WG_MEDIA_ROOT'),c.req.path.replace(/^\/media/,'')));
  }
  if (moderation) {
    moderation.app.get("/assets/*", (c) =>
      fileResponse(c.req.raw, resolve("build/client"), c.req.path),
    );
    moderation.app.get("/share-admin", (c) =>
      handler(c.req.raw, new RouterContextProvider()),
    );
  }
  if(process.env.WG_ALL_ENGINES==='1'){
    registerTrustedCatalog(service.app,getStore(),req=>handler(req,new RouterContextProvider()));
  }else service.app.get("/", (c) => c.redirect("/account"));
}
// WG_ACCOUNT_HTTP=1 runs plain HTTP listeners (behind a TLS-terminating reverse proxy),
// skips the TLS files, and is the only mode that may bind beyond loopback/Tailscale.
const plainHttp = process.env.WG_ACCOUNT_HTTP === '1';
const port = Number(process.env.WG_ACCOUNT_PORT ?? 8383);
const bind = process.env.WG_ACCOUNT_BIND ?? '127.0.0.1';
const octets = bind.split('.').map(Number);
const tailscaleV4 = isIP(bind) === 4 && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
if (bind !== '127.0.0.1' && !tailscaleV4 && !(plainHttp && bind === '0.0.0.0'))
  throw new Error('Account bind must be loopback or an explicit Tailscale IPv4 address');
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Invalid account port");
const createServer = (plainHttp ? createHttpServer : createHttpsServer) as typeof createHttpsServer;
if(contentGateEnabled())configureContentAccess(origin,request=>service.getContentAccess(request));
const contentFetch=createContentFetch(service.app.fetch,getStore(),{enabled:contentGateEnabled(),access:request=>service.getContentAccess(request),ownWorkIds:request=>service.getContentOwnWorkIds(request),shareReview:async id=>service.db.transaction(async()=>{
  const row=await service.db.prepare('SELECT version,approved FROM wg_save_shares WHERE id=$1 FOR SHARE').get(id);
  if(!row)return {suitability:'unknown' as const};
  const text=row.approved?JSON.parse(row.approved):{};
  return {title:text.title,description:text.description,progress:text.progress,spoiler:text.spoiler,suitability:await service.content.shareSuitability(id),versionId:row.version};
})});
if(process.env.WG_ACCOUNT_UI==='1')configurePublicProjection(origin,contentFetch);
const serverOptions = plainHttp ? undefined : {
  key: readFileSync(required("WG_ACCOUNT_TLS_KEY")),
  cert: readFileSync(required("WG_ACCOUNT_TLS_CERT")),
};
const partner = process.env.WVN_PARTNER_DIR
  ? await (await import("./machine/site-partner.mjs")).sitePartner(process.env.WVN_PARTNER_DIR)
  : null;
const server = serve(
  {
    fetch: req => {
      const path=new URL(req.url).pathname;
      if(partner && (path==="/mcp/partner"||path.startsWith("/partner-api/v1/")))return partner(req);
      if (publishing && (path === "/mcp/admin" || path.startsWith("/api/publishing/v1/"))) return publishing.fetch(req);
      return contentFetch(req);
    },
    hostname: bind,
    port,
    createServer,
    serverOptions,
  },
  () => console.log(`WG accounts: ${origin} (${bind})`),
);
if (rooms) {
  if (!(server instanceof HttpsServer) && !(server instanceof HttpServer)) throw new Error('Rooms require the configured account server');
  rooms.attachWebSocket(server);
}
if ("requestTimeout" in server) server.requestTimeout = 300_000;
if ("headersTimeout" in server) server.headersTimeout = 10_000;
server.setTimeout(15_000);
server.prependListener('request',(request:IncomingMessage,response:ServerResponse)=>configureResourceTimeout(request,response));
const adminServer = moderation
  ? serve({
      fetch: moderation.app.fetch,
      hostname: "127.0.0.1",
      port: Number(required("WG_SHARE_ADMIN_PORT")),
      createServer,
      serverOptions,
    })
  : null;
let stopping = false;
async function stop() {
  if (stopping) return; stopping = true;
  await rooms?.close();
  await Promise.all([server, ...(adminServer ? [adminServer] : [])].map(listener => new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))));
  await publishing?.close();
  await platform.close(); await service.close(); await getStore().close();
}
process.once("SIGTERM", () => { stop().catch(() => { process.exitCode = 1; }); });
process.once("SIGINT", () => { stop().catch(() => { process.exitCode = 1; }); });
