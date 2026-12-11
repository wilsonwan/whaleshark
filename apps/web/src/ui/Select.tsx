import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cx, disabledLook } from "./classes";
import { Revealed } from "./Revealed";

export interface SelectItem<Value extends string> {
  value: Value;
  label: string;
  disabled?: boolean;
  /** A line under the label in the list, part of the option's accessible name. */
  detail?: string;
}

/** The label as drawn: its bidirectional control and zero-width characters made visible. */
const drawn = <Value extends string>(item: SelectItem<Value>) => ({
  value: item.value,
  label: <Revealed text={item.label} />,
});

export interface SelectProps<Value extends string> {
  items: readonly SelectItem<Value>[];
  value?: Value | null;
  defaultValue?: Value | null;
  onValueChange?: (value: Value) => void;
  placeholder?: string;
  icon?: ReactNode;
  /** Shown below the options in the open list, for what the options cannot say. */
  notice?: ReactNode;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-busy"?: boolean;
  className?: string;
}

export function Select<Value extends string>({
  items,
  value,
  defaultValue,
  onValueChange,
  placeholder,
  icon,
  notice,
  disabled,
  className,
  ...triggerProps
}: SelectProps<Value>) {
  return (
    <BaseSelect.Root
      items={items.map(drawn)}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        const chosen = items.find((item) => item.value === next);
        if (chosen) onValueChange?.(chosen.value);
      }}
      disabled={disabled}
    >
      <BaseSelect.Trigger
        {...triggerProps}
        className={cx(
          "inline-flex h-7 w-full max-w-full min-w-0 items-center gap-2 rounded-md border border-line bg-elevated px-2",
          "text-left text-small text-primary transition-colors select-none",
          "not-data-disabled:hover:border-line-strong data-popup-open:border-line-strong",
          disabledLook,
          className,
        )}
      >
        {icon ? (
          <span className="flex shrink-0 text-muted @max-[6rem]:hidden [&_svg]:size-3.5">
            {icon}
          </span>
        ) : null}
        <BaseSelect.Value
          placeholder={placeholder}
          className="min-w-0 flex-1 truncate data-placeholder:text-subtle"
        />
        <BaseSelect.Icon className="flex shrink-0 text-muted">
          <ChevronDown className="size-3.5" strokeWidth={1.75} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          alignItemWithTrigger={false}
          align="start"
          sideOffset={4}
          className="z-50 outline-none select-none"
        >
          <BaseSelect.Popup className="floating-layer max-w-[min(var(--available-width),--spacing(80))] min-w-(--anchor-width) rounded-md">
            <BaseSelect.List className="max-h-(--available-height) overflow-y-auto p-1">
              {items.map((item) => (
                <BaseSelect.Item
                  key={item.value}
                  value={item.value}
                  disabled={item.disabled}
                  className={cx(
                    "flex min-h-7 cursor-default items-center gap-2 rounded-sm px-2 py-1 text-small outline-none",
                    "data-highlighted:bg-hover",
                    disabledLook,
                  )}
                >
                  <span className="flex size-3.5 shrink-0 text-accent">
                    <BaseSelect.ItemIndicator className="flex">
                      <Check className="size-3.5" strokeWidth={2} />
                    </BaseSelect.ItemIndicator>
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <BaseSelect.ItemText className="min-w-0 truncate">
                      <Revealed text={item.label} />
                    </BaseSelect.ItemText>
                    {item.detail ? (
                      <span className="text-meta wrap-anywhere text-muted">
                        <Revealed text={item.detail} />
                      </span>
                    ) : null}
                  </span>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
            {notice}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
