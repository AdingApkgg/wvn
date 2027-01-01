// SDL2 drops zero-distance motion. The imported ONS build consumes the last
// hover result even when a new select list replaced the one under the mouse.
// Reset SDL's position cache, then submit the real position before button-down.
// Never move to a neighbouring button (exbtn can execute actions on hover).
export function syncMousePosition(canvas) {
  canvas.addEventListener(
    "mousedown",
    (event) => {
      if (event.button !== 0 || canvas.ownerDocument.pointerLockElement) return;
      const position = {
        clientX: event.clientX,
        clientY: event.clientY,
        buttons: event.buttons,
      };
      canvas.dispatchEvent(new MouseEvent("mouseleave", position));
      canvas.dispatchEvent(new MouseEvent("mouseenter", position));
    },
    true,
  );
}

// SDL_mixer's TiMidity backend reads GF1 patches from MEMFS. Generate a small
// original wavetable bank so offline players need no external sample downloads.
// One entry per eight General MIDI programs, in GM family order.
const families = [
  [1, 0.48, 0.24, 0.12, 0.08],
  [1, 0, 0.1, 0, 0.5],
  [1, 0.6, 0.3, 0.5],
  [1, 0.54, 0.36, 0.18, 0.15],
  [1, 0.25, 0.09],
  [1, 0.72, 0.44, 0.32, 0.22, 0.18],
  [1, 0.55, 0.36, 0.24, 0.12],
  [1, 0.8, 0.68, 0.48, 0.24],
  [1, 0.17, 0.51, 0.1, 0.28],
  [1, 0.1, 0.06],
  [1, 0, 0.33, 0, 0.2, 0, 0.14],
  [1, 0.4, 0.27, 0.18, 0.08],
  [1, 0, 0.2, 0, 0.08],
  [1, 0.6, 0.52, 0.44, 0.4, 0.33],
  [1, 0.2, 0, 0.2],
  [1, 0, 0, 0.1, 0, 0, 0.2],
];

function patch(harmonics, drum = false) {
  // TiMidity switches from looped to linear interpolation at note-off.
  // Leave a release tail beyond the loop for the final fractional step.
  const loopEnd = 128;
  const frames = drum ? 4096 : loopEnd + 512;
  const bytes = new Uint8Array(239 + 96 + frames * 2);
  const view = new DataView(bytes.buffer);
  const word = (offset, value) => view.setUint16(offset, value, true);
  const dword = (offset, value) => view.setUint32(offset, value, true);
  bytes.set(new TextEncoder().encode("GF1PATCH110\0ID#000002\0"));
  bytes[82] = bytes[151] = bytes[198] = 1; // instrument, layer, sample
  word(85, 1);
  word(87, 127);
  dword(89, frames * 2);
  dword(147, bytes.length - 192);
  dword(194, bytes.length - 239);
  const wave = 239;
  dword(wave + 8, frames * 2);
  dword(wave + 16, drum ? frames * 2 : loopEnd * 2);
  word(wave + 20, 28160);
  dword(wave + 26, 20000000);
  dword(wave + 30, 220000); // 28160 Hz / 128 frames, in millihertz
  bytes[wave + 36] = 8;
  bytes[wave + 55] = drum ? 1 : 1 | 4 | 32; // signed 16-bit, loop, sustain
  word(wave + 56, 60);
  word(wave + 58, 1024);
  const gain = 9000 / harmonics.reduce((sum, value) => sum + value, 0);
  let noise = 1;
  for (let i = 0; i < frames; i++) {
    const phase = (2 * Math.PI * i) / 128;
    let sample = harmonics.reduce(
      (sum, weight, h) => sum + weight * Math.sin(phase * (h + 1)),
      0,
    );
    if (drum) {
      noise = Math.imul(noise, 16807) | 0;
      sample =
        (sample + noise / 2147483648) * 0.5 * Math.exp((-6 * i) / frames);
    }
    if (!drum && i >= loopEnd) sample *= (frames - i) / (frames - loopEnd);
    view.setInt16(wave + 96 + i * 2, gain * sample, true);
  }
  return bytes;
}

export function mountMidi(FS, files, legacy) {
  // Old web builds prefix the absolute save path with the archive root.
  // Expose only the scratch file, never the save directory or a game asset.
  if (
    legacy &&
    !files.some((file) => /^save(?:$|\/tmp\.mus$)/i.test(file.path))
  ) {
    FS.mkdirTree("/game/save");
    FS.symlink("/save/tmp.mus", "/game/save/tmp.mus");
  }
  FS.mkdirTree("/etc/timidity");
  const config = ["dir /etc/timidity", "default tone0", "bank 0"];
  families.forEach((harmonics, family) => {
    FS.writeFile("/etc/timidity/tone" + family + ".pat", patch(harmonics));
    for (let i = 0; i < 8; i++) config.push(family * 8 + i + " tone" + family);
  });
  FS.writeFile("/etc/timidity/drum.pat", patch([1], true));
  config.push("drumset 0");
  for (let note = 0; note < 128; note++) config.push(note + " drum");
  FS.writeFile("/etc/timidity.cfg", config.join("\n") + "\n");
}
