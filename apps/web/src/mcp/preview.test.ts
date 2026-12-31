import { expect, test } from "vite-plus/test";
import { fitsReply, publicDefinition, scanned } from "./preview";
import { sampleDirectory } from "./mock";

test("a preview is all or nothing at scan, file, reason, id and row limits", () => {
  const row = {
    ...sampleDirectory().servers[0]!,
    agent: "sample",
    file: "🐋".repeat(255),
    id: "a".repeat(64),
  };
  const reason = { agent: "sample", file: row.file, reason: "🐋".repeat(160) };
  const found = Array.from({ length: 200 }, (_, i) => ({
    ...row,
    id: String(i).padStart(64, "a"),
  }));
  expect(scanned({ found })).toHaveLength(200);
  expect(scanned({ found: [row, reason] })).toHaveLength(2);
  for (const extra of [
    { ...reason, reason: reason.reason + "x" },
    { ...row, file: row.file + "x" },
    { ...row, id: "" },
    { ...row, id: row.id + "a" },
    { ...row, id: "a b" },
    { ...row, file: "" },
    { ...reason, reason: "" },
  ])
    expect(scanned({ found: [extra] })).toBeUndefined();
  expect(scanned({ found: [...found, row] })).toBeUndefined();
  expect(scanned({ found: [row, row] })).toBeUndefined();
  const huge = {
    ...row,
    transport: {
      kind: "command" as const,
      command: "tool",
      args: Array<string>(16).fill("x".repeat(4096)),
      env: {},
      secretEnv: [],
    },
  };
  expect(scanned({ found: [reason, huge] })).toBeUndefined();
  expect(publicDefinition(huge, true)).toBeUndefined();
});

test("only public fields, manual client id and declarations cross machines", () => {
  const transport = {
    kind: "http" as const,
    url: "https://EXAMPLE.org/a/../b",
    auth: "oauth" as const,
    clientId: "manual",
    clientSecretSet: true,
    headers: { Label: "a\tb" },
    secretHeaders: [{ name: "Key", set: true, value: "private" }],
    registration: "private",
    token: "private",
  };
  const row = { ...sampleDirectory().servers[1]!, transport };
  expect(publicDefinition(row, true)).toEqual({
    name: "tasks",
    enabled: false,
    transport: {
      kind: "http",
      url: "https://example.org/b",
      auth: "oauth",
      clientId: "manual",
      headers: { Label: "a\tb" },
      secretHeaders: ["Key"],
    },
  });
  expect(publicDefinition(row, false)?.transport).toMatchObject({
    headers: {},
    secretHeaders: ["Key", "Label"],
  });
});

test("the frame includes the reply envelope, UTF-8 text and kind byte", () => {
  const result = { files: [{ file: "🐋", reason: "Unavailable" }] };
  const bytes = new TextEncoder().encode(
    JSON.stringify({ type: "reply", id: Number.MAX_SAFE_INTEGER, result }),
  ).length;
  expect(fitsReply(result, bytes + 1)).toBe(true);
  expect(fitsReply(result, bytes)).toBe(false);
});

test("a command from a preview follows the input rule", () => {
  const transport = {
    kind: "command" as const,
    command: "\\\\s\\share\\tool",
    env: {},
    args: [],
    secretEnv: [],
  };
  expect(publicDefinition({ name: "notes", transport }, false)).toBeUndefined();
});
