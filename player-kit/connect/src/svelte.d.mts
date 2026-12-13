import type { Component } from "svelte";
import type { WvnPlayer as Element, PlayerProps } from "./element.mjs";
declare const Player: Component<
  PlayerProps & { element?: Element },
  Record<never, never>,
  "element"
>;
export default Player;
