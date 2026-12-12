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
import { notificationFor } from "./rules.ts";

export interface NotificationSender {
  send(notification: Notification): void;
}

export function observeNotifications(
  directory: Directory,
  clock: Pick<SessionClock, "now">,
  sender: NotificationSender,
  log: (line: string) => void,
) {
  const standing = new Map<string, Notification>();
  directory.observeSessions({
    log,
    changed(previous, current) {
      const at = clock.now();
      const session = current.id;
      const decision = notificationFor(previous, current, at, standing.get(session));
      if (decision === undefined) return;
      standing.delete(session);
      if (decision === "end") return;

      const notification = { id: randomUUID(), session, ...decision, at };
      standing.set(session, notification);
      if (standing.size > maxStandingNotifications) {
        standing.delete(standing.keys().next().value!);
      }

      const kind = decision.request ? quote(decision.request.kind, maxRequestKindLength) : "none";
      const line = `notification ${notification.id} for session ${quote(session, maxEntityIdLength)}, cause ${decision.cause}, request ${kind}`;
      try {
        sender.send(notification);
      } catch {
        log(`Could not send ${line}`);
        return;
      }
      log(`Made ${line}`);
    },
  });

  return () => ({ epoch: directory.epoch, notifications: [...standing.values()] });
}
