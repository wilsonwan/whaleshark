import { Ellipsis } from "lucide-react";
import { useState } from "react";
import { RemoveProjectDialog } from "../projects/RemoveProjectDialog";
import { openProjectSettings } from "../shell/overlays";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { SourceProvider, useSource } from "./data";
import type { Project } from "./model";

export function ProjectGroupHeading({ project, indent }: { project: Project; indent: number }) {
  const root = useSource();
  const source = root.forMachine?.(project.machine) ?? root;
  const [removing, setRemoving] = useState(false);
  return (
    <li
      style={{ paddingInlineStart: indent }}
      className="group/heading flex min-w-0 items-center gap-1 text-small text-muted"
    >
      <bdi className="min-w-0 flex-1 truncate">{project.name}</bdi>
      <Menu
        align="end"
        trigger={
          <IconButton
            label={`Actions for ${project.name}`}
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
      {removing && (
        <SourceProvider source={source}>
          <RemoveProjectDialog project={project} onClose={() => setRemoving(false)} />
        </SourceProvider>
      )}
    </li>
  );
}
