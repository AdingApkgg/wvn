import type { ComponentPublicInstance } from "vue";
import type { WvnPlayer as Element, PlayerProps } from "./element.mjs";
export declare const WvnPlayer: {
  new (): ComponentPublicInstance<PlayerProps> & {
    readonly element: Element | null;
  };
};
