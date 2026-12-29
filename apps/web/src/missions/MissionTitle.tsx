import { Archive, Pause } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { missionLimits } from "@whaleshark/protocol";
import type { View } from "../history";
import { TitleField } from "../sessions";
import { Popover } from "../ui/Popover";
import { Tooltip } from "../ui/Tooltip";
import { rename, type Project } from "./acts";
import { MissionIcon } from "./Icon";
import { doInHeader, useInHeader } from "./in-header";
import { LookFields } from "./LookFields";
import { Failure } from "./rows";
import { useProject } from "./use";
import { isPaused } from "./words";

/** The icon and the name of the open project. Pressing one changes it. */
export function MissionTitle({ view }: { view: Extract<View, { kind: "mission" }> }) {
  const project = useProject(view.machine, view.id);
  if (!project) return "Project";
  const { icon, color, title, archivedAt } = project.data;
  if (project.isAway || archivedAt !== null)
    return (
      <span className="flex min-w-0 items-center gap-2">
        <MissionIcon icon={icon} color={color} />
        <span className="min-w-0 truncate">{title}</span>
        <StateMark data={project.data} />
      </span>
    );
  return <Changeable key={project.key} project={project} />;
}

/** Says beside the name that the project is archived or paused. */
function StateMark({ data }: { data: Project["data"] }) {
  const isArchived = data.archivedAt !== null;
  if (!isArchived && !isPaused(data)) return null;
  const Icon = isArchived ? Archive : Pause;
  return (
    <span className="flex shrink-0 items-center gap-1 text-small text-muted">
      <Icon aria-hidden className="size-3.5 stroke-[1.75]" />
      <span className="@max-[26rem]:sr-only">{isArchived ? "Archived" : "Paused"}</span>
    </span>
  );
}

function Changeable({ project }: { project: Project }) {
  const { key, store, data } = project;
  const { icon, color, title } = data;
  const doing = useInHeader(key);
  const [failure, setFailure] = useState("");
  const name = useRef<HTMLButtonElement>(null);
  const isReturning = useRef(false);
  useEffect(() => () => doInHeader(undefined), []);
  useLayoutEffect(() => {
    if (doing || !isReturning.current) return;
    isReturning.current = false;
    name.current?.focus();
  }, [doing]);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Popover
        label="Icon and colour"
        side="bottom"
        align="start"
        open={doing === "look"}
        onOpenChange={(open) => doInHeader(open ? { doing: "look", key } : undefined)}
        trigger={
          <Named label="Icon and colour" aria-label="Icon and colour" className="flex p-1 -m-1">
            <MissionIcon icon={icon} color={color} />
          </Named>
        }
      >
        <LookFields store={store} row={project} />
      </Popover>
      {doing === "rename" ? (
        <span className="flex w-80 max-w-full min-w-0">
          <TitleField
            title={title}
            id={key}
            label="Name of the project"
            limit={missionLimits.title}
            onSave={async (text, expected) => {
              setFailure("");
              const result = await rename(project, text, expected);
              if (!result.isStale) setFailure(result.failure);
              return !result.isStale;
            }}
            onClose={(left) => {
              isReturning.current = !left;
              doInHeader(undefined);
            }}
          />
        </span>
      ) : (
        <Named
          ref={name}
          label="Rename"
          aria-label={title}
          aria-description="Rename"
          className="-mx-1 min-w-0 truncate px-1"
          onClick={() => {
            setFailure("");
            doInHeader({ doing: "rename", key });
          }}
        >
          {title}
        </Named>
      )}
      <StateMark data={data} />
      <Failure>{failure}</Failure>
    </span>
  );
}

function Named({ label, className, ...props }: ComponentProps<"button"> & { label: string }) {
  return (
    <Tooltip content={label}>
      <button {...props} type="button" className={`rounded-mark hover:bg-hover ${className}`} />
    </Tooltip>
  );
}
