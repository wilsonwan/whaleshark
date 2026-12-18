import { expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";

const method = methods["sessions.moveToWorktree"];

test("branch length counts UTF-8 bytes, hint and session count code points", () => {
  const input = { session: "🐋".repeat(200), branch: "🐋".repeat(50), hint: "🐋".repeat(500) };
  expect(method.params.parse(input)).toEqual(input);
  for (const key of ["session", "branch", "hint"] as const)
    expect(method.params.safeParse({ ...input, [key]: input[key] + "a" }).success).toBe(false);
  for (const key of ["session", "branch"])
    expect(method.params.safeParse({ ...input, [key]: "" }).success).toBe(false);
});

test("two escaped path lists, skipped copies and the session stay in one reply", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const paths = Array<string>(20).fill("\u0001".repeat(4096));
  const listed = { count: max, paths };
  const example = methodExamples["sessions.moveToWorktree"].result[0] as object;
  const result = method.result.parse({
    ...example,
    left: listed,
    submodules: listed,
    moved: { paths: max, untrackedBytes: max },
    copied: {
      files: max,
      bytes: max,
      skippedCount: max,
      limit: null,
      skipped: paths.map((path) => ({ path, reason: "exists" })),
    },
  });
  expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(maxFrameLength);
  for (const paths of [-1, 0.5, max + 1])
    expect(
      method.result.safeParse({ ...result, moved: { paths, untrackedBytes: 0 } }).success,
    ).toBe(false);
  for (const left of [
    { count: 21, paths: [...paths, "extra"] },
    { count: 1, paths: ["a".repeat(4097)] },
  ])
    expect(method.result.safeParse({ ...result, left }).success).toBe(false);
});
