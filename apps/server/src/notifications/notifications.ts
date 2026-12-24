import { randomUUID } from "node:crypto";
import {
  maxEntityIdLength,
  maxRequestKindLength,
  maxStandingNotifications,
  type Notification,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import { quote } from "../log.ts";
import type { SessionClock } from "../timeline.ts";
import { notificationFor, scheduleNotificationFor } from "./rules.ts";

export interface NotificationSender {
  send(notification: Notification): void;
}

const sessionKey = (id: string) => "session " + id;
const scheduleKey = (id: string) => "schedule " + id;
/** A notification about guests stands for so long, as nothing that happens later ends it. */
const guestStandsMs = 24 * 60 * 60_000;

/**
  Watches the directory for changes that make or end a notification. The snapshot it returns holds
  the notifications still standing that `reads` takes, and `guest` makes one about guests.
*/
export function observeNotifications(
  directory: Directory,
  clock: Pick<SessionClock, "now">,
  sender: NotificationSender,
  log: (line: string) => void,
) {
  const standing = new Map<string, Notification>();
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
      const decision = notificationFor(previous, current, at, standing.get(key));
      if (decision === undefined) return;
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
      const oldest = clock.now() - guestStandsMs;
      for (const [key, { guest, at }] of standing)
        if (guest !== undefined && at < oldest) standing.delete(key);
      return { epoch: directory.epoch, notifications: [...standing.values()].filter(reads) };
    },
    guest(notice: Pick<Notification, "guest" | "cause" | "title" | "text">) {
      make(
        `guest ${notice.guest}`,
        "guests",
        { id: randomUUID(), ...notice, request: null, at: clock.now() },
        "none",
      );
    },
  };
}
