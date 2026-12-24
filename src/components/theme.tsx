import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { MoonIcon, SunIcon, MonitorIcon } from "@phosphor-icons/react";
import { Button } from "./ui/button";

const choices = [
  { name: "auto", label: "跟随系统", icon: MonitorIcon },
  { name: "light", label: "浅色", icon: SunIcon },
  { name: "dark", label: "深色", icon: MoonIcon },
] as const;
type Mode = typeof choices[number]["name"];

export function readTheme(cookie: string): Mode {
  const match = cookie.match(/(?:^|;\s*)wvn-theme=(light|dark)(?:;|$)/);
  return choices.find(c => c.name === match?.[1])?.name ?? "auto";
}

const darkQuery = "(prefers-color-scheme: dark)";
function listen(update: () => void) {
  const media = window.matchMedia(darkQuery);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

// Kumo 按 data-mode 选择色板。用户偏好和当前解析后的明暗模式必须分开。
export function useAppearance(initial: Mode = "auto") {
  const [mode, setMode] = useState(initial);
  useEffect(() => {
    if (/^\/docs\/?$/.test(location.pathname)) setMode(readTheme(document.cookie));
  }, []);
  const dark = useSyncExternalStore(listen, () => window.matchMedia(darkQuery).matches, () => false);
  const index = choices.findIndex(item => item.name === mode);
  const next = choices[(index + 1) % choices.length];
  function cycle() {
    document.cookie = "wvn-theme=" + next.name + "; Path=/; SameSite=Lax; Max-Age=" +
      (next.name === "auto" ? "0" : "31536000") + (location.protocol === "https:" ? "; Secure" : "");
    setMode(next.name);
  }
  return { mode, active: mode === "auto" ? (dark ? "dark" : "light") : mode, cycle, index, next };
}
export const Appearance = createContext<ReturnType<typeof useAppearance> | null>(null);

export function ThemeButton() {
  const appearance = useContext(Appearance);
  if (!appearance) return null;
  const { index, next, cycle } = appearance;
  const { label, icon: Icon } = choices[index];
  const name = "外观 · " + label + "，切换到" + next.label;
  return <Button className="theme-control" variant="ghost" type="button"
    aria-label={name} title={name} onClick={cycle}>
    <Icon size={18} aria-hidden="true"/><span className="theme-label">{label}</span>
  </Button>;
}
