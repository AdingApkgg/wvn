/* WG bridge for the pinned ONScripterYuri build. No account credentials live here. */
/* Upstream engine: https://github.com/YuriSizuku/OnscripterYuri (GPL-2.0). */
var g_onsyuri_module = {}, g_onsyuri_index = {}, g_onsyuri_filemap = {};
var g_screen_width = 800, g_screen_height = 600;
function prepare_ons_canvas(canvas) {
  // Static ONS frames must survive presentation until the next native redraw.
  // The engine still registers and owns this same native WebGL context.
  const context = canvas.getContext("webgl", { alpha: false, antialias: false, depth: true, preserveDrawingBuffer: true });
  if (!context || context.isContextLost() || !context.getContextAttributes()?.preserveDrawingBuffer) throw Error("ONS WebGL drawing buffer unavailable");
  return context;
}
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
    if(cached){FS.writeFile(path,cached);node.loaded=true;return 1;}
    const r = await fetch(node.url, { credentials: "omit" });
    if (!r.ok) throw Error("资源读取失败 " + r.status);
    FS.writeFile(path, await readResourceBytes(r)); node.loaded = true; return 1;
  } catch (e) { console.error("WG ONS resource", path, e); return -1; }
}
let readResourceBytes, resourceClient, localResources;
let captureSave = () => {};
function flush_save() { queueMicrotask(() => captureSave()); }
addEventListener("resize", () => scale_full(document.getElementById("canvas"), g_screen_width / g_screen_height));
(function () {
  const origin = new URL(location.href).origin;
  const pilot = new URL(location.href).searchParams.get("pilot");
  const root = new URL("../runtime/",location.href).href.slice(0,-1);
  let initialized = false;
  async function initialize(event) {
    const init = event.data;
    if (initialized || event.source !== parent || event.origin !== origin || init?.type !== "WG_ONS_INIT" || init.pilot !== pilot || !/^[a-f0-9-]{36}$/.test(init.nonce) || event.ports.length !== 1) return;
    initialized = true; removeEventListener("message", initialize);
    const port = event.ports[0], nonce = init.nonce;
    let seq = 0, pending = null, queued = null, failed = false, started = false, cacheInitError, cacheClosed=false;const pendingCacheFiles=[],cacheEnabled=Object.hasOwn(init,"resourceFiles");
    const send = message => port.postMessage({ ...message, pilot, nonce });
    const status = message => { document.getElementById("status").textContent = message; send({ type: "status", message }); };
    const [{installContentVisibility},{requestNativeMenu}]=await Promise.all([
      import(root+'/player/content-visibility.mjs'),
      import(root+'/player/adapters.mjs'),
    ]);
    const contentVisibility=installContentVisibility(window);
    const hasCasBytes=init.casManifestBytes instanceof Uint8Array||Object.prototype.toString.call(init.casManifestBytes)==='[object Uint8Array]';
    const needOnsClient=Boolean(init.resourceManifest||hasCasBytes||init.casManifest?.ons);
    let cas, casManifest, resourcePort, validateSnapshot, limits, createEmscriptenDriver, captureFilesystem, createLoadingReporter, observeStartupRequests, createResourceReporter, createOnsResourceClient;
    try {
      const [portMod,protoMod,emMod,loadMod,resLoadMod,clientMod]=await Promise.all([
        init.resourceBroker?import(root+'/player/resource-port.mjs'):null,
        import(root+"/ons/protocol.mjs"),
        import(root+"/player/emscripten.mjs"),
        import(root+"/ons/loading.mjs"),
        import(root+"/ons/resource-loading.mjs"),
        needOnsClient?import(root+"/ons/cache-client.mjs"):null,
      ]);
      if(portMod)resourcePort=portMod.createResourcePort(port,{pilot,nonce});
      ({validateSnapshot,limits}=protoMod);
      ({createEmscriptenDriver,captureFilesystem}=emMod);
      ({createLoadingReporter,observeStartupRequests}=loadMod);
      ({createResourceReporter,readResourceBytes}=resLoadMod);
      if(clientMod)({createOnsResourceClient}=clientMod);
    }
    catch (e) { send({type:"loading-progress",stage:"failed",message:"播放器组件暂时不可用，请取消后重试"});status("启动失败：存档桥接模块不可用"); return; }
    const resources=createResourceReporter(send),loading=createLoadingReporter(send);let stopObserving=()=>{};loading.phase("connecting");
    stopObserving=observeStartupRequests(window,loading,resource=>{const url=new URL(typeof resource==="string"?resource:resource?.url??resource?.href??"",location.href);if(cas){const row=cas.urls.get(url.href);return row?(cas.engines.has(row.path)?"engine":"game"):null;}if(url.origin!==origin&&url.origin!=="https://objects.wvn.invalid")return null;if(url.pathname.startsWith("/__ons/engine/")||url.pathname.startsWith("/__engines/resource/"))return "engine";return url.pathname.startsWith("/__ons/data/"+pilot+"/")?"game":null;},resources);
    if(createOnsResourceClient)resourceClient=createOnsResourceClient(port,{pilot,nonce,loading,resources});
    const scratchFiles = new Set(["/save/tmp.mus"]);
    function snapshot() {
      const files = captureFilesystem(g_onsyuri_module.FS, [{path:"/save",prefix:""}], limits, scratchFiles);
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
        const canvas = document.getElementById("canvas");
        void requestNativeMenu(window,"ONS",canvas).catch(error=>status("菜单打开失败："+error.message));
      }
    };
    try {
      if(hasCasBytes||init.casManifest){
        const {createCasResolver,decodeRuntimeCasManifest}=await import(root+'/player/cas-resources.mjs');
        casManifest=hasCasBytes?decodeRuntimeCasManifest(init.casManifestBytes):init.casManifest;
        cas=createCasResolver(casManifest,{id:pilot,versionId:casManifest.ons?.versionId},{mainOrigin:origin});
        if(cacheEnabled){
          if(!Array.isArray(init.resourceFiles))throw Error('Invalid local resource initialization');
          const [{createLocalResources},{installCasBrowser}]=await Promise.all([
            import(root+'/player/local-resources.mjs'),
            import(root+'/player/cas-dom.mjs'),
          ]);
          if(cacheInitError)throw cacheInitError;localResources=createLocalResources(cas,[...init.resourceFiles,...pendingCacheFiles],{load:resourcePort?(sha,signal)=>resourcePort.read(sha,{signal}):undefined});pendingCacheFiles.length=0;cas={...cas,url:localResources.resolve,fetch:localResources.fetch,path:localResources.path,logical:localResources.logical,workerURL:localResources.workerURL,attachWorker:localResources.attachWorker,detachWorker:localResources.detachWorker};
          URL.createObjectURL=localResources.createURL;URL.revokeObjectURL=localResources.revokeURL;installCasBrowser(window,cas);addEventListener('pagehide',()=>{cacheClosed=true;pendingCacheFiles.length=0;resourcePort?.close();localResources.close()},{once:true});
        }
      }
      const restored = validateSnapshot(init.snapshot, pilot);
      loading.phase("downloading","engine");status("正在载入共享引擎…");
      const providedManifest=init.resourceManifest??casManifest?.ons;
      if(providedManifest)g_onsyuri_index=providedManifest;else {const r=await fetch(`/__ons/manifest/${pilot}`,{credentials:"omit"});if(!r.ok)throw Error("资源清单不可用");g_onsyuri_index=await r.json();}
      if (g_onsyuri_index.pilot !== pilot || g_onsyuri_index.savedir !== "/save") throw Error("资源版本不匹配");
      if(g_onsyuri_index.resourceOrigin==='https://objects.wvn.invalid'&&!cas)throw Error('CAS resource manifest required');
      if(cas){if(g_onsyuri_index!==casManifest.ons&&JSON.stringify(g_onsyuri_index)!==JSON.stringify(casManifest.ons))throw Error('CAS ONS manifest mismatch');for(const file of g_onsyuri_index.files)if(cas.files.get(file.path)?.url!==file.url)throw Error('CAS ONS URL mismatch');}
      const release=g_onsyuri_index.engineRelease;
      const assetOrigin=g_onsyuri_index.resourceOrigin??origin;if(assetOrigin!==origin&&assetOrigin!=="https://objects.wvn.invalid")throw Error("Untrusted resource origin");
      if(release&&(!/^ons-[a-f0-9]{64}$/.test(release.id)||!Array.isArray(release.files)))throw Error("候选引擎登记无效");
      const engine = assetOrigin + (release?"/__engines/resource/"+release.id+"/":"/__ons/engine/" + g_onsyuri_index.engine + "/");
      const scriptHash=cas?.engines.get("onsyuri.js")?.sha256??release?.files.find(file=>file.path==="onsyuri.js")?.sha256;
      if(release&&!/^[a-f0-9]{64}$/.test(scriptHash))throw Error("候选引擎脚本指纹缺失");
      const { mountMidi, syncMousePosition } = await import(root + "/ons/sdl.mjs");
      const legacy = !scriptHash || [
        "334ee32249dce6c8d6cdf7e0c6b68e704129c58efa949336c8fad14742a882c1",
        "f344e30c2d8bc02bf9aff072fab4ace79aa592c7d609c03e92b6ed6a47ffcee0",
      ].includes(scriptHash);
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
          mountMidi(FS, g_onsyuri_index.files, legacy);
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
      const driver = createEmscriptenDriver({onExit:exitCode=>send({type:'ended',exitCode}),kind:"ONS",progress:event=>loading.engine(event),status:state=>{if(state==="failed")loading.fail("引擎加载失败，请取消后重试");else if(["initializing","initialized"].includes(state))loading.phase("initializing");}});
      if (legacy) syncMousePosition(g_onsyuri_module.canvas);
      prepare_ons_canvas(g_onsyuri_module.canvas);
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
