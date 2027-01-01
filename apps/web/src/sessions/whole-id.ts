import { entityIdSchema, type SideChat, type SideChatSummary } from "@whaleshark/protocol";
import { validMachine } from "../desktop/server";
import type { TimelineItem, TimelinePage } from "../timeline/model";
import type { Project, Session } from "./model";

export const missingMachine = "That connection is no longer in the list.";

export function splitId(whole: string) {
  const slash = whole.indexOf("/");
  if (slash !== 5 && slash !== 12) return;
  const machine = whole.slice(0, slash);
  const id = whole.slice(slash + 1);
  if (validMachine(machine) && entityIdSchema.safeParse(id).success) return { machine, id };
}

export function translated(machine: string) {
  const key = (id: string) => machine + "/" + id;
  const projects = new WeakMap<Project, Project>();
  const sessions = new WeakMap<Session, Session>();
  function project(row: Project) {
    const saved = projects.get(row);
    if (saved) return saved;
    const next = { ...row, machine, id: key(row.id) };
    projects.set(row, next);
    return next;
  }
  function session(row: Session) {
    const saved = sessions.get(row);
    if (saved) return saved;
    const next = {
      ...row,
      machine,
      id: key(row.id),
      project: key(row.project),
      ...(row.parent && { parent: key(row.parent) }),
      ...(row.startedBy && { startedBy: key(row.startedBy) }),
    };
    sessions.set(row, next);
    return next;
  }
  const { sender, item } = translateSenders(key);
  function page(value: TimelinePage): TimelinePage {
    return { ...value, items: value.items.map(item) };
  }
  const sideChat = <T extends SideChat | SideChatSummary>(chat: T): T => ({
    ...chat,
    id: key(chat.id),
    session: key(chat.session),
  });
  return { key, project, session, sender, item, page, sideChat };
}

export function translateSenders(key: (id: string) => string) {
  function sender<T extends { from?: { session: string } }>(row: T): T {
    return row.from ? { ...row, from: { session: key(row.from.session) } } : row;
  }
  function item(row: TimelineItem): TimelineItem {
    if (row.kind === "subagent" && row.child) return { ...row, child: key(row.child) };
    if (row.kind === "request" && "answeredBy" in row && row.answeredBy)
      return { ...row, answeredBy: { session: key(row.answeredBy.session) } };
    return row.kind === "user" ? sender(row) : row;
  }
  return { sender, item };
}
