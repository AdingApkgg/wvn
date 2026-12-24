import { Tabs as KumoTabs } from "@cloudflare/kumo/components/tabs";
import { createContext, useContext, useId, useState, type ComponentProps, type ReactNode } from "react";

const Group = createContext({ active: "", id: "" });
type Props = {
  label: string;
  items: {value: string; label: string}[];
  defaultValue?: string;
  value?: string;
  disabled?: boolean;
  onValueChange?: (value: string) => void;
  children: ReactNode;
  className?: string;
};

// 切换、方向键和横向溢出交给 Kumo，管理表单可以留在 DOM 中保留未提交内容。
export function Tabs({ label, items, defaultValue, value, disabled, onValueChange, children, className }: Props) {
  const [selected, select] = useState(defaultValue ?? items[0].value);
  const active = value ?? selected;
  const id = useId();
  return <div className={className}>
    <div className="w-fit max-w-full" role="group" aria-label={label}>
      <KumoTabs value={active} activateOnFocus
        labels={{scrollStart:"向前滚动", scrollEnd:"向后滚动"}}
        tabs={items.map(item => ({
          value: item.value,
          label: <span id={id+"-label-"+item.value}>{item.label}</span>,
          render: <button type="button" disabled={disabled} aria-controls={id+"-panel-"+item.value} />,
        }))}
        onValueChange={next => {
          if (disabled || next === active) return;
          if (value === undefined) select(next);
          onValueChange?.(next);
        }} />
    </div>
    <Group.Provider value={{active, id}}>{children}</Group.Provider>
  </div>;
}

export function TabsContent({ forceMount, value, children, ...props }: ComponentProps<"div"> & {
  value: string; forceMount?: boolean;
}) {
  const { active, id } = useContext(Group);
  const visible = active === value;
  return <div {...props} data-slot="tabs-content" role="tabpanel" tabIndex={0} hidden={!visible}
    id={id+"-panel-"+value} aria-labelledby={id+"-label-"+value}>
    {(forceMount || visible) && children}
  </div>;
}
