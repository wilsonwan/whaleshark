import { expect, test } from "vite-plus/test";
import { maxMcpServerBytes, mcpSecretSchema, type McpDefinition } from "@whaleshark/protocol";
import { definition, fits, origin } from "./definition";
import { check, draft, type Draft } from "./draft";
import { sampleDirectory } from "./mock";
import { eligible } from "./Offers";
import { signInProblem } from "./Credentials";

const [command, http] = sampleDirectory().servers;
const valid = (patch: Partial<Draft>, server = command) =>
  check({ ...draft(server), ...patch }).review?.next;
const pair = (name: string, value: string | null = "") => ({ name, value });
test("names, commands and separate arguments use code point limits", () => {
  for (const name of ["a", "a".repeat(32), "a_1-"]) expect(valid({ name })).toBeDefined();
  for (const name of ["", "whaleshark", "1a", "_a", "A", "a".repeat(33)])
    expect(valid({ name })).toBeUndefined();
  for (const address of ["a", "/a/b", "🐋".repeat(1024)]) expect(valid({ address })).toBeDefined();
  for (const address of ["", ".", "..", "a/b", "a\n", "🐋".repeat(1025)])
    expect(valid({ address })).toBeUndefined();
  for (const args of [["  spaced  ", "a b", "🐋".repeat(4096)], Array<string>(64).fill("a")])
    expect(valid({ args })?.transport).toMatchObject({ args });
  for (const args of [[""], ["a\tb"], ["a".repeat(4097)], Array<string>(65).fill("a")])
    expect(valid({ args })).toBeUndefined();
});
test.each([
  ["command", 64, 32],
  ["http", 32, 16],
] as const)(
  "%s rejects excess fields, invalid keys and duplicates before constructing maps",
  (kind, plain, secret) => {
    const testFields = (...fields: Draft["fields"]) =>
      valid({ fields }, kind === "command" ? command : http);
    for (const [n, value] of [
      [plain, ""],
      [secret, null],
    ] as const) {
      const fields = Array.from({ length: n }, (_, i) => pair("k" + i, value));
      expect(testFields(...fields)).toBeDefined();
      expect(testFields(...fields, pair("extra", value))).toBeUndefined();
      expect(testFields(pair("k".repeat(128), value))).toBeDefined();
      for (const key of ["", "x y", "x".repeat(129)])
        expect(testFields(pair(key, value))).toBeUndefined();
      expect(testFields(pair("a", value), pair("a"))).toBeUndefined();
    }
    expect(testFields(pair("a", "🐋".repeat(4096)))).toBeDefined();
    expect(testFields(pair("a", "🐋".repeat(4097)))).toBeUndefined();
    expect(!!testFields(pair("A"), pair("a", null))).toBe(kind === "command");
    expect(!!testFields(pair("X-A"))).toBe(kind === "http");
  },
);
test("OAuth, manual client bytes, normalised URL length and effective port", () => {
  const url = "https://localhost/";
  const at = url.padEnd(2048, "a");
  expect(valid({ address: at }, http)).toBeDefined();
  for (const address of [
    at + "a",
    at.slice(0, -1) + "🐋",
    "http://other",
    "https://user@localhost/",
    "file:///tmp/",
  ])
    expect(valid({ address }, http)).toBeUndefined();
  expect(valid({ address: "HTTP://LOCALHOST:80/a/../b" }, http)?.transport).toMatchObject({
    url: "http://localhost/b",
  });
  expect(origin("https://LOCALHOST/")).toBe("https://localhost:443");
  expect(origin("http://[::1]/")).toBe("http://[::1]:80");
  expect(origin("https://localhost:445/")).toBe("https://localhost:445");
  expect(valid({ clientId: "🐋".repeat(256) }, http)).toBeDefined();
  expect(valid({ clientId: "🐋".repeat(256) + "a" }, http)).toBeUndefined();
  for (const oauth of [true, false])
    for (const value of [null, "plain"])
      expect(!!valid({ oauth, fields: [pair("aUtHoRization", value)] }, http)).toBe(
        !oauth && value === null,
      );
  const t = http!.transport;
  if (t.kind !== "http") throw Error();
  expect(signInProblem(t)).toBeUndefined();
  expect(signInProblem({ ...t, url: "http://localhost/" })).toMatch(/HTTPS/);
  expect(signInProblem({ ...t, secretHeaders: [{ name: "AUTHORIZATION", set: false }] })).toMatch(
    /Remove/,
  );
});
test("size includes UTF-8 JSON, the server id and both times", () => {
  const def = definition(command!);
  if (def.transport.kind !== "command") throw Error();
  const args = Array<string>(15).fill("🐋".repeat(1024));
  args.push("a");
  def.transport.args = args;
  const now = 1700000000000;
  const bytes = (value: McpDefinition) =>
    new TextEncoder().encode(
      JSON.stringify({ ...value, id: command!.id, createdAt: command!.createdAt, updatedAt: now }),
    ).length;
  args[15] = "a".repeat(maxMcpServerBytes - bytes(def) + 1);
  expect(bytes(def)).toBe(maxMcpServerBytes);
  expect(fits(def, command, now)).toBe(true);
  args[15] += "a";
  expect(fits(def, command, now)).toBe(false);
  expect(check({ ...draft(command), args }, command).errors.size).toBeTruthy();
});
test("edits send only changes and a complete transport with credential names", () => {
  const d = draft(command);
  expect(check(d, command).review).toBeUndefined();
  expect(check({ ...d, name: "new" }, command).review?.action.params).toEqual({
    id: "docs",
    name: "new",
  });
  expect(check({ ...d, args: ["  "] }, command).review?.action.params).toEqual({
    id: "docs",
    transport: { ...definition(command!).transport, args: ["  "] },
  });
});
test("missing startup and off are the same edit", () => {
  expect(check({ ...draft(command), startWithSession: false }, command).review).toBeUndefined();
  const result = check({ ...draft(command), startWithSession: true }, command);
  expect(result.review?.action.params).toEqual({
    id: "docs",
    transport: { ...definition(command!).transport, startWithSession: true },
  });
});

test("credential byte and control limits", () => {
  for (const value of ["a", "a\tb", "🐋".repeat(4096)])
    expect(mcpSecretSchema.safeParse(value).success).toBe(true);
  for (const value of ["", "\r", "x\n", "🐋".repeat(4096) + "a"])
    expect(mcpSecretSchema.safeParse(value).success).toBe(false);
});
test("Off overrides On, On overrides the default for every pair of scopes", () => {
  for (const enabled of [true, false])
    for (const project of [true, false, undefined])
      for (const agent of [true, false, undefined]) {
        const expected =
          project === undefined && agent === undefined
            ? enabled
            : project !== false && agent !== false;
        expect(eligible(enabled, project, agent)).toBe(expected);
        expect(eligible(enabled, project, agent, true)).toBe(false);
      }
});

test("the form refuses network commands before review", () => {
  for (const address of [
    "\\\\s\\share\\tool",
    "\\\\.\\UNC\\s\\share",
    "\\\\?\\C:\\..\\UNC\\s\\share",
  ]) {
    const result = check({ ...draft(command), address });
    expect(result.errors.address).toMatch(/network paths are not supported/);
    expect(result.review).toBeUndefined();
  }
  expect(valid({ address: "C:/Tools/notes.exe" })).toBeDefined();
});
