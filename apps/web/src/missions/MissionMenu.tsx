import { Archive, ArchiveRestore, Ellipsis, PencilLine } from "lucide-react";
import { useState, type ReactNode } from "react";
import { currentView, useHistory } from "../history";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { useCall } from "./act";
import { EditMission } from "./EditMission";
import { Failure } from "./rows";
import { useMission, type ShownMission } from "./use";

/** The menu in the header of a project. `children` are the items of its chat. */
export function MissionMenu({ children }: { children?: ReactNode }) {
  const view = currentView(useHistory());
  const shown = useMission(view.kind === "mission" ? view.id : "");
  return shown?.detail ? <Items shown={shown}>{children}</Items> : null;
}

function Items({ shown, children }: { shown: ShownMission; children: ReactNode }) {
  const { store, row, offline } = shown;
  const { mission } = shown.detail!;
  const { busy, failure, call } = useCall(store);
  const [editing, setEditing] = useState(false);
  const archived = row.data.archivedAt !== null;
  const { id } = row;
  return (
    <>
      <Failure>{failure}</Failure>
      <Menu trigger={<IconButton label="Project menu" icon={<Ellipsis />} className="order-3" />}>
        {children}
        <MenuSeparator />
        <MenuItem
          icon={<PencilLine />}
          disabled={offline || archived}
          onClick={() => setEditing(true)}
        >
          Change the project
        </MenuItem>
        <MenuItem
          icon={archived ? <ArchiveRestore /> : <Archive />}
          disabled={offline || busy}
          onClick={() => void call("missions.archive", { id, archived: !archived })}
        >
          {archived ? "Bring back" : "Archive the project"}
        </MenuItem>
      </Menu>
      {editing && <EditMission store={store} mission={mission} onClose={() => setEditing(false)} />}
    </>
  );
}
