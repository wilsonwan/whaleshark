import { Archive, ArchiveRestore, Ellipsis, PanelBottom, PencilLine, Settings } from "lucide-react";
import { useState, type ReactNode } from "react";
import { commandById, runCommand } from "../commands";
import { currentView, useHistory } from "../history";
import { panesInMenu, projectOverlay, useLayout } from "../layout";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { useCall } from "./act";
import { EditMission } from "./EditMission";
import { Failure } from "./rows";
import { useMission, type ShownMission } from "./use";

/** What the header of a project offers. `children` are the items of its chat. */
export function MissionMenu({ children }: { children?: ReactNode }) {
  const view = currentView(useHistory());
  const shown = useMission(view.kind === "mission" ? view.id : "");
  return shown ? <Items shown={shown}>{children}</Items> : null;
}

function Items({ shown, children }: { shown: ShownMission; children: ReactNode }) {
  const { store, row, detail, offline } = shown;
  const { window } = useLayout();
  const { busy, failure, call } = useCall(store);
  const [editing, setEditing] = useState(false);
  const bottomPane = commandById("layout.bottom");
  const archived = row.data.archivedAt !== null;
  const cannotChange = !detail || offline || archived;
  const { id } = row;
  return (
    <>
      <Failure>{failure}</Failure>
      {!projectOverlay(window) && (
        <IconButton
          label="Change the project"
          icon={<Settings />}
          className="order-2"
          disabled={cannotChange}
          onClick={() => setEditing(true)}
        />
      )}
      <Menu trigger={<IconButton label="Project menu" icon={<Ellipsis />} className="order-3" />}>
        {panesInMenu(window) && (
          <MenuItem
            icon={<PanelBottom />}
            hint={bottomPane.shortcut}
            onClick={() => runCommand(bottomPane)}
          >
            Bottom pane
          </MenuItem>
        )}
        {children}
        <MenuSeparator />
        <MenuItem icon={<PencilLine />} disabled={cannotChange} onClick={() => setEditing(true)}>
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
      {editing && detail && (
        <EditMission store={store} mission={detail.mission} onClose={() => setEditing(false)} />
      )}
    </>
  );
}
