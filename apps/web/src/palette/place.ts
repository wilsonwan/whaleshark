import type { View } from "../history";

const everywhere = ["layout.sidebar", "appearance.switch", "forge.open", "settings.open"];

const session = [
  "session.new",
  "session.nextRequest",
  "layout.tools",
  "layout.bottom",
  "session.changes",
  "session.switchAgent",
  "session.restartAgent",
  "palette.snooze",
  "thread.resolve",
  "session.archive",
  "session.stop",
];

const newSession = [
  "palette.new-session",
  "session.nextRequest",
  "project.add",
  "files.go",
  "layout.bottom",
];

const forge = [
  "session.new",
  "forge.start",
  "forge.search",
  "forge.newIssue",
  "forge.comment",
  "forge.review",
  "forge.merge",
  "forge.refresh",
  "forge.external",
];

const mission = [
  "layout.tools",
  "layout.thread",
  "thread.previous",
  "thread.next",
  "thread.resolve",
];

const others = ["session.new", "session.nextRequest", "palette.automation", "project.add"];

function idsFor(view: View["kind"]) {
  switch (view) {
    case "session":
      return session;
    case "new":
      return newSession;
    case "forge":
      return forge;
    case "mission":
      return [...mission, ...others];
    default:
      return others;
  }
}

/** The few commands that fit the view, in the order shown. */
export function commandsFor<T extends { id: string }>(
  view: View["kind"],
  available: readonly T[],
  isInMission = false,
) {
  const byId = new Map(available.map((command) => [command.id, command]));
  return [...idsFor(view), ...(isInMission ? ["palette.mission"] : []), ...everywhere]
    .filter((id) => view !== "forge" || id !== "forge.open")
    .flatMap((id) => byId.get(id) ?? []);
}
