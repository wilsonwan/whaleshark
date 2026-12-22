import { savedSettings } from "@whaleshark/protocol";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import type { Fields, Tab } from "./navigation";

export const showLabels = {
  "needs-review": "Needs my review",
  mine: "Mine",
  assigned: "Assigned to me",
  everything: "Everything",
};
export type Show = keyof typeof showLabels;

const shows = {
  pullRequests: savedSettings["forge.pullRequests"],
  issues: savedSettings["forge.issues"],
};
type Listed = keyof typeof shows;
const listed = (tab: Tab): tab is Listed => tab in shows;

const people = ["review", "author", "assignee"] as const;
const showFields: Record<Show, Fields> = {
  "needs-review": { review: "requested-from-me" },
  mine: { author: "@me" },
  assigned: { assignee: "@me" },
  everything: {},
};

export function showsFor(tab: Tab): readonly Show[] {
  return listed(tab) ? shows[tab].values : [];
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
  const allowed = shows[tab].read(show);
  if (allowed) writeSavedSetting(`forge.${tab}`, allowed);
}

export function defaultFields(tab: Tab): Fields {
  if (!listed(tab)) return {};
  return withShow({ state: "open", sort: "updated" }, readSavedSetting(`forge.${tab}`));
}
