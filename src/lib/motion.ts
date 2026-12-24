import type { Transition } from "motion/react";

// 内容只淡入，位置反馈只用于当前选中项与直接触控。禁止将变换施加给播放器祖先。
export const transitions = {
  reveal: { type: "tween", duration: 0.16, ease: [0.16, 1, 0.3, 1] },
  select: { type: "spring", stiffness: 530, damping: 42, mass: 0.78 },
  press: { type: "spring", stiffness: 700, damping: 40, mass: 0.55 },
} as const satisfies Record<string, Transition>;
