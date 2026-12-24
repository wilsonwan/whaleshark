import { expect, test } from "vite-plus/test";
import { withExcerpts } from "./excerpts";

test("lines of a terminal go out in a fence that nothing in them can close", () => {
  const lines = (text: string) => ({ kind: "terminal", source: "Terminal 1", text }) as const;
  expect(withExcerpts([lines("$ ls\n  src")], "Why?")).toBe(
    "From Terminal 1:\n\n```\n$ ls\n  src\n```\n\nWhy?",
  );
  expect(withExcerpts([lines("a ```` b")], "")).toBe("From Terminal 1:\n\n`````\na ```` b\n`````");
});
