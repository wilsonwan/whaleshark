import { ForgeListContext } from "./reads";
import { useCommandShortcut } from "../commands";
import { Search, RefreshCw } from "lucide-react";
import { useContext, type ReactNode, type Ref } from "react";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { FilterChips } from "./FilterChips";
import { blockedKey } from "./keys";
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
    <Select
      aria-label="Show"
      placeholder="Chosen below"
      value={show && shows.includes(show) ? show : null}
      items={shows.map((value) => ({ value, label: showLabels[value] }))}
      onValueChange={(value) => {
        rememberShow(tab, value);
        change(withShow(fields, value));
      }}
    />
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
    <p className="px-2.5 py-2 text-muted">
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

/** The list's column: what chooses the rows at its top, and below it the rows, which scroll. */
export function ListFrame({
  tab,
  onTab,
  fields,
  change,
  search,
  submitSearch,
  filters,
  refresh,
  create,
  foot,
  children,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  fields: Fields;
  /** Takes the new fields. `typing` says that more may follow at once. */
  change: (fields: Fields, typing?: boolean) => void;
  /** Without it the list has no search. */
  search?: Ref<HTMLInputElement>;
  submitSearch?: () => void;
  filters: ReactNode;
  refresh: { run: () => void; disabled: boolean };
  /** A button that makes a new item. */
  create?: ReactNode;
  /** What stays at the foot of the column, below the rows. */
  foot?: ReactNode;
  children: ReactNode;
}) {
  const shortcut = useCommandShortcut("forge.refresh");
  const picker = useContext(ForgeListContext)?.picker;
  return (
    <>
      <div className="flex shrink-0 flex-col gap-2 px-3 pt-1 pb-2">
        <div className="flex items-center gap-1">
          <SegmentedControl
            aria-label="Forge lists"
            className="mr-auto"
            value={tab}
            options={Object.entries(tabs).map(([value, label]) => ({ value: value as Tab, label }))}
            onValueChange={onTab}
          />
          {create}
          {filters}
          <IconButton
            label="Refresh"
            shortcut={shortcut}
            icon={<RefreshCw />}
            disabled={refresh.disabled}
            onClick={refresh.run}
          />
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {search && (
            <div className="relative min-w-0 flex-1">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle"
              />
              <Input
                ref={search}
                className="pl-8.5"
                aria-label="Search"
                placeholder="Search"
                value={fields.query ?? ""}
                onChange={(e) =>
                  change({ ...fields, query: searchText(e.currentTarget.value) }, true)
                }
                onKeyDown={(e) => {
                  if (e.key === "Escape" && fields.query && !blockedKey(e)) {
                    e.preventDefault();
                    e.stopPropagation();
                    change({ ...fields, query: "" });
                    return;
                  }
                  if (e.key !== "Enter" || !submitSearch || blockedKey(e)) return;
                  e.preventDefault();
                  submitSearch();
                }}
              />
            </div>
          )}
          {picker && <div className={search ? "w-36 shrink-0" : "min-w-0 flex-1"}>{picker}</div>}
        </div>
        <FilterChips tab={tab} fields={fields} change={change} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3">{children}</div>
      {foot}
    </>
  );
}
