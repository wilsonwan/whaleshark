import { vi } from "vite-plus/test";
import type { Request } from "../requests/model";
import type { Project, RequestKind, Session, SessionState } from "../sessions/model";
import { requestOf } from "./requests";

/*
  Sessions and projects for tests, and a fixed clock. T0 is Wednesday 18 March 2026, 12:00,
  local time.
*/

export const minute = 60_000;
export const hour = 60 * minute;
export const day = 24 * hour;
export const T0 = new Date(2026, 2, 18, 12, 0).getTime();

/** Fakes the date and the minute clock's interval, and nothing Base UI or user-event waits on. */
export function useFakeClock(now = T0) {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now });
}

export function project(id: string, name = id, path = `/code/${id}`): Project {
  return { id, name, path };
}

type Fields = Partial<Omit<Session, "state" | "request">>;

export function session(
  id: string,
  fields: Fields & { state?: Exclude<SessionState, "needs-you"> } = {},
): Session {
  return {
    id,
    project: "p1",
    title: `Session ${id}`,
    state: "idle",
    unread: false,
    pinnedAt: null,
    snoozedUntil: null,
    archivedAt: null,
    lastActivity: T0 - minute,
    ...fields,
  } as Session;
}

/** A session that needs the user, with a request of the kind, whose id is the session's id and "-r". */
export function needing(
  id: string,
  kind: RequestKind = "approval",
  at = T0 - minute,
  fields: Fields = {},
  request: Request = requestOf(kind, `${id}-r`),
): Session {
  return { ...session(id, fields), state: "needs-you", request: { ...request, at } } as Session;
}
