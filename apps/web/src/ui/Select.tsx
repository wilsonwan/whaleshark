import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cx, disabledLook, inlineIcon } from "./classes";
import { Revealed } from "./Revealed";

export interface SelectItem<Value extends string> {
  value: Value;
  label: string;
  group?: string;
  icon?: ReactNode;
  accessibleName?: string;
  disabled?: boolean;
  /** Muted text after the label in the list. The closed control has it in its tooltip and name. */
  note?: string;
  warning?: string | undefined;
  /** A line under the label in the list, part of the option's accessible name. */
  detail?: string;
  /** A small icon at the end of the option in the list, named by its label. */
  mark?: { icon: ReactNode; label: string };
  /** Stands at the end of the option, in a list with a search. */
  end?: ReactNode;
}

function Label({ label, note }: Pick<SelectItem<string>, "label" | "note">) {
  return (
    <>
      <Revealed text={label} />
      {note && (
        <>
          {" "}
          <span className="text-small text-muted">
            <Revealed text={note} />
          </span>
        </>
      )}
    </>
  );
}

const drawn = <Value extends string>(item: SelectItem<Value>) => ({
  value: item.value,
  label: <Label label={item.label} />,
});

export interface SelectProps<Value extends string> {
  items: readonly SelectItem<Value>[];
  value?: Value | null;
  defaultValue?: Value | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onValueChange?: (value: Value) => void;
  placeholder?: string;
  icon?: ReactNode;
  notice?: ReactNode;
  disabled?: boolean;
  wrap?: boolean;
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
  open,
  onOpenChange,
  onValueChange,
  placeholder,
  icon,
  notice,
  disabled,
  wrap,
  className,
  ...triggerProps
}: SelectProps<Value>) {
  const labelStyle = wrap ? "whitespace-pre-wrap wrap-anywhere" : "truncate";
  const option = (item: SelectItem<Value>) => (
    <BaseSelect.Item
      key={item.value}
      aria-label={item.accessibleName}
      value={item.value}
      disabled={item.disabled}
      className={cx(
        "flex min-h-9 cursor-default items-center gap-2 rounded-row px-2.5 py-1.5 text-ui outline-none",
        "data-highlighted:bg-hover",
        disabledLook,
      )}
    >
      <span className="flex size-4 shrink-0 text-accent">
        <BaseSelect.ItemIndicator className="flex">
          <Check className="size-4" strokeWidth={2} />
        </BaseSelect.ItemIndicator>
      </span>
      {item.icon ? (
        <span className={cx("flex shrink-0 text-muted", inlineIcon)}>{item.icon}</span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <BaseSelect.ItemText className={cx("min-w-0", labelStyle)}>
          <Label label={item.label} note={item.note} />
        </BaseSelect.ItemText>
        {item.detail ? (
          <span className="text-small wrap-anywhere text-muted">
            <Revealed text={item.detail} />
          </span>
        ) : null}
      </span>
      {item.mark ? (
        <span
          role="img"
          aria-label={item.mark.label}
          title={item.mark.label}
          className={cx("flex shrink-0 text-muted", inlineIcon)}
        >
          {item.mark.icon}
        </span>
      ) : null}
    </BaseSelect.Item>
  );
  const groups = new Map<string | undefined, SelectItem<Value>[]>();
  for (const item of items) {
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
  }
  const current = items.find((item) => item.value === value);
  const name = triggerProps["aria-label"];
  return (
    <BaseSelect.Root
      open={open}
      onOpenChange={onOpenChange}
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
        {...(current?.note && {
          title: `${current.label} · ${current.note}`,
          ...(name && { "aria-label": `${name}, ${current.note}` }),
        })}
        className={cx(
          "inline-flex w-full max-w-full min-w-0 items-center gap-2 bg-control px-3.5",
          wrap ? "min-h-8.5 rounded-row py-1.5" : "h-8.5 rounded-full",
          "text-left text-ui text-primary transition-colors select-none",
          "not-data-disabled:hover:bg-control-hover data-popup-open:bg-control-hover",
          disabledLook,
          className,
        )}
      >
        {icon ? (
          <span className={cx("flex shrink-0 text-muted @max-[6rem]:hidden", inlineIcon)}>
            {icon}
          </span>
        ) : null}
        <BaseSelect.Value
          placeholder={placeholder}
          className={cx("min-w-0 flex-1 data-placeholder:text-subtle", labelStyle)}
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
          <BaseSelect.Popup className="floating-layer max-w-[min(var(--available-width),--spacing(80))] min-w-(--anchor-width) rounded-card">
            <BaseSelect.List className="max-h-(--available-height) overflow-y-auto p-1">
              {Array.from(groups, ([group, entries]) =>
                group === undefined ? (
                  entries.map(option)
                ) : (
                  <BaseSelect.Group key={group}>
                    <BaseSelect.GroupLabel className="px-2.5 pt-2 pb-1 text-small text-muted">
                      {group}
                    </BaseSelect.GroupLabel>
                    {entries.map(option)}
                  </BaseSelect.Group>
                ),
              )}
            </BaseSelect.List>
            {notice}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
