import {build} from 'vite';
import tailwindcss from '@tailwindcss/vite';
import {chromium,firefox,webkit} from 'playwright';
import {mkdir,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const root='https://button.example.test',out=resolve('reports/buttons');
await mkdir(out,{recursive:true});
const kernel=process.argv[2];
if(kernel==='bundle'){
 await build({configFile:false,publicDir:false,plugins:[tailwindcss()],resolve:{alias:{'@':resolve('src')}},
  build:{outDir:out,emptyOutDir:false,cssCodeSplit:false,rollupOptions:{input:resolve('tests/button-alignment.fixture.jsx'),output:{entryFileNames:'ui.js',assetFileNames:'ui.[ext]'}}}});
 process.exit(0);
}
const options=kernel==='chromium'?{chromiumSandbox:true,executablePath:process.env.WG_CHROME_PATH}:kernel==='webkit'?{executablePath:process.env.WVN_TEST_WEBKIT_PATH}:{executablePath:process.env.WVN_TEST_FIREFOX_PATH};
const browser=await ({chromium,firefox,webkit})[kernel].launch(options);
const bad=[],errors=[];
let light;
try{
 const page=await browser.newPage();
 page.setDefaultTimeout(9000);
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const u=new URL(route.request().url());
  if(u.origin!==root)return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/ui.css"><div id="app"></div><script type=module src="/ui.js"></script>'});
  if(!/^\/(?:assets\/)?[a-zA-Z0-9_-]+\.(js|css)$/.test(u.pathname))return route.abort();
  return route.fulfill({contentType:u.pathname.endsWith('.js')?'text/javascript':'text/css',body:await readFile(resolve(out,u.pathname.slice(1)))});
 });
 await page.goto(root);
 await page.waitForSelector('[data-probe=fold] svg');
 for(const width of [1280,860,375]){
  await page.setViewportSize({width,height:620});
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
  const rows=await page.evaluate(()=>Array.from(document.querySelectorAll('[data-probe]'),el=>{
   const icon=el.querySelector('svg'),svg=icon.getBoundingClientRect(),b=el.getBoundingClientRect();
   const range=document.createRange(),walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
   let node,t;
   while((node=walker.nextNode())){
    if(!node.textContent.trim())continue;
    range.selectNodeContents(node);const rect=range.getBoundingClientRect();
    if(rect.width>0&&rect.height>0){t=rect;break}
   }
   const cx=r=>(r.left+r.right)/2,cy=r=>(r.top+r.bottom)/2;
   const vertical=t&&Math.abs(cy(t)-cy(svg))>12;
   const dx=t&&!vertical?(Math.min(t.left,svg.left)+Math.max(t.right,svg.right))/2-cx(b):cx(svg)-cx(b);
   const dy=cy(svg)-cy(b);
   const fmt=x=>Math.round(x*100)/100;
   const inspect=n=>[n.tagName,...['display','alignItems','justifyContent','marginLeft','marginRight','paddingLeft','paddingRight','lineHeight','transform'].map(p=>getComputedStyle(n)[p])].join('/');
   return {name:el.dataset.probe,text:!!t,vertical:!!vertical,dx:fmt(dx),dy:fmt(dy),labelX:t?fmt(cx(t)-cx(b)):null,delta:t?fmt(cy(t)-cy(svg)):null,w:fmt(b.width),h:fmt(b.height),dom:[inspect(el),inspect(icon.parentElement),inspect(icon)]};
  }));
  assert.equal(rows.length,15);
  await page.screenshot({path:resolve(out,kernel+'-'+width+'.png')});
  for(const row of rows){
   const {name,dx,dy,vertical,text,delta}=row;
   if(['up','down','trash','close','large','tiny','link'].includes(name)&&Math.abs(row.w-row.h)>1)bad.push([width,name,'square',row.w,row.h]);
   const skipX=name==='theme'&&text&&!vertical;
   if((vertical&&Math.abs(row.labelX)>1)||(!skipX&&Math.abs(dx)>1)||(!vertical&&Math.abs(dy)>1)||(!vertical&&text&&Math.abs(delta)>3))bad.push([width,name,dx,dy,delta]);
   console.log(JSON.stringify({width,...row}));
  }
 }
 await page.goto(root+'/#components');
 await page.reload();
 const role=(kind,name)=>page.getByRole(kind,{name,exact:true});
 const edit=role('tab','作品与版本'),other=role('tab','来源与映射');
 const text=role('textbox','草稿'),disclosure=role('button','编辑作品'),trigger=role('button','放弃草稿');
 await text.fill('保留这段未提交的内容');
 await role('combobox','引擎').selectOption('RenPy');
 await role('button','保存').click();
 await page.waitForFunction(()=>document.querySelector('output').value==='RenPy');
 await disclosure.click();await text.waitFor({state:'hidden'});
 await disclosure.click();await text.waitFor();
 await edit.focus();await edit.press('ArrowRight');
 await page.getByText('数据源',{exact:true}).waitFor();
 await other.press('ArrowLeft');await text.waitFor();
 assert.equal(await text.inputValue(),'保留这段未提交的内容');
 assert.equal(await role('combobox','引擎').inputValue(),'RenPy');
 await role('button','锁定切换').click();assert(await other.isDisabled());
 await role('button','锁定切换').click();assert(await other.isEnabled());
 // 等待实际转场完成后再取色、核图，避免把首帧当成最终状态。
 const settle = async () => {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForFunction(() => !document.getAnimations().some(a =>
   a.timeline === document.timeline && (a.pending || a.playState === 'running') &&
   Number.isFinite(a.effect?.getComputedTiming().endTime) && a.playbackRate !== 0
  ));
 };
 for(const mode of ['light','dark']){
  await page.evaluate(m=>document.documentElement.dataset.mode=m,mode);
  await settle();
  const css=await page.evaluate(()=>{
   const body=getComputedStyle(document.body);
   const tab=document.querySelector('[role=tab][aria-selected=true]');
   const panel=document.querySelector('[role=tabpanel]:not([hidden])');
   return {font:body.fontFamily,base:body.fontSize,background:body.backgroundColor,
    over:document.documentElement.scrollWidth-innerWidth,tab:tab.getAttribute('aria-controls')===panel.id,
    label:!!document.getElementById(panel.getAttribute('aria-labelledby')),display:getComputedStyle(tab).display};
  });
  console.log('theme',mode,JSON.stringify(css));
  assert.match(css.font,/system-ui|ui-sans-serif|-apple-system/);
  assert.equal(css.base,'14px');assert(css.tab&&css.label);assert(css.over<=1);assert.match(css.display,/flex/);
  assert.notEqual(css.background,'rgba(0, 0, 0, 0)');
  if(mode==='dark')assert.notEqual(css.background,light);
  else light=css.background;
  await page.screenshot({path:resolve(out,kernel+'-tabs-'+mode+'.png')});
  await trigger.click();
  const modal=role('alertdialog','放弃草稿？');await modal.waitFor();
  await page.waitForFunction(()=>document.querySelector('[role=alertdialog]')?.contains(document.activeElement));
  await page.mouse.click(2,2);assert(await modal.isVisible());
  await page.waitForFunction(()=> {
   const el=document.querySelector('[role=alertdialog]');
   return el && Number(getComputedStyle(el).opacity)===1;
  });
  await settle();
  assert.equal(await modal.evaluate(e=>getComputedStyle(e).opacity),'1');
  const box=await modal.boundingBox();assert(box.width>200&&box.x>=0&&box.x+box.width<=376);
  await page.screenshot({path:resolve(out,kernel+'-modal-'+mode+'.png')});
  if(mode==='light')await page.keyboard.press('Escape');
  else await role('button','确认放弃').click();
  await modal.waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement.textContent==='放弃草稿');
  assert.equal(await page.locator('output').textContent(),mode==='light'?'已取消':'已确认');
 }
 assert.deepEqual(errors,[]);
 console.log('Kumo interaction checks passed');
}finally{await browser.close()}
console.log('offsets',JSON.stringify(bad));
assert.deepEqual(bad,[]);
