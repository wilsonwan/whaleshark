import { expect, test, vi } from "vite-plus/test";
import { encodeMessage, methodExamples, methods, type ForgeComment } from "@whaleshark/protocol";
import { fillBodies } from "./forge-bodies.ts";
import { body, thread } from "./forge-github-map.ts";
import { answer, comment, connection, thread as raw } from "./forge-read-test-support.ts";
import { repository, standIn } from "./forge-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
const points = (n: number) => "🌊".repeat(n);
const content = points(65533) + '"\t\\';
const person = { login: points(39) };
const max = Number.MAX_SAFE_INTEGER;
function comments(n: number, prefix = "c"): ForgeComment[] {
  return Array.from({ length: n }, (_, i) => ({
    id: (prefix + i).padEnd(200, "x"),
    createdAt: max,
    updatedAt: max,
    author: person,
    editable: false,
    body: "",
    cut: true,
  }));
}
const page = () => ({ items: comments(50), next: "x".repeat(512) });
const load = async (ids: string[]) => ids.map(() => ({ body: content, cut: false }));
const fields = {
  title: points(300),
  body: content,
  cut: false,
  author: person,
  assignees: Array(10).fill(person),
  labels: Array(20).fill({ name: points(100), description: points(200), color: "000000" }),
  milestone: { number: 2 ** 31 - 1, title: points(255), state: "closed" as const, dueOn: max },
  url: "https://a/" + points(1990),
};
const bytes = (text: string) => Buffer.byteLength(JSON.stringify(text));
const budget = 2 * 1024 * 1024;
function measure(result: Record<string, unknown>, bodies: string[]) {
  expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(4 * 1024 * 1024);
  expect(bodies.reduce((sum, text) => sum + bytes(text), 0)).toBeLessThanOrEqual(budget);
}

test("body batches take ten consecutive ids at a time", async () => {
  const result = page();
  const read = vi.fn(async (ids: string[]) => ids.map((body) => ({ body, cut: false })));
  await fillBodies(result, read);
  const ids = result.items.map((item) => item.id);
  expect(read.mock.calls.map(([batch]) => batch)).toEqual([
    ids.slice(0, 10),
    ids.slice(10, 20),
    ids.slice(20, 30),
    ids.slice(30, 40),
    ids.slice(40),
  ]);
  expect(result.items.map((item) => item.body)).toEqual(ids);
});

test("50 escaped bodies fit both budgets and a cut comment can be read whole by its id", async () => {
  const result = page();
  await fillBodies(result, load);
  measure(
    methods["forge.comments"].result.parse(result),
    result.items.map((c) => c.body),
  );
  expect(result.items[6]).toMatchObject({ body: content, cut: false });
  const cut = result.items.find((c) => c.cut)!;
  expect(Array.from(cut.body).length).toBeLessThanOrEqual(500);
  expect(result.items.at(-1)).toMatchObject({ cut: true, body: points(500) });
  const gh = standIn(root);
  gh.answer(answer({ node: { ...comment, id: cut.id, body: content } }));
  expect(await gh.forge.readComment(repository, cut.id, gh.request())).toMatchObject({
    body: content,
    cut: false,
  });
  expect(body(content + "x")).toEqual({ body: content, cut: true });
});

test("an issue keeps its own body ahead of a full conversation page", async () => {
  const schema = methods["forge.issue"].result;
  const result = schema.parse(methodExamples["forge.issue"].result[0]);
  const issue = result.issue;
  Object.assign(issue, fields, {
    commentPage: page(),
    subIssueItems: Array(50).fill({ ...issue.parent, title: points(300) }),
  });
  await fillBodies(issue, load);
  expect(issue.body).toBe(content);
  expect(issue.cut).toBe(false);
  expect(issue.commentPage.items[7]!.cut).toBe(true);
  measure(schema.parse(result), [issue.body, ...issue.commentPage.items.map((c) => c.body)]);
});

test("a thousand thread comments precede conversation bodies, leaving room for all metadata and live links", async () => {
  const schema = methods["forge.pullRequest"].result;
  const result = schema.parse(methodExamples["forge.pullRequest"].result[0]);
  const pull = result.pullRequest;
  const threads = Array.from({ length: 100 }, (_, i) => ({
    ...pull.threads[0]!,
    id: String(i).padEnd(200, "x"),
    path: '"'.repeat(4096),
    comments: comments(10, "t" + i + "-"),
  }));
  Object.assign(pull, fields, {
    threads,
    commentPage: page(),
    sessions: Array(10).fill(points(200)),
    commits: Array(100).fill({ ...pull.commits[0], headline: points(300), author: person }),
    reviews: Array(50).fill({ ...pull.reviews[0], author: person }),
    requestedReviewers: Array(20).fill(person),
    checks: {
      ...pull.checks,
      items: Array(100).fill({
        name: points(200),
        url: fields.url,
        state: "pending",
        run: "1".repeat(40),
        job: "2".repeat(40),
      }),
    },
  });
  const read = vi.fn(load);
  await fillBodies(pull, read);
  const all = threads.flatMap((t) => t.comments);
  expect(all).toHaveLength(1000);
  expect(pull.body).toBe(content);
  expect(all[0]).toMatchObject({ body: content, cut: false });
  expect(all.at(-1)).toMatchObject({ body: "", cut: true });
  expect(pull.commentPage.items.every((c) => c.cut && !c.body)).toBe(true);
  const remaining = 4 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(pull));
  const cut = [...all, ...pull.commentPage.items].filter((c) => c.cut).length;
  expect(remaining - cut).toBeGreaterThanOrEqual(16 * 1024);
  expect(remaining - cut).toBeLessThan(16 * 1024 + 4);
  expect(read.mock.calls.length).toBeLessThan(105);
  measure(schema.parse(result), [
    pull.body,
    ...all.map((c) => c.body),
    ...pull.commentPage.items.map((c) => c.body),
  ]);
});

test("previews stop at 500 code points, counting escaped JSON and stopping further reads at the budget", async () => {
  const result = page();
  const read = vi.fn(async (ids: string[]) =>
    ids.map(() => ({ body: "\t".repeat(65536), cut: false })),
  );
  await fillBodies(result, read);
  expect(result.items[14]!.body.length).toBe(65536);
  expect(result.items[15]).toMatchObject({ cut: true, body: "\t".repeat(500) });
  expect(read).toHaveBeenCalledTimes(5);
  const short = page();
  const fill = vi.fn(async (ids: string[]) => ids.map(() => ({ body: points(65536), cut: false })));
  await fillBodies(short, fill);
  expect(short.items[7]!.body).toBe(points(500));
  measure(
    short,
    short.items.map((c) => c.body),
  );
});

test("a thread keeps exact ids and paths, nullable lines and the first ten comments", () => {
  const full = {
    ...raw,
    id: "a".repeat(200),
    path: points(1024),
    line: max,
    startLine: 0,
    diffSide: "LEFT",
    comments: connection(Array(10).fill(comment), null, 11),
  };
  expect(thread(full)).toMatchObject({
    id: full.id,
    path: full.path,
    line: max,
    startLine: null,
    side: "old",
    commentsMore: true,
  });
  for (const invalid of [
    { id: full.id + "x" },
    { path: full.path + "x" },
    { path: "a\nb" },
    { id: "" },
    { comments: connection([{ ...comment, id: "bad/id" }]) },
  ])
    expect(() => thread({ ...full, ...invalid })).toThrow();
});
