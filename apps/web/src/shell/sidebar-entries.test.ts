import { expect, test } from "vite-plus/test";
import { parseSidebarEntries } from "./sidebar-entries";

const all = [
  { id: "forge", shown: true },
  { id: "bots", shown: true },
  { id: "automations", shown: true },
];

test("with nothing stored, or something unreadable, every entry shows in the first order", () => {
  expect(parseSidebarEntries(null)).toEqual(all);
  expect(parseSidebarEntries("not json")).toEqual(all);
  expect(parseSidebarEntries('{"id":"bots"}')).toEqual(all);
});

test("keeps the stored order and hidden entries, and puts the ones it does not name after", () => {
  expect(
    parseSidebarEntries(
      JSON.stringify([
        { id: "automations", shown: false },
        { id: "unknown" },
        { id: "forge" },
        { id: "automations", shown: true },
        null,
      ]),
    ),
  ).toEqual([
    { id: "automations", shown: false },
    { id: "forge", shown: true },
    { id: "bots", shown: true },
  ]);
});
