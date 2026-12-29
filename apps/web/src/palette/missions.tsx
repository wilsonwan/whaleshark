import { ListFilter } from "lucide-react";
import { composerOf, focusComposer } from "../composer";
import { uncoverChat } from "../layout";
import { MissionIcon, type KnownMission, type KnownThread } from "../missions";
import {
  openMission,
  openSession,
  openThread,
  type SessionSource,
  shownAs,
  sinceText,
} from "../sessions";
import { closePalette } from "../shell";
import { FoundName } from "../ui/FoundName";
import type { Choice, ChoiceGroup, Step } from "./steps";

/** How many of the projects found can be searched in from the list. */
const waysIn = 3;

/** One project that the search is limited to, and what leads back out of it. */
export interface Within {
  machine: string;
  id: string;
  key: string;
  name: string;
  icon: string;
  color: string | undefined;
  from: { query: string; step: Step | null; key: string; expanded: ReadonlySet<string> };
}

export type MissionItem =
  | { kind: "mission"; mission: KnownMission; reason?: string | undefined; opens?: true }
  | { kind: "thread"; thread: KnownThread; reason?: string | undefined; isWithin?: true }
  | { kind: "within"; mission: KnownMission };

export function missionItemKey(item: MissionItem) {
  switch (item.kind) {
    case "mission":
      return "mission:" + item.mission.key;
    case "thread":
      return "thread:" + item.thread.key;
    case "within":
      return "within:" + item.mission.key;
  }
}

export function missionItemText(item: MissionItem) {
  switch (item.kind) {
    case "mission":
      return item.opens ? openText : item.mission.name;
    case "thread":
      return item.thread.name;
    case "within":
      return `Search in “${item.mission.name}”`;
  }
}

export const openText = "Open the project";

export const waysInto = (missions: readonly KnownMission[]) =>
  missions.slice(0, waysIn).map((mission) => ({ kind: "within" as const, mission }));

export function WayIn({ mission }: { mission: KnownMission }) {
  return (
    <>
      <ListFilter aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate">
        Search in “<FoundName text={mission.name} />”
      </span>
    </>
  );
}

/** Opens the chat of a project, with the focus in its message box when it has one. */
export function openFoundMission({ machine, id, chat, archivedAt }: KnownMission) {
  openMission(machine, id, uncoverChat);
  if (chat === null || archivedAt !== null) {
    closePalette({ focus: () => null });
    return;
  }
  focusComposer(chat);
  closePalette({ focus: () => composerOf(chat) });
}

/** Opens a thread where its session belongs, which is beside the chat of its project. */
export function openFoundThread(source: SessionSource, { mission, id, session }: KnownThread) {
  if (session) openSession(source, session);
  else openThread(mission.machine, mission.id, id);
  if (!session || shownAs(source, session.id) === "thread") {
    closePalette({ focus: () => null });
    return;
  }
  focusComposer(session.id);
  closePalette({ focus: () => composerOf(session.id) });
}

export function missionGroups(
  missions: readonly KnownMission[],
  enter: (mission: KnownMission, key: string) => void,
): ChoiceGroup[] {
  const choices = missions.map((mission): Choice => {
    const { key, name, icon, color, archivedAt, active } = mission;
    const age = sinceText(archivedAt ?? active, Date.now());
    return {
      key: "within:" + key,
      title: name,
      detail: archivedAt === null ? age : `Archived ${age}`,
      icon: <MissionIcon icon={icon} color={color} />,
      run: () => enter(mission, "within:" + key),
    };
  });
  return [{ value: "Projects", choices }];
}
