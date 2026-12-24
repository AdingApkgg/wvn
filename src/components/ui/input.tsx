import { useFieldName } from "./label";
import { Input as KumoInput } from "@cloudflare/kumo/components/input";
import type { ComponentProps } from "react";

export function Input({ type, ...props }: Omit<ComponentProps<"input">, "size">) {
  const label = useFieldName(props);
  // FileList 与隐藏表单值必须保留浏览器原生语义。
  if (type === "file" || type === "hidden") return <input data-slot="input" type={type} {...props} />;
  return <KumoInput aria-labelledby={label} data-slot="input" type={type} {...props} />;
}
