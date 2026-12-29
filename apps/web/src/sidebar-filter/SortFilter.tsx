import { useFolderOrder } from "../folder-pins";
import { Toggle } from "@base-ui/react/toggle";
import { ListFilter } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { AgentMark } from "../agent-line";
import { ConnectionIcon } from "../machines";
import { ProjectIcon } from "../projects";
import { useSavedSetting } from "../saved-settings";
import { ownSessions, useSourceState } from "../sessions";
import { cx, inlineIcon } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Popover } from "../ui/Popover";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { limited, type ShowOnlyKind } from "./show-only";
import { useShowOnly } from "./use-show-only";

const groupings = [
  { value: "none", label: "Nothing" },
  { value: "state", label: "State" },
  { value: "project", label: "Folder" },
  { value: "machine", label: "Computer" },
] as const;

const sorts = [
  { value: "active", label: "Last active" },
  { value: "newest", label: "Newest" },
  { value: "name", label: "Name" },
] as const;

const foldTimes = { "1": 1, "3": 3, "7": 7, never: "never" } as const;
const folds = [
  { value: "1", label: "1 day" },
  { value: "3", label: "3 days" },
  { value: "7", label: "A week" },
  { value: "never", label: "Never" },
] as const;

const wide = "flex w-full *:min-w-0 *:flex-1 *:justify-center *:px-1";

export function SortFilterButton() {
  const [open, setOpen] = useState(false);
  const { only } = useShowOnly();
  const hides = limited(only);
  const label = "Sort and filter";
  return (
    <Popover
      label={label}
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="start"
      size="large"
      trigger={
        <IconButton
          label={label}
          {...(hides && {
            tooltip: "Sort and filter: some sessions are hidden",
            "aria-description": "Some sessions are hidden",
          })}
          icon={<ListFilter />}
          className={cx(
            hides &&
              "relative text-primary after:absolute after:end-1 after:top-1 after:size-2 after:rounded-full after:bg-accent",
          )}
        />
      }
    >
      <Sorting />
      <Showing />
    </Popover>
  );
}

function Labelled({ name, children }: { name: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={id} className="px-0.5 text-small text-muted">
        {name}
      </span>
      {children(id)}
    </div>
  );
}

function SwitchRow({
  name,
  detail,
  ...control
}: {
  name: string;
  detail?: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-3 px-0.5 py-1">
      <div className="min-w-0 flex-1">
        <div id={id}>{name}</div>
        {detail && (
          <div id={`${id}-detail`} className="text-small text-muted">
            {detail}
          </div>
        )}
      </div>
      <Switch aria-labelledby={id} aria-describedby={detail && `${id}-detail`} {...control} />
    </div>
  );
}

function Sorting() {
  const [grouping, setGrouping] = useSavedSetting("sidebar.grouping");
  const [sort, setSort] = useSavedSetting("sidebar.sort");
  const [foldAfter, setFoldAfter] = useSavedSetting("sidebar.foldAfter");
  const [first, setFirst] = useSavedSetting("sidebar.needsYouFirst");
  const byState = grouping === "state";
  return (
    <>
      <Labelled name="Group by">
        {(id) => (
          <SegmentedControl
            aria-labelledby={id}
            className={wide}
            options={groupings}
            value={grouping}
            onValueChange={setGrouping}
          />
        )}
      </Labelled>
      <Labelled name="Sort by">
        {(id) => (
          <SegmentedControl
            aria-labelledby={id}
            className={wide}
            options={sorts}
            value={sort}
            onValueChange={setSort}
          />
        )}
      </Labelled>
      <Labelled name="Fold away when quiet for">
        {(id) => (
          <SegmentedControl
            aria-labelledby={id}
            className={wide}
            options={folds}
            value={`${foldAfter}`}
            onValueChange={(value) => setFoldAfter(foldTimes[value])}
          />
        )}
      </Labelled>
      <SwitchRow
        name="Needs you first"
        detail={byState ? "Always, when grouped by state" : "At the top, whatever the groups"}
        checked={first || byState}
        disabled={byState}
        onCheckedChange={setFirst}
      />
    </>
  );
}

interface Option {
  rank?: number;
  /** What is chosen: a computer's id, or the name of a project or an agent. */
  value: string;
  name: string;
  icon: ReactNode;
}

function Showing() {
  const state = useSourceState();
  const { only, toggle, setWaiting } = useShowOnly();
  const id = useId();
  const listed = ownSessions(state?.sessions).filter((row) => row.archivedAt === null);
  const { ranks } = useFolderOrder();
  const projects = state?.projects ?? [];
  const used = new Set(listed.map((row) => row.project));
  const byName = <Row,>(rows: readonly Row[], option: (row: Row) => Option) => {
    const names = new Map<string, Option>();
    for (const entry of rows.map(option)) {
      if ((entry.rank ?? Infinity) <= (names.get(entry.name)?.rank ?? Infinity))
        names.set(entry.name, entry);
    }
    return [...names.values()].sort(
      (a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.name.localeCompare(b.name),
    );
  };
  const options: Record<ShowOnlyKind, Option[]> = {
    projects: byName(
      [
        ...projects.filter((row) => used.has(row.id) || only.projects.has(row.name)),
        ...[...only.projects]
          .filter((name) => !projects.some((row) => row.name === name))
          .map((name) => ({ id: "", name })),
      ],
      ({ id: project, name }) => ({
        rank: ranks.get(project),
        value: name,
        name,
        icon: <ProjectIcon project={project} name={name} />,
      }),
    ),
    computers: (state?.machines ?? []).map((machine) => ({
      value: machine.id,
      name: machine.name,
      icon: <ConnectionIcon machine={machine.id} />,
    })),
    agents: byName(
      [
        ...listed,
        ...[...only.agents]
          .filter((name) => !listed.some((row) => row.agentName === name))
          .map((agentName) => ({ agent: "", agentName })),
      ],
      ({ agent, agentName }) => ({
        value: agentName,
        name: agentName,
        icon: <AgentMark agent={agent} />,
      }),
    ),
  };
  const kinds = [
    ["projects", "Folders"],
    ["computers", "Computers"],
    ["agents", "Agents"],
  ] as const;
  return (
    <div
      role="group"
      aria-labelledby={id}
      className="flex flex-col gap-2 border-t border-line pt-3"
    >
      <div className="px-0.5 text-small text-muted">
        <span id={id}>Show only</span>
      </div>
      {kinds.map(([kind, name]) =>
        options[kind].length > 1 || only[kind].size > 0 ? (
          <div key={kind} role="group" aria-label={name} className="flex flex-wrap gap-1.5">
            {options[kind].map((option) => (
              <Toggle
                key={option.value}
                pressed={only[kind].has(option.value)}
                onPressedChange={() => toggle(kind, option.value)}
                className={cx(
                  "inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-transparent bg-control px-2.5",
                  "text-small transition-colors select-none hover:bg-control-hover",
                  "data-pressed:border-accent data-pressed:bg-chosen",
                  inlineIcon,
                )}
              >
                {option.icon}
                <bdi className="min-w-0 truncate">{option.name}</bdi>
              </Toggle>
            ))}
          </div>
        ) : null,
      )}
      <SwitchRow
        name="Unread and waiting"
        detail="What needs you always shows"
        checked={only.waiting}
        onCheckedChange={setWaiting}
      />
    </div>
  );
}
