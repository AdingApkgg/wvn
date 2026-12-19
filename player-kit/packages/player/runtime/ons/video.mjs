// ONScripterYuri 的 movie 指令会进入宿主提供的全局 playVideo。
// 这里必须消化播放失败：任何异常重新抛回 Asyncify 都会让脚本停在原画面。
const types = {
  ".avi": "video/x-msvideo",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".mpeg": "video/mpeg",
  ".mpg": "video/mpeg",
  ".ogg": "video/ogg",
  ".ogv": "video/ogg",
  ".webm": "video/webm",
};

export function detectOnsVideoType(data, path = "") {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data ?? []);
  const ascii = (offset, length) =>
    String.fromCharCode(...bytes.slice(offset, offset + length));
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  )
    return "video/webm";
  if (bytes.length >= 12 && ascii(4, 4) === "ftyp") return "video/mp4";
  if (ascii(0, 4) === "OggS") return "video/ogg";
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1) return "video/mpeg";
  const match = /\.[^./\\]+$/.exec(String(path).toLowerCase());
  return types[match?.[0] ?? ""] ?? "";
}

export function readOnsFile(fs, path, options) {
  try {
    return fs.readFile(path, options);
  } catch (error) {
    if (typeof fs.readdir !== "function" || !String(path).startsWith("/"))
      throw error;
    try {
      let resolved = "";
      for (const part of String(path).split("/").filter(Boolean)) {
        const parent = resolved || "/";
        const name = fs
          .readdir(parent)
          .find((entry) => entry.toLowerCase() === part.toLowerCase());
        if (!name) throw error;
        resolved += `/${name}`;
      }
      return fs.readFile(resolved, options);
    } catch {
      throw error;
    }
  }
}

export function installOnsVideoBridge(scope) {
  const document = scope?.document;
  if (!document?.createElement || !document.body) return null;
  const video = document.createElement("video");
  video.id = "ons-video";
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.preload = "auto";
  video.ariaHidden = "true";
  video.style.cssText =
    "display:none;margin:auto;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;background:#000";

  const url = scope.URL ?? URL;
  const BlobType = scope.Blob ?? Blob;
  const canvas = () => document.getElementById("canvas");
  let objectUrl = "";
  const finish = () => {
    const target = canvas();
    if (target) target.style.display = "";
    video.style.display = "none";
    video.onclick = null;
    video.pause();
    const source = objectUrl;
    objectUrl = "";
    if (source) url.revokeObjectURL(source);
    video.removeAttribute("src");
    video.load();
    if (scope.g_onsyuri_module) scope.g_onsyuri_module.wait_video = false;
  };
  const playVideo = (path, clickFlag, loopFlag) => {
    try {
      const module = scope.g_onsyuri_module;
      if (!module?.FS?.readFile) throw Error("引擎文件系统不可用");
      module.wait_video = true;
      const data = readOnsFile(module.FS, path, { encoding: "binary" });
      const type = detectOnsVideoType(data, path);
      objectUrl = url.createObjectURL(
        new BlobType([data], type ? { type } : undefined),
      );
      video.src = objectUrl;
      const target = canvas();
      if (target) target.style.display = "none";
      video.style.display = "block";
      video.onclick = clickFlag ? finish : null;
      video.loop = !!loopFlag;
      const played = video.play();
      if (played?.catch) {
        played.catch((error) => {
          console.error("ONS 视频播放失败", error);
          finish();
        });
      }
    } catch (error) {
      console.error("ONS 视频准备失败", error);
      finish();
    }
  };

  scope.playVideo = playVideo;
  scope.videoEnded = finish;
  video.addEventListener("ended", finish);
  video.addEventListener("error", (event) => {
    console.error("ONS 视频读取失败", video.error?.code, event);
    finish();
  });
  document.body.append(video);
  return { finish, playVideo, video };
}

if (typeof document !== "undefined") installOnsVideoBridge(globalThis);
