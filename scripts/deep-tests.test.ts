import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { failuresOf, runDeepTests, skippedIn, summaryOf } from "./deep-tests.ts";

const results = {
  testResults: [
    {
      name: "/repo/tests/a.deep.test.ts",
      status: "failed",
      assertionResults: [
        { fullName: "a flood ends", status: "failed" },
        { fullName: "a flood starts", status: "passed" },
      ],
    },
    { name: "/repo/tests/b.deep.test.ts", status: "failed", assertionResults: [] },
    { name: "/repo/tests/c.deep.test.ts", status: "passed", assertionResults: [] },
  ],
};

test("the list names each failed test, and a file that failed outside its tests", () => {
  expect(summaryOf(failuresOf(results, "/repo"), 1)).toBe(
    [
      "Failed: 2",
      "- tests/a.deep.test.ts: a flood ends",
      "- tests/b.deep.test.ts: failed outside its tests",
    ].join("\n"),
  );
});

test("tests that this computer cannot run are counted and do not pass as run", () => {
  const assertionResults = ["passed", "skipped", "pending"].map((status) => ({
    fullName: status,
    status,
  }));
  const some = {
    testResults: [{ name: "/repo/a.deep.test.ts", status: "passed", assertionResults }],
  };
  expect(summaryOf(failuresOf(some, "/repo"), 0, skippedIn(some))).toBe(
    "Skipped on this computer: 2\nEvery other test of the second group passed.",
  );
  expect(summaryOf([], 0)).toBe("Every test of the second group passed.");
});

test("the list comes last, the result is kept and nothing stays in the temporary folder", async () => {
  let folder = "";
  const printed: string[] = [];
  const exitCode = await runDeepTests(
    ["tests/a"],
    async (args, env = {}) => {
      folder = env.TMPDIR!;
      expect(readdirSync(tmpdir()).map((name) => join(tmpdir(), name))).toContain(folder);
      expect(args.at(-1)).toBe("tests/a");
      const output = args.find((arg) => arg.startsWith("--outputFile.json="))!;
      writeFileSync(output.slice("--outputFile.json=".length), JSON.stringify(results));
      return 1;
    },
    (text) => printed.push(text),
  );
  expect(exitCode).toBe(1);
  expect(printed.join("")).toContain("a flood ends");
  expect(existsSync(folder)).toBe(false);
});

test("a run that stops before it has results is no success", async () => {
  const printed: string[] = [];
  expect(
    await runDeepTests(
      [],
      () => Promise.resolve(130),
      (text) => printed.push(text),
    ),
  ).toBe(130);
  expect(printed.join("")).toContain("stopped with code 130");
});
