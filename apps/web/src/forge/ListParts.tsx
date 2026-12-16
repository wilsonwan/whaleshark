import { Select } from "../ui/SearchSelect";
import { rememberShow, showLabels, showOf, showsFor, withShow } from "./show";
import type { Fields, Tab } from "./navigation";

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
