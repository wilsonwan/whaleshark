import type { EventData, Notification } from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { Handlers } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";
import { observeNotifications, type NotificationSender } from "./notifications.ts";

type Listener = (data: EventData<"notifications.sent">) => void;

const automationFeature = "automation-notifications";

export function notificationHandlers(
  directory: Directory,
  clock: SessionClock,
  log: (line: string) => void,
  made: (notification: Notification) => void = () => {},
): Pick<Handlers, "notifications.subscribe"> {
  const listeners = new Set<Listener>();
  const sender: NotificationSender = {
    send(notification) {
      const data = { epoch: directory.epoch, notification };
      for (const listener of listeners) listener(data);
      made(notification);
    },
  };
  const snapshot = observeNotifications(directory, clock, sender, log);
  return {
    "notifications.subscribe": (_, call) => {
      const automations = !!call.features?.includes(automationFeature);
      const listener: Listener = (data) => {
        if (automations || data.notification.schedule === undefined)
          call.sendEvent("notifications.sent", data);
      };
      listeners.add(listener);
      call.subscribe("notifications", () => listeners.delete(listener));
      return snapshot(automations);
    },
  };
}
