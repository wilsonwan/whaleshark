import { Ellipsis, PanelBottom, Settings } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { commandById, runCommand } from "../commands";
import { currentView, useHistory } from "../history";
import { panesInMenu, projectOverlay, useLayout } from "../layout";
import { IconButton } from "../ui/IconButton";
import { Marked } from "../ui/Mark";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { archive, chooseNotices, markUnread, pause, pin, type Project } from "./acts";
import { doInHeader } from "./in-header";
import { ProjectItems } from "./ProjectItems";
import { ProjectLayer, type LayerKind } from "./ProjectLayer";
import { Failure } from "./rows";
import { openProjectSettings } from "./settings/open";
import { useMission, useProject } from "./use";

/** What the header of a project offers. `children` are the items of its chat. */
export function MissionMenu({ children }: { children?: ReactNode }) {
  const view = currentView(useHistory());
  const project = useProject(
    view.kind === "mission" ? view.machine : "",
    view.kind === "mission" ? view.id : "",
  );
  return project ? (
    <Items key={project.key} project={project}>
      {children}
    </Items>
  ) : null;
}

function Items({ project, children }: { project: Project; children: ReactNode }) {
  const { window } = useLayout();
  const [open, setOpen] = useState(false);
  const bottomPane = commandById("layout.bottom");
  const opener = useRef<HTMLButtonElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const [layer, setLayer] = useState<{ kind: LayerKind; from: typeof opener }>();
  const [failure, setFailure] = useState("");
  const isElsewhere = useRef(false);
  const { key } = project;
  const hasGone = !!useMission(project.id)?.detail?.mission.goneFolders?.length;
  const run = (work: Promise<string>, onFailure?: () => void) => {
    setFailure("");
    void work.then((text) => {
      setFailure(text);
      if (text) onFailure?.();
    });
  };
  /** Does what takes the focus itself, so that the closing menu leaves it alone. */
  const leaveTo = (next: () => void) => {
    isElsewhere.current = true;
    next();
  };
  return (
    <>
      <Failure>{failure}</Failure>
      {!projectOverlay(window) && (
        <IconButton
          ref={gear}
          label={hasGone ? "Project settings, a folder is gone" : "Project settings"}
          tooltip="Project settings"
          icon={
            <Marked tone={hasGone ? "asks" : undefined}>
              <Settings />
            </Marked>
          }
          className="order-2"
          onClick={() => openProjectSettings(project, {}, () => gear.current)}
        />
      )}
      <Menu
        wide
        open={open}
        trigger={
          <IconButton ref={opener} label="Project menu" icon={<Ellipsis />} className="order-3" />
        }
        finalFocus={() =>
          !isElsewhere.current && !document.activeElement?.hasAttribute("data-conversation-find")
        }
        onOpenChange={(next) => {
          setOpen(next);
          if (next) isElsewhere.current = false;
        }}
      >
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
        {children || panesInMenu(window) ? <MenuSeparator /> : null}
        <ProjectItems
          project={project}
          doing={{
            pin: (isPinned) => run(pin(project, isPinned)),
            markUnread: (unread) => run(markUnread(project, unread)),
            rename: () => leaveTo(() => doInHeader({ doing: "rename", key })),
            look: () => leaveTo(() => doInHeader({ doing: "look", key })),
            notices: (level) => run(chooseNotices(project, level), () => setOpen(false)),
            settings: () => leaveTo(() => openProjectSettings(project, {}, () => opener.current)),
            copies: (work) => run(work, () => setOpen(false)),
            pause: (isPaused) => run(pause(project, isPaused)),
            archive: () => leaveTo(() => setLayer({ kind: "archive", from: opener })),
            bringBack: () => run(archive(project, false)),
          }}
        />
      </Menu>
      {layer && (
        <ProjectLayer
          kind={layer.kind}
          project={project}
          anchor={() => layer.from.current}
          opener={() => layer.from.current}
          onArchive={() => run(archive(project, true))}
          onClose={() => setLayer(undefined)}
        />
      )}
    </>
  );
}
