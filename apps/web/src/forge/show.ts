import { storedChoice } from "../ui/stored-choice";
import type { Fields, Tab } from "./navigation";

export const showLabels = {
  "needs-review": "Needs my review",
  mine: "Mine",
  assigned: "Assigned to me",
  everything: "Everything",
};
export type Show = keyof typeof showLabels;

const choices = {
  pullRequests: storedChoice("whaleshark.forgeShow.pullRequests", [
    "needs-review",
    "mine",
    "assigned",
    "everything",
  ]),
  issues: storedChoice("whaleshark.forgeShow.issues", ["assigned", "mine", "everything"]),
};
type Listed = keyof typeof choices;
const listed = (tab: Tab): tab is Listed => tab in choices;

const people = ["review", "author", "assignee"] as const;
const showFields: Record<Show, Fields> = {
  "needs-review": { review: "requested-from-me" },
  mine: { author: "@me" },
  assigned: { assignee: "@me" },
  everything: {},
};

export function showsFor(tab: Tab): Show[] {
  return tab === "pullRequests"
    ? ["needs-review", "mine", "assigned", "everything"]
    : tab === "issues"
      ? ["assigned", "mine", "everything"]
      : [];
}

/** The choice the fields amount to, or undefined when the filters ask for someone else. */
export function showOf(fields: Fields): Show | undefined {
  const set = people.filter((key) => fields[key]);
  if (!set.length) return "everything";
  if (set.length > 1) return undefined;
  return (Object.keys(showFields) as Show[]).find((show) => {
    const [key, value] = Object.entries(showFields[show])[0] ?? [];
    return key === set[0] && fields[key] === value;
  });
}

export function withShow(fields: Fields, show: Show): Fields {
  const rest = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !(people as readonly string[]).includes(key)),
  );
  return { ...rest, ...showFields[show] };
}

export function rememberShow(tab: Tab, show: Show) {
  if (!listed(tab)) return;
  const choice = choices[tab] as { set: (value: Show) => void };
  if (showsFor(tab).includes(show)) choice.set(show);
}

export function defaultFields(tab: Tab): Fields {
  if (!listed(tab)) return {};
  return withShow({ state: "open", sort: "updated" }, choices[tab].read());
}
