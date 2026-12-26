import { encodeMessage, methods } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { changedFiles, filesEndpoint } from "./forge-github-files.ts";
import { detail, issue } from "./forge-read-test-support.ts";
import { redact } from "./forge-run.ts";
import { repository, standIn, token } from "./forge-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const path = "{branch}/x";
const row = {
  filename: path,
  status: "renamed",
  previous_filename: "-rf",
  additions: 1,
  deletions: 1,
  patch: "@@ -1 +1 @@\n-old\n+new",
};
const page = Array.from({ length: 100 }, (_, i) => ({ ...row, filename: "f" + i }));
const endpoint = (n: number) => "repos/acme/widget/pulls/42/files?per_page=100&page=" + n;
const total = (changedFiles: number) =>
  detail({ __typename: "PullRequest", number: 42, changedFiles });

test.each(["ghſ_notes.txt", "ghp_K"])("file paths follow the forge redactor for %s", (name) => {
  const clean = redact(name) === name;
  const result = changedFiles([{ ...row, filename: name, previous_filename: "old/" + name }], 1, 1);
  expect(result.unreadable).toBe(clean ? 0 : 1);
  expect(result.items.map(({ path, oldPath }) => [path, oldPath])).toEqual(
    clean ? [[name, "old/" + name]] : [],
  );
  expect(
    methods["forge.fileDiff"].params.safeParse({ target: { project: "p" }, number: 42, path: name })
      .success,
  ).toBe(clean);
});

test("page positions include unreadable rows, preserve exact paths and ignore patches", async () => {
  const gh = standIn(root);
  const valid = [
    row,
    { ...row, status: "removed" },
    { ...row, status: "copied" },
    { ...row, status: "changed" },
    { ...row, status: "added", binary: true, patch: null },
    { ...row, status: "modified", filename: "-rf" },
  ];
  const skipped = [
    null,
    0,
    {},
    { ...row, filename: "a\nb" },
    { ...row, filename: token },
    { ...row, previous_filename: null },
    { ...row, previous_filename: "a/../b" },
    { ...row, previous_filename: token },
    { ...row, previous_filename: "🌊".repeat(1024) + "x" },
    { ...row, additions: -1 },
    { ...row, deletions: 2 ** 53 },
    { ...row, status: "unknown" },
  ];
  const json = [...valid, ...skipped, ...page.slice(valid.length + skipped.length)];
  gh.answer({}, { ChangedFiles: total(5000), [endpoint(1)]: { json } });
  const result = await gh.forge.listChangedFiles(repository, 42, null, gh.request());
  expect(result).toMatchObject({ next: "2", unreadable: skipped.length, filesCapped: true });
  expect(result.items).toHaveLength(100 - skipped.length);
  expect(result.items.slice(0, valid.length).map(({ change }) => change)).toEqual([
    "renamed",
    "deleted",
    "added",
    "modified",
    "added",
    "modified",
  ]);
  expect(result.items[0]).toEqual({
    path,
    oldPath: "-rf",
    change: "renamed",
    binary: false,
    additions: 1,
    deletions: 1,
  });
  expect(result.items[1]).not.toHaveProperty("oldPath");
  expect(result.items[4]!.binary).toBe(true);
  expect(gh.api()).toHaveLength(2);
  expect(gh.api()[0]!.input).not.toMatch(/patch|comments|commits|reviews/i);
  expect(gh.api()[1]!.args[1]).toBe(endpoint(1));
  expect(
    changedFiles(
      [
        {
          ...row,
          get patch(): never {
            throw Error("read patch");
          },
        },
      ],
      1,
      1,
    ).items,
  ).toHaveLength(1);
});

test("the last page is reachable at 3,000 files and capped only above it", async () => {
  const gh = standIn(root);
  gh.answer({ json: page }, { ChangedFiles: [total(3000), total(3001), total(0), detail(issue)] });
  for (const count of [3000, 3001]) {
    for (let index = 1; index <= 30; index++) {
      const value = changedFiles(page, index, count);
      expect(value.filesCapped).toBe(count > 3000);
      expect(value.next).toBe(index === 30 ? null : String(index + 1));
    }
    const result = await gh.forge.listChangedFiles(repository, 42, "30", gh.request());
    expect(result).toMatchObject({ filesCapped: count > 3000, next: null });
    expect(gh.api().at(-1)!.args[1]).toBe(endpoint(30));
  }
  for (const index of [0, 1.5, 31]) expect(() => filesEndpoint("r", 42, index)).toThrow();
  expect((await gh.forge.listChangedFiles(repository, 42, null, gh.request())).items).toEqual([]);
  await expect(gh.forge.listChangedFiles(repository, 42, null, gh.request())).rejects.toMatchObject(
    { code: "not_found" },
  );
  expect(gh.api()).toHaveLength(6);
});

test("one hundred escaped path pairs fit the result and frame budgets", async () => {
  const gh = standIn(root);
  const max = Number.MAX_SAFE_INTEGER;
  const file = {
    ...row,
    filename: '"'.repeat(4092) + "🌊",
    previous_filename: "\\".repeat(4096),
    additions: max,
    deletions: max,
  };
  gh.answer({ json: Array(100).fill(file) }, { ChangedFiles: total(3001) });
  const result = methods["forge.changedFiles"].result.parse(
    await gh.forge.listChangedFiles(repository, 42, null, gh.request()),
  );
  expect(result.items).toHaveLength(100);
  result.next = "x".repeat(512);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(2 * 1024 * 1024);
  expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(16 * 1024 * 1024);
});

test("a diff stops on the matching current path without passing paths or placeholders to gh", async () => {
  const gh = standIn(root);
  gh.answer({ json: page }, { [endpoint(2)]: { json: [row] } });
  const read = (path: string) => gh.forge.readFileDiff(repository, 42, path, gh.request());
  expect(await read(path)).toMatchObject({
    shown: true,
    diff: { path, oldPath: "-rf", change: "renamed" },
  });
  for (const bad of ["-rf", "{branch}/X"])
    await expect(read(bad)).rejects.toMatchObject({ code: "not_found" });
  gh.answer({ json: [{ ...row, filename: "-rf", previous_filename: "old" }] });
  expect((await read("-rf")).shown).toBe(true);
  expect(gh.api().map(({ args }) => args[1])).toEqual([1, 2, 1, 2, 1, 2, 1].map(endpoint));
  for (const { args, input } of gh.api()) {
    expect(args).toEqual([
      "api",
      expect.stringMatching(/^repos\/acme\/widget\/pulls\/42\/files\?per_page=100&page=[12]$/),
      "--hostname",
      "github.com",
      "--include",
    ]);
    expect(input).toBe("");
  }
  expect(gh.logs).toHaveLength(8);
  for (const line of gh.logs)
    expect(line).toMatch(/^gh (version|readFileDiff) ended with ok after 0 ms$/);
});

test("a bad path is skipped without rewriting the path or another record", async () => {
  const gh = standIn(root);
  const bytes = Buffer.from(
    JSON.stringify([
      { ...row, filename: "?" },
      { ...row, filename: "�" },
    ]),
  );
  bytes[bytes.indexOf("?")] = 255;
  gh.answer({ status: 200, base64: bytes.toString("base64") }, { ChangedFiles: total(2) });
  const result = await gh.forge.listChangedFiles(repository, 42, null, gh.request());
  expect(result).toMatchObject({ unreadable: 1, items: [{ path: "�" }] });
});

test("the original deadline still applies on page two", async ({ onTestFinished }) => {
  const gh = standIn(root);
  onTestFinished(() => gh.controller.abort());
  gh.answer(
    { json: page },
    {
      [endpoint(1)]: { json: page, wait: "file" },
      [endpoint(2)]: { json: [row], wait: "forever" },
    },
  );
  const result = gh.forge.readFileDiff(repository, 42, path, gh.request());
  await gh.waitFor(1);
  gh.clock.advance(29999);
  gh.release();
  await gh.waitFor(2);
  gh.clock.advance(1);
  await expect(result).rejects.toMatchObject({ code: "timed_out" });
  expect(gh.api()).toHaveLength(2);
});

test("a missing patch is distinct from binary, incomplete, oversized, undecodable and failed reads", async () => {
  const gh = standIn(root);
  const bytes = Buffer.from(JSON.stringify([{ ...row, filename: "�", patch: "?" }]));
  bytes[bytes.indexOf("?")] = 255;
  gh.answer(
    {},
    {
      [endpoint(1)]: [
        { json: [{ ...row, patch: undefined }] },
        { json: [{ ...row, patch: "@@ -1 +1 @@\n-old" }] },
        { json: [{ ...row, binary: true }] },
        { json: [{ ...row, patch: "a".repeat(2 * 1024 * 1024) }] },
        { status: 200, base64: bytes.toString("base64") },
        { json: [{ ...row, deletions: -1 }] },
        { status: 403, code: 1 },
        { status: 200, json: [row], bytes: 4 * 1024 * 1024 },
      ],
    },
  );
  const read = (name = path) => gh.forge.readFileDiff(repository, 42, name, gh.request());
  for (const shown of ["unavailable", "unavailable", "binary", "too-large", "not-utf8"]) {
    const result = await read(shown === "not-utf8" ? "�" : path);
    const n = shown === "binary" ? null : 1;
    expect(result).toMatchObject({
      shown,
      added: n,
      removed: n,
      diff: { binary: true, linesOmitted: 0 },
    });
    expect(result.diff).not.toHaveProperty("hunks");
  }
  for (const code of ["forge_failed", "forge_no_permission", "too_large"])
    await expect(read()).rejects.toMatchObject({ code });
});

test("blob IDs survive paging and missing or malformed IDs leave files readable", () => {
  const blob = "d".repeat(40);
  const page = changedFiles([{ ...row, sha: blob }, row, { ...row, sha: "bad" }], 1, 3);
  expect(page.items.map((file) => file.blob)).toEqual([blob, undefined, undefined]);
});

test("only compare descendants, falling back to the pull patch for rewritten history or missing files", async () => {
  const gh = standIn(root);
  const range = { since: "a".repeat(40), head: "b".repeat(40) };
  const compare = "repos/acme/widget/compare/" + range.since + "..." + range.head;
  const files = [{ ...row, patch: "@@ -1 +1 @@\n-seen\n+new" }];
  gh.answer(
    { json: [row] },
    {
      [compare]: [
        { json: { status: "ahead", files } },
        { json: { status: "diverged", files } },
        { json: { status: "behind", files } },
        { status: 404, code: 1 },
        { json: { status: "ahead", files: [] } },
      ],
    },
  );
  const read = () => gh.forge.readFileDiff(repository, 42, path, gh.request(), range);
  expect((await read()).diff.hunks?.[0]?.lines[0]?.text).toBe("seen");
  for (const fallback of ["history", "history", "history", "unavailable"]) {
    const result = await read();
    expect(result.fallback).toBe(fallback);
    expect(result.diff.hunks?.[0]?.lines[0]?.text).toBe("old");
  }
});
