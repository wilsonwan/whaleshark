import { missionLimits } from "@whaleshark/protocol";
import { Plus } from "lucide-react";
import { useState } from "react";
import { useSavedSetting } from "../../saved-settings";
import type { Missions } from "../../sessions";
import { ChoiceList, type ChoiceRow } from "../ChoiceList";
import { isNamedLike } from "../arrange";
import { MissionIcon } from "../Icon";
import { inListOrder } from "../sidebar-rows";
import { useProjects } from "../use";
import { isPaused } from "../words";

/** Where a session is to go. Without an id it is a project that is still to be made. */
export interface Destination {
  id?: string;
  title: string;
}

/** The projects of one computer that a session can move into, and a new one from what is typed. */
export function ProjectChoice({
  machine,
  store,
  onChoose,
}: {
  machine: string;
  store: Missions;
  onChoose: (into: Destination) => void;
}) {
  const [text, setText] = useState("");
  const [order] = useSavedSetting("sidebar.projectOrder");
  const projects = inListOrder(
    useProjects().projects.filter((project) => project.machine === machine),
    order,
  );
  const canMake = store.snapshot().takesOnlyNames;
  const typed = text.trim();
  const found = typed ? projects.filter(({ data }) => isNamedLike(data.title, typed)) : projects;
  const isNew = canMake && typed !== "" && !projects.some(({ data }) => data.title === typed);
  const isLong = Array.from(typed).length > missionLimits.title;
  const rows = [
    ...found.map(({ id, data }): ChoiceRow => {
      const paused = isPaused(data);
      return {
        key: id,
        icon: <MissionIcon icon={data.icon} color={data.color} />,
        title: data.title,
        ...(paused && { detail: "Paused. Resume it first.", disabled: true }),
        onChoose: () => onChoose({ id, title: data.title }),
      };
    }),
    ...(isNew
      ? [
          {
            key: "",
            icon: <Plus />,
            title: `Make “${typed}”`,
            ...(isLong && { detail: "The name is too long.", disabled: true }),
            onChoose: () => onChoose({ title: typed }),
          },
        ]
      : []),
  ];
  return (
    <ChoiceList label="Search or make a project" text={text} onText={setText} rows={rows}>
      {rows.length === 0 && (
        <p role="status" className="px-2.5 py-2 text-small text-muted">
          {projects.length > 0
            ? "No project has that name."
            : canMake
              ? "There is no project on this computer yet. Type a name to make one."
              : "There is no project on this computer yet."}
        </p>
      )}
    </ChoiceList>
  );
}
