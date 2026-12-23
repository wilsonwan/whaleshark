import type { Fields, Tab } from "./navigation";
import { showLabels, showOf, withShow } from "./show";

const names: Record<string, string> = {
  state: "State",
  review: "Review",
  author: "Author",
  assignee: "Assignee",
  milestone: "Milestone",
  checks: "Checks",
  draft: "Draft",
  branch: "Branch",
  event: "Event",
  actor: "Actor",
  pullRequest: "Pull request",
  status: "Status",
};
const people = new Set(["review", "author", "assignee"]);

const nameOf = (key: string) => (key.startsWith("label") ? "Label" : names[key]);

export interface ActiveFilter {
  key: string;
  text: string;
  /** The fields once it is off. */
  without: Fields;
}

/** What narrows the list, besides the search. Open items in any order are the whole list. */
export function activeFilters(tab: Tab, fields: Fields): ActiveFilter[] {
  const show = tab === "runs" ? undefined : showOf(fields);
  const chosen: ActiveFilter[] =
    show && show !== "everything"
      ? [{ key: "show", text: showLabels[show], without: withShow(fields, "everything") }]
      : [];
  const single = Object.entries(fields).flatMap(([key, value]) => {
    const name = nameOf(key);
    if (!name || !value || (key === "state" && value === "open")) return [];
    if (show && people.has(key)) return [];
    const text = `${name}: ${value === "@me" ? "me" : value.replaceAll("-", " ")}`;
    return [{ key, text, without: { ...fields, [key]: key === "state" ? "open" : "" } }];
  });
  return [...chosen, ...single];
}

export function withoutFilters(tab: Tab, { query, sort }: Fields): Fields {
  return {
    ...(query && { query }),
    ...(tab !== "runs" && { state: "open", sort: sort ?? "updated" }),
  };
}
