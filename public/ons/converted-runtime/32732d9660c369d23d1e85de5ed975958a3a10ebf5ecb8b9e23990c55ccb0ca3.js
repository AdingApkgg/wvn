/* WG bridge for the pinned ONScripterYuri build. No account credentials live here. */
/* Upstream engine: https://github.com/YuriSizuku/OnscripterYuri (GPL-2.0). */
var g_onsyuri_module = {}, g_onsyuri_index = {}, g_onsyuri_filemap = {};
var g_screen_width = 800, g_screen_height = 600;
function scale_full(canvas, ratio) {
  ratio = ratio > 0 ? ratio : 4 / 3;
  const w = innerWidth, h = innerHeight;
  canvas.style.width = Math.min(w, h * ratio) + "px";
  canvas.style.height = Math.min(h, w / ratio) + "px";
}
async function fetch_file(FS, path, filemap) {
  const node = filemap[path.toLowerCase()];
  if (!node) return 0;
  if (node.loaded) return 1;
  try {
    const cached=localResources?.has(node.url)?new Uint8Array(await (await localResources.fetch(node.url)).arrayBuffer()):resourceClient&&node.key?await resourceClient.read(node.key):null;
    if(cached){FS.writeFile(path,cached);node.loadedPath=path;node.loaded=true;return 1;}
    const r = await fetch(node.url, { credentials: "omit" });
    if (!r.ok) throw Error("资源读取失败 " + r.status);
    FS.writeFile(path, await readResourceBytes(r)); node.loadedPath = path; node.loaded = true; return 1;
  } catch (e) { console.error("WG ONS resource", path, e); return -1; }
}
let readResourceBytes, resourceClient, localResources;
let captureSave = () => {};
function flush_save() { queueMicrotask(() => captureSave()); }
addEventListener("resize", () => scale_full(document.getElementById("canvas"), g_screen_width / g_screen_height));
(function () {
  const origin = new URL(location.href).origin;
  const pilot = location.pathname.split("/").pop();
  let initialized = false;
  async function initialize(event) {
    const init = event.data;
    if (initialized || event.source !== parent || event.origin !== origin || init?.type !== "WG_ONS_INIT" || init.pilot !== pilot || !/^[a-f0-9-]{36}$/.test(init.nonce) || event.ports.length !== 1) return;
    initialized = true; removeEventListener("message", initialize);
    const port = event.ports[0], nonce = init.nonce;
    let seq = 0, pending = null, queued = null, failed = false, started = false, cacheInitError, cacheClosed=false;const pendingCacheFiles=[],cacheEnabled=Object.hasOwn(init,"resourceFiles");
    const send = message => port.postMessage({ ...message, pilot, nonce });
    const status = message => { document.getElementById("status").textContent = message; send({ type: "status", message }); };
    const {installContentVisibility}=await import(origin+'/player/content-visibility.mjs');
    const contentVisibility=installContentVisibility(window);
    let cas, resourcePort, validateSnapshot, limits, createEmscriptenDriver, captureFilesystem, createLoadingReporter, observeStartupRequests, createResourceReporter, createOnsResourceClient;
    try { if(init.resourceBroker){const {createResourcePort}=await import(origin+'/player/resource-port.mjs');resourcePort=createResourcePort(port,{pilot,nonce})}({ validateSnapshot, limits } = await import(origin + "/ons/protocol.mjs")); ({ createEmscriptenDriver, captureFilesystem } = await import(origin + "/player/emscripten.mjs")); ({createLoadingReporter,observeStartupRequests}=await import(origin+"/ons/loading.mjs")); ({createResourceReporter,readResourceBytes}=await import(origin+"/ons/resource-loading.mjs")); if(init.resourceManifest)({createOnsResourceClient}=await import(origin+"/ons/cache-client.mjs")); }
    catch (e) { send({type:"loading-progress",stage:"failed",message:"播放器组件暂时不可用，请取消后重试"});status("启动失败：存档桥接模块不可用"); return; }
    const resources=createResourceReporter(send),loading=createLoadingReporter(send);let stopObserving=()=>{};loading.phase("connecting");
    stopObserving=observeStartupRequests(window,loading,resource=>{const url=new URL(typeof resource==="string"?resource:resource?.url??resource?.href??"",location.href);if(cas){const row=cas.urls.get(url.href);return row?(cas.engines.has(row.path)?"engine":"game"):null;}if(url.origin!==origin&&url.origin!=="https://wvn-s3-zi0.saop.cc")return null;if(url.pathname.startsWith("/__ons/engine/")||url.pathname.startsWith("/__engines/resource/"))return "engine";return url.pathname.startsWith("/__ons/data/"+pilot+"/")?"game":null;},resources);
    if(createOnsResourceClient)resourceClient=createOnsResourceClient(port,{pilot,nonce,loading,resources});
    function snapshot() {
      const files = captureFilesystem(g_onsyuri_module.FS, [{path:"/save",prefix:""}], limits);
      return validateSnapshot({ schema: 1, pilot, files }, pilot);
    }
    captureSave = requestId => {
      if (!started || (failed && !requestId)) return;
      if (pending) { if (requestId) queued = requestId; return; }
      try {
        const value = snapshot(); pending = ++seq;
        send({ type: "snapshot", seq, requestId: typeof requestId === "string" ? requestId : undefined, snapshot: value });
      } catch (e) { status("保存失败：" + e.message); }
    };
    port.onmessage = ({ data }) => {
      if (!data || data.nonce !== nonce || data.pilot !== pilot) return;if(data.type==='content-visibility'&&typeof data.visible==='boolean'){void contentVisibility.setVisible(data.visible);return;}if(resourcePort?.receive(data))return;
      if(data.type==='cache-files'){
        if(!cacheEnabled||cacheClosed)return;
        try{if(!Array.isArray(data.files)||data.files.length>128)throw Error('Invalid local resource batch');if(localResources){for(const file of data.files)localResources.put(file)}else{if(pendingCacheFiles.length+data.files.length>4096)throw Error('Local resource initialization queue full');pendingCacheFiles.push(...data.files)}}catch(e){if(!localResources)cacheInitError=e;status('资源缓存回执无效：'+e.message)}return;
      }
      if(resourceClient?.receive(data))return;
      if (data.type === "ack" && data.seq === pending) {
        pending = null; failed = !data.ok;
        if (!data.ok) status("本机保存失败，请从 WVN 工具栏导出当前存档");
        if (queued) { const id = queued; queued = null; captureSave(id); }
      } else if (data.type === "snapshot" && /^[a-f0-9-]{36}$/.test(data.requestId)) captureSave(data.requestId);
      else if (data.type === "menu" && started) {
        const canvas = document.getElementById("canvas"); canvas.focus();
        const key = down => canvas.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { bubbles: true, cancelable: true, key: "Escape", code: "Escape", keyCode: 27, which: 27 }));
        key(true); setTimeout(() => key(false), 60);
      }
    };
    try {
      if(init.casManifest){
        const {createCasResolver}=await import(origin+'/player/cas-resources.mjs');cas=createCasResolver(init.casManifest,{id:pilot,versionId:init.casManifest.ons?.versionId},{mainOrigin:origin});
        if(cacheEnabled){
          if(!Array.isArray(init.resourceFiles))throw Error('Invalid local resource initialization');
          const {createLocalResources}=await import(origin+'/player/local-resources.mjs'),{installCasBrowser}=await import(origin+'/player/cas-dom.mjs');
          if(cacheInitError)throw cacheInitError;localResources=createLocalResources(cas,[...init.resourceFiles,...pendingCacheFiles],{load:resourcePort?(sha,signal)=>resourcePort.read(sha,{signal}):undefined});pendingCacheFiles.length=0;cas={...cas,url:localResources.resolve,fetch:localResources.fetch,path:localResources.path,logical:localResources.logical,workerURL:localResources.workerURL,attachWorker:localResources.attachWorker,detachWorker:localResources.detachWorker};
          URL.createObjectURL=localResources.createURL;installCasBrowser(window,cas);addEventListener('pagehide',()=>{cacheClosed=true;pendingCacheFiles.length=0;resourcePort?.close();localResources.close()},{once:true});
        }
      }
      const restored = validateSnapshot(init.snapshot, pilot);
      loading.phase("downloading","engine");status("正在载入共享引擎…");
      if(init.resourceManifest)g_onsyuri_index=init.resourceManifest;else {const r=await fetch(`/__ons/manifest/${pilot}`,{credentials:"omit"});if(!r.ok)throw Error("资源清单不可用");g_onsyuri_index=await r.json();}
      if (g_onsyuri_index.pilot !== pilot || g_onsyuri_index.savedir !== "/save") throw Error("资源版本不匹配");
      if(g_onsyuri_index.resourceOrigin==='https://wvn-s3-zi0.saop.cc'&&!cas)throw Error('CAS resource manifest required');
      if(cas){if(g_onsyuri_index!==init.casManifest.ons&&JSON.stringify(g_onsyuri_index)!==JSON.stringify(init.casManifest.ons))throw Error('CAS ONS manifest mismatch');for(const file of g_onsyuri_index.files)if(cas.files.get(file.path)?.url!==file.url)throw Error('CAS ONS URL mismatch');}
      const release=g_onsyuri_index.engineRelease;
      const assetOrigin=g_onsyuri_index.resourceOrigin??origin;if(assetOrigin!==origin&&assetOrigin!=="https://wvn-s3-zi0.saop.cc")throw Error("Untrusted resource origin");
      if(release&&(!/^ons-[a-f0-9]{64}$/.test(release.id)||!Array.isArray(release.files)))throw Error("候选引擎登记无效");
      const engine = assetOrigin + (release?"/__engines/resource/"+release.id+"/":"/__ons/engine/" + g_onsyuri_index.engine + "/");
      const scriptHash=cas?.engines.get("onsyuri.js")?.sha256??release?.files.find(file=>file.path==="onsyuri.js")?.sha256;
      if(release&&!/^[a-f0-9]{64}$/.test(scriptHash))throw Error("候选引擎脚本指纹缺失");
      let wasmBytes=localResources?.has("onsyuri.wasm")?new Uint8Array(await(await localResources.fetch("onsyuri.wasm")).arrayBuffer()):resourceClient?await resourceClient.read("engine:wasm"):null;
      if(!wasmBytes){const wasm=await fetch(cas?cas.url("onsyuri.wasm"):engine+"onsyuri.wasm",{credentials:"omit"});if(!wasm.ok)throw Error("共享引擎校验失败");wasmBytes=await readResourceBytes(wasm);}
      const bootstrap=new Map(),restoredSettings=restored.files.find(file=>file.path.toLowerCase()==="envdata");
      if(resourceClient)await Promise.all(g_onsyuri_index.files.filter(f=>(!f.lazyload||f.path.toLowerCase()==="envdata")&&!(f.path.toLowerCase()==="envdata"&&restoredSettings)).map(async f=>{let bytes=localResources?.has(f.url)?new Uint8Array(await(await localResources.fetch(f.url)).arrayBuffer()):await resourceClient.read("game:"+f.path);if(!bytes){const response=await fetch(new URL(f.url,origin).href,{credentials:"omit"});if(!response.ok)throw Error("资源读取失败");bytes=await readResourceBytes(response)}bootstrap.set(f.path,bytes)}));
      await new Promise((resolve, reject) => {
        const script = document.createElement("script"); script.src = cas?cas.url("onsyuri.js"):engine + "onsyuri.js";
        script.crossOrigin = "anonymous"; script.integrity = scriptHash?"sha256-"+btoa(String.fromCharCode(...scriptHash.match(/../g).map(byte=>parseInt(byte,16)))):"sha256-M07jIknc5sjWzffgxraOcEEpxY76lJM2yPrRR0KogsE=";
        script.onload = resolve; script.onerror = () => reject(Error("引擎脚本加载或完整性校验失败")); document.head.append(script);
      });
      function mkdir(FS, path) { if (path) FS.mkdirTree(path); }
      g_onsyuri_module = {
        canvas: document.getElementById("canvas"), noInitialRun: true,
        wasmBinary: wasmBytes, locateFile: path => cas?cas.url(path):engine + path,
        print: line => console.log("ONS", line), printErr: line => console.warn("ONS", line),
        onAbort: () => status("引擎停止；本机历史备份仍保留"),
        preRun() {
          const FS = g_onsyuri_module.FS;
          mkdir(FS, "/game"); mkdir(FS, "/save");
          // ONS keeps envdata beside the script even with --save-dir. Redirect
          // this one settings file inside volatile MEMFS so the parent retains it.
          const restoredSettings = restored.files.find(file => file.path.toLowerCase() === "envdata");
          const settingsPath = "/save/" + (restoredSettings?.path ?? "envdata");
          FS.symlink(settingsPath, "/game/envdata");
          if (!g_onsyuri_index.files.some(file => file.path.toLowerCase() === "envdata") && !restoredSettings) FS.writeFile(settingsPath, new Uint8Array());
          for (const f of g_onsyuri_index.files) {
            if (f.path.toLowerCase() === "envdata") {
              if (!restoredSettings) {if(bootstrap.has(f.path))FS.writeFile("/save/envdata",bootstrap.get(f.path));else FS.createPreloadedFile("/save", "envdata", new URL(f.url,origin).href, true, true);}
              continue;
            }
            const absolute = "/game/" + f.path, slash = absolute.lastIndexOf("/");
            const dir = absolute.slice(0, slash), name = absolute.slice(slash + 1); mkdir(FS, dir);
            const url = new URL(f.url,origin).href;
            if (f.lazyload) g_onsyuri_filemap[absolute.toLowerCase()] = { url, key:"game:"+f.path, loaded: false };
            else if(bootstrap.has(f.path))FS.writeFile(absolute,bootstrap.get(f.path));else FS.createPreloadedFile(dir, name, url, true, false);
          }
          loading.phase("restoring");
          for (const f of restored.files) {
            const absolute = "/save/" + f.path; mkdir(FS, absolute.slice(0, absolute.lastIndexOf("/"))); FS.writeFile(absolute, f.data);
            if (f.mtime !== undefined) FS.utime(absolute, f.mtime, f.mtime);
          }
        },
      };
      const driver = createEmscriptenDriver({kind:"ONS",progress:event=>loading.engine(event),status:state=>{if(state==="failed")loading.fail("引擎加载失败，请取消后重试");else if(["initializing","initialized"].includes(state))loading.phase("initializing");}});
      prepareOnsReadback(g_onsyuri_module.canvas);
      g_onsyuri_module = await driver.startFactory(onsyuri, g_onsyuri_module);
      started = true;
      g_onsyuri_module.callMain(["--root", "/game", "--font", "/game/default.ttf", "--save-dir", "/save"]);
      driver.running();
      scale_full(g_onsyuri_module.canvas, g_screen_width / g_screen_height);
      g_onsyuri_module.canvas.focus();loading.complete();send({type:'started'});resources.activate();bootstrap.clear(); status("引擎已启动");
      setInterval(() => captureSave(), 5000);
    } catch (e) { cacheClosed=true;pendingCacheFiles.length=0;resourcePort?.close();localResources?.close();loading.fail(e.message);resourceClient?.close();resources.close();stopObserving();status("启动失败：" + e.message); }
  }
  addEventListener("message", initialize);
})();

/* 固定 ONScripterYuri 的 mp4 回调。保留 wait_video、点击跳过和循环语义。 */
var onsVideoSession = null;
function playVideo(path, click_flag, loop_flag) {
  const module = g_onsyuri_module, canvas = module.canvas;
  if (onsVideoSession) throw Error('ONS video is already active');
  module.wait_video = true;
  const video = document.createElement('video');
  video.id = 'ons-native-video'; video.playsInline = true; video.controls = false;
  video.style.cssText = 'position:absolute;inset:0;margin:auto;max-width:100%;max-height:100%;width:100%;height:100%;object-fit:contain;background:black';
  const current = { video, url: null, ended: false }; onsVideoSession = current;
  const release = () => {
    if (onsVideoSession !== current || current.ended) return;
    current.ended = true; video.pause(); video.removeAttribute('src'); video.load();
    video.remove?.(); if(current.url) URL.revokeObjectURL(current.url);
    canvas.style.display = 'block'; module.wait_video = false; onsVideoSession = null;
  };
  const fail = error => {
    if (onsVideoSession !== current || current.ended || current.failed) return;
    current.failed = true; video.onclick = null;
    video.pause(); video.removeAttribute('src'); video.load();
    if(current.url){URL.revokeObjectURL(current.url);current.url=null;}
    console.error('ONS native video failed', error);
    // 失败关闭：不假装片头已经播放完成，也不放行原生游戏线程。
    queueMicrotask(() => { throw error instanceof Error ? error : Error(String(error)); });
  };
  video.addEventListener('ended', release);
  video.addEventListener('error', () => fail(Error('ONS native video MediaError '+video.error?.code)));
  video.onclick = click_flag ? release : null; video.loop = !!loop_flag;
  document.body.append(video); canvas.style.display = 'none';
  void (async () => {
    const absolute = String(path).startsWith('/') ? String(path) : module.FS.cwd()+'/'+path;
    const node = g_onsyuri_filemap[absolute.toLowerCase()];
    if (!node) throw Error('ONS video is not a registered public resource');
    if (await fetch_file(module.FS, absolute, g_onsyuri_filemap) !== 1) throw Error('ONS native video resource preparation failed');
    if (onsVideoSession !== current || current.ended) return;
    const data = module.FS.readFile(node.loadedPath ?? absolute, {flags:'r',encoding:'binary'});
    current.url = URL.createObjectURL(new Blob([data], {type:'video/mp4'}));
    video.src = current.url; await video.play();
  })().catch(fail);
}

/* 原生 bgcopy/ofscopy/savescreenshot 使用跨帧读回；只初始化当前引擎画布。 */
function prepareOnsReadback(canvas) {
  const context = canvas.getContext('webgl', {alpha:false, antialias:false, preserveDrawingBuffer:true});
  if (!context?.getContextAttributes()?.preserveDrawingBuffer) throw Error('ONS native framebuffer readback is unavailable');
  return context;
}
