import { expect, test } from "vite-plus/test";
import { threadOfEntry } from "./entry-thread";
import { parseMarkdown } from "./parse";

const id = (name: string) => name.padEnd(22, "_");
const link = (name: string) => `[The ${name}](thread:${id(name)})`;

/** The threads that the entries of the first list are about. */
function threadsOf(text: string) {
  const list = parseMarkdown(text).find((block) => block.type === "list")!;
  return list.items.map((item) => threadOfEntry(item.children)?.replace(/_+$/, "") ?? null);
}

test.each<[string, string, (string | null)[]]>([
  ["begins with the link", `- ${link("till")} is ready.\n- ${link("shelf")}`, ["till", "shelf"]],
  [
    "has bold text before it",
    `- **Done:** ${link("till")}\n- **Two** — ${link("shelf")}`,
    ["till", "shelf"],
  ],
  ["has the link in bold", `1. **${link("till")}**: ready`, ["till"]],
  ["has a tick box", `- [x] ${link("till")}\n- [ ] ${link("shelf")}`, ["till", "shelf"]],
  ["names the same thread twice", `- ${link("till")}, see ${link("till")}`, ["till"]],
  ["names another thread too", `- ${link("till")} after ${link("shelf")}`, [null]],
  ["names another thread in a quote", `- ${link("till")}\n\n  > ${link("shelf")}`, [null]],
  ["begins with a word", `- See ${link("till")}`, [null]],
  ["has a word after the bold text", `- **Next** comes ${link("till")}`, [null]],
  ["has no thread", "- Nothing", [null]],
  ["holds entries about other threads", `- ${link("till")}\n  - ${link("shelf")}`, ["till"]],
  ["only holds entries", `- Shop\n  - ${link("shelf")}`, [null]],
])("an entry that %s", (_what, text, expected) => {
  expect(threadsOf(text)).toEqual(expected);
});
