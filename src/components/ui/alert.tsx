import { Banner } from "@cloudflare/kumo/components/banner";
import { Text } from "@cloudflare/kumo/components/text";
import type { ComponentProps, ReactNode } from "react";

export function Alert({ variant, children, ...props }: ComponentProps<"div"> & {
  variant?: "default" | "destructive";
}) {
  return <Banner role="alert" variant={variant === "destructive" ? "error" : "default"} {...props}>
    {children}
  </Banner>;
}
export function AlertTitle({children}: {children: ReactNode}) {
  return <Text as="strong" bold>{children}</Text>;
}
export function AlertDescription(props: ComponentProps<"div">) {
  return <div className="text-sm leading-relaxed" {...props} />;
}
