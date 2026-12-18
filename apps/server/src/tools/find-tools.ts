import { z } from "zod";
import { cutString } from "../item-size.ts";
import { Catalogue, defineTool, maxResultBytes, textInput, type ToolEntry } from "./catalogue.ts";

export const maxQueryLength = 200;
export const maxMatches = 8;
export const matchDescriptionLength = 200;

const nameWeight = 3;
const titleWeight = 2;
const descriptionWeight = 1;

export const noMatchText = "No tool matches the query, so none was loaded.";

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word !== ""),
  );
}

interface Searchable {
  entry: ToolEntry;
  name: Set<string>;
  title: Set<string>;
  description: Set<string>;
}

function score(query: ReadonlySet<string>, tool: Searchable): number {
  let total = 0;
  for (const word of query) {
    if (tool.name.has(word)) total += nameWeight;
    if (tool.title.has(word)) total += titleWeight;
    if (tool.description.has(word)) total += descriptionWeight;
  }
  return total;
}

function matchLine(entry: ToolEntry): string {
  return `${entry.name}: ${entry.title}. ${cutString(entry.description, matchDescriptionLength)}`;
}

/** The lines of the best matches, best first, that fit within the result limit. */
export function findMatches(
  query: string,
  tools: readonly ToolEntry[],
): { names: string[]; text: string } {
  const queryWords = words(query);
  const scored = tools
    .map((entry, order) => ({
      order,
      entry,
      score: score(queryWords, {
        entry,
        name: words(entry.name.replaceAll("_", " ")),
        title: words(entry.title),
        description: words(entry.description),
      }),
    }))
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, maxMatches);
  const names: string[] = [];
  let text = "";
  for (const { entry } of scored) {
    const next = text === "" ? matchLine(entry) : `${text}\n${matchLine(entry)}`;
    if (Buffer.byteLength(next) > maxResultBytes) break;
    text = next;
    names.push(entry.name);
  }
  return { names, text };
}

export const searchOnlyDescription = `All Whaleshark tools are already listed. Use this only to find a non-core tool by what it does. Returns up to ${maxMatches} matches, best first, with each tool's name, title and description.`;

function description(areas: readonly string[]): string {
  const known = areas.length === 0 ? "" : ` The catalogue has tools for: ${areas.join(", ")}.`;
  return `Finds Whaleshark tools that are not listed yet, by words of what you want to do, and loads them: each one returned joins your tool list and can be called at once.${known} Returns up to ${maxMatches} matches, best first, one per line: the tool's name, its title and what it does.`;
}

/** The catalogue served: `find_tools`, then the entries, with `find_tools` searching those outside the core. */
export function catalogueOf(entries: readonly ToolEntry[]): Catalogue {
  const searched = entries.filter((entry) => !entry.core);
  const areas = [...new Set(searched.map((entry) => entry.area))];
  const findTools = defineTool({
    name: "find_tools",
    title: "Find tools",
    description: description(areas),
    area: "tools",
    input: z.object({ query: textInput(maxQueryLength) }),
    core: true,
    askFirst: false,
    needsTurn: false,
    run: ({ input, load }) => {
      const { names, text } = findMatches(input.query, searched);
      if (names.length === 0) return { text: noMatchText };
      load(names);
      return { text };
    },
  });
  return new Catalogue([findTools, ...entries]);
}
