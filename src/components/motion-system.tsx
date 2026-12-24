import { useLayoutEffect, type ReactNode } from "react";
import { MotionConfig, motion, useAnimate, useReducedMotion } from "motion/react";
import { useLocation } from "react-router";
import { transitions } from "../lib/motion";

export function MotionSystem({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user" transition={transitions.reveal}>{children}</MotionConfig>;
}

export function Selection({ id }: { id: string }) {
  const reduce = useReducedMotion();
  return <motion.span aria-hidden="true" className="selection-track" initial={false}
    layoutId={reduce ? undefined : id} transition={transitions.select} />;
}

// 不以路由 key 卸载内容，保持草稿、阅读会话、焦点与固定定位。
export function RouteMotion({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const el = scope.current;
    if (reduced || /^\/(?:\d+|b\d+)\/\d+\/?$/.test(pathname)) return;
    const entry = animate(el, { opacity: [0.66, 1] }, transitions.reveal);
    return () => {
      entry.stop();
      el.style.removeProperty("opacity");
    };
  }, [pathname, reduced, scope, animate]);
  return <div ref={scope} className="route-motion">{children}</div>;
}
