import { useFieldName } from "./label";
import { Textarea as KumoTextarea } from "@cloudflare/kumo/components/input";
import type { ComponentProps } from "react";

export function Textarea(props: ComponentProps<typeof KumoTextarea>) {
  return <KumoTextarea aria-labelledby={useFieldName(props)} data-slot="textarea" {...props} />;
}
