import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindPrefetchLifecycle} from '../src/ons/prefetch-lifecycle.mjs';
import {adaptiveFixture} from './helpers/adaptive-pack.mjs';
test('hidden page pauses real resource session, visible respects user pause, abort removes binding',async()=>{
 const f=await adaptiveFixture(),page=new EventTarget(),controller=new AbortController();page.visibilityState='hidden';let paused=false;
 try{const sync=bindPrefetchLifecycle(f.session,{page,signal:controller.signal,isPaused:()=>paused});assert.equal(f.session.stats().prefetchPaused,true);
  page.visibilityState='visible';page.dispatchEvent(new Event('visibilitychange'));assert.equal(f.session.stats().prefetchPaused,false);
  paused=true;sync();assert.equal(f.session.stats().prefetchPaused,true);page.dispatchEvent(new Event('visibilitychange'));assert.equal(f.session.stats().prefetchPaused,true);
  paused=false;sync();assert.equal(f.session.stats().prefetchPaused,false);controller.abort();page.visibilityState='hidden';page.dispatchEvent(new Event('visibilitychange'));assert.equal(f.session.stats().prefetchPaused,false);
 }finally{f.session.close()}
});
