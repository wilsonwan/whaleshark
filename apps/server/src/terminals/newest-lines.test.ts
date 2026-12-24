import { maxTerminalReadBytes, maxTerminalReadLines } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { newestLines } from "./newest-lines.ts";

test("what fits is given whole", () => {
  expect(newestLines([])).toEqual({ lines: [], cut: false });
  expect(newestLines(["one", "", "two"])).toEqual({ lines: ["one", "", "two"], cut: false });
});

test("the newest lines stay when there are too many or they are too large", () => {
  const many = Array.from({ length: maxTerminalReadLines + 2 }, (_, index) => `line ${index + 1}`);
  expect(newestLines(many)).toEqual({ lines: many.slice(2), cut: true });
  const half = "é".repeat(maxTerminalReadBytes / 4);
  expect(newestLines(["old", half, half])).toEqual({ lines: [half, half], cut: true });
});

test("a line that is too long alone keeps its end, without half a character", () => {
  const { lines, cut } = newestLines(["old", `${"🐋".repeat(maxTerminalReadBytes / 4)}end`]);
  expect(cut).toBe(true);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^🐋+end$/u);
  expect(Buffer.byteLength(lines[0]!)).toBeLessThanOrEqual(maxTerminalReadBytes);
});
