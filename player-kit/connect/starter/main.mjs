import { createStaticCatalog } from "@web-visual-novel/player";
import { httpCloud } from "./vendor/cloud.mjs";
import { catalogOptions, versionId } from "./config.mjs";
import { mount } from "./mount.mjs";
const el = (id) => document.getElementById(id);
const form = document.querySelector("form");
const notice = el("notice");
async function open() {
  const session = await (await fetch("/session", { cache: "no-store" })).json();
  if (session.loginRequired) {
    form.hidden = false;
    notice.textContent = "";
    el("session").textContent = "云存档登录";
    return;
  }
  el("session").textContent = session.cloud ? "云存档已连接" : "本机存档";
  const catalog = await createStaticCatalog({
    ...catalogOptions,
    profileKey: session.profileKey,
  });
  const item = catalog.find({ versionId });
  if (!item) throw Error("UNKNOWN_VERSION");
  const options = {
    ...catalog.source,
    ...(session.cloud ? { cloud: httpCloud() } : {}),
  };
  notice.textContent = "";
  el("story").textContent = item.title + " · " + item.engine;
  mount(el("reader"), {
    versionId,
    options,
    onWvnEvent({ detail: e }) {
      if (e.type === "state") el("reader").dataset.state = e.state;
      if (e.type === "error") notice.textContent = "操作未完成 · " + e.code;
      if (e.type === "started" || e.type === "saved") notice.textContent = "";
    },
  });
}
form.onsubmit = async (event) => {
  event.preventDefault();
  const input = form.querySelector("input");
  try {
    const res = await fetch("/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: input.value }),
    });
    if (res.ok) location.reload();
    else notice.textContent = "登录未成功，请核对口令。";
  } catch {
    notice.textContent = "暂时无法连接测试站。";
  } finally {
    input.value = "";
  }
};
open().catch(() => {
  notice.textContent = "无法载入作品，请核对网络、目录签名与版本。";
});
