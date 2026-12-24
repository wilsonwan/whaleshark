import { maxStandingNotifications, type Notification, type KnownEvent } from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop/server";

type Sent = Extract<KnownEvent, { name: "notifications.sent" }>["data"];
type Listener = (notification: Notification, first: boolean) => void;

/** The field that names what a notification is about. */
export const noticeField = ({ session, schedule, guest }: Notification) => {
  if (session !== undefined) return "session";
  if (schedule !== undefined) return "schedule";
  return guest !== undefined ? "guest" : "change";
};

/** What a notification is about: its session's id, or another id marked as what it is of. */
export function subjectOf(item: Notification): string {
  const field = noticeField(item);
  return field === "session" ? item.session! : `${field}:${item[field]}`;
}

export function receiveNotifications(
  request: () => Promise<RequestOutcome<"notifications.subscribe">>,
  hasSession: (id: string) => boolean,
  retryMs: number,
) {
  let listener: Listener | undefined;
  let directory: { connection: number; epoch: string } | undefined;
  let generation = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let unsupported = false;
  let requestedOnConnection = false;
  let live = false;
  let held: (Sent & { generation: number })[] = [];
  let epoch: string | undefined;
  const last = new Map<string, string>();
  const recent = new Set<string>();

  function cancel() {
    generation++;
    clearTimeout(retry);
    live = false;
    held = [];
  }

  function reset() {
    cancel();
    epoch = undefined;
    last.clear();
    recent.clear();
  }

  function handle(item: Notification, first: boolean, batch?: Set<string>) {
    const { id, session } = item;
    const subject = subjectOf(item);
    if (batch?.has(id) || recent.has(id) || last.get(subject) === id) return;
    batch?.add(id);
    recent.add(id);
    if (recent.size > maxStandingNotifications) recent.delete(recent.values().next().value!);
    if (session !== undefined && !hasSession(session)) return;
    last.set(subject, id);
    listener?.(item, first);
  }

  async function subscribe() {
    if (!listener || !directory || unsupported) return;
    const call = ++generation;
    const on = directory;
    const repeat = requestedOnConnection;
    requestedOnConnection = true;
    const reply = await request();
    if (call !== generation) return;
    if (reply.outcome === "error" && reply.code === "unknown_method") {
      unsupported = true;
      held = [];
      console.warn("The server does not support notifications.");
      return;
    }
    if (
      reply.outcome !== "result" ||
      reply.connection !== on.connection ||
      reply.result.epoch !== on.epoch
    ) {
      if (
        reply.outcome !== "failure" ||
        (reply.reason !== "connection_lost" && reply.reason !== "not_connected")
      ) {
        retry = setTimeout(() => void subscribe(), retryMs);
      }
      return;
    }

    const first = epoch !== on.epoch;
    if (first) {
      epoch = on.epoch;
      last.clear();
      recent.clear();
    }
    const seen = new Set([...last.values(), ...recent]);
    const standing = new Map<string, Notification>();
    for (const item of reply.result.notifications) {
      standing.set(subjectOf(item), item);
      handle(item, first, seen);
    }
    const pending = held.filter((event) => event.epoch === epoch);
    held = [];
    const positions = new Map<string, number>();
    for (const [index, { notification }] of pending.entries()) {
      if (!positions.has(notification.id)) positions.set(notification.id, index);
    }
    for (const [index, event] of pending.entries()) {
      const item = event.notification;
      const latest = standing.get(subjectOf(item));
      if (repeat && latest) {
        if (event.generation < call) continue;
        const position = positions.get(latest.id);
        if (position === undefined ? item.at < latest.at : index < position) continue;
      }
      handle(item, false, seen);
    }
    live = true;
  }

  return {
    listen(receive: Listener) {
      listener = receive;
      void subscribe();
      return () => {
        listener = undefined;
        reset();
      };
    },
    pause(disconnected: boolean) {
      cancel();
      directory = undefined;
      if (disconnected) {
        unsupported = false;
        requestedOnConnection = false;
      }
    },
    reset,
    forget(session: string) {
      last.delete(session);
    },
    ready(connection: number, epoch: string) {
      directory = { connection, epoch };
      void subscribe();
    },
    sent(event: Sent) {
      if (unsupported || (!listener && directory)) return;
      if (live) {
        if (event.epoch === epoch) handle(event.notification, false);
      } else {
        held.push({ ...event, generation });
        if (held.length > maxStandingNotifications) held.shift();
      }
    },
  };
}
