import type { ComponentProps } from "react";
import { inputVariants } from "@cloudflare/kumo/components/input";
import { cn } from "cn";
import { CaretDownIcon } from "@phosphor-icons/react";

// 目录筛选、管理表单必须支持 SSR 原生提交和系统选择器。
export function NativeSelect({ className, size = "default", ...props }:
  Omit<ComponentProps<"select">,"size"> & { size?: "sm" | "default" }) {
  return <span data-slot="native-select-wrapper" className="relative inline-flex max-w-full min-w-0 align-middle">
    <select data-slot="native-select" className={cn(inputVariants({size: size === "sm" ? "sm" : "base"}),
      "w-full min-w-0 appearance-none pe-9 text-ellipsis", className)} {...props} />
    <CaretDownIcon aria-hidden="true" size={16} className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2" />
  </span>;
}
export function NativeSelectOption(props: ComponentProps<"option">) { return <option {...props} />; }
export function NativeSelectOptGroup(props: ComponentProps<"optgroup">) { return <optgroup {...props} />; }
