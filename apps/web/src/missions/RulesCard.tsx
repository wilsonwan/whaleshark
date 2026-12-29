import { missionLimits } from "@whaleshark/protocol";
import { memo, useMemo } from "react";
import { parseMarkdown, type Block, type Inline } from "../markdown";
import { Revealed } from "../ui/Revealed";

const shownLength = 400;

const inlineText = (nodes: readonly Inline[]): string =>
  nodes
    .map((node) => {
      if ("children" in node) return inlineText(node.children);
      if ("value" in node) return node.value;
      return "text" in node ? node.text : " ";
    })
    .join("");

function blockText(block: Block): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlineText(block.children);
    case "list":
      return block.items.map(({ children }) => plainText(children)).join(" ");
    case "blockquote":
      return plainText(block.children);
    case "table":
      return [block.head, ...block.rows].flat().map(inlineText).join(" ");
    case "code":
      return block.text;
    case "rule":
      return "";
  }
}

const plainText = (blocks: readonly Block[]) => blocks.map(blockText).filter(Boolean).join(" ");

/** The beginning of the rules, as a button that opens them. */
export const RulesCard = memo(function RulesCard({
  rules,
  onOpen,
}: {
  rules: string;
  onOpen: () => void;
}) {
  const words = useMemo(
    () => plainText(parseMarkdown(rules.slice(0, missionLimits.rules))).replace(/\s+/g, " "),
    [rules],
  );
  return (
    <button
      type="button"
      data-rules-card
      className="flex min-w-0 flex-col gap-0.5 rounded-card border border-line px-3.5 py-2.5 text-left transition-colors hover:bg-hover"
      onClick={onOpen}
    >
      <span className="text-ui font-medium">Rules</span>
      <span className="line-clamp-2 text-small text-muted wrap-anywhere">
        {words.trim() ? (
          <bdi>
            <Revealed text={words.trim().slice(0, shownLength)} />
          </bdi>
        ) : (
          "Write here how the project should work."
        )}
      </span>
    </button>
  );
});
