import { guestNoticesFeature, type EventData, type Notification } from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { Handlers } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";
import { observeNotifications, type NotificationSender } from "./notifications.ts";

type Listener = (data: EventData<"notifications.sent">) => void;

const automationFeature = "automation-notifications";

/** Whether a client with these features knows what the notification is about. */
const readsWith =
  (features: readonly string[] = []) =>
  ({ schedule, guest }: Notification) =>
    (schedule === undefined || features.includes(automationFeature)) &&
    (guest === undefined || features.includes(guestNoticesFeature));

export function notificationHandlers(
  directory: Directory,
  clock: SessionClock,
  log: (line: string) => void,
  made: (notification: Notification) => void = () => {},
): {
  handlers: Pick<Handlers, "notifications.subscribe">;
  guest: ReturnType<typeof observeNotifications>["guest"];
} {
  const listeners = new Set<Listener>();
  const sender: NotificationSender = {
    send(notification) {
      const data = { epoch: directory.epoch, notification };
      for (const listener of listeners) listener(data);
      made(notification);
    },
  };
  const observed = observeNotifications(directory, clock, sender, log);
  return {
    guest: (notice) => observed.guest(notice),
    handlers: {
      "notifications.subscribe": (_, call) => {
        const reads = readsWith(call.features);
        const listener: Listener = (data) => {
          if (reads(data.notification)) call.sendEvent("notifications.sent", data);
        };
        listeners.add(listener);
        call.subscribe("notifications", () => listeners.delete(listener));
        return observed.snapshot(reads);
      },
    },
  };
}
