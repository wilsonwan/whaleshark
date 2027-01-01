import { plainText } from "../git/paths";
import type { TimelineItem } from "../timeline/model";
import { changeSubject, toolSubject, toolVerb } from "../timeline/tools";
import { cut } from "../ui/cut";

const limit = 200;
const oneLine = (text: string) => cut(plainText(text.replace(/\s+/g, " ").trim()), limit);

/** What a running agent does now in one line, from its newest item. Null when there is none. */
export function activity(items: readonly TimelineItem[]): string | null {
  const item = items.at(-1);
  switch (item?.kind) {
    case "tool": {
      const { tool } = item;
      const subject =
        tool.kind === "edit"
          ? tool.changes.map((change) => changeSubject(change)).join(", ")
          : toolSubject(tool)
              .map((part) => part.text)
              .join("");
      return oneLine(`${toolVerb(tool, item.status)} ${subject}`);
    }
    case "thinking":
      return "Thinking";
    case "agent":
      return oneLine(item.text) || null;
    case "compaction":
      return item.status === "running" ? "Compacting the conversation" : null;
    case "subagent":
      return oneLine(`Subagent: ${item.description}`);
    default:
      return null;
  }
}

export type { SubagentItem } from "../timeline/model";
export { formatDuration } from "../timeline/tools";
