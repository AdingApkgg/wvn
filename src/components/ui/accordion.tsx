import { CaretDownIcon } from "@phosphor-icons/react";
import { Collapsible } from "@cloudflare/kumo/components/collapsible";
import type { ComponentProps } from "react";

export const DisclosureRoot = Collapsible.Root;
export function DisclosureTitle({children}: { children: React.ReactNode }) {
  return <h3><Collapsible.Trigger data-slot="accordion-trigger">{children}<CaretDownIcon size={16} aria-hidden /></Collapsible.Trigger></h3>;
}
export function DisclosurePanel(props: ComponentProps<typeof Collapsible.Panel>) {
  return <Collapsible.Panel keepMounted data-slot="accordion-content" {...props} />;
}
