import type { Block, Inline } from "./parse";

function linksIn(nodes: readonly Inline[]): string[] {
  return nodes.flatMap((node) => {
    if (node.type === "thread") return [node.id];
    return "children" in node ? linksIn(node.children) : [];
  });
}

/** The threads that an entry links to. The entries of a list inside it are not part of it. */
function threadsIn(blocks: readonly Block[]): string[] {
  return blocks.flatMap((block) => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return linksIn(block.children);
      case "blockquote":
        return threadsIn(block.children);
      case "table":
        return [block.head, ...block.rows].flatMap((row) => row.flatMap(linksIn));
      default:
        return [];
    }
  });
}

/** Whether a link to a thread comes first. Bold words may stand before it, such as "Done:". */
function startsWithThread(nodes: readonly Inline[]): boolean {
  let isAfterBold = false;
  for (const node of nodes) {
    if (node.type === "thread") return true;
    if (node.type === "strong") {
      if (startsWithThread(node.children)) return true;
      isAfterBold = true;
    } else if (node.type !== "text" || !(isAfterBold ? /^[\s:.–—-]*$/ : /^\s*$/).test(node.value)) {
      return false;
    }
  }
  return false;
}

/** The thread that an entry of a list is about, if it is about exactly one. */
export function threadOfEntry(blocks: readonly Block[]): string | undefined {
  const [first] = blocks;
  if (first?.type !== "paragraph" || !startsWithThread(first.children)) return undefined;
  const threads = new Set(threadsIn(blocks));
  return threads.size === 1 ? threads.values().next().value : undefined;
}
