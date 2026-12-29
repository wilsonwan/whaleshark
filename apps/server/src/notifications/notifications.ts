import { randomUUID } from "node:crypto";
import {
  maxEntityIdLength,
  maxRequestKindLength,
  maxStandingNotifications,
  type Notification,
  type SessionEntity,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { GuestNotice } from "../guests/own-copy.ts";
import { subjectOf } from "../hub/notice.ts";
import { quote } from "../log.ts";
import type { SessionClock } from "../timeline.ts";
import type { ChangeNotice } from "./changes.ts";
import { notificationFor, scheduleNotificationFor } from "./rules.ts";

export interface NotificationSender {
  send(notification: Notification): void;
}

const sessionKey = (id: string) => "session " + id;
const scheduleKey = (id: string) => "schedule " + id;
/** A notification with its own words stands for so long, as nothing that happens later ends it. */
const spokenStandsMs = 24 * 60 * 60_000;

/**
  Watches the directory for changes that make or end a notification. The snapshot it returns holds
  the notifications still standing that `reads` takes, and `say` makes one that has its own words.
*/
export function observeNotifications(
  directory: Directory,
  clock: Pick<SessionClock, "now">,
  sender: NotificationSender,
  log: (line: string) => void,
  ownTurnEnded: (session: string) => boolean = () => false,
  personOnlyQuestion?: (session: string, request: string) => boolean,
) {
  const standing = new Map<string, Notification>();
  /** The questions of a coordinator that notifications are about, as no session has them open. */
  const asked = new Set<string>();
  const levelOf = ({ data: { mission } }: SessionEntity) =>
    mission && directory.get("mission", mission.id)?.data.notify;
  function make(key: string, about: string, notification: Notification, request: string) {
    standing.set(key, notification);
    if (standing.size > maxStandingNotifications) {
      standing.delete(standing.keys().next().value!);
    }
    const line = `notification ${notification.id} for ${about}, cause ${notification.cause}, request ${request}`;
    try {
      sender.send(notification);
    } catch {
      log(`Could not send ${line}`);
      return;
    }
    log(`Made ${line}`);
  }
  directory.observeSessions({
    log,
    removed(session) {
      standing.delete(sessionKey(session));
    },
    changed(previous, current) {
      const at = clock.now();
      const session = current.id;
      const key = sessionKey(session);
      const decision = notificationFor(
        previous,
        current,
        at,
        standing.get(key),
        ownTurnEnded(session),
        personOnlyQuestion,
        levelOf(current),
      );
      if (decision === undefined) return;
      const about = standing.get(key)?.request?.id;
      if (decision === "end" && about !== undefined && asked.has(about) && current.data.unread)
        return;
      standing.delete(key);
      if (decision === "end") return;
      const kind = decision.request ? quote(decision.request.kind, maxRequestKindLength) : "none";
      make(
        key,
        `session ${quote(session, maxEntityIdLength)}`,
        { id: randomUUID(), session, ...decision, at },
        kind,
      );
    },
    scheduleChanged(previous, current) {
      const decision = scheduleNotificationFor(previous, current);
      if (decision === undefined) return;
      const key = scheduleKey(current.id);
      standing.delete(key);
      if (decision === "end") return;
      make(
        key,
        `schedule ${current.id}`,
        { id: randomUUID(), schedule: current.id, ...decision, at: clock.now() },
        "none",
      );
    },
  });

  return {
    snapshot(reads: (notification: Notification) => boolean) {
      const oldest = clock.now() - spokenStandsMs;
      for (const [key, { session, schedule, at }] of standing)
        if ((session ?? schedule) === undefined && at < oldest) standing.delete(key);
      return { epoch: directory.epoch, notifications: [...standing.values()].filter(reads) };
    },
    /** Makes a notification that the state of the session does not show. */
    about(session: string, notice: Pick<Notification, "cause" | "request">) {
      const own = directory.get("session", session)?.data.request?.id;
      if (notice.request && notice.request.id !== own) asked.add(notice.request.id);
      make(
        sessionKey(session),
        `session ${quote(session, maxEntityIdLength)}`,
        { id: randomUUID(), session, ...notice, at: clock.now() },
        notice.request ? quote(notice.request.kind, maxRequestKindLength) : "none",
      );
    },
    standing: (session: string) => standing.get(sessionKey(session)),
    /** Takes away what stands about the sessions of a mission. */
    quiet(mission: string) {
      for (const [key, { session }] of standing)
        if (session && directory.get("session", session)?.data.mission?.id === mission)
          standing.delete(key);
    },
    answered(session: string, request: string) {
      asked.delete(request);
      if (standing.get(sessionKey(session))?.request?.id === request)
        standing.delete(sessionKey(session));
    },
    say(notice: GuestNotice | ChangeNotice) {
      make(
        subjectOf(notice),
        "guest" in notice ? "guests" : "a change",
        { id: randomUUID(), at: clock.now(), ...notice, request: null },
        "none",
      );
    },
  };
}
