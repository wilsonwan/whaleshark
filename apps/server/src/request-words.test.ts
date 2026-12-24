import type { ApprovalSubject, FileChange } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { askWords } from "./request-words.ts";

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
