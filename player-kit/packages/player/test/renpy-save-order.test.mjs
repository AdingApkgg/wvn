import test from 'node:test';
import assert from 'node:assert/strict';
import {installMemoryPersistence as sdkPersistence} from '../runtime/player/adapters.mjs';

testSaveOrder('sdk', sdkPersistence);

export function testSaveOrder(target, installMemoryPersistence) {
  function fixture(persist) {
    let byte = 0;
    const FS = {
      mount() { return {}; }, readdir() { return ['1-1.save']; },
      lstat() { return {size:1,mtime:0}; },
      isDir() { return false; }, isFile() { return true; },
      readFile() { return Uint8Array.of(byte); },
    };
    const IDBFS = {};
    const capture = installMemoryPersistence({FS,IDBFS,MEMFS:{},mount:'/saves',files:[],persist});
    FS.mount(IDBFS, {}, '/saves');
    return {
      sync(n) {
        byte=n;
        return new Promise((resolve,reject)=>FS.syncfs(false,e=>e?reject(e):resolve()));
      },
      flush(n) { byte=n; return persist(capture(),'manual'); },
    };
  }

  test(target + ' native fsync cannot commit an older slot after an acknowledged SDK flush', async () => {
    const writes=[];
    let release;
    const slow = new Promise(resolve=>{release=resolve;});
    // 与 runtime.persist 一样，宿主确认前下一次写入留在同一条队列中。
    let queue=Promise.resolve();
    const disk=fixture(([file],id)=>{
      const write=queue.then(async()=>{
        if(file.data[0]===1)await slow;
        writes.push([file.data[0],id]);
      });
      queue=write.catch(()=>{});
      return write;
    });
    const first=disk.sync(1);
    await Promise.resolve();
    const second=disk.sync(2);
    await Promise.resolve();
    const flush=disk.flush(3);
    release();
    await Promise.all([first,second,flush]);
    assert.deepEqual(writes,[[1,undefined],[2,undefined],[3,'manual']]);
  });

  test(target + ' native sync reports a failed snapshot once and later writes still succeed', async () => {
    const disk=fixture(([file])=>{
      if(file.data[0]===1)throw Error('validation');
      if(file.data[0]===2)return Promise.reject(Error('ack'));
      return Promise.resolve();
    });
    await assert.rejects(disk.sync(1),/validation/);
    await assert.rejects(disk.sync(2),/ack/);
    await disk.sync(3);
  });
}
