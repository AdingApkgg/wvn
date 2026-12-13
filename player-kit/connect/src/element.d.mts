import type { LitElement } from "lit";
import type {
  PlayerOptions,
  PlayerEvent,
  PlayerState,
  Player,
  CloudConflict,
  SaveOutcome,
} from "@web-visual-novel/player";

export type WvnEvent = CustomEvent<
  | PlayerEvent
  | { type: "close-blocked"; reason: "failed" | "pending" | "conflict" }
>;
export type PlayerProps = {
  options: PlayerOptions;
  versionId: string;
  onWvnEvent?: (event: WvnEvent) => void;
};
export declare class WvnPlayer extends LitElement {
  options: PlayerOptions;
  versionId: string;
  readonly state: PlayerState;
  readonly conflict?: CloudConflict;
  readonly needsName: boolean;
  readonly statusText: string;
  prepare(signal?: AbortSignal): ReturnType<Player["prepare"]>;
  start: Player["start"];
  menu: Player["menu"];
  history: Player["history"];
  flushSaves: Player["flushSaves"];
  restoreLocal: Player["restoreLocal"];
  resolveCloud(choice: "cloud" | "local"): Promise<SaveOutcome>;
  close: Player["close"];
}
declare global {
  interface HTMLElementTagNameMap {
    "wvn-player": WvnPlayer;
  }
  interface HTMLElementEventMap {
    "wvn-event": WvnEvent;
  }
}
