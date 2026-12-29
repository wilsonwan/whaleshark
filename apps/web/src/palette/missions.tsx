import { composerOf, focusComposer } from "../composer";
import { uncoverChat } from "../layout";
import type { KnownMission, KnownThread } from "../missions";
import { openMission, openSession, openThread, type SessionSource, shownAs } from "../sessions";
import { closePalette } from "../shell";

export type MissionItem =
  | { kind: "mission"; mission: KnownMission; reason?: string | undefined }
  | { kind: "thread"; thread: KnownThread; reason?: string | undefined };

export function missionItemKey(item: MissionItem) {
  switch (item.kind) {
    case "mission":
      return "mission:" + item.mission.key;
    case "thread":
      return "thread:" + item.thread.key;
  }
}

export function missionItemText(item: MissionItem) {
  switch (item.kind) {
    case "mission":
      return item.mission.name;
    case "thread":
      return item.thread.name;
  }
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
