import { X } from "lucide-react";
import { Button } from "@base-ui/react/button";
import { Revealed } from "../ui/Revealed";
import { activeFilters, withoutFilters } from "./active-filters";
import type { Fields, Tab } from "./navigation";
import { rememberShow } from "./show";

const chip =
  "inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full px-2.5 text-meta transition-colors [&_svg]:size-3 [&_svg]:shrink-0";

/** Each filter that is on, as a button that ends it. */
export function FilterChips({
  tab,
  fields,
  change,
}: {
  tab: Tab;
  fields: Fields;
  change: (fields: Fields) => void;
}) {
  const active = activeFilters(tab, fields);
  if (!active.length) return null;
  return (
    <div role="group" aria-label="Filters on" className="flex flex-wrap items-center gap-1">
      {active.map(({ key, text, without }) => (
        <Button
          key={key}
          aria-label={`Clear filter: ${text}`}
          title="Clear this filter"
          className={chip + " bg-accent-soft text-primary hover:bg-control-hover"}
          onClick={() => {
            if (key === "show") rememberShow(tab, "everything");
            change(without);
          }}
        >
          <span className="min-w-0 truncate">
            <Revealed controls text={text} />
          </span>
          <X aria-hidden />
        </Button>
      ))}
      {active.length > 1 && (
        <Button
          className={chip + " text-muted hover:bg-hover hover:text-primary"}
          onClick={() => {
            rememberShow(tab, "everything");
            change(withoutFilters(tab, fields));
          }}
        >
          Clear all
        </Button>
      )}
    </div>
  );
}
