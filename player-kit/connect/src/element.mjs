import { LitElement, html, css, nothing } from "lit";
import { createPlayer } from "@web-visual-novel/player";

const labels = {
  idle: "等待准备",
  preparing: "正在读取作品",
  prepared: "可以进入",
  starting: "正在启动",
  playing: "游玩中",
  ended: "游戏已结束，等待保存退出",
  closing: "正在保存",
  closed: "已退出",
  failed: "启动失败",
};
const saves = {
  synced: "已同步到云端",
  restored: "已从云端恢复",
  pending: "云端暂不可用，本地存档仍保留",
  conflict: "本地与云端进度不同",
  unchanged: "进度没有变化",
  "local-only": "已保存在本机",
};

export class WvnPlayer extends LitElement {
  static properties = {
    options: { attribute: false },
    versionId: { attribute: "version-id" },
    state: { state: true },
    statusText: { state: true },
    busy: { state: true },
    needsName: { state: true },
    conflict: { state: true },
    blocked: { state: true },
  };
  static styles = css`
 :host{display:block;color:var(--wvn-ink,#eaece6);font:500 14px/1.6 system-ui,sans-serif;--accent:var(--wvn-accent,#cdf2bc);background:#171d1d;border-radius:16px;overflow:hidden}
 #stage{display:contents}
 #screen{position:relative;aspect-ratio:16/9;background:#101615;display:grid;place-items:center}
 iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:black}
 .cover{display:grid;justify-items:center;gap:12px;padding:1rem;max-width:94%}
 strong{font-size:clamp(19px,3vw,32px);letter-spacing:.04em;font-weight:550;text-align:center}
 footer,.buttons{display:flex;align-items:center;flex-wrap:wrap;gap:9px}
 footer{padding:14px 18px;justify-content:space-between}
 output{color:#d2d9d7;overflow-wrap:anywhere}
 button,input{font:inherit;border:1px solid #43534d;color:inherit;border-radius:9px;background:#273230;min-height:42px;padding:0 16px}
 button{cursor:pointer}button.primary{color:#18391f;background:var(--accent);border-color:transparent;font-weight:650}
 button:hover:not(:disabled){filter:brightness(1.15)}button:disabled{opacity:.5;cursor:wait}
 :focus-visible{outline:2px solid var(--accent);outline-offset:3px}
 `;
  #player;
  #detach;
  #selected;
  constructor() {
    super();
    this.state = "idle";
    this.busy = false;
    this.statusText = "";
  }
  #emit(detail) {
    this.dispatchEvent(
      new CustomEvent("wvn-event", { detail, bubbles: true, composed: true }),
    );
  }
  #notice(e) {
    if (e.type === "state") this.state = e.state;
    if (e.type === "error")
      this.statusText = e.scope === "background" ? `后台预载已暂停 · ${e.code}` : e.code;
    if (e.type === "conflict") this.conflict = e.conflict;
    if (e.type === "saved")
      this.statusText =
        e.target === "cloud" ? saves.synced : saves["local-only"];
    this.#emit(e);
  }
  #outcome(result) {
    if (result) {
      this.statusText = saves[result.status] ?? "";
      if (result.status === "conflict") this.conflict = result;
      else if (result.status !== "pending") this.conflict = undefined;
    }
    return result;
  }
  #current() {
    if (!this.#player) throw Error("PLAYER_NOT_READY");
    return this.#player;
  }
  async prepare(signal) {
    await this.updateComplete;
    if (!this.isConnected || !this.options || !this.versionId)
      throw Error("INVALID_PLAYER_OPTIONS");
    if (this.#player) throw Error("CLOSE_BEFORE_REUSE");
    this.statusText = "";
    this.blocked = false;
    this.conflict = undefined;
    this.needsName = false;
    const player = createPlayer(
      this.renderRoot.querySelector("#stage"),
      this.options,
    );
    this.#player = player;
    this.#selected = { version: this.versionId, options: this.options };
    this.#detach = player.onEvent((e) => this.#notice(e));
    const result = await player.prepare({ versionId: this.versionId }, signal);
    if (this.#player !== player) throw Error("CLOSED");
    this.needsName = result.needsPlayerName;
    this.#outcome(result.cloud);
    return result;
  }
  start(input) {
    if (
      this.#selected?.version !== this.versionId ||
      this.#selected?.options !== this.options
    )
      throw Error("REOPEN_REQUIRED");
    return this.#current().start(input);
  }
  menu() {
    this.#current().menu();
  }
  async resumePreload() {
    return this.#current().resumePreload();
  }
  async flushSaves() {
    return this.#outcome(await this.#current().flushSaves());
  }
  history() {
    return this.#current().history();
  }
  restoreLocal(id) {
    return this.#current().restoreLocal(id);
  }
  async resolveCloud(choice) {
    return this.#outcome(
      await this.#current().resolveCloud(this.conflict, choice),
    );
  }
  async close(options) {
    const player = this.#player;
    if (!player) return { closed: true };
    const result = await player.close(options);
    if (this.#player !== player) return result;
    if (!result.closed) {
      this.blocked = result.reason !== "failed";
      this.statusText = saves[result.reason] ?? "存档失败，请重试";
      this.#emit({ type: "close-blocked", reason: result.reason });
      return result;
    }
    this.#detach?.();
    this.#detach = this.#selected = this.#player = undefined;
    this.statusText = "";
    this.blocked = false;
    this.conflict = undefined;
    return result;
  }
  disconnectedCallback() {
    super.disconnectedCallback();
    // 同一轮 DOM 移动不销毁播放会话。路由切换仍应主动 await close()。
    queueMicrotask(() => {
      if (!this.isConnected)
        this.close().catch(() =>
          this.#notice({ type: "error", code: "CLOSE_FAILED" }),
        );
    });
  }
  async #act(fn) {
    if (this.busy) return;
    this.busy = true;
    try {
      await fn();
    } catch (e) {
      this.#notice({
        type: "error",
        code: /^[A-Z0-9_]{2,64}$/.test(e?.message)
          ? e.message
          : "PLAYER_ACTION_FAILED",
      });
    } finally {
      this.busy = false;
    }
  }
  render() {
    const ready = this.state === "prepared",
      playing = this.state === "playing";
    const idle = ["idle", "closed", "failed"].includes(this.state);
    const button = (action, label, fn, primary = false) =>
      html`<button type="button" data-action=${action} class=${primary ? "primary" : ""} ?disabled=${this.busy} @click=${() => this.#act(fn)}>${label}</button>`;
    const title = this.options?.policy?.versions.find(
      (v) => v.entry.versionId === this.versionId,
    )?.entry.title;
    return html`<div id="screen" part="screen">
   <div id="stage"></div>
   ${
     playing || this.state === "closing" || this.state === "starting"
       ? nothing
       : html`<div class="cover">
    <strong>${title || "在线游玩"}</strong>
    ${
      idle
        ? button(
            "prepare",
            this.state === "failed" ? "重新准备" : "准备游戏",
            async () => {
              if ((await this.close()).closed) await this.prepare();
            },
            true,
          )
        : nothing
    }
    ${ready && this.needsName ? html`<label>玩家名 <input id="name" autocomplete="off" placeholder="请勿填写敏感信息"></label>` : nothing}
    ${ready && this.conflict ? html`<div class="buttons">${button("cloud", "使用云端进度", () => this.resolveCloud("cloud"))}${this.conflict.localId ? button("local", "用本地更新云端", () => this.resolveCloud("local")) : nothing}</div>` : nothing}
    ${ready && !this.conflict ? button("start", "进入游戏", () => this.start({ playerName: this.renderRoot.querySelector("#name")?.value }), true) : nothing}
    </div>`
   }
   </div>
   <footer part="controls"><output role="status">${labels[this.state]} ${this.statusText}</output><div class="buttons">
   ${playing ? html`${button("menu", "游戏菜单", () => this.menu())}${button("flush", "同步存档", () => this.flushSaves())}` : nothing}
   ${this.blocked ? button("local-close", "仅保存在本机并退出", () => this.close({ localOnly: true })) : nothing}
   ${ready || playing || this.state === "ended" ? button("exit", "退出", () => this.close()) : nothing}
   ${["preparing", "starting"].includes(this.state) ? html`<button type="button" @click=${() => this.close()}>取消</button>` : nothing}
   </div></footer>`;
  }
}
if (!customElements.get("wvn-player"))
  customElements.define("wvn-player", WvnPlayer);
