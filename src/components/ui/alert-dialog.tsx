import { Dialog } from "@cloudflare/kumo/components/dialog";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "cn";
import { Button } from "./button";

type ConfirmationProps = Omit<Extract<ComponentProps<typeof Dialog.Root>, {role: "alertdialog"}>, "role"> & {
  onRestoreFocus?: () => void;
};

// 只允许显式取消或确认，路由拦截和异步触发的对话框在退场后找回焦点。
export function AlertDialog({ onRestoreFocus, onOpenChangeComplete, ...props }: ConfirmationProps) {
  return <Dialog.Root role="alertdialog" {...props} onOpenChangeComplete={open => {
    onOpenChangeComplete?.(open);
    if (!open) onRestoreFocus?.();
  }} />;
}
export const AlertDialogTitle = Dialog.Title;
export const AlertDialogDescription = Dialog.Description;
export function AlertDialogContent({ className, children }: {className?: string; children: ReactNode}) {
  return <Dialog size="lg" className={cn("overflow-y-auto overscroll-contain p-5 sm:p-6", className)}>{children}</Dialog>;
}
export function AlertDialogHeader(props: ComponentProps<"div">) {
  return <div className="space-y-2" {...props} />;
}
export function AlertDialogFooter(props: ComponentProps<"div">) {
  return <div className="mt-6 flex flex-wrap justify-end gap-2" {...props} />;
}
export function AlertDialogCancel(props: ComponentProps<typeof Button>) {
  return <Dialog.Close render={<Button type="button" variant="outline" {...props} />} />;
}
export function AlertDialogAction(props: ComponentProps<typeof Button>) {
  return <Dialog.Close render={<Button type="button" {...props} />} />;
}
