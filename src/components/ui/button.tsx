import { Children, cloneElement, type ReactElement, type ComponentProps } from "react";
import { Button as KumoButton, buttonVariants } from "@cloudflare/kumo/components/button";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "cn";
import { transitions } from "../../lib/motion";

const AnimatedButton = motion.create(KumoButton);
type Props = ComponentProps<typeof AnimatedButton> & { asChild?: boolean };

// 表单沿用提交语义。路由链接保留自身 ref、预取、新窗口和键盘行为。
export function Button({ variant = "primary", size = "base", shape = "base", asChild, children, className, ...props }: Props) {
  const reduced = useReducedMotion();
  const visual = { variant, size, shape };
  const attrs = { "data-slot": "button", "data-size": size, "data-shape": shape, "data-variant": variant };
  if (asChild) {
    const child = Children.only(children) as ReactElement<{className?: string}>;
    return cloneElement(child, { ...attrs, ...props,
      className: cn(buttonVariants(visual), className, child.props.className) });
  }
  return <AnimatedButton type="submit" {...props} {...attrs} {...visual} className={className}
    whileTap={reduced || props.disabled ? undefined : { scale: 0.975 }}
    transition={transitions.press}>{children}</AnimatedButton>;
}
