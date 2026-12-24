import { Badge as KumoBadge } from "@cloudflare/kumo/components/badge";
import type { ComponentProps } from "react";

export function Badge({ variant = "default", ...props }: {
  variant?: "default" | "destructive" | "secondary" | "outline";
} & Pick<ComponentProps<typeof KumoBadge>, "className" | "children">) {
  return <KumoBadge variant={variant === "default" ? "primary" : variant} {...props} />;
}
