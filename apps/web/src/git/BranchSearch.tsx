import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, Cloud, GitBranch, Search } from "lucide-react";
import { PathText } from "./PathText";
import type { SelectItem } from "../ui/Select";

export function BranchSearch({
  items,
  current,
  selected,
  disabled,
  choose,
  switching,
  notice,
}: {
  items: SelectItem<string>[];
  current: string | null;
  selected: string;
  disabled?: boolean;
  choose: (key: string) => void;
  switching?: { label: string; open: boolean; toggle: (open: boolean) => void; loading: boolean };
  notice: React.ReactNode;
}) {
  const selectedItem = items.find((item) => item.value === selected);
  return (
    <Combobox.Root
      open={switching?.open}
      onOpenChange={(open, details) => {
        if (!switching) return;
        if (details.reason === "item-press") details.cancel();
        else switching.toggle(open);
      }}
      items={items}
      disabled={disabled}
      value={selectedItem ?? null}
      isItemEqualToValue={(a, b) => a.value === b.value}
      itemToStringLabel={(item) => item.label}
      onValueChange={(item) => {
        if (item) choose(item.value);
      }}
    >
      <Combobox.Trigger
        aria-label={switching ? "Switch branch" : "Base"}
        className="flex h-7 max-w-full min-w-0 items-center gap-1 rounded-row px-1.5 text-small hover:bg-hover disabled:opacity-45"
      >
        <GitBranch className="size-3.5 shrink-0 text-muted" />
        <span className="truncate">
          <PathText text={switching?.label ?? selectedItem?.label ?? ""} />
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner
          side={switching ? "bottom" : "top"}
          align="start"
          sideOffset={4}
          className="z-50"
        >
          <Combobox.Popup
            aria-label={switching ? "Switch branch" : "Choose a base branch"}
            className="floating-layer flex max-h-(--available-height) w-80 max-w-(--available-width) flex-col overflow-hidden rounded-card text-small"
          >
            <label className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 text-muted">
              <Search className="size-3.5" />
              <Combobox.Input
                aria-label="Search branches"
                placeholder="Search branches…"
                className="min-w-0 flex-1 bg-transparent text-primary outline-none"
              />
            </label>
            <Combobox.Empty className="px-3 text-muted not-empty:py-2">
              {switching?.loading
                ? "Loading branches…"
                : switching && notice
                  ? null
                  : "No matching branches"}
            </Combobox.Empty>
            <Combobox.List className="max-h-56 min-h-0 overflow-y-auto overscroll-contain px-1">
              {(item: SelectItem<string>) => {
                const remote = item.group === "Remote branches";
                const checkedOut = item.group === "Local branches" && item.label === current;
                return (
                  <Combobox.Item
                    key={item.value}
                    value={item}
                    aria-label={[item.accessibleName, checkedOut ? "Current" : item.note]
                      .filter(Boolean)
                      .join(" ")}
                    disabled={item.disabled}
                    className="flex h-8 cursor-default items-center gap-2 rounded-row px-2 outline-none data-highlighted:bg-hover data-disabled:text-muted"
                  >
                    {remote ? (
                      <Cloud aria-label="Remote" className="size-3.5 shrink-0 text-muted" />
                    ) : (
                      <GitBranch aria-hidden className="size-3.5 shrink-0 text-muted" />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      <PathText text={item.label} />
                    </span>
                    {item.note && <span className="text-meta text-muted">{item.note}</span>}
                    {checkedOut && <span className="text-meta text-muted">Current</span>}
                    <Combobox.ItemIndicator>
                      <Check className="size-3.5 text-accent" />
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
