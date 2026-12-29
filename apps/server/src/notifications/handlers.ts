import {
  changeNoticesFeature,
  guestNoticesFeature,
  type EventData,
  type Notification,
} from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { Handlers } from "../methods.ts";
import type { SessionClock } from "../timeline.ts";
import { observeNotifications, type NotificationSender } from "./notifications.ts";

type Listener = (data: EventData<"notifications.sent">) => void;

const automationFeature = "automation-notifications";

/** Whether a client with these features knows what the notification is about. */
const readsWith =
  (features: readonly string[] = []) =>
  ({ schedule, guest, change }: Notification) =>
    (schedule === undefined || features.includes(automationFeature)) &&
    (guest === undefined || features.includes(guestNoticesFeature)) &&
    (change === undefined || features.includes(changeNoticesFeature));

export function notificationHandlers(
  directory: Directory,
  clock: SessionClock,
  log: (line: string) => void,
  made: (notification: Notification) => void = () => {},
  ownTurnEnded?: (session: string) => boolean,
  answered?: (session: string, request: string) => void,
  personOnlyQuestion?: (session: string, request: string) => boolean,
  quieted?: (mission: string) => void,
): {
  handlers: Pick<Handlers, "notifications.subscribe">;
} & Pick<
  ReturnType<typeof observeNotifications>,
  "say" | "about" | "answered" | "standing" | "quiet"
> {
  const listeners = new Set<Listener>();
  const sender: NotificationSender = {
    send(notification) {
      const data = { epoch: directory.epoch, notification };
      for (const listener of listeners) listener(data);
      made(notification);
    },
  };
  const observed = observeNotifications(
    directory,
    clock,
    sender,
    log,
    ownTurnEnded,
    personOnlyQuestion,
  );
  return {
    say: (notice) => observed.say(notice),
    about: (session, notice) => observed.about(session, notice),
    answered(session, request) {
      observed.answered(session, request);
      answered?.(session, request);
    },
    standing: (session) => observed.standing(session),
    quiet(mission) {
      observed.quiet(mission);
      quieted?.(mission);
    },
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
