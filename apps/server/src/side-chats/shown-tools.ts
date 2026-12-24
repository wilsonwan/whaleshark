import type { ItemContent, Tool } from "@whaleshark/protocol";

const ours = /^(?:mcp__whaleshark__|whaleshark[._])(\w+)$/;

function inputOf(text: string | null): Record<string, unknown> {
  try {
    const input: unknown = JSON.parse(text ?? "{}");
    return typeof input === "object" && input !== null ? { ...input } : {};
  } catch {
    return {};
  }
}

const textOf = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * The tool as a person reads it, for one of `names` however its agent spells it, and undefined for
 * any other tool.
 */
export function shownTool(tool: Tool, names: ReadonlySet<string>): Tool | undefined {
  if (tool.kind !== "other") return undefined;
  const name = ours.exec(tool.name)?.[1];
  if (name === undefined || !names.has(name)) return undefined;
  const input = inputOf(tool.input);
  const { output, outputTruncated } = tool;
  switch (name) {
    case "read_file":
      return textOf(input.path)
        ? { kind: "read", path: textOf(input.path), lines: null }
        : { ...tool, name: "Read a file", input: null };
    case "search_files":
    case "find_files":
      return textOf(input.query)
        ? {
            kind: "search",
            query: textOf(input.query),
            path: textOf(input.folder) || null,
            results: null,
            output,
            outputTruncated,
          }
        : { ...tool, name: "Search", input: null };
    default:
      return {
        ...tool,
        name: name === "list_folder" ? "List a folder" : "Show changes",
        summary: textOf(input.path) || null,
        input: null,
      };
  }
}

/** Whether the item shows that an agent did something a side chat may not do. */
export function brokeOut(content: ItemContent, names: ReadonlySet<string>): boolean {
  if (content.kind === "subagent") return true;
  if (content.kind !== "tool" || shownTool(content.tool, names)) return false;
  return content.status === "done";
}
