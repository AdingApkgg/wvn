import { Label as KumoLabel } from "@cloudflare/kumo/components/label";
import { Children, createContext, useContext, useId, type ComponentProps } from "react";

const FieldName = createContext<string | undefined>(undefined);

// 显式关联与嵌套表单共用可见文案，避免再维护一份容易不同步的 aria-label。
export function useFieldName(props: { id?: string; "aria-label"?: string; "aria-labelledby"?: string }) {
  const nested = useContext(FieldName);
  if (props["aria-label"] || props["aria-labelledby"]) return props["aria-labelledby"];
  return nested ?? (props.id ? props.id + "-label" : undefined);
}

export function Label({ htmlFor, className, children }: ComponentProps<typeof KumoLabel>) {
  const id = useId();
  if (htmlFor) {
    return <KumoLabel className={className} htmlFor={htmlFor}><span id={htmlFor + "-label"}>{children}</span></KumoLabel>;
  }
  const nodes = Children.toArray(children);
  const split = nodes.findIndex(child => typeof child !== "string" && typeof child !== "number");
  if (split <= 0) return <KumoLabel className={className}>{children}</KumoLabel>;
  return <FieldName.Provider value={id}>
    <label className={className}>
      <span id={id}>{nodes.slice(0, split)}</span>{nodes.slice(split)}
    </label>
  </FieldName.Provider>;
}
