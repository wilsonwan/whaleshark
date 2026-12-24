import { expect, test } from "vite-plus/test";
import { parseSpeedArgs, playPairs } from "./speed-command.ts";

test("reads the question", () => {
  expect(parseSpeedArgs([])).toEqual({ against: undefined, repeats: 5 });
  expect(parseSpeedArgs(["--against", "origin/main"])).toEqual({
    against: "origin/main",
    repeats: 12,
  });
  expect(parseSpeedArgs(["--repeats", "20"])).toEqual({ against: undefined, repeats: 20 });
  expect(parseSpeedArgs(["--help"])).toBe("help");
  for (const wrong of [["--repeats", "0"], ["--repeats", "x"], ["--against="], ["--other"], ["x"]])
    expect(parseSpeedArgs(wrong), wrong.join(" ")).toHaveProperty("error");
});

test("runs the versions in turns, after one of each that does not count", async () => {
  const played: string[] = [];
  const pairs = await playPairs(
    { before: "a", now: "b" },
    3,
    async (folder) => {
      played.push(folder);
      return { [folder]: played.length };
    },
    () => {},
  );
  expect(played.join("")).toBe("ababbaab");
  expect(pairs).toEqual([
    { before: { a: 3 }, now: { b: 4 } },
    { before: { a: 6 }, now: { b: 5 } },
    { before: { a: 7 }, now: { b: 8 } },
  ]);
});
