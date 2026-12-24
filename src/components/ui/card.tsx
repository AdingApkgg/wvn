import { cn } from "cn";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Text } from "@cloudflare/kumo/components/text";
import type { ComponentProps, ReactNode } from "react";

type SlotProps = ComponentProps<"div">;
export function Card({className, ...props}: SlotProps) {
  return <LayerCard data-slot="card" className={cn("flex min-w-0 flex-col gap-5 p-5", className)} {...props} />;
}
function slot(name: string, layout: string) {
  return function CardPart({className, ...props}: SlotProps) {
    return <div data-slot={"card-" + name} className={cn(layout, className)} {...props} />;
  };
}
export const CardHeader = slot("header", "grid items-start gap-1.5 has-[[data-slot=card-action]]:grid-cols-[minmax(0,1fr)_auto]");
export function CardTitle({ children }: {children: ReactNode}) {
  return <Text as="h3" variant="heading" data-slot="card-title">{children}</Text>;
}
export function CardDescription({ children }: {children: ReactNode}) {
  return <Text as="span" variant="secondary" size="sm" data-slot="card-description">{children}</Text>;
}
export const CardAction = slot("action", "col-start-2 row-span-2 row-start-1 justify-self-end");
export const CardContent = slot("content", "min-w-0");
export const CardFooter = slot("footer", "flex flex-wrap items-center gap-2");
