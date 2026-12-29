import type { ApprovalSubject, FileChange } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { ownToolName } from "./own-tools.ts";
import { askWords, ownApproval } from "./request-words.ts";

const asks = (subject: ApprovalSubject, title = "Use a tool") => askWords({ subject, title });
const change = (path: string, kind: FileChange["change"] = "modified", oldPath?: string) => ({
  change: kind,
  path,
  ...(oldPath && { oldPath }),
  binary: false,
  hunks: [],
  linesOmitted: 0,
});
const edit = (...changes: FileChange[]) => asks({ kind: "edit", changes, changesOmitted: 0 });
const tool = (name: string, input: object | null = null, title?: string) =>
  asks({ kind: "tool", name, input: input && JSON.stringify(input) }, title);

test("a command has a sentence of the rules, or none, whatever the agent calls it", () => {
  expect(asks({ kind: "command", command: "npm install zod" })).toBe("Install the package zod?");
  const hidden = { kind: "command", command: "npm install zod; rm -rf /" } as const;
  expect(asks(hidden, "Install the package zod?")).toBe("Run this command?");
});

test("a yes that allows more than what is shown has no sentence about it", () => {
  const command = { kind: "command", command: "npm install zod" } as const;
  expect(askWords({ subject: command, title: "" }, { more: "Uses the network" })).toBe(
    "Run this command?",
  );
  const page = { kind: "tool", name: "WebFetch", input: null } as const;
  expect(askWords({ subject: page, title: "" }, { more: "Uses the network" })).toBe("Allow this?");
});

test("an edit names its file", () => {
  expect(edit(change("/srv/api/cart.ts"))).toBe("Edit cart.ts?");
  expect(edit(change("C:\\api\\new.ts", "added"))).toBe("Make new.ts?");
  expect(edit(change("old.ts", "deleted"))).toBe("Delete old.ts?");
  expect(edit(change("b.ts", "renamed", "a.ts"))).toBe("Rename a.ts to b.ts?");
  expect(edit(change("lib/a.ts", "renamed", "src/a.ts"))).toBe("Move a.ts?");
  expect(edit(change("a"), change("b"), change("c", "deleted"))).toBe("Edit 3 files?");
  expect(edit(change("a", "deleted"), change("b", "deleted"))).toBe("Delete 2 files?");
  expect(asks({ kind: "edit", changes: [change("a", "deleted")], changesOmitted: 1999 })).toBe(
    "Edit 2,000 files?",
  );
  expect(edit(change("cart\u202est.exe"))).toBe("Edit this file?");
  expect(edit(change("a\nb"))).toBe("Edit this file?");
});

test("a tool says what it does, in its own question when it has a good one", () => {
  expect(tool("Read", { file_path: "/srv/tax/prices.json" })).toBe("Read prices.json?");
  expect(tool("WebFetch", { url: "https://docs.example.com/a" })).toBe(
    "Open a page of docs.example.com?",
  );
  expect(tool("mcp__tracker__create_issue")).toBe("Use create_issue from tracker?");
  expect(tool("pull_request_merge", null, "Merge PR #42?")).toBe("Merge PR #42?");
  expect(tool("deploy", null, "Deploy\u200b?")).toBe("Use deploy?");
  expect(tool("de\nploy")).toBe("Use this tool?");
  expect(tool("Read", { file_path: 1 })).toBe("Read this file?");
});

const titles: Record<string, string> = {
  mission_start_session: "Start a thread",
  mission_follow_up: "Go on in a thread",
  schedule_create: "Create an automation",
  session_send: "Send a message to another session",
};
const longName =
  "The menu for every day of the week, with prices, pictures and what nobody can eat of it";
const secret = "s3cret-".repeat(12);
const threads: Record<string, string> = {
  menu: "Write the menu",
  long: longName,
  key: `Use ${secret}`,
  hidden: "Write\u202e the menu",
  money: "Costs $& and $1 “now”",
};
const own = (name: string, input: object | string | null) =>
  ownApproval(
    {
      kind: "tool",
      name,
      input: input === null || typeof input === "string" ? input : JSON.stringify(input),
    },
    {
      toolTitle: (tool) => (Object.hasOwn(titles, tool) ? titles[tool] : undefined),
      threadTitle: (id) => (Object.hasOwn(threads, id) ? threads[id] : undefined),
      scrub: (text) => text.replaceAll(secret, "[secret]"),
    },
  );
const ownAsks = (name: string, input: object | null = null) =>
  own("mcp__whaleshark__" + name, input)?.asks;

test.each([
  ["mission_start_session", { part: "menu", text: "Go" }, "Start the thread “Write the menu”?"],
  ["mission_start_session", { title: "Cups" }, "Start a new thread, “Cups”?"],
  [
    "mission_start_session",
    { title: "After [Write the menu](thread:menu)" },
    "Start a new thread, “After Write the menu”?",
  ],
  ["mission_start_session", { part: "gone", title: "Cups" }, "Start a thread?"],
  ["mission_start_session", { part: 1, title: "Cups" }, "Start a thread?"],
  ["mission_start_session", { title: "Cu\u200bps" }, "Start a thread?"],
  ["mission_start_session", { title: "Cups\nMugs" }, "Start a thread?"],
  ["mission_start_session", { part: "hidden" }, "Start a thread?"],
  ["mission_start_session", null, "Start a thread?"],
  ["mission_follow_up", { thread: "menu" }, "Write to the thread “Write the menu”?"],
  ["mission_follow_up", { thread: "money" }, "Write to the thread “Costs $& and $1 “now””?"],
  ["mission_follow_up", { thread: "gone" }, "Go on in a thread?"],
  ["mission_follow_up", { title: "Cups" }, "Go on in a thread?"],
  ["schedule_create", { title: "Cups", part: "menu" }, "Create an automation?"],
  ["session_send", { session: "menu" }, "Send a message to another session?"],
])("%s with %o is asked in plain words", (name, input, asked) => {
  expect(ownAsks(name, input)).toBe(asked);
});

test("a long name is cut in the question, and whole in the input", () => {
  const asked = own("whaleshark.mission_follow_up", { thread: "long", text: "Go" });
  expect(asked?.asks).toBe(`Write to the thread “${longName.slice(0, 79)}…”?`);
  expect(asked?.subject.input).toBe(JSON.stringify({ thread: longName, text: "Go" }));
  const title = "🐋".repeat(81);
  expect(ownAsks("mission_start_session", { title })).toBe(
    `Start a new thread, “${"🐋".repeat(79)}…”?`,
  );
});

test("a secret in a name is replaced before the name is cut", () => {
  const asked = own("whaleshark.mission_follow_up", { thread: "key" });
  expect(asked?.asks).toBe("Write to the thread “Use [secret]”?");
  expect(asked?.subject.input).toBe('{"thread":"Use [secret]"}');
  expect(ownAsks("mission_start_session", { title: `Use ${secret}` })).toBe(
    "Start a new thread, “Use [secret]”?",
  );
});

test("only the id gives way to the name in the input", () => {
  const name = "whaleshark.mission_follow_up";
  const written = String.raw`{"text":"menu \u200b \"thread\":\"menu\"","thread":"menu"}`;
  const shown = String.raw`{"text":"menu \u200b \"thread\":\"menu\"","thread":"Write the menu"}`;
  expect(own(name, written)?.subject).toEqual({ kind: "tool", name, input: shown });
  expect(own(name, '{ "thread": "menu" }')?.subject.input).toBe('{"thread":"Write the menu"}');
  for (const [tool, input] of [
    [name, { thread: "gone", part: "menu" }],
    ["whaleshark.mission_start_session", { title: "Cups", thread: "menu" }],
    ["whaleshark.session_send", { part: "menu", thread: "menu" }],
  ] as const)
    expect(own(tool, input)?.subject.input).toBe(JSON.stringify(input));
});

test("our own tools are found in the names that agents give them, and no others", () => {
  for (const before of [
    "mcp__whaleshark__",
    "whaleshark.",
    "whaleshark__",
    "whaleshark_",
    "whaleshark0123456789abcdef0123-",
  ]) {
    expect(ownToolName(before + "mission_follow_up")).toBe("mission_follow_up");
    expect(own(before + "mission_follow_up", { thread: "menu" })?.asks).toBe(
      "Write to the thread “Write the menu”?",
    );
    expect(own(before + "create_issue", null)).toBeUndefined();
    expect(own(before + "mission_follow_up_now", null)).toBeUndefined();
  }
  for (const name of [
    "mission_follow_up",
    "tracker.mission_follow_up",
    "mcp__tracker__mission_follow_up",
    "mcp__whaleshark-notes__mission_follow_up",
    "whaleshark-notes.mission_follow_up",
    "whaleshark-mission_follow_up",
    "whaleshark0123-mission_follow_up",
    "my_whaleshark.mission_follow_up",
  ])
    expect(own(name, { thread: "menu" }), name).toBeUndefined();
  expect(tool("mcp__whaleshark-notes__create_issue")).toBe(
    "Use create_issue from whaleshark-notes?",
  );
});

test("a message to another project is asked in the words of its title, however long", () => {
  const title = `Allow messages between this project and “${"Garden ".repeat(14)}”?`;
  const subject = { kind: "tool", name: "Message to “Garden”", input: "It is live." } as const;
  const message = { mission: "garden".padEnd(22, "_"), title: "Garden" };
  expect(askWords({ subject, title, message })).toBe(title);
});
