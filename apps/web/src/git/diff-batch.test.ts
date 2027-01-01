import { expect, test } from "vite-plus/test";
import { createDiffBatcher } from "./diff-batch";
import { createQueue } from "./queue";
import type { DiffRequest, GitDiff, GitSource } from "./source";

const answer = (path: string): GitDiff => ({
  diff: { change: "modified", path, binary: false, hunks: [], linesOmitted: 0 },
  shown: true,
  added: 0,
  removed: 0,
});

function sourceWith(reply: (request: DiffRequest) => GitDiff) {
  const asked: DiffRequest[] = [];
  const source = {
    diff: (_session: string, request: DiffRequest) => {
      asked.push(request);
      return Promise.resolve({ ok: true as const, value: reply(request) });
    },
  } as unknown as GitSource;
  return { source, asked };
}

const readAll = (source: GitSource, paths: string[], size = 4) => {
  const batcher = createDiffBatcher(source, createQueue(8), size);
  const signal = new AbortController().signal;
  return Promise.all(paths.map((path) => batcher.read("s1", { path, side: "unstaged" }, signal)));
};

const paths = Array.from({ length: 10 }, (_, index) => `f${index}.ts`);

test("files asked together go in requests of a few, and each gets its own answer or failure", async () => {
  const { source, asked } = sourceWith((request) => ({
    ...answer(request.path),
    more: (request.more ?? []).map((file) =>
      file.path === "f2.ts"
        ? { error: { code: "notFound", message: "The working folder holds no such file." } }
        : answer(file.path),
    ),
  }));
  const outcomes = await readAll(source, paths);
  expect(
    asked.map((request) => [request.path, ...(request.more ?? []).map((f) => f.path)]),
  ).toEqual([
    ["f0.ts", "f1.ts", "f2.ts", "f3.ts"],
    ["f4.ts", "f5.ts", "f6.ts", "f7.ts"],
    ["f8.ts", "f9.ts"],
  ]);
  expect(outcomes[2]).toEqual({
    ok: false,
    failure: { code: "notFound", message: "The working folder holds no such file." },
  });
  expect(outcomes.map((outcome) => (outcome.ok ? outcome.value.diff.path : null))).toEqual(
    paths.map((path) => (path === "f2.ts" ? null : path)),
  );
  expect(outcomes.every((outcome) => !outcome.ok || outcome.value.more === undefined)).toBe(true);
});

test("an answer cut short is asked again for the rest", async () => {
  const { source, asked } = sourceWith((request) => ({
    ...answer(request.path),
    more: (request.more ?? []).slice(0, 1).map((file) => answer(file.path)),
  }));
  const outcomes = await readAll(source, paths.slice(0, 4));
  expect(asked.map((request) => request.path)).toEqual(["f0.ts", "f2.ts"]);
  expect(outcomes.map((outcome) => outcome.ok && outcome.value.diff.path)).toEqual(
    paths.slice(0, 4),
  );
});

test("a server that answers no more files gets one file per request from then on", async () => {
  const { source, asked } = sourceWith((request) => answer(request.path));
  const outcomes = await readAll(source, paths.slice(0, 6));
  expect(asked.map((request) => request.more?.length ?? 0)).toEqual([3, 1, 0, 0, 0, 0]);
  expect(outcomes.map((outcome) => outcome.ok && outcome.value.diff.path)).toEqual(
    paths.slice(0, 6),
  );
});

test("base requests batch by comparison and retain each rename", async () => {
  const { source, asked } = sourceWith((request) => ({
    ...answer(request.path),
    more: request.more?.map((file) => answer(file.path)),
  }));
  const batch = createDiffBatcher(source, createQueue(4), 4);
  const signal = new AbortController().signal;
  const comparison = { name: "main", remote: null };
  await Promise.all([
    batch.read("s", { side: "base", comparison, path: "a" }, signal),
    batch.read("s", { side: "base", comparison: "auto", path: "b" }, signal),
    batch.read("s", { side: "base", comparison, path: "c", oldPath: "old" }, signal),
  ]);
  expect(asked).toEqual([
    { side: "base", comparison, path: "a", more: [{ path: "c", oldPath: "old" }] },
    { side: "base", comparison: "auto", path: "b" },
  ]);
});
