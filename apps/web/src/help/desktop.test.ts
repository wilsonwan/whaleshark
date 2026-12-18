import { expect, test } from "vite-plus/test";
import { readReleaseNotes } from "./desktop";

test("only a reply of the known shape and size is shown; anything else could not be read", async () => {
  const read = (reply: unknown) => readReleaseNotes({ read: async () => reply })!.read();
  expect(await read({ notes: "# Hi" })).toEqual({ notes: "# Hi" });
  expect(await read({ failure: "missing" })).toEqual({ failure: "missing" });
  for (const reply of [
    undefined,
    null,
    "text",
    {},
    { notes: 1 },
    { notes: "x".repeat(256 * 1024 + 1) },
    { failure: "other" },
  ])
    expect(await read(reply)).toEqual({ failure: "unreadable" });
  const failing = readReleaseNotes({ read: () => Promise.reject(new Error("gone")) })!;
  expect(await failing.read()).toEqual({ failure: "unreadable" });
  expect(readReleaseNotes({})).toBeUndefined();
  expect(readReleaseNotes(undefined)).toBeUndefined();
});
