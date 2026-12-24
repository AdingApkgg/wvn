import { Table as Grid } from "@cloudflare/kumo/components/table";
import type { ComponentProps } from "react";

export function Table(props: ComponentProps<typeof Grid>) {
  return <div data-slot="table-container" className="w-full overflow-x-auto"><Grid {...props} /></div>;
}
export const TableHeader = Grid.Header;
export const TableBody = Grid.Body;
export const TableFooter = Grid.Footer;
export const TableHead = Grid.Head;
export const TableRow = Grid.Row;
export const TableCell = Grid.Cell;
export function TableCaption(props: ComponentProps<"caption">) {
  return <caption className="caption-bottom py-2 text-sm text-kumo-subtle" {...props} />;
}
