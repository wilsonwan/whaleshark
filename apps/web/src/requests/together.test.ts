import { expect, test } from "vite-plus/test";
import { approvalRequest } from "../test/requests";
import { approvalChoices, type ApprovalDetails } from "./model";
import { countedButton } from "./reach";
import {
  closedTogether,
  endedTogetherWords,
  pathParts,
  sharedScopes,
  togetherTitle,
  waitingTogether,
  type PlacedApproval,
  type PlacedRequest,
} from "./together";

const { id: _, ...plain } = approvalRequest();
const reads = (path: string, fields: Partial<ApprovalDetails> = {}): ApprovalDetails => ({
  ...plain,
  subject: { kind: "tool", name: "Read", input: JSON.stringify({ file_path: path }) },
  reads: path,
  ...fields,
});
const edits = (...paths: string[]): ApprovalDetails => ({
  ...plain,
  subject: {
    kind: "edit",
    changes: paths.map((path) => ({ change: "modified", path, binary: false, hunks: [] })),
  },
  edits: true,
});
const open = (seq: number, details: ApprovalDetails): PlacedRequest => ({
  request: `r${seq}`,
  seq,
  rev: seq,
  details,
  outcome: "open",
});
const closed = (seq: number, rev: number, details: ApprovalDetails, allows = true) =>
  ({
    ...open(seq, details),
    rev,
    outcome: "answered",
    choice: { label: allows ? "Allow once" : "Deny", allows },
  }) as PlacedApproval;
const names = (group: readonly PlacedRequest[]) => group.map(({ request }) => request);

test("requests to read files that wait together are asked as one, and nothing else joins them", () => {
  const items = [
    open(1, reads("/a")),
    open(2, plain),
    open(3, edits("/b")),
    open(4, reads("/c")),
    closed(5, 6, reads("/d")),
    open(7, edits("/e")),
  ];
  expect(names(waitingTogether(items, "r1"))).toEqual(["r1", "r4"]);
  expect(names(waitingTogether(items, "r3"))).toEqual(["r3", "r7"]);
  expect(waitingTogether(items, "r2")).toEqual([]);
  expect(waitingTogether(items, "r5")).toEqual([]);
  expect(waitingTogether([open(1, reads("/a")), open(2, plain)], "r1")).toEqual([]);
});

test("commands are never asked as one", () => {
  expect(waitingTogether([open(1, plain), open(2, plain)], "r1")).toEqual([]);
});

test("a yes that allows more than the files keeps its own card", () => {
  const more = "Runs outside the sandbox";
  for (const wider of [reads("/b", { more }), { ...edits("/b"), more }]) {
    const other = wider.edits ? edits("/a") : reads("/a");
    expect(waitingTogether([open(1, other), open(2, wider)], "r1")).toEqual([]);
    expect(waitingTogether([open(1, wider), open(2, other)], "r1")).toEqual([]);
  }
});

test("a request joins only when one yes and one no fit all of them", () => {
  const other = approvalChoices([
    { id: "y", label: "Take it", allows: true },
    { id: "n", label: "Deny", allows: false },
  ]);
  const twoNo = approvalChoices([...plain.choices, { id: "stop", label: "Stop", allows: false }]);
  for (const choices of [other, twoNo])
    expect(
      waitingTogether([open(1, reads("/a")), open(2, reads("/b", { choices }))], "r1"),
    ).toEqual([]);
});

test("one yes reaches only as far as every request offers, with the choice of each", () => {
  const choices = (words: string) =>
    approvalChoices([
      { id: `once-${words}`, label: "Allow once", allows: true, reach: "once" },
      { id: `all-${words}`, label: "Always", allows: true, reach: "always", words },
      { id: "no", label: "Deny", allows: false },
    ]);
  const scopes = sharedScopes([
    reads("/a/1", { choices: choices("In a") }),
    reads("/b/2", { choices: choices("In b") }),
  ]);
  expect(scopes).toEqual([
    {
      words: "Only this time",
      button: "Allow",
      choices: ["once-In a", "once-In b"],
      lasts: false,
    },
  ]);
  expect(sharedScopes([reads("/a"), reads("/b")]).map(({ words }) => words)).toEqual([
    "Only this time",
    "For the rest of this session",
  ]);
});

test("only identical session rules can share an answer", () => {
  const read = (path: string, words: string, reason: string | null = null) =>
    reads(path, {
      reason,
      choices: approvalChoices([
        { id: "once", label: "Allow once", allows: true, reach: "once" },
        { id: path, label: "Allow for this session", allows: true, reach: "session", words },
        { id: "no", label: "Deny", allows: false },
      ]),
    });
  const first = read("src/a", "Read(src/**)");
  expect(sharedScopes([first, read("tests/b", "Read(tests/**)")]).map((s) => s.words)).toEqual([
    "Only this time",
  ]);
  expect(sharedScopes([first, read("src/b", "Read(src/**)")])[1]).toMatchObject({
    words: "For the rest of this session: Read(src/**)",
    choices: ["src/a", "src/b"],
  });
  const full = "The rules shown on this card";
  expect(sharedScopes([read("a", full, "Read(one)"), read("b", full, "Read(two)")])).toHaveLength(
    1,
  );
  expect(
    sharedScopes([read("a", "Allow for this session"), read("b", "Allow for this session")])[1]
      ?.words,
  ).toBe("For the rest of this session");
});

test("the question counts the files, and says outside only when all of them are", () => {
  const outside = { outside: true } as const;
  expect(togetherTitle([reads("/a", outside), reads("/b", outside)])).toBe(
    "Read 2 files outside the folder?",
  );
  expect(togetherTitle([reads("/a", outside), reads("b")])).toBe("Read 2 files?");
  expect(togetherTitle([edits("/a", "/b"), edits("/b", "/c")])).toBe("Edit 3 files?");
  expect(togetherTitle([edits("/a"), edits("/a")])).toBe("Edit this file?");
});

test("the button counts", () => {
  expect(["Allow", "Allow for now", "Always allow"].map((says) => countedButton(says, 2))).toEqual([
    "Allow 2",
    "Allow 2 for now",
    "Always allow 2",
  ]);
});

test("a path is a name and its folder", () => {
  expect(pathParts("/home/ada/zod.d.ts")).toEqual({ name: "zod.d.ts", folder: "/home/ada" });
  expect(pathParts("/hosts")).toEqual({ name: "hosts", folder: "/" });
  expect(pathParts("C:\\code\\a.ts")).toEqual({ name: "a.ts", folder: "C:\\code" });
  expect(pathParts("a.ts")).toEqual({ name: "a.ts", folder: "" });
  expect(pathParts("/home/")).toEqual({ name: "/home/", folder: "" });
});

test("closed requests that waited at the same time are one, and later ones are not", () => {
  const items = [
    closed(1, 5, reads("/a")),
    closed(2, 9, edits("/x")),
    closed(3, 6, reads("/b"), false),
    closed(4, 7, reads("/c")),
    closed(10, 11, reads("/d")),
    closed(12, 13, edits("/y")),
  ];
  const groups = closedTogether(items);
  expect(groups.map(names)).toEqual([["r1", "r3", "r4"]]);
  expect(endedTogetherWords(groups[0]!)).toBe("You allowed reading 2 files and denied 1");
});

test("one line says how all of them ended", () => {
  const ended = (outcome: "cancelled", seq: number) =>
    ({ ...open(seq, reads(`/${seq}`)), outcome }) as PlacedApproval;
  expect(endedTogetherWords([closed(1, 3, edits("/a")), closed(2, 4, edits("/b"))])).toBe(
    "You allowed editing 2 files",
  );
  const refused = closed(2, 4, reads("/b"), false);
  expect(
    endedTogetherWords([
      closed(1, 3, reads("/a"), false),
      { ...refused, instead: "Look in the docs" } as PlacedApproval,
    ]),
  ).toBe("You denied reading 2 files: “Look in the docs”");
  expect(endedTogetherWords([ended("cancelled", 1), ended("cancelled", 2)])).toBe(
    "The requests about reading 2 files ended without an answer",
  );
});
