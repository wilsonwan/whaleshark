import { expect, test } from "vite-plus/test";
import { isToolOf } from "./RunsOnHub";

test.each([
  ["mcp__hub-tickets__look_up", true],
  ["hub-tickets.look_up", true],
  ["hub-tickets/look_up", true],
  ["mcp__hub-tickets-two__look_up", false],
  ["mcp__tickets__look_up", false],
  ["Read hub-tickets.md", false],
  ["hub-tickets", false],
])("%s is a tool of hub-tickets: %s", (tool, expected) => {
  expect(isToolOf(tool, "hub-tickets")).toBe(expected);
});
