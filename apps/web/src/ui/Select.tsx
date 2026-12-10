import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cx, disabledLook } from "./classes";

export interface SelectItem<Value extends string> {
  value: Value;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<Value extends string> {
  items: readonly SelectItem<Value>[];
  value?: Value | null;
  defaultValue?: Value | null;
  onValueChange?: (value: Value) => void;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
}

export function Select<Value extends string>({
  items,
  value,
  defaultValue,
  onValueChange,
  placeholder,
  disabled,
  className,
  ...triggerProps
}: SelectProps<Value>) {
  return (
    <BaseSelect.Root
      items={items}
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
                    "flex h-7 cursor-default items-center gap-2 rounded-sm px-2 text-small outline-none",
                    "data-highlighted:bg-hover",
                    disabledLook,
                  )}
                >
                  <span className="flex size-3.5 shrink-0 text-accent">
                    <BaseSelect.ItemIndicator className="flex">
                      <Check className="size-3.5" strokeWidth={2} />
                    </BaseSelect.ItemIndicator>
                  </span>
                  <BaseSelect.ItemText className="min-w-0 flex-1 truncate">
                    {item.label}
                  </BaseSelect.ItemText>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
