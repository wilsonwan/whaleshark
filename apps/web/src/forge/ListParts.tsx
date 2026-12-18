import { ListFilter, Search, RefreshCw } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { IconButton } from "../ui/IconButton";
import { Select } from "../ui/SearchSelect";
import { Tabs } from "../ui/Tabs";
import { rememberShow, showLabels, showOf, showsFor, withShow } from "./show";
import { tabs, type Fields, type Tab } from "./navigation";

const nouns = { pullRequests: "pull requests", issues: "issues", runs: "runs" };

export const readingText = (tab: Tab) => "Reading " + nouns[tab] + "…";

export function ShowSelect({
  tab,
  fields,
  change,
}: {
  tab: Tab;
  fields: Fields;
  change: (fields: Fields) => void;
}) {
  const shows = showsFor(tab);
  if (!shows.length) return null;
  const show = showOf(fields);
  return (
    <div className="w-44">
      <Select
        aria-label="Show"
        placeholder="Chosen in Filters"
        value={show && shows.includes(show) ? show : null}
        items={shows.map((value) => ({ value, label: showLabels[value] }))}
        onValueChange={(value) => {
          rememberShow(tab, value);
          change(withShow(fields, value));
        }}
      />
    </div>
  );
}

export function Empty({
  tab,
  fields,
  change,
}: {
  tab: Tab;
  fields: Fields;
  change: (fields: Fields) => void;
}) {
  const show = showOf(fields);
  const text =
    show === "needs-review"
      ? "Nothing waiting for your review"
      : show === "mine"
        ? "No " + nouns[tab] + " of yours"
        : show === "assigned"
          ? "Nothing assigned to you"
          : "No matching " + nouns[tab];
  return (
    <p>
      {text + "."}
      {showsFor(tab).length > 0 && show !== "everything" && (
        <>
          {" "}
          <button
            type="button"
            className="text-accent underline-offset-2 hover:underline"
            onClick={() => {
              rememberShow(tab, "everything");
              change(withShow(fields, "everything"));
            }}
          >
            Show everything
          </button>
        </>
      )}
    </p>
  );
}

/** The search box text as the forge filter takes it: one line of at most 256 code points. */
export function searchText(value: string) {
  return Array.from(value.replace(/[\r\n\u0085\u2028\u2029]/gu, ""))
    .slice(0, 256)
    .join("");
}

/** The project choice, shown in the list's bar. */
export const ForgePicker = createContext<ReactNode>(null);

export function ListBar({
  tab,
  onTab,
  search,
  filter,
  refresh,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  search?: ReactNode;
  filter: { open: boolean; toggle: () => void };
  refresh: { run: () => void; disabled: boolean };
}) {
  const picker = useContext(ForgePicker);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
      <Tabs
        aria-label="Forge lists"
        value={tab}
        tabs={Object.entries(tabs).map(([value, label]) => ({ value: value as Tab, label }))}
        onValueChange={onTab}
      />
      <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
        {search && (
          <div className="relative w-56">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-subtle"
            />
            {search}
          </div>
        )}
        {picker}
        <IconButton
          label="Filters"
          aria-expanded={filter.open}
          icon={<ListFilter />}
          onClick={filter.toggle}
        />
        <IconButton
          label="Refresh"
          shortcut="F5"
          icon={<RefreshCw />}
          disabled={refresh.disabled}
          onClick={refresh.run}
        />
      </div>
    </div>
  );
}
