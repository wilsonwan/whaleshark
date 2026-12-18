import type { Notification } from "@whaleshark/protocol";
import { plainText } from "../git/paths";

export type Kind = "approval" | "question" | "finished" | "failed" | "automation";
export type Setting = "off" | "quiet" | "sound" | "quiet-away";
export const defaults: Record<Kind, Setting> = {
  approval: "sound",
  question: "sound",
  finished: "quiet-away",
  failed: "sound",
  automation: "sound",
};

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
  settings = defaults,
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

export function lines(title: string, words: string, machine: string, project: string) {
  return {
    title: shorten(visible(title || "New session", 100), 100),
    body: shorten(`${words} · ${visible(machine, 200)} · ${visible(project, 200)}`, 200),
  };
}

export function automationLines(name: string | undefined, words: string, machine: string) {
  return {
    title: shorten(visible(name || "An automation", 100), 100),
    body: shorten(`${words} · ${visible(machine, 200)}`, 200),
  };
}
