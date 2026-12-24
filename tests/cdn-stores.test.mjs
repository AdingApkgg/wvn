import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSettings,playerLines} from '../src/accounts/storage-lines.mjs';
const store={id:'mirror',name:'备份',provider:'oss',bucket:'webgal',region:'cn-hongkong',endpoint:'https://{bucket}.oss-cn-hongkong.aliyuncs.com',objectPath:'public/{sha256}.bin'};
const direct={id:'hk',name:'香港',storeId:'mirror',kind:'direct',template:'',enabled:true,match:''};
const edge={...direct,kind:'cdn',id:'edge',name:'线路二',template:'https://cdn.example.com/static/{key}'};
const input={stores:[store],lines:[edge,direct],revision:0,defaultId:'hk'};
test('共享存储路径和独立 CDN 模板编译为可公开的地址',()=>{
 const settings=normalizeSettings(input);
 assert.deepEqual(playerLines(settings).lines.map(x=>x.template),['https://cdn.example.com/static/public/{sha256}.bin','https://webgal.oss-cn-hongkong.aliyuncs.com/public/{sha256}.bin']);
 assert.equal(playerLines({...input,lines:[{...edge,template:'cdn.example.com/{bucket}/{sha256}.bin'},direct]}).lines[0].template,'https://cdn.example.com/webgal/{sha256}.bin');
 assert.ok(!JSON.stringify(playerLines(settings)).includes('mirror'));
});
test('拒绝引用失效、无端点直连、非法桶名和路径穿越',()=>{
 for(const bad of [{endpoint:''},{bucket:'bad/site'},{endpoint:'https://127.0.0.1'},{endpoint:'https://private.com?auth=test'},{objectPath:'../{sha256}'},{objectPath:'foo.bin'},{provider:'other'},{id:'deleted'}])
   assert.throws(()=>normalizeSettings({...input,stores:[{...store,...bad}]}));
 assert.throws(()=>normalizeSettings({...input,stores:[store,store]}));
 assert.throws(()=>normalizeSettings({...input,lines:[{...direct,template:edge.template}]}));
});
