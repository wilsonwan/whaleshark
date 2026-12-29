import { useState, type ReactNode } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, Search } from "lucide-react";
import { cx, disabledLook, inlineIcon } from "./classes";
import { Revealed } from "./Revealed";
import type { SelectProps } from "./Select";
export type { SelectItem } from "./Select";

function LeadIcon({ icon }: { icon: ReactNode }) {
  return icon ? <span className={cx("flex shrink-0 text-muted", inlineIcon)}>{icon}</span> : null;
}

export interface SearchSelectProps<Value extends string> extends SelectProps<Value> {
  /** Makes room for options with something at their end. */
  wide?: boolean;
  /** Where the focus goes when the list closes. The control by default. */
  finalFocus?: () => HTMLElement | boolean;
}

export function Select<Value extends string>({
  items,
  value,
  defaultValue,
  onValueChange,
  open,
  onOpenChange,
  icon,
  placeholder,
  notice,
  disabled,
  className,
  wide = false,
  finalFocus,
  ...props
}: SearchSelectProps<Value>) {
  const [shown, setShown] = useState(false);
  const byValue = new Map(items.map((item) => [item.value, item]));
  const label = (key: Value) => byValue.get(key)?.label ?? key;
  return (
    <Combobox.Root<Value>
      items={items.map((item) => item.value)}
      itemToStringLabel={label}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(key) => {
        if (key !== null && byValue.has(key)) onValueChange?.(key);
      }}
      open={open ?? shown}
      onOpenChange={(next) => {
        setShown(next);
        onOpenChange?.(next);
      }}
      disabled={disabled}
    >
      <Combobox.Trigger
        {...props}
        className={cx(
          "inline-flex h-8.5 w-full max-w-full min-w-0 items-center gap-2 rounded-full bg-control px-3.5 text-left text-ui transition-colors not-data-disabled:hover:bg-control-hover data-popup-open:bg-control-hover",
          disabledLook,
          className,
        )}
      >
        <LeadIcon icon={icon} />
        <span className="min-w-0 flex-1 truncate">
          <Combobox.Value placeholder={placeholder}>
            {(key: Value | null) => (key === null ? placeholder : <Revealed text={label(key)} />)}
          </Combobox.Value>
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted" strokeWidth={1.75} />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={4} className="z-50">
          <Combobox.Popup
            finalFocus={finalFocus}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.stopPropagation();
                setShown(false);
                onOpenChange?.(false);
              }
            }}
            className={cx(
              "floating-layer flex max-h-(--available-height) flex-col rounded-card p-1 text-ui",
              wide
                ? "w-[min(max(25rem,var(--anchor-width)),var(--available-width))]"
                : "w-[min(max(14rem,var(--anchor-width)),var(--available-width))]",
            )}
          >
            <label className="flex h-9 shrink-0 items-center gap-2 px-2.5 text-muted">
              <Search className="size-3.5" />
              <Combobox.Input
                aria-label="Search options"
                placeholder="Search"
                className="min-w-0 flex-1 bg-transparent text-primary outline-none"
              />
            </label>
            <Combobox.Empty className="px-2.5 py-1 text-muted empty:hidden">
              No matches
            </Combobox.Empty>
            <Combobox.List className="max-h-63 overflow-y-auto overscroll-contain">
              {(key: Value) => {
                const item = byValue.get(key);
                return (
                  <Combobox.Item
                    key={key}
                    value={key}
                    disabled={item?.disabled}
                    aria-label={item?.accessibleName}
                    title={item?.detail ?? label(key)}
                    className={cx(
                      "flex min-h-9 items-center gap-2 rounded-row px-2.5 outline-none data-highlighted:bg-hover",
                      disabledLook,
                    )}
                  >
                    <LeadIcon icon={item?.icon} />
                    <span className="min-w-0 flex-1 truncate">
                      <Revealed text={label(key)} />
                      {item?.warning && (
                        <span className="block text-small whitespace-normal text-appr-badge-fg">
                          {item.warning}
                        </span>
                      )}
                    </span>
                    {item?.end}
                    <Combobox.ItemIndicator>
                      <Check className="size-3.5" />
                    </Combobox.ItemIndicator>
                  </Combobox.Item>
                );
              }}
            </Combobox.List>
            {notice}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
