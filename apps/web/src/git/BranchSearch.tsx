import { Combobox } from "@base-ui/react/combobox";
import { useState } from "react";
import { validBase } from "./publish";
import { plainText } from "./paths";
import { Check, ChevronDown, Cloud, GitBranch, Plus, Search } from "lucide-react";
import { PathText } from "./PathText";
import type { SelectItem } from "../ui/Select";

export function BranchSearch({
  items,
  current,
  selected,
  disabled,
  choose,
  switching,
  review,
  notice,
}: {
  items: SelectItem<string>[];
  current: string | null;
  selected: string;
  disabled?: boolean;
  choose: (key: string) => void;
  review?: { label: string; toggle: (open: boolean) => void };
  switching?: {
    canCreate: boolean;
    disabled: boolean;
    create: (name: string) => void;
    label: string;
    open: boolean;
    toggle: (open: boolean) => void;
    loading: boolean;
  };
  notice: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const offer =
    switching?.canCreate &&
    query !== "" &&
    query !== current &&
    !items.some((item) => item.label === query);
  const conflict =
    offer &&
    items.some(
      ({ group, label }) =>
        group === "Local branches" &&
        (label.startsWith(query + "/") || query.startsWith(label + "/")),
    );
  const warning =
    offer && !validBase(query)
      ? "Invalid branch name"
      : conflict
        ? "Name conflicts with a local branch"
        : null;
  const create =
    offer && !warning
      ? {
          value: "create",
          label: "New branch " + query,
          accessibleName: "New branch " + plainText(query),
          disabled: switching.disabled,
        }
      : null;
  const selectedItem = items.find((item) => item.value === selected);
  return (
    <Combobox.Root
      open={switching?.open}
      onOpenChange={(open, details) => {
        if (!switching) return review?.toggle(open);
        if (details.reason === "item-press") details.cancel();
        else switching.toggle(open);
      }}
      items={create ? [...items, create] : items}
      autoHighlight={!!create}
      onInputValueChange={setQuery}
      disabled={disabled}
      value={selectedItem ?? null}
      isItemEqualToValue={(a, b) => a.value === b.value}
      itemToStringLabel={(item) => item.label}
      onValueChange={(item) => {
        if (create && item?.value === create.value) switching?.create(query);
        else if (item) choose(item.value);
      }}
    >
      <Combobox.Trigger
        aria-label={switching ? "Switch branch" : "Base"}
        title={review?.label}
        className="flex h-7 max-w-full min-w-0 items-center gap-1 rounded-row px-1.5 text-small hover:bg-hover disabled:opacity-45"
      >
        <GitBranch className="size-3.5 shrink-0 text-muted" />
        <span className="truncate">
          <PathText text={review?.label ?? switching?.label ?? selectedItem?.label ?? ""} />
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted" />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner
          side={switching || review ? "bottom" : "top"}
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
            {warning && (
              <p role="alert" className="px-3 py-2 text-error">
                {warning}
              </p>
            )}
            <Combobox.Empty className="px-3 text-muted not-empty:py-2">
              {switching?.loading
                ? "Loading branches…"
                : warning || (switching && notice)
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
                    {create && item.value === create.value ? (
                      <Plus aria-hidden className="size-3.5 shrink-0 text-muted" />
                    ) : remote ? (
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
