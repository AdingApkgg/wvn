import {check} from './bytes.mjs';

// 这一批归档不带 index.html。只复用站内固定启动页，不执行导入站点的统计或配置脚本。
const artemis='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;background:#08090b;width:100%;height:100%;overflow:hidden}canvas{display:block;max-width:100%;max-height:100%;margin:auto;outline:none}</style></head><body><canvas id="canvas" tabindex="0" oncontextmenu="event.preventDefault()"></canvas><script>var Module={canvas:document.getElementById("canvas"),preRun:[],postRun:[],print:console.log,printErr:console.error};</script><script src="artemis.js"></script></body></html>';

export async function entryDocument({entry,rows,body}){
  if(entry.runtimeKind==='Artemis'&&entry.sourceImport==='webgal-20261027'){
    check(['artemis.js','artemis.wasm','artemis.data','hashlist.txt'].every(f=>rows.has(f)),'ENTRY_UNAVAILABLE');
    return artemis;
  }
  const html=rows.get('index.html');
  check(html&&html.bytes<=8*1024*1024,'ENTRY_UNAVAILABLE');
  return (await body(html)).text();
}
