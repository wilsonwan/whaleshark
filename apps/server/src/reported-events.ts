import { itemContentSchema } from "@whaleshark/protocol";
import type { ReportedContent, AdapterEvent } from "./adapter.ts";

/** A step that the person's stop cut off, whatever the agent makes of its end. */
export function cutByStop(event: AdapterEvent): AdapterEvent {
  if (event.type !== "item-added" && event.type !== "item-changed") return event;
  const parsed = itemContentSchema.safeParse(event.content);
  if (!parsed.success || parsed.data.kind !== "tool") return event;
  const { status, tool } = parsed.data;
  const failed =
    status === "failed" || (status === "done" && tool.kind === "command" && tool.exitCode);
  return failed ? { ...event, content: { ...event.content, status: "cancelled" } } : event;
}

export const itemEvents: ReadonlySet<AdapterEvent["type"]> = new Set([
  "item-added",
  "item-changed",
  "text-appended",
]);

/** What an agent may still report about itself or an earlier turn after it was given a new one. */
export function besideTheTurn(event: AdapterEvent): boolean {
  switch (event.type) {
    case "background-files":
    case "pi-fast-refused":
    case "pi-status":
    case "commands":
    case "context":
    case "limits":
    case "prompt-suggestion":
      return true;
    case "usage":
      return event.late === true || event.totalsOnly === true;
    default:
      return false;
  }
}

const ownKinds: readonly unknown[] = ["agent", "thinking", "tool", "subagent"];

/** Whether an event shows that the agent has the message that began its turn. */
export const showsTaken = (event: AdapterEvent): boolean =>
  event.type === "turn-accepted" ||
  event.type === "message-taken" ||
  (event.type === "request" && !event.background) ||
  (event.type === "item-added" && ownKinds.includes(event.content.kind));

const readingTools: readonly unknown[] = ["read", "search", "fetch"];

export const mayChangeFiles = ({ kind, tool }: ReportedContent): boolean =>
  kind === "subagent" ||
  (kind === "tool" &&
    !(typeof tool === "object" && tool && "kind" in tool && readingTools.includes(tool.kind)));
