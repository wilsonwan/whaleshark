import { readFileSync } from "node:fs";

import { expect, test, vi } from "vite-plus/test";
import { load } from "./repository-yaml.ts";
import { chosenPart, wslParts } from "./wsl-check.ts";

interface Step {
  uses?: string;
  run?: string;
  if?: string;
}

test("each part of the check of WSL is a step of its own, in order, and the system is always removed", () => {
  const { jobs } = load(readFileSync(".github/workflows/check.yml", "utf8")) as {
    jobs: { wsl: { steps: Step[] } };
  };
  const { steps } = jobs.wsl;
  const parts = Object.keys(wslParts);
  expect(steps.slice(-parts.length)).toEqual(
    parts.map((part) => ({
      run: `pnpm test:wsl ${part}`,
      ...(part === "remove-system" ? { if: "always()" } : {}),
    })),
  );
  expect(steps.slice(0, -parts.length).every(({ uses }) => uses)).toBe(true);
});

test("one part runs, and a part that is missing or unknown is refused", () => {
  const parts = { first: vi.fn(), second: vi.fn() };
  chosenPart(["second"], parts)();
  expect(parts.first).not.toHaveBeenCalled();
  expect(parts.second).toHaveBeenCalledOnce();
  for (const args of [[], ["third"], ["toString"], ["first", "second"]])
    expect(() => chosenPart(args, parts)).toThrow(
      "Name one part of the check of WSL: first, second.",
    );
});
