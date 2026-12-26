import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { timelineItem } from "../sessions";
import { readerRows } from "./reader";

test("move lines keep their place without a visible row", () => {
  const moves = itemExamples
    .map((raw) => timelineItemSchema.parse(raw))
    .filter((item) => item.kind === "session-move")
    .map((item) => timelineItem(item));
  expect(moves).toHaveLength(2);
  expect(readerRows(moves, "Full", false)).toEqual([]);
});
