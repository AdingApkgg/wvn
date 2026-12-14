export type Framework = "react" | "vue" | "svelte" | "vanilla";
export const frameworks: Record<Framework, {title:string; file:string; snippet:string}>;
export function commands(framework: Framework): string;
