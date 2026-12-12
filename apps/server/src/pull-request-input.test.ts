import { expect, test } from "vite-plus/test";
import { proposalInput, type Comparison } from "./pull-request-input.ts";

const empty: Comparison = { files: [], total: 0, commits: [], more: false, cut: false };
function change(path: string, patch: string) {
  return { path, change: "A", read: async () => ({ counts: { added: 1, removed: 0 }, patch }) };
}
const point = "🐋";
function input(
  files: Comparison["files"],
  commits: Comparison["commits"] = [],
  request = "",
  branch = "topic",
) {
  return proposalInput(request, branch, "main", { ...empty, files, total: files.length, commits });
}

test("fixed headings separate the cleaned request, branch, commits, files and patches", async () => {
  const result = await input(
    [change("a\u007f", "+\u0001a\tb"), change("b", "+b")],
    [{ subject: "Fix\u0097", body: "why\ud800" }],
    "Help\tme\n\0",
    "topic\u001f",
  );
  expect(result).toEqual({
    text: "Request\nHelp\tme\n\nBranch\ntopic\nBase main\nCommits\nFix\nwhy�\nFiles\nA a +1 -0\nA b +1 -0\n\nPatch\n+a\tb\n+b",
    subjects: ["Fix"],
    cut: false,
    empty: false,
  });
});

test("each component accepts its final astral point and marks the next as cut", async () => {
  const exact = [2000, 590, 200, 1000, 300, 4000];
  function build(extra: number) {
    const [request, branch, subject, body, path, patch] = exact.map((count, i) =>
      point.repeat(count + Number(extra === i)),
    );
    return input([change(path, patch)], [{ subject, body }], request, branch);
  }
  const full = await build(-1);
  expect(full.cut).toBe(false);
  expect(full.text.split("\n")).toEqual([
    "Request",
    point.repeat(2000),
    "Branch",
    point.repeat(590),
    "Base main",
    "Commits",
    point.repeat(200),
    point.repeat(1000),
    "Files",
    "A " + point.repeat(300) + " +1 -0",
    "",
    "Patch",
    point.repeat(4000),
  ]);
  for (let i = 0; i < exact.length; i++) {
    const result = await build(i);
    expect(result.cut).toBe(true);
    expect(result.text).toBe(full.text);
  }
});

test("history stops at 100 commits even for short messages", async () => {
  const commits = Array.from({ length: 101 }, (_, index) => ({
    subject: "Commit " + index,
    body: "",
  }));
  const full = await input([], commits.slice(0, 100));
  expect(full.cut).toBe(false);
  expect(full.subjects).toHaveLength(100);
  expect(full.text).toContain("Commit 99\nFiles");
  expect(await input([], commits)).toEqual({ ...full, cut: true });
});

test("only listed files have patches, with the remaining count or a note for truncated Git output", async () => {
  const files = Array.from({ length: 2000 }, (_, i) => change("a" + i, "patch" + i));
  const full = await input(files.slice(0, 300));
  expect(full.cut).toBe(false);
  expect(full.text).toContain("A a299 +1 -0\n");
  expect(full.text).toMatch(/patch299$/);
  for (const n of [301, 2000]) {
    const result = await input(files.slice(0, n));
    expect(result.cut).toBe(true);
    expect(result.text).toContain(n === 301 ? "1 more file\nPatch" : "1700 more files\nPatch");
    expect(result.text).not.toContain("patch300");
  }
  const unknown = await proposalInput("", "a", "b", { ...empty, more: true, cut: true });
  expect(unknown.text).toContain("More files");
  expect(unknown.cut).toBe(true);
});

test("history, file and patch budgets reserve the other sections and charge headings to the patch", async () => {
  const commits = Array.from({ length: 10 }, (_, i) => ({
    subject: "s".repeat(i === 9 ? 172 : 200),
    body: "b".repeat(1000),
  }));
  const files = Array.from({ length: 30 }, (_, i) =>
    change("a".repeat(191), i < 9 ? "x".repeat(4000) : i === 9 ? "y".repeat(3391) : ""),
  );
  const full = await input(files, commits);
  expect(full.cut).toBe(false);
  expect(full.text.split("\nCommits\n")[1].split("\nFiles\n")[0]).toHaveLength(12000);
  expect(full.text.split("\nFiles\n")[1].split("\nPatch\n")[0]).toHaveLength(6000);
  expect(full.text.split("\nPatch\n")[1]).toHaveLength(39400);
  const all = await input(files, commits, "r".repeat(2000), "b".repeat(590));
  expect(all.text).toHaveLength(60000);
  expect(all.cut).toBe(true);
  commits[9].subject += "s";
  const over = await input(files, commits);
  expect(over.cut).toBe(true);
  expect(over.text.split("\nCommits\n")[1].split("\nFiles\n")[0]).toHaveLength(12000);
  commits[9].subject = "s".repeat(172);
  files[9] = change("a".repeat(191), "y".repeat(3392));
  expect(await input(files, commits)).toEqual({ ...full, cut: true });
  files[29] = change("a".repeat(192), "not shown");
  const fewer = await input(files, commits);
  expect(fewer.text).toContain("1 more file");
  expect(fewer.text).not.toContain("not shown");
});

test("the byte limit counts JSON escapes independently of multibyte characters", async () => {
  for (const escaped of ["", '"'.repeat(2000)]) {
    const commits = Array.from({ length: 10 }, () => ({
      subject: point.repeat(200),
      body: point.repeat(990),
    }));
    const files = Array.from({ length: 10 }, () => change("a", point.repeat(4000)));
    const result = await input(files, commits, escaped);
    expect(result.cut).toBe(true);
    const bytes = Buffer.byteLength(JSON.stringify({ message: result.text }));
    expect(bytes).toBeLessThanOrEqual(192 * 1024);
    expect(bytes + 4).toBeGreaterThan(192 * 1024);
    expect(result.text.endsWith(point)).toBe(true);
    expect(result.text).not.toContain("�");
  }
});
