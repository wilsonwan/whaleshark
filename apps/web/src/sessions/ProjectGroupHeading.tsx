import { Ellipsis } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ProjectIcon, showProject } from "../projects";
import { RemoveJoinedDialog } from "../projects/RemoveProjectDialog";
import { openProjectSettings } from "../shell/overlays";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { useSource } from "./data";
import type { JoinedProject } from "./joined";

/** The line above a group of sessions, with what can be done for the group at its end. */
export function GroupHeading({
  icon,
  children,
  end,
}: {
  icon?: ReactNode;
  children: ReactNode;
  end?: ReactNode;
}) {
  return (
    <li className="group/heading flex h-8 min-w-0 items-center gap-1.75 ps-(--sidebar-pad) pt-1 text-small text-muted not-first:mt-1.5 [&_svg]:shrink-0">
      {icon}
      <span role="heading" aria-level={2} className="min-w-0 flex-1 truncate">
        {children}
      </span>
      {end}
    </li>
  );
}

export function ProjectGroupHeading({
  entry,
  machine,
}: {
  entry: JoinedProject;
  /** The computer's name, given when another project has the same name. */
  machine: string | undefined;
}) {
  const root = useSource();
  const project = entry.projects[0]!;
  const source = root.forMachine?.(project.machine) ?? root;
  const [removing, setRemoving] = useState(false);
  return (
    <GroupHeading
      icon={<ProjectIcon project={project.id} name={entry.name} />}
      end={
        <>
          <Menu
            align="end"
            trigger={
              <IconButton
                label={`Actions for ${entry.name}`}
                icon={<Ellipsis />}
                className="opacity-0 group-hover/heading:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
              />
            }
          >
            <MenuItem onClick={() => openProjectSettings(project.id, source)}>
              Project settings
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => setRemoving(true)}>Remove project…</MenuItem>
          </Menu>
          {removing && <RemoveJoinedDialog entry={entry} onClose={() => setRemoving(false)} />}
        </>
      }
    >
      <button
        type="button"
        className="max-w-full truncate rounded-mark hover:text-primary"
        onClick={() => showProject(entry.id)}
      >
        <bdi>{entry.name}</bdi>
      </button>
      {machine && (
        <>
          {" on "}
          <bdi>{machine}</bdi>
        </>
      )}
    </GroupHeading>
  );
}
