import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Fragment, type HTMLAttributes, type ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";

export interface TabItem<Value extends string> {
  value: Value;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  panel?: ReactNode;
  name?: string;
  after?: ReactNode;
  /** Shown on hover. */
  title?: string;
  /** Drag and drop handlers for the tab. */
  drag?: Pick<
    HTMLAttributes<HTMLElement>,
    "draggable" | "onDragStart" | "onDragOver" | "onDrop" | "onDragEnd"
  >;
}

export interface TabsProps<Value extends string> {
  tabs: readonly TabItem<Value>[];
  value?: Value;
  defaultValue?: Value;
  onValueChange?: (value: Value) => void;
  "aria-label"?: string;
  className?: string;
  /** Shown after the tabs, inside the tab list. */
  end?: ReactNode;
}

export function Tabs<Value extends string>({
  tabs,
  value,
  defaultValue,
  onValueChange,
  className,
  end,
  ...aria
}: TabsProps<Value>) {
  return (
    <BaseTabs.Root
      value={value}
      defaultValue={defaultValue ?? tabs[0]?.value}
      onValueChange={(next) => {
        const chosen = tabs.find((tab) => tab.value === next);
        if (chosen) onValueChange?.(chosen.value);
      }}
      className={cx("flex min-w-0 flex-col gap-3", className)}
    >
      <BaseTabs.List {...aria} className="flex max-w-full min-w-0 items-center gap-1">
        {tabs.map((tab) => (
          <Fragment key={tab.value}>
            <BaseTabs.Tab
              aria-label={tab.name}
              title={tab.title}
              {...tab.drag}
              value={tab.value}
              disabled={tab.disabled}
              className={cx(
                "inline-flex h-7 max-w-60 min-w-0 items-center gap-1.5 rounded-md border border-transparent px-2.5",
                "text-small font-medium whitespace-nowrap text-muted transition-colors select-none",
                "not-data-disabled:hover:text-primary",
                "data-active:border-line data-active:bg-active data-active:text-primary",
                inlineIcon,
                disabledLook,
              )}
            >
              {tab.icon}
              <span className="min-w-0 truncate">{tab.label}</span>
            </BaseTabs.Tab>
            {tab.after}
          </Fragment>
        ))}
        {end}
      </BaseTabs.List>
      {tabs.map((tab) =>
        tab.panel === undefined ? null : (
          <BaseTabs.Panel key={tab.value} value={tab.value} className="min-w-0 text-ui">
            {tab.panel}
          </BaseTabs.Panel>
        ),
      )}
    </BaseTabs.Root>
  );
}
