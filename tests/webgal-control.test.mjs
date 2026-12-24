import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {players} from '../public/player/registry.mjs';import {webgalPlayers} from '../public/player/webgal-registry.mjs';import {extendWebgalControl} from '../ops/b2/webgal-control.mjs';
import {controlDocument} from './helpers/player-controls.ts';

function original(){
 const added=new Set(webgalPlayers.map(p=>p.id));
 return controlDocument(players.filter(p=>!added.has(p.id)));
}
test('new control generation preserves all original source bytes and is idempotent',()=>{
 const before=original(), snapshot=structuredClone(before);
 const after=extendWebgalControl(before);
 assert.deepEqual(before,snapshot);
 const legacy=players.filter(p=>!p.converted),converted=players.filter(p=>p.converted);
 assert.equal(legacy.filter(p=>Object.hasOwn(before.entries,p.id)).length,79);
 assert.equal(legacy.filter(p=>Object.hasOwn(after.entries,p.id)).length,94);
 assert.equal(converted.length,29);
 assert.equal(Object.keys(before.entries).length,108);
 assert.equal(Object.keys(after.entries).length,123);
 assert.deepEqual(Object.keys(after.entries).sort(),players.map(p=>p.id).sort());
 for(const [id,row]of Object.entries(snapshot.entries))assert.deepEqual(after.entries[id],row);
 assert.deepEqual(extendWebgalControl(after),after);
 for(const player of webgalPlayers){const row=after.entries[player.id];assert.match(row.source,/<script src="artemis.js"><\/script>/);assert.doesNotMatch(row.source,/cdn-cgi|preload\.js|game-boot|https?:\/\//);}});
test('missing, altered or unregistered controls fail before producing an output',()=>{let d=original();delete d.entries.clannad;assert.throws(()=>extendWebgalControl(d),/Missing/);d=original();d.entries.clannad.source+='changed';assert.throws(()=>extendWebgalControl(d),/checksum/);d=original();d.entries.foreign=d.entries.clannad;assert.throws(()=>extendWebgalControl(d),/Unregistered/);d=extendWebgalControl(original());const row=d.entries[webgalPlayers[0].id];row.source='alternate';row.bytes=9;row.sha1=createHash('sha1').update(row.source).digest('hex');assert.throws(()=>extendWebgalControl(d),/identity/);});
