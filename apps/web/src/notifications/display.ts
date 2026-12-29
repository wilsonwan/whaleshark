import type { Notification, SavedSettingValue } from "@whaleshark/protocol";
import { plainText } from "../git/paths";
import type { Asked } from "./asked";

export type Kind = "approval" | "question" | "finished" | "failed" | "automation";
export type Setting = SavedSettingValue<`notify.${Kind}`>;

function kindOf({ cause, request }: Notification): Kind | undefined {
  if (cause === "needs-you") return request?.kind === "question" ? "question" : "approval";
  if (cause === "finished" || cause === "failed") return cause;
  if (cause === "automation-failed") return "automation";
}

function words({ cause, request }: Notification) {
  if (cause === "finished") return "Finished";
  if (cause === "failed") return "Failed";
  if (cause === "automation-failed") return "Automation failed";
  switch (request?.kind) {
    case "approval":
      return "Needs you: Approval";
    case "question":
      return "Needs you: Question";
    case "trust":
      return "Needs you: Trust";
    case "secret":
      return "Needs you: Secret";
    default:
      return "Needs you";
  }
}

export function display(
  notification: Notification,
  focused: boolean,
  open: boolean,
  first: boolean,
  settings: Record<Kind, Setting>,
) {
  const kind = kindOf(notification);
  if (!kind || (focused && open)) return;
  const setting = settings[kind];
  if (setting === "off" || (setting === "quiet-away" && focused)) return;
  const needs = kind === "approval" || kind === "question";
  if (first && (!needs || focused)) return;
  return {
    words: words(notification),
    silent: first || setting !== "sound",
    urgency: needs ? ("normal" as const) : ("low" as const),
  };
}

export const shownAsIs = (text: string) => plainText(text) === text;

function visible(text: string, limit: number) {
  let prefix = "";
  let length = 0;
  for (const point of text) {
    prefix += point;
    if (++length > limit) break;
  }
  return plainText(prefix).replaceAll("\u2028", "[U+2028]").replaceAll("\u2029", "[U+2029]");
}

function shorten(text: string, limit: number) {
  const points = Array.from(text);
  return points.length <= limit ? text : points.slice(0, limit - 1).join("") + "…";
}

const askedLength = 140;

function saying({ text, more = "" }: Asked, length: number) {
  const limit = length - more.length;
  return shorten(visible(text, limit), limit) + more;
}

/** What a notification is about: a session, or the project that it works for. */
export interface Named {
  title: string;
  /** The title of the thread of the project, which the text begins with. */
  thread?: string;
}

/** Leaves the machine out when it is undefined. */
export function lines(
  { title, thread }: Named,
  said: string | Asked,
  machine: string | undefined,
  project: string,
) {
  const named = shorten(visible(title || "New session", 100), 100);
  const of = thread ? `${shorten(visible(thread, 60), 60)}: ` : "";
  const parts = [of + (typeof said === "string" ? said : saying(said, askedLength - of.length))];
  if (machine !== undefined) parts.push(visible(machine, 200));
  parts.push(visible(project, 200));
  return { title: named, body: shorten(parts.join(" · "), 200) };
}

export function automationLines(
  name: string | undefined,
  words: string,
  machine: string | undefined,
) {
  return {
    title: shorten(visible(name || "An automation", 100), 100),
    body: machine === undefined ? words : shorten(`${words} · ${visible(machine, 200)}`, 200),
  };
}

/** `machines`: every computer that tells the same. */
export function changeLines(
  { title = "", text = "", cause }: Notification,
  machines: readonly string[],
) {
  const [first = "", ...more] = machines.map((name) => visible(name, 60));
  const where = more.length > 2 ? `${first} and ${more.length} more` : [first, ...more].join(", ");
  const parts = [visible(text, 200), cause === "hub-changed" && text ? "" : where].filter(Boolean);
  return { title: shorten(visible(title, 100), 100), body: shorten(parts.join(" · "), 200) };
}

export function guestLines({ title = "", text = "" }: Notification, machine: string | undefined) {
  const parts = [visible(text, 200)].filter(Boolean);
  if (machine !== undefined) parts.push(visible(machine, 200));
  return { title: shorten(visible(title, 100), 100), body: shorten(parts.join(" · "), 200) };
}
