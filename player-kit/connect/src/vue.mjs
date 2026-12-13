import { defineComponent, h, shallowRef } from "vue";
import "./element.mjs";

export const WvnPlayer = defineComponent({
  name: "WvnPlayer",
  props: {
    options: { type: Object, required: true },
    versionId: { type: String, required: true },
  },
  emits: ["wvn-event"],
  setup(props, { emit, expose }) {
    const element = shallowRef();
    expose({ element });
    return () =>
      h("wvn-player", {
        ref: element,
        ".options": props.options,
        "version-id": props.versionId,
        onWvnEvent: (e) => emit("wvn-event", e),
      });
  },
});
