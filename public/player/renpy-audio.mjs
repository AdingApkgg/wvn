// 固定共享 RenPy 的音频/视频桥接修正：保持原生接口与时钟，修复视频统计/暂停/解码错误卡死，
// 补齐 video/webm 能力探测，并以 texSubImage2D 复用纹理避免逐帧重分配 GPU 显存。
const supportedReleases=new Set(['renpy-5b572ebfa6248cac249cab61f698c967cac82b7d225da7515971b383d0f0a3cf','renpy-b3b7d44e8352a8bcdb36adba5c307f3e7995e7ec7012b023fbe0809277554e96']);
const marker='// WVN: video statistics are optional for file-backed queues.';
const edits=[
 ...['draw','file'].map(name=>({
  old:`const ${name}_fps = q.${name}_stats[1] > 1 ?`,
  fixed:`const ${name}_fps = q.${name}_stats?.[1] > 1 ?`,
 })),
 {
  old:`let video_pause = (c) => {\n    if (p.started === null) {\n        return;\n    }\n\n    c.paused = true;`,
  fixed:`let video_pause = (c) => {\n    c.paused = true;\n    let p = c.playing;\n    if (p == null || p.started === null) {\n        return;\n    }`,
 },
 {
  old:`        c.video_el.parentElement.removeChild(c.video_el);\n        c.video_el = null;`,
  fixed:`        c.video_el.parentElement.removeChild(c.video_el);\n        c.wvn_tex_ref = null; c.wvn_video_el = null; c.wvn_playing = null;\n        c.video_el = null;`,
 },
 {
  old:`            c.video_el = document.createElement('video');\n            c.video_el.style.display = 'none';`,
  fixed:`            c.video_el = document.createElement('video');\n            c.video_el.crossOrigin = 'anonymous';\n            c.video_el.style.display = 'none';`,
 },
 {
  old:`            c.video_el.addEventListener('paused', (e) => {`,
  fixed:`            c.video_el.addEventListener('pause', (e) => {`,
 },
 {
  old:`    }, () => {\n        console.log(\`The audio data in \${file} could not be decoded. The file format may not be supported by this browser.\`);\n    });`,
  fixed:`    }, () => {\n        console.log(\`The audio data in \${file} could not be decoded. The file format may not be supported by this browser.\`);\n        if (c.playing === q) { if (c.queued && c.queued.file === q.file) { c.queued = null; } stop_playing(c); start_playing(c); } else if (c.queued === q) { c.queued = null; }\n    });`,
 },
 {
  old:`renpyAudio.can_play_types = (l) => {\n    let a = document.createElement("audio");\n\n    for (let i of l) {\n        if (!a.canPlayType(i)) {`,
  fixed:`renpyAudio.can_play_types = (l) => {\n    let a = document.createElement("audio"), v = null;\n\n    for (let i of l) {\n        let el = i.startsWith("video/") ? (v || (v = document.createElement("video"))) : a;\n        if (!el.canPlayType(i)) {`,
 },
 {
  old:`        gl.bindTexture(gl.TEXTURE_2D, texture);\n        gl.texImage2D(\n            gl.TEXTURE_2D,\n            level,\n            internalFormat,\n            srcFormat,\n            srcType,\n            c.video_el\n        );\n\n        // Turn off mips and set wrapping to clamp to edge so it\n        // will work regardless of the dimensions of the video.\n        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);\n        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);\n        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);`,
  fixed:`        if (c.video_el.readyState < 2 || !c.video_el.videoWidth || !c.video_el.videoHeight) return 1;\n        const wvn_q = c.video_el.getVideoPlaybackQuality?.();\n        const wvn_frames = wvn_q && Number.isFinite(wvn_q.totalVideoFrames) ? wvn_q.totalVideoFrames : -1;\n        if (!USE_FRAME_CB && c.wvn_playing === q && c.wvn_tex_ref === texture && c.wvn_tex_w === width && c.wvn_tex_h === height && c.wvn_video_el === c.video_el && (wvn_frames >= 0 ? c.wvn_video_frames === wvn_frames && c.wvn_video_time === c.video_el.currentTime : c.wvn_video_time === c.video_el.currentTime && c.video_el.currentTime > 0)) return 1;\n        gl.bindTexture(gl.TEXTURE_2D, texture);\n        if (c.wvn_tex_ref === texture && c.wvn_tex_w === width && c.wvn_tex_h === height && c.video_el.videoWidth === width && c.video_el.videoHeight === height) {\n            gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, srcFormat, srcType, c.video_el);\n        } else {\n            gl.texImage2D(gl.TEXTURE_2D, level, internalFormat, srcFormat, srcType, c.video_el);\n            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);\n            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);\n            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);\n            c.wvn_tex_ref = texture; c.wvn_tex_w = c.video_el.videoWidth; c.wvn_tex_h = c.video_el.videoHeight;\n        }\n        c.wvn_playing = q; c.wvn_video_el = c.video_el; c.wvn_video_time = c.video_el.currentTime; c.wvn_video_frames = wvn_frames;`,
 },
];
const count=(text,part)=>text.split(part).length-1;

export function prepareRenpyAudio(module,releaseId){
 if(!supportedReleases.has(releaseId))return false;
 const FS=module.FS??globalThis.FS,path='/renpy/common/_audio.js';
 if(!FS?.readFile||!FS?.writeFile)throw Error('RenPy runtime filesystem is unavailable');
 const source=FS.readFile(path,{encoding:'utf8'});
 if(source.includes(marker)){
  if(edits.every(e=>count(source,e.fixed)===1&&count(source,e.old)===0))return false;
  throw Error('RenPy audio source shape differs');
 }
 if(!source.includes('const DEBUG_OUT = false;')||!edits.every(e=>count(source,e.old)===1&&count(source,e.fixed)===0))throw Error('RenPy audio source shape differs');
 let fixed=source;for(const edit of edits)fixed=fixed.replace(edit.old,edit.fixed);
 FS.writeFile(path,marker+'\n'+fixed);
 return true;
}

// 该旧入口只在 CAS 清单携带版本；等公开运行时展开后再应用同一审计修复。
export function prepareRenpyAudioAtNamespace(module,pilot,releaseId){
 if(pilot!=='renpy-v50789-1'||!supportedReleases.has(releaseId))return false;
 return prepareRenpyAudio(module,releaseId);
}
