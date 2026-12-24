import { expect, test } from "vite-plus/test";
import { joinPieces } from "./pieces";

test("joins pieces with one space, none before punctuation, and drops empty ones", () => {
  expect(joinPieces(["Check it ", "", " again\n", ", please", "."])).toBe(
    "Check it again, please.",
  );
  expect(joinPieces([])).toBe("");
});
