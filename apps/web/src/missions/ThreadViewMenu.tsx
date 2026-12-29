import { ArrowDownWideNarrow, Eye, Layers, ListFilter, RotateCcw } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import {
  Menu,
  MenuCheckboxItem,
  MenuChoice,
  MenuItem,
  MenuSeparator,
  MenuSubmenu,
} from "../ui/Menu";
import {
  defaultView,
  groupings,
  isDefaultView,
  sorts,
  type ThreadView,
  type useThreadView,
} from "./thread-view";

const shows = [
  { value: "resolved", label: "Resolved" },
  { value: "archived", label: "Archived" },
] as const;

const labelIn = <Value,>(options: readonly { value: Value; label: string }[], value: Value) =>
  options.find((option) => option.value === value)?.label;

/** How the threads are grouped and sorted, and which are left out. */
export function ThreadViewMenu({
  view,
  change,
}: Pick<ReturnType<typeof useThreadView>, "view" | "change">) {
  const shown = shows.filter(({ value }) => view[value]).map(({ label }) => label);
  return (
    <Menu align="end" trigger={<IconButton label="View of the threads" icon={<ListFilter />} />}>
      <MenuSubmenu label="Group by" icon={<Layers />} end={labelIn(groupings, view.group)}>
        <MenuChoice
          label="Group by"
          options={groupings}
          value={view.group}
          onChange={(group: ThreadView["group"]) => change({ group })}
        />
      </MenuSubmenu>
      <MenuSubmenu label="Sort by" icon={<ArrowDownWideNarrow />} end={labelIn(sorts, view.sort)}>
        <MenuChoice
          label="Sort by"
          options={sorts}
          value={view.sort}
          onChange={(sort: ThreadView["sort"]) => change({ sort })}
        />
      </MenuSubmenu>
      <MenuSubmenu label="Show" icon={<Eye />} end={shown.join(", ") || "Neither"}>
        {shows.map(({ value, label }) => (
          <MenuCheckboxItem
            key={value}
            checked={view[value]}
            onCheckedChange={(on) => change({ [value]: on })}
          >
            {label}
          </MenuCheckboxItem>
        ))}
      </MenuSubmenu>
      <MenuSeparator />
      <MenuItem
        icon={<RotateCcw />}
        disabled={isDefaultView(view)}
        onClick={() => change(defaultView)}
      >
        Reset to defaults
      </MenuItem>
    </Menu>
  );
}
