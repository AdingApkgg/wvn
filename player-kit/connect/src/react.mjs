import * as React from "react";
import { createComponent } from "@lit/react";
import { WvnPlayer as Element } from "./element.mjs";
export const WvnPlayer = createComponent({
  react: React,
  tagName: "wvn-player",
  elementClass: Element,
  events: { onWvnEvent: "wvn-event" },
});
