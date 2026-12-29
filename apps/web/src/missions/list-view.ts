import { isRecord, keptOnDevice, oneOf, yesNo } from "./kept";

export const listSorts = [
  { value: "active", label: "Last activity" },
  { value: "created", label: "Date created" },
  { value: "name", label: "Name" },
] as const;
export type ListSort = (typeof listSorts)[number]["value"];

/** How the person looks at the projects. */
export interface ListView {
  sort: ListSort;
  /** Whether the page shows the archived ones. */
  archived: boolean;
  /** Whether the ones in the sidebar are folded away. */
  folded: boolean;
}

export const defaultListView: ListView = { sort: "active", archived: true, folded: false };

const kept = keptOnDevice("whaleshark.project-list", (stored): ListView => {
  const { sort, archived, folded } = isRecord(stored) ? stored : {};
  return {
    sort: oneOf(listSorts, sort, defaultListView.sort),
    archived: yesNo(archived, defaultListView.archived),
    folded: yesNo(folded, defaultListView.folded),
  };
});

export const useListView = kept.use;
export const changeListView = kept.keep;
