import { filesFindParamsSchema, linkedFileReadFeature } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { connectedState, fakeServer, result } from "../test/server";
import { appFailures, type Outcome } from "../sessions";
import { createMockSource } from "../sessions/mock";
import { session, project } from "../test/sessions";
import { sampleMatches } from "../sessions/mock-inputs";
import {
  createMockFilesSource,
  sampleFolder,
  sampleFilePaths,
  type SampleFolder,
} from "./mock-source";
import { createFilesServerSource } from "./server-source";
import { chooseFilesSource } from "./choose";

const options = { caseSensitive: false, regex: false };
function value<T>(outcome: Outcome<T>) {
  if (!outcome.ok) throw Error(outcome.failure.message);
  return outcome.value;
}

test("uses session paths, byte offsets and known versions, omitting the root and absent known", async () => {
  const fake = fakeServer(connectedState(1));
  const source = chooseFilesSource({ server: fake.server }, () => {
    throw Error();
  });
  const target = { session: "s1" };
  const calls = [
    source.list("s1"),
    source.list("s1", "dir"),
    source.read("s1", "a", 5),
    source.read("s1", "a", 0, "v"),
    source.find("s1", "x"),
    source.search("s1", "x", options),
    source.search("s1", "x", { regex: true, caseSensitive: true }, "dir"),
  ];
  expect(fake.requests.map(({ method, params }) => [method, params])).toEqual([
    ["files.list", { target }],
    ["files.list", { target, path: "dir" }],
    ["files.read", { target, path: "a", offset: 5 }],
    ["files.read", { target, path: "a", offset: 0, known: "v" }],
    ["files.find", { target, query: "x" }],
    ["files.search", { target, ...options, query: "x" }],
    ["files.search", { target, path: "dir", query: "x", caseSensitive: true, regex: true }],
  ]);
  for (const _ of calls) fake.reply(result({ path: "ok" }));
  for (const reply of await Promise.all(calls))
    expect(reply).toEqual({ ok: true, value: { path: "ok" } });
});
test("refresh sends a field that older filename searches ignore", async () => {
  const fake = fakeServer(connectedState(1));
  const source = createFilesServerSource(fake.server);
  const pending = source.find("s1", "retry", true);
  const params = { target: { session: "s1" }, query: "retry" };
  expect(fake.requests[0].params).toEqual({ ...params, refresh: true });
  const previous = filesFindParamsSchema.omit({ refresh: true });
  expect(previous.parse(fake.requests[0].params)).toEqual(params);
  fake.reply(result({ paths: [], complete: true }));
  expect((await pending).ok).toBe(true);
});

test("keeps failures and rejects excluded paths before making a request", async () => {
  const fake = fakeServer(connectedState(1));
  const source = createFilesServerSource(fake.server);
  for (const path of ["", "/a", "a/", "a//b", ".", "..", "x/.GiT/file", "a\0b", "😀".repeat(4097)])
    expect(await source.read("s", path, 0)).toMatchObject({ ok: false });
  expect(await source.search("s", "", options)).toMatchObject({ ok: false });
  expect(fake.requests).toHaveLength(0);
  for (const code of [
    "worktree_missing",
    "worktree_removed",
    "outside_folder",
    "files_busy",
    "superseded",
    "unknown_method",
  ]) {
    const pending = source.search("s", "a", options, "😀".repeat(4096));
    fake.reply({ outcome: "error", code, message: "server message" });
    expect(await pending).toEqual({
      ok: false,
      failure: {
        code,
        message:
          code === "unknown_method" ? "The server is too old to show files." : "server message",
      },
    });
  }
  const pending = source.list("s");
  fake.reply({ outcome: "failure", reason: "not_connected" });
  expect(await pending).toEqual({ ok: false, failure: { message: appFailures.not_connected } });
});
test("sample files cover mentions, Git rows, links and a cut folder", async () => {
  const files = chooseFilesSource({}, createMockFilesSource);
  for (const path of [
    ...sampleMatches(""),
    "src/session-name.ts",
    "src/config.ts",
    "assets/icon.png",
    "data/notes.txt",
  ])
    expect((await files.read("s", path, 0)).ok).toBe(true);
  expect(value(await files.list("s")).entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "temp.log", ignored: true }),
      expect.objectContaining({ name: "socket", kind: "other" }),
      ...["folder", "outside", "broken", "file"].map((to) =>
        expect.objectContaining({ link: expect.objectContaining({ to }) }),
      ),
    ]),
  );
  expect(value(await files.read("s", "guide", 0)).content).toEqual(
    value(await files.read("s", "docs/guide.md", 0)).content,
  );
  const folder = value(await files.list("s", "generated"));
  expect(folder).toMatchObject({ total: 6000, truncated: true, complete: true });
  expect(folder.entries).toHaveLength(5000);
});
test("the browser finder uses the same sample paths and caps its choices", async () => {
  const folder = sampleFolder();
  const sessions = createMockSource(
    { projects: [project("p1")], sessions: [session("s1")] },
    { filePaths: sampleFilePaths(folder) },
  );
  const find = async (query: string) =>
    value(await sessions.findFiles({ session: "s1" }, query)).paths;
  expect(await find("connect.ts")).toContain("src/lib/net/connect.ts");
  expect(await find("temp.log")).toEqual([]);
  expect(await find("generated")).toHaveLength(50);
  expect(await find("generated/5999.txt")).toEqual(["generated/5999.txt"]);
});

test("mock pages preserve UTF-8 and detect changes and failures", async () => {
  const prefix = "a".repeat(1048575);
  const data: SampleFolder = {
    a: { text: prefix + "😀" },
    b: { failure: { message: "Busy", code: "files_busy" } },
  };
  const source = createMockFilesSource(data);
  const first = value(await source.read("s", "a", 0));
  expect(first.next).toBe(prefix.length);
  expect(value(await source.read("s", "a", first.next!))).toMatchObject({
    next: null,
    content: { text: "😀" },
  });
  expect(value(await source.read("s", "a", 0, first.version)).content.kind).toBe("unchanged");
  data.a = { text: "changed" };
  expect(value(await source.read("s", "a", 0, first.version)).version).not.toBe(first.version);
  expect(await source.read("s", "b", 0)).toMatchObject({ failure: { code: "files_busy" } });
});
test("sample searches count matching lines, cut context and bound files and lines", async () => {
  const data: SampleFolder = {
    "dir/a": { text: "Ab.\nab.\nabx\n" + "x".repeat(450) + "ab." + "z".repeat(500) },
    b: { text: "ab." },
  };
  const files = createMockFilesSource(data);
  const literal = value(await files.search("s", "ab.", options, "dir"));
  expect(literal.files).toHaveLength(1);
  expect(literal.files[0].lines.map((l) => l.line)).toEqual([1, 2, 4]);
  expect(literal.files[0].lines[2]).toMatchObject({ cut: "both", column: 100, length: 3 });
  expect(literal.files[0].lines[2].text).toHaveLength(400);
  expect(
    value(await files.search("s", "^ab.", { regex: true, caseSensitive: true })).files[1].lines.map(
      (l) => [l.line, l.length],
    ),
  ).toEqual([
    [2, null],
    [3, null],
  ]);
  expect(await files.search("s", "[", { ...options, regex: true })).toMatchObject({
    failure: { code: "invalid_params" },
  });
  for (let i = 0; i < 501; i++) data[String(i)] = { text: "hello" };
  const many = value(await files.search("s", "hello", options));
  expect(many.complete).toBe(false);
  expect(many.files).toHaveLength(500);
  for (let i = 0; i < 21; i++) data[String(i)] = { text: "match\n".repeat(110) };
  const lines = value(await files.search("s", "match", options));
  expect(lines.complete).toBe(false);
  expect(lines.files).toHaveLength(20);
  expect(lines.files[0].lines).toHaveLength(100);
  expect(lines.files[0].more).toBe(10);
});

test("ties every linked page to the connection that offered the method", async () => {
  const fake = fakeServer(connectedState(1, undefined, [linkedFileReadFeature]));
  const files = createFilesServerSource(fake.server);
  const path = "/reports/run.txt";
  const read = () => files.read("s", path, 5, "v", "i");
  const pending = read();
  await Promise.resolve();
  expect(fake.requests[0]).toMatchObject({
    method: "files.readLinked",
    options: { connection: 1 },
    params: { session: "s", item: "i", path, offset: 5, known: "v" },
  });
  fake.reply(
    result({ version: "v", start: 5, size: 5, next: null, content: { kind: "unchanged" } }),
  );
  expect((await pending).ok).toBe(true);
  fake.setState(connectedState(2, undefined, []));
  expect((await read()).ok).toBe(false);
  expect(fake.requests).toHaveLength(0);
});
