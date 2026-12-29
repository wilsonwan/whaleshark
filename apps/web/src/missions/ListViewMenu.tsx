import { ArrowDownUp } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuCheckboxItem, MenuChoice, MenuSeparator } from "../ui/Menu";
import { changeListView, listSorts, useListView, type ListSort } from "./list-view";

/** How the projects are sorted, and whether the archived ones are there. */
export function ListViewMenu({ hasArchived }: { hasArchived: boolean }) {
  const { sort, archived } = useListView();
  return (
    <Menu align="end" trigger={<IconButton label="Sort projects" icon={<ArrowDownUp />} />}>
      <MenuChoice
        label="Sort projects"
        options={listSorts}
        value={sort}
        onChange={(next: ListSort) => changeListView({ sort: next })}
      />
      {hasArchived && (
        <>
          <MenuSeparator />
          <MenuCheckboxItem
            checked={archived}
            onCheckedChange={(on) => changeListView({ archived: on })}
          >
            Show archived projects
          </MenuCheckboxItem>
        </>
      )}
    </Menu>
  );
}
