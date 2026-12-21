import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareRenpyVideoRuntime} from '../runtime/player/renpy-resources.mjs';

const source = `let video_start = (c) => {
    let p = c.playing;
    c.video_el.src = p.url;
    p.started = c.video_el.currentTime;
};
let video_pause = (c) => {};
let video_stop = (c) => {};
let fadeout = (c) => {
    if (c.playing == null || c.playing.started == null) {}
};`;
function runtime(script = source) {
  return {FS: {
    readFile(path) { assert.equal(path, '/renpy/common/_audio.js'); return script; },
    writeFile(path, value) { assert.equal(path, '/renpy/common/_audio.js'); script = value; },
  }};
}
for (const id of ['renpy-v8038-1','renpy-v8038-2','renpy-v14240-1','renpy-v14240-2','renpy-v44184-1','renpy-v44184-2','renpy-v44184-3','renpy-v44184-4']) {
  test(id + ' prepares the current registered movie before native playback', async () => {
    const module = runtime();
    const calls = [];
    const opts = {id, prepare(url) { calls.push(url); return new Promise(() => {}); }};
    assert.equal(prepareRenpyVideoRuntime(module, opts), true);
    assert.equal(prepareRenpyVideoRuntime(module, opts), false);
    assert.match(module.FS.readFile('/renpy/common/_audio.js'), /Module\.wvnUsePreparedVideoSource/);
    const url = id.startsWith('renpy-v44184-') ? 'game/System/omegastar.ogv' : 'game/images/movie/omegastar.ogv';
    const channel = {video_el: {}, playing: {started: null, url}, paused: false};
    module.wvnStartVideo(channel, () => assert.fail('unprepared movie started'));
    await Promise.resolve();
    assert.deepEqual(calls, [url]);
    module.wvnCancelVideo(channel);
  });
}
test('unknown video code remains intact and the strict adapter still rejects it', () => {
  const module = runtime('unknown');
  const prepare = () => {};
  assert.equal(prepareRenpyVideoRuntime(module, {id:'renpy-v8038-1',prepare}), false);
  assert.equal(prepareRenpyVideoRuntime(module, {id:'other',prepare}), false);
  assert.equal(module.wvnStartVideo, undefined);
  assert.equal(module.FS.readFile('/renpy/common/_audio.js'), 'unknown');
  assert.throws(() => prepareRenpyVideoRuntime(module, {id:'renpy-v14240-2',prepare}), /source shape differs/);
});
