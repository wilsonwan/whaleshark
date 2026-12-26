import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { timelineItem } from "../sessions";
import { readerRows } from "./reader";

test("move lines keep their place in full and minimal views", () => {
  const moves = itemExamples
    .map((raw) => timelineItemSchema.parse(raw))
    .filter((item) => item.kind === "session-move")
    .map((item) => timelineItem(item));
  expect(moves).toHaveLength(2);
  for (const mode of ["Full", "Minimal"] as const)
    expect(readerRows(moves, mode, false)).toMatchObject(
      moves.map((item) => ({ kind: "entry", item })),
    );
});
