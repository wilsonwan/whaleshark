import { expect, test } from "vite-plus/test";
import { commandsFor } from "./place";

const available = [
  "forge.open",
  "session.archive",
  "session.restartAgent",
  "session.new",
  "forge.search",
  "git.fetch",
].map((id) => ({ id }));
const ids = (view: Parameters<typeof commandsFor>[0]) =>
  commandsFor(view, available).map(({ id }) => id);

test("each view offers the few commands that fit it, and only those that are available", () => {
  expect(ids("session")).toEqual([
    "session.new",
    "session.restartAgent",
    "session.archive",
    "forge.open",
  ]);
  expect(ids("forge")).toEqual(["session.new", "forge.search"]);
  expect(ids("usage")).toEqual(["session.new", "forge.open"]);
});
