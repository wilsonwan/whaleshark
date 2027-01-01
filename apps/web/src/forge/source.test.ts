import { verifyItem, checkedSource, inspect } from "./identity";
import { methods, forgeCommentFooter, maxFrameLength, encodeMessage } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { project as sampleProject } from "../test/sessions";
import { readOutcome } from "../desktop/server";
import { connectedState, fakeServer, result } from "../test/server";
import { createMockSource } from "../sessions/mock";
import { translated, ok, failed, appFailures } from "../sessions";
import { createForgeServerSource } from "./server-source";
import { createMockForgeSource } from "./mock-source";
import {
  routeForge,
  type Read,
  type Request,
  type PullWrite,
  type Write,
  type ForgeSource,
} from "./source";

const project = "a/b",
  target = { project };
const destination = {
  repository: { forge: "github" as const, owner: "example", name: "a-b" },
  login: "ada",
};
const item = { ...destination, number: 1 };
const creation = {
  ...destination,
  title: "Create",
  body: "Text",
  labels: ["bug"],
  assignees: ["ada"],
  milestone: 1,
  parent: 3,
};
const pull = { ...destination, number: 101 };
const head = "a".repeat(40);
const line = { path: "README.md", side: "new" as const, line: 1, body: "On a line" };
const pullRequests = {
  editPullRequest: {
    ...pull,
    expectedUpdatedAt: Date.UTC(2026, 9, 1) - 101000,
    title: "Revised",
    body: "New",
  },
  lineComment: { ...pull, ...line, commit: head },
  review: { ...pull, event: "comment", commit: head, body: "A review", comments: [line] },
  reply: { ...pull, thread: "t101", body: "Answer" },
  resolveThread: { ...pull, thread: "t101", resolved: true },
  requestReviews: { ...pull, reviewers: ["lee"], teams: ["web"], remove: false },
  revertPullRequest: { ...pull, number: 104, title: "Undo", body: "Reverts #104.", draft: false },
  setDraft: { ...pull, draft: true },
  updateBranch: { ...pull, number: 108, expectedHead: head },
  merge: { ...pull, expectedHead: head, method: "squash", title: "Title", message: "Details" },
  setAutoMerge: { ...pull, number: 106, enabled: true, method: "rebase", expectedHead: head },
  setPullRequestState: { ...pull, state: "closed" },
} satisfies { [K in PullWrite]: Request<K> };
const requests = {
  ...pullRequests,
  createIssue: creation,
  editIssue: { ...item, expectedUpdatedAt: Date.UTC(2026, 9, 1) - 1000, title: "Edited" },
  setIssueState: {
    ...item,
    state: "closed",
    reason: "duplicate",
    duplicateOf: 2,
    comment: "Moved",
  },
  addComment: { ...item, body: "Posted" },
  setLabels: { ...item, labels: ["design"] },
  setAssignees: { ...item, assignees: ["ada"] },
  setMilestone: { ...item, milestone: null },
  addSubIssue: { ...item, child: 3 },
  removeSubIssue: { ...item, child: 7 },
  rerunRun: { ...destination, run: "1002", failedOnly: true },
  approveRun: { ...destination, run: "1005", headCommit: "a".repeat(40) },
  cancelRun: { ...destination, run: "1003" },
  account: { refresh: true },
  issues: { filter: { query: "is:private" }, limit: 30 },
  issue: { number: 1, refresh: true },
  pullRequests: { limit: 10, filter: { draft: false } },
  pullRequest: { number: 100 },
  comments: { number: 1, cursor: "50" },
  comment: { id: "1" },
  choices: { refresh: true },
  changedFiles: { number: 100 },
  fileDiff: { number: 100, path: "README.md" },
  startText: { kind: "issue", number: 1 },
  runs: { filter: { event: "push" } },
  run: { run: "1001" },
  log: { job: "51", from: -2, count: 2 },
  logEnd: { job: "51" },
  logSearch: { job: "51", text: "Build" },
  markSeen: { number: 100, updatedAt: 1 },
} satisfies { [K in Read | Write]: Request<K> };
test.each([true, false])("Revert follows the connected server feature (%s)", async (supported) => {
  const fake = fakeServer(connectedState(1));
  const source = createForgeServerSource(
    fake.server,
    project,
    (feature) => supported && feature === "github-revert",
  );
  const sample = await createMockForgeSource(project).pullRequest({ number: 104 });
  if (!sample.ok) throw Error(sample.failure.message);
  const pending = source.pullRequest({ number: 104 });
  fake.replyTo("forge.pullRequest", result(sample.value));
  expect(await pending).toMatchObject({
    value: { pullRequest: { viewer: { canRevert: supported } } },
  });
});
test.each(Object.keys(requests) as (Read | Write)[])(
  "checked request, reply and failures for %s",
  async (key) => {
    const fake = fakeServer(connectedState(1));
    const source = createMockSource({ projects: [sampleProject(project)], sessions: [] });
    const machine = "123456abcdef";
    source.forge = (id) =>
      createForgeServerSource(fake.server, id, (feature) => feature === "review-requests");
    const part = {
      source,
      name: "Build",
      translate: translated(machine),
      ready: () => true,
      retired: new AbortController().signal,
    };
    const server: ForgeSource = routeForge(machine + "/" + project, (id) =>
      id === machine ? part : undefined,
    );
    const mock = createMockForgeSource(project);
    async function check<K extends Read | Write>(key: K, p: Request<K>) {
      const method = `forge.${key}` as const;
      const sample = await mock[key](p);
      if (!sample.ok) throw Error(sample.failure.message);
      const value = methods[method].result.parse(sample.value);
      const pending = server[key](p);
      expect(fake.requests[0]).toMatchObject({
        method,
        params: { ...p, ...(key === "account" ? { forge: "github" } : { target }) },
        options: { timeoutMs: key.startsWith("log") ? 135000 : 45000 },
      });
      expect(fake.requests[0]!.params).toEqual({
        ...p,
        ...(key === "account" ? { forge: "github" } : { target }),
      });
      if (key === "account") expect(fake.requests[0]!.params).not.toHaveProperty("target");
      fake.replyTo(method, result(value));
      expect(await pending).toEqual(sample);
      for (const code of ["unknown_method", "forge_rate_limited"]) {
        const refused = server[key](p);
        fake.replyTo(method, { outcome: "error", code, message: "Wait" });
        expect(await refused).toEqual(
          failed(
            code === "unknown_method" ? "The server is too old to show the forge." : "Wait",
            code,
          ),
        );
      }
      for (const reason of ["not_connected", "connection_lost", "timeout", "invalid"] as const) {
        const lost = server[key](p);
        expect(fake.waiting()).toEqual([method]);
        fake.replyTo(method, { outcome: "failure", reason });
        expect(await lost).toEqual(
          failed(
            appFailures[reason],
            "repository" in p && reason !== "not_connected" ? "uncertain" : undefined,
          ),
        );
      }
    }
    await check(key, requests[key]);
  },
);

test("a composer in a session asks for pull requests in its working folder", async () => {
  const fake = fakeServer();
  const forge = createForgeServerSource(fake.server, project, undefined, "session/1");
  const pending = forge.pullRequest({ number: 42 });
  expect(fake.requests[0]?.params).toEqual({ target: { session: "session/1" }, number: 42 });
  fake.reply({ outcome: "error", code: "not_found", message: "No repository" });
  expect(await pending).toMatchObject({ ok: false, failure: { message: "No repository" } });
});

test("only servers that support check reruns get the pull request number", async () => {
  for (const supported of [true, false]) {
    const fake = fakeServer(connectedState(1));
    const source = createForgeServerSource(
      fake.server,
      project,
      (feature) => supported && feature === "forge-check-run",
    );
    const pending = source.rerunRun({ ...requests.rerunRun, pullRequest: 100 });
    expect(fake.requests[0]!.params).toEqual({
      ...requests.rerunRun,
      target,
      ...(supported && { pullRequest: 100 }),
    });
    fake.replyTo("forge.rerunRun", { outcome: "failure", reason: "timeout" });
    await pending;
  }
});

test("only a connection with file comparisons offers a previous look", async () => {
  const blob = "d".repeat(40);
  const fake = fakeServer(connectedState(1));
  const sample = await createMockForgeSource(project).changedFiles(requests.changedFiles);
  if (!sample.ok) throw Error(sample.failure.message);
  for (const supported of [true, false]) {
    const source = createForgeServerSource(
      fake.server,
      project,
      (feature) => supported && feature === "forge-since-look",
    );
    const reading = source.changedFiles(requests.changedFiles);
    fake.replyTo(
      "forge.changedFiles",
      result({ ...sample.value, items: sample.value.items.map((file) => ({ ...file, blob })) }),
    );
    const response = await reading;
    expect(response.ok && response.value.items[0]?.blob).toBe(supported ? blob : undefined);
  }
});

test("an older connection cannot offer review requests even on a writable pull", async () => {
  const fake = fakeServer(connectedState(1));
  const source = createForgeServerSource(fake.server, project, () => false);
  const sample = await createMockForgeSource(project).pullRequest({ number: 100 });
  if (!sample.ok) throw Error();
  const pending = source.pullRequest({ number: 100 });
  fake.replyTo("forge.pullRequest", result(sample.value));
  const reply = await pending;
  expect(reply.ok && reply.value.pullRequest.viewer.canRequestReviews).toBe(false);
});

test("routes opaque projects and linked ids once, rejecting malformed and retired routes", async () => {
  const controller = new AbortController();
  const machine = "123456abcdef";
  const source = createMockSource({
    projects: [sampleProject(project), sampleProject("😀".repeat(200))],
    sessions: [],
  });
  const remote = createMockForgeSource(project, "local/a/b");
  const detail = await remote.pullRequest({ number: 100 });
  if (!detail.ok) throw Error();
  const chain = [
    { number: 99, title: "Grid", state: "open" },
    { number: 100, title: "Layout", state: "draft" },
  ];
  const decoded = methods["forge.pullRequest"].result.parse({
    ...detail.value,
    pullRequest: { ...detail.value.pullRequest, chain },
  });
  vi.spyOn(remote, "pullRequest").mockResolvedValueOnce(ok(decoded));
  const forge = vi.fn((id: string) => (id === project ? remote : createMockForgeSource(id)));
  source.forge = forge;
  const part = {
    source,
    name: "Connection",
    translate: translated(machine),
    ready: () => !controller.signal.aborted,
    retired: controller.signal,
  };
  const read = (id: string) => routeForge(id, (m) => (m === machine ? part : undefined));
  for (const id of [
    "local/a/b",
    machine + "/",
    machine + "/" + "😀".repeat(201),
    "bad/a",
    "123456ABCDEF/a",
  ])
    expect((await read(id).account({})).ok).toBe(false);
  expect(forge).not.toHaveBeenCalled();
  expect((await read(machine + "/" + "😀".repeat(200)).account({})).ok).toBe(true);
  const view = read(machine + "/" + project);
  expect(forge).toHaveBeenLastCalledWith(project);
  routeForge(machine + "/" + project, () => part, machine + "/local/a/b");
  expect(forge).toHaveBeenLastCalledWith(project, "local/a/b");
  const mixed = routeForge(machine + "/" + project, () => part, "local/elsewhere");
  expect((await mixed.pullRequests({})).ok).toBe(false);
  const sessions = [machine + "/local/a/b"];
  expect(await view.pullRequests({ limit: 1 })).toMatchObject({ value: { items: [{ sessions }] } });
  expect(await view.pullRequest({ number: 100 })).toMatchObject({
    value: { pullRequest: { sessions, chain } },
  });
  const pending = view.account({});
  controller.abort();
  expect(await pending).toEqual(failed(appFailures.connection_lost));
  expect(await view.issue({ number: 1 })).toEqual(failed(appFailures.not_connected));
});
test("sample paging, details, predicates and log ranges", async () => {
  const f = createMockForgeSource(project);
  expect(
    await f.issues({
      filter: {
        author: "@me",
        assignee: "none",
        milestone: "none",
        labels: ["bug"],
        query: "navigation 2",
      },
      limit: 1,
    }),
  ).toMatchObject({ value: { items: [{ number: 2 }], next: "1" } });
  expect(await f.issues({ cursor: "30" })).toMatchObject({
    value: { items: expect.arrayContaining([expect.objectContaining({ number: 60 })]), next: null },
  });
  expect(await f.issues({ cursor: "stale" })).toMatchObject({
    failure: { code: "invalid_params" },
  });
  expect(await f.pullRequests({ filter: { draft: true }, limit: 1 })).toMatchObject({
    value: { items: [{ state: "draft" }] },
  });
  expect(await f.pullRequests({ filter: { state: "merged" }, limit: 1 })).toMatchObject({
    value: { items: [{ state: "merged" }] },
  });
  expect(
    await f.runs({ filter: { status: "failed", actor: "ada", branch: "main" }, limit: 1 }),
  ).toMatchObject({ value: { items: [{ result: "failed" }] } });
  expect(await f.runs({ filter: { branch: "main", pullRequest: 1 } })).toMatchObject({
    failure: { code: "invalid_params" },
  });
  expect(await f.comments({ number: 1, cursor: "100" })).toMatchObject({
    value: { items: expect.arrayContaining([expect.objectContaining({ id: "120" })]), next: null },
  });
  expect(await f.log({ job: "51", from: -2, count: 2000 })).toMatchObject({
    value: { lines: [{ line: 49999 }, { line: 50000 }], more: false },
  });
  expect(await f.logSearch({ job: "51", text: "step" })).toMatchObject({
    value: { matches: expect.arrayContaining([200]), more: true },
  });
  expect(await f.log({ job: "51", from: 1, count: 2001 })).toMatchObject({
    failure: { code: "invalid_params" },
  });
});
test("the checked bridge accepts a 2 MiB comment page with escaped bodies and a maximum issue body", async () => {
  const reply = await createMockForgeSource(project).issue({ number: 1 });
  if (!reply.ok) throw Error();
  const issue = reply.value.issue;
  issue.body = "\n".repeat(65536);
  issue.commentPage.items = Array.from({ length: 50 }, (_, i) => ({
    ...issue.commentPage.items[0]!,
    id: String(i),
    body: i < 32 ? "a".repeat(65536) : "",
  }));
  const frame = result(reply.value);
  expect(new TextEncoder().encode(JSON.stringify(frame)).length).toBeLessThan(4 * 1024 * 1024);
  expect(readOutcome("forge.issue", frame).outcome).toBe("result");
  issue.body += "x";
  expect(readOutcome("forge.issue", frame).outcome).toBe("failure");
});

test.each(["route", "project", "connection"])(
  "a read is bound to the original %s",
  async (change) => {
    const machine = "123456abcdef";
    const source = createMockSource({ projects: [sampleProject(project)], sessions: [] });
    const forge = createMockForgeSource(project);
    source.forge = () => forge;
    const request = vi.spyOn(forge, "issue");
    let part = {
      source,
      translate: translated(machine),
      name: "Build",
      retired: new AbortController().signal,
      ready: () => true,
    };
    const route = routeForge(machine + "/" + project, () => part);
    const pending = route.issue({ number: 1 });
    if (change === "route") part = { ...part };
    if (change === "project") source.remove({ projects: [project] });
    if (change === "connection") source.getConnection = () => ({ source: "sample" });
    expect(await pending).toEqual(failed(appFailures.connection_lost));
    if (change !== "connection") {
      expect((await route.issue({ number: 1 })).ok).toBe(false);
      expect(request).toHaveBeenCalledTimes(1);
    }
  },
);
test("sample logs and searches reject a different job", async () => {
  const f = createMockForgeSource(project);
  for (const result of [
    await f.log({ job: "52", from: -200, count: 200 }),
    await f.logSearch({ job: "52", text: "Build" }),
  ])
    expect(result).toMatchObject({ ok: false, failure: { code: "not_found" } });
});
test.each([
  "issue repository",
  "issue number",
  "run id",
  "run head",
  "run attempt",
  "before",
  "after",
  "cancelled",
] as const)("identity checks stop on %s", async (mode) => {
  const forge = createMockForgeSource(project);
  const issue = await forge.issue({ number: 1 }),
    run = await forge.run({ run: "1001" });
  if (!issue.ok || !run.ok) throw Error();
  const verify = verifyItem(forge, mode.startsWith("issue") ? issue.value : run.value);
  const changed = structuredClone(run.value);
  const other = structuredClone(issue.value);
  if (mode === "issue repository") other.repository.owner = "different";
  if (mode === "issue number") other.issue.number++;
  if (mode === "run id") changed.run.id = "1002";
  if (mode === "run head") changed.run.headCommit = "other";
  if (mode === "run attempt") changed.run.attempt++;
  vi.spyOn(forge, "issue").mockResolvedValue(ok(other));
  const check = vi.spyOn(forge, "run").mockResolvedValue(ok(changed));
  if (mode === "before") check.mockResolvedValueOnce(failed("refused"));
  if (mode === "after") check.mockResolvedValueOnce(run).mockResolvedValueOnce(failed("refused"));
  const log = vi.spyOn(forge, "log");
  const source = checkedSource(forge, verify, () => mode !== "cancelled");
  const reply = await source.log({ job: "51", from: -200, count: 200 });
  expect(reply.ok).toBe(false);
  expect(log).toHaveBeenCalledTimes(mode === "after" ? 1 : 0);
  if (mode === "before" || mode === "after") expect(reply).toEqual(failed("refused"));
});

test("file verification needs no details when the server checks the comparison", async () => {
  const forge = { ...createMockForgeSource(project), checksComparison: true };
  const cached = await forge.pullRequest({ number: 101 });
  if (!cached.ok) throw Error();
  const { base, headCommit } = cached.value.pullRequest;
  const source = checkedSource(forge, verifyItem(forge, cached.value), () => true);
  const read = vi.spyOn(forge, "pullRequest");
  const params = {
    number: 101,
    comparison: { base, headCommit, repository: cached.value.repository },
  };
  expect((await source.changedFiles(params)).ok).toBe(true);
  expect((await source.fileDiff({ ...params, path: "README.md" })).ok).toBe(true);
  expect(read).not.toHaveBeenCalled();
});

test("file verification bypasses a cached pull on servers that ignore the comparison", async () => {
  const forge = createMockForgeSource(project);
  const cached = await forge.pullRequest({ number: 101 });
  if (!cached.ok) throw Error();
  const source = checkedSource(forge, verifyItem(forge, cached.value), () => true);
  const pull = cached.value.pullRequest;
  const moved = ok({ ...cached.value, pullRequest: { ...pull, headCommit: "b".repeat(40) } });
  vi.spyOn(forge, "pullRequest").mockImplementation(async ({ refresh }) =>
    refresh ? moved : cached,
  );
  const params = {
    number: 101,
    comparison: {
      base: pull.base,
      headCommit: pull.headCommit,
      repository: cached.value.repository,
    },
  };
  expect((await source.fileDiff({ ...params, path: "README.md" })).ok).toBe(false);
  expect((await source.changedFiles(params)).ok).toBe(false);
});

test("sample changes survive reopening until project removal and leave prior snapshots intact", async () => {
  const source = createMockSource({ projects: [sampleProject(project)], sessions: [] });
  const f = source.forge(project);
  const created = await f.createIssue(creation);
  if (!created.ok) throw Error();
  const { number, updatedAt } = created.value.issue;
  const input = { ...destination, number };
  const read = async () => {
    const r = await source.forge(project).issue({ number });
    if (!r.ok) throw Error();
    return methods["forge.issue"].result.parse(r.value).issue;
  };
  expect(await read()).toMatchObject({
    parent: { number: 3 },
    body: "Text",
    title: "Create",
    assignees: [{ login: "ada" }],
    milestone: { number: 1 },
    labels: [{ name: "bug" }],
  });
  expect(
    await f.editIssue({ ...input, expectedUpdatedAt: updatedAt, title: "  Revised  ", body: "" }),
  ).toMatchObject({ ok: true });
  expect(await f.editIssue({ ...input, expectedUpdatedAt: updatedAt, title: "Old" })).toMatchObject(
    { failure: { code: "forge_conflict" } },
  );
  expect(created.value.issue.title).toBe("Create");
  expect(await f.startText({ kind: "issue", number })).toMatchObject({
    value: { text: expect.stringContaining("Title: Revised") },
  });
  expect(await f.issues({ filter: { query: "Revised" } })).toMatchObject({
    value: { items: [{ number }] },
  });
  const text = "Message\n\n" + forgeCommentFooter;
  const note = await f.addComment({ ...input, body: text });
  if (!note.ok) throw Error();
  expect(await f.comment({ id: note.value.comment.id })).toEqual(note);
  await f.setIssueState({ ...input, state: "closed", reason: "not-planned", comment: "Closing" });
  expect(await f.comments({ number })).toMatchObject({
    value: { items: [{ body: text }, { body: "Closing\n\n" + forgeCommentFooter }] },
  });
  expect(await read()).toMatchObject({
    title: "Revised",
    body: "",
    comments: 2,
    state: "closed",
    stateReason: "not-planned",
  });
  expect(await f.issue({ number: 3 })).toMatchObject({
    value: { issue: { subIssues: { completed: 1, total: 1 } } },
  });
  await f.setIssueState({ ...input, state: "open" });
  await f.setAssignees({ ...input, assignees: [] });
  await f.setMilestone({ ...input, milestone: null });
  await f.setLabels({ ...input, labels: [] });
  expect(await read()).toMatchObject({
    state: "open",
    stateReason: "reopened",
    labels: [],
    assignees: [],
    milestone: null,
  });
  await f.setAssignees({ ...input, assignees: ["new"] });
  await f.setMilestone({ ...input, milestone: 42 });
  const labels = Array.from({ length: 50 }, (_, i) => "Name " + i);
  expect(await f.setLabels({ ...input, labels })).toMatchObject({
    value: { labels: labels.map((name) => ({ name })) },
  });
  expect(await read()).toMatchObject({
    labelsMore: true,
    labels: labels.slice(0, 20).map((name) => ({ name })),
    assignees: [{ login: "new" }],
    milestone: { number: 42 },
  });
  expect(await f.addSubIssue({ ...input, child: 3 })).toMatchObject({
    failure: { code: "forge_conflict" },
  });
  expect(await f.addSubIssue({ ...input, child: 2 })).toMatchObject({
    failure: { code: "forge_conflict" },
  });
  expect(await f.addSubIssue({ ...input, child: 7_000 })).toMatchObject({
    failure: { code: "not_found" },
  });
  expect(await f.removeSubIssue({ ...input, child: 7 })).toMatchObject({
    failure: { code: "not_found" },
  });
  await f.addSubIssue({ ...input, child: 8 });
  expect(await read()).toMatchObject({ subIssueItems: [{ number: 8 }] });
  expect(await f.issue({ number: 8 })).toMatchObject({ value: { issue: { parent: { number } } } });
  await f.removeSubIssue({ ...input, child: 8 });
  expect(await read()).toMatchObject({ subIssueItems: [] });
  expect(await f.issue({ number: 8 })).toMatchObject({ value: { issue: { parent: null } } });
  expect(await f.createIssue({ ...creation, parent: 100 })).toMatchObject({
    value: { parentFailed: expect.any(String), issue: { number: number + 1 } },
  });
  source.remove({ projects: [project] });
  source.put({ projects: [sampleProject(project)] });
  expect(await source.forge(project).issue({ number })).toMatchObject({
    failure: { code: "not_found" },
  });
});

test("sample runs distinguish an attempt from its number and change both list and detail", async () => {
  const f = createMockForgeSource(project);
  const p = requests.rerunRun;
  for (const run of ["1001", "1003", "9999"])
    expect((await f.rerunRun({ ...p, run })).ok).toBe(false);
  expect((await f.cancelRun(p)).ok).toBe(false);
  await f.rerunRun(p);
  expect(await f.run({ run: p.run })).toMatchObject({
    value: { run: { attempt: 2, status: "queued", canCancel: true, canRerun: false } },
  });
  expect(await f.cancelRun({ ...p, expectedAttempt: 1 })).toMatchObject({
    failure: { code: "forge_conflict" },
  });
  await f.cancelRun(p);
  expect(await f.runs({ filter: { status: "completed", pullRequest: 101 } })).toMatchObject({
    value: { items: [{ id: p.run, result: "cancelled" }] },
  });
  expect(await f.rerunRun({ ...p, failedOnly: false })).toMatchObject({
    value: { run: { attempt: 3 } },
  });
});

test.each(["route", "identity", "retired", "connection", "offline"] as const)(
  "a changed %s prevents dispatch and makes an outstanding write uncertain",
  async (change) => {
    const source = createMockSource({ projects: [sampleProject(project)], sessions: [] });
    const f = source.forge(project);
    const post = vi.spyOn(f, "addComment");
    const abort = new AbortController();
    let identity = {},
      ready = true;
    let part = {
      source,
      name: "Local",
      translate: translated("local"),
      ready: () => ready,
      projectIdentity: () => identity,
      retired: abort.signal,
    };
    const route = routeForge("local/" + project, () => part);
    expect(route.current?.()).toBe(true);
    const pending = route.addComment(requests.addComment);
    if (change === "route") part = { ...part };
    if (change === "identity") identity = {};
    if (change === "retired") abort.abort();
    if (change === "connection") source.getConnection = () => ({ source: "sample" });
    if (change === "offline") ready = false;
    expect(await pending).toEqual(failed(appFailures.connection_lost, "uncertain"));
    if (change === "connection") ready = false;
    if (change !== "connection" && change !== "offline") expect(route.current?.()).toBe(false);
    expect((await route.addComment(requests.addComment)).ok).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  },
);

test("sample guards reject changed accounts, repositories and missing items without applying edits", async () => {
  const f = createMockForgeSource(project);
  for (const p of [
    { login: "other" },
    { repository: { ...item.repository, name: "other" } },
    { repository: { ...item.repository, owner: "other" } },
  ]) {
    expect(await f.addComment({ ...requests.addComment, ...p })).toMatchObject({
      failure: { code: "forge_conflict" },
    });
  }
  expect(await f.addComment({ ...requests.addComment, number: 99 })).toMatchObject({
    failure: { code: "not_found" },
  });
  expect(await f.setIssueState({ ...requests.setIssueState, duplicateOf: 100 })).toMatchObject({
    failure: { code: "not_found" },
  });
  expect(await f.issue({ number: 1 })).toMatchObject({
    value: { issue: { comments: 120, state: "open" } },
  });
});

test("escaped requests and replies respect the one MiB JSON bound inside the desktop frame", async () => {
  const fake = fakeServer(connectedState(1));
  const f = createForgeServerSource(fake.server, project);
  const body = "\u0001".repeat(65536);
  const sample = await createMockForgeSource(project).createIssue({ ...creation, body });
  if (!sample.ok) throw Error();
  const atLimit = <T extends object>(data: T) => {
    const used = new TextEncoder().encode(JSON.stringify({ ...data, padding: "" })).length;
    return { ...data, padding: "x".repeat(1024 * 1024 - used) };
  };
  const params = atLimit({ ...creation, body, target });
  const response = atLimit({
    ...sample.value,
    metadataFailed: "\u0001".repeat(1000),
    parentFailed: "\u0001".repeat(1000),
  });
  const id = Number.MAX_SAFE_INTEGER;
  expect(maxFrameLength).toBe(16 * 1024 * 1024);
  expect(
    encodeMessage({ type: "request", method: "forge.createIssue", params, id }).length,
  ).toBeLessThan(maxFrameLength);
  expect(encodeMessage({ type: "reply", result: response, id }).length).toBeLessThan(
    maxFrameLength,
  );
  expect(
    readOutcome("forge.createIssue", result({ ...response, padding: response.padding + "x" }))
      .outcome,
  ).toBe("failure");
  expect(
    await f.createIssue({ ...params, padding: params.padding + "x" } as typeof params),
  ).toMatchObject({ failure: { code: "invalid_params" } });
  expect(fake.waiting()).toEqual([]);
  const pending = f.createIssue(params);
  fake.replyTo("forge.createIssue", readOutcome("forge.createIssue", result(response)));
  expect(await pending).toMatchObject({
    ok: true,
    value: { issue: { number: sample.value.issue.number } },
  });
});

test("the server source checks raw project, repository, login and run boundaries before dispatch", async () => {
  const fake = fakeServer(connectedState(1));
  const points = (n: number) => "😀".repeat(n);
  const params = {
    login: points(39),
    repository: { forge: "github" as const, owner: points(39), name: points(100) },
    run: "9".repeat(40),
  };
  for (const id of ["p", points(198) + "/a"]) {
    const forge = createForgeServerSource(fake.server, id);
    for (const fields of [
      params,
      { login: "a", repository: { ...params.repository, owner: "a", name: "b" }, run: "1" },
    ]) {
      const pending = forge.cancelRun(fields);
      expect(fake.requests[0]?.params).toEqual({ ...fields, target: { project: id } });
      fake.replyTo("forge.cancelRun", { outcome: "failure", reason: "timeout" });
      await pending;
    }
    const { repository } = params;
    for (const fields of [
      { login: "" },
      { login: points(40) },
      { login: "bad\t" },
      ...["", points(40), "a\0"].map((owner) => ({ repository: { ...repository, owner } })),
      ...["", points(101), "b\0"].map((name) => ({ repository: { ...repository, name } })),
      ...["", "0", "9".repeat(41), "abc"].map((run) => ({ run })),
    ])
      expect(await forge.cancelRun({ ...params, ...fields })).toMatchObject({
        failure: { code: "invalid_params" },
      });
  }
  for (const id of ["", points(201), "bad\0"])
    expect(await createForgeServerSource(fake.server, id).cancelRun(params)).toMatchObject({
      failure: { code: "invalid_params" },
    });
  expect(fake.waiting()).toEqual([]);
});

test("sample changes at the page boundaries retain the next comment and mark omitted sub-issues", async () => {
  const f = createMockForgeSource(project);
  for (let n = 0; n < 31; n++) await f.addComment({ ...item, body: "Note " + n });
  expect(await f.comments({ number: 1, cursor: "100" })).toMatchObject({ value: { next: "150" } });
  expect(await f.comments({ number: 1, cursor: "150" })).toMatchObject({
    value: { next: null, items: [{ body: "Note 30\n\n" + forgeCommentFooter }] },
  });
  for (const cursor of ["0", "1", "1.5", "200", "bad"])
    expect(await f.comments({ number: 1, cursor })).toMatchObject({
      failure: { code: "invalid_params" },
    });
  expect(await f.comments({ number: 99 })).toMatchObject({ failure: { code: "not_found" } });
  for (let child = 3; child <= 51; child++)
    if (child !== 7) await f.addSubIssue({ ...item, child });
  expect(await f.issue({ number: 1 })).toMatchObject({
    value: { issue: { subIssuesMore: false, subIssues: { total: 50 } } },
  });
  await f.addSubIssue({ ...item, child: 52 });
  const result = await f.issue({ number: 1 });
  if (!result.ok) throw Error();
  expect(result.value.issue.subIssueItems).toHaveLength(50);
  expect(result.value.issue.subIssuesMore).toBe(true);
});

test("sample summaries cap labels at twenty while a list filter sees every applied label", async () => {
  const forge = createMockForgeSource(project);
  for (const count of [20, 21]) {
    const labels = Array.from({ length: count }, (_, i) => "label " + i);
    const created = await forge.createIssue({ ...creation, labels });
    if (!created.ok) throw Error();
    const { number } = created.value.issue;
    expect(created.value.issue.labels).toHaveLength(20);
    expect(created.value.issue.labelsMore).toBe(count > 20);
    expect(await forge.issues({ filter: { labels: ["label " + (count - 1)] } })).toMatchObject({
      value: { items: [{ number, labelsMore: count > 20 }] },
    });
    await forge.setLabels({ ...destination, number, labels: [] });
    expect(await forge.issues({ filter: { labels: ["label " + (count - 1)] } })).toMatchObject({
      value: { items: [] },
    });
  }
});

test("sample pull writes update the list, detail, review threads and conversation independently", async () => {
  const f = createMockForgeSource(project);
  const read = async (number = pull.number) => {
    const result = await f.pullRequest({ number });
    if (!result.ok) throw Error(result.failure.message);
    methods["forge.pullRequest"].result.parse(result.value);
    return result.value.pullRequest;
  };
  const before = await read();
  expect(await f.fileDiff({ number: 101, path: line.path })).toMatchObject({
    value: {
      diff: {
        hunks: [
          {
            oldStart: 1,
            newStart: 1,
            lines: [{ kind: "removed" }, { kind: "added" }, { kind: "context" }],
          },
        ],
      },
    },
  });
  await f.editPullRequest(pullRequests.editPullRequest);
  expect(await f.editPullRequest(pullRequests.editPullRequest)).toMatchObject({
    failure: { code: "forge_conflict" },
  });
  expect(await read()).toMatchObject({ title: "Revised", body: "New", cut: false });
  expect(await f.pullRequests({ filter: { query: "Revised" } })).toMatchObject({
    value: { items: [{ number: 101 }] },
  });
  expect(await f.startText({ number: 101, kind: "pullRequest" })).toMatchObject({
    value: { text: expect.stringContaining("New\n~~~") },
  });
  await f.editPullRequest({ ...pull, expectedUpdatedAt: (await read()).updatedAt, body: "" });
  expect(await read()).toMatchObject({ title: "Revised", body: "" });
  await f.addComment({ ...pull, body: "Posted" });
  const posted = await f.lineComment(pullRequests.lineComment);
  if (!posted.ok) throw Error();
  const { comment } = posted.value;
  expect(await f.comment({ id: comment.id })).toEqual(posted);
  const thread = (await read()).threads[1]!;
  expect(thread.id).not.toBe(comment.id);
  expect(thread.comments).toEqual([comment]);
  await f.resolveThread(pullRequests.resolveThread);
  expect((await read()).threads[0]!.resolved).toBe(true);
  await f.resolveThread({ ...pullRequests.resolveThread, resolved: false });
  await f.reply(pullRequests.reply);
  const withFooter = (text: string) => text + "\n\n" + forgeCommentFooter;
  const pending = {
    ...line,
    side: "old" as const,
    startLine: 1,
    line: 2,
    body: withFooter("Range"),
  };
  const review = await f.review({
    ...pullRequests.review,
    comments: [pending],
    event: "request-changes",
  });
  if (!review.ok) throw Error();
  expect(await read()).toMatchObject({
    comments: 2,
    review: "changes-requested",
    reviews: [{ ...review.value.review, author: { login: "ada" } }],
    threads: [
      {
        id: "t101",
        resolved: false,
        comments: [{ id: "thread-4" }, { body: withFooter("Answer") }],
      },
      { id: thread.id, comments: [{ body: withFooter("On a line") }] },
      { path: line.path, side: "old", line: 2, startLine: 1, comments: [{ body: pending.body }] },
    ],
  });
  await f.review({ ...pullRequests.review, event: "approve", body: "", comments: [] });
  await f.review({ ...pullRequests.review, comments: [] });
  expect(await read()).toMatchObject({
    review: "approved",
    reviews: [{ state: "commented" }, { state: "approved" }, { state: "changes-requested" }],
  });
  expect(await f.comments({ number: 101 })).toMatchObject({
    value: {
      items: [
        { body: withFooter("Posted") },
        { body: withFooter("A review") },
        { body: forgeCommentFooter },
        { body: withFooter("A review") },
      ],
    },
  });
  expect(before.threads).toHaveLength(1);
  expect(before.threads[0]!.comments).toHaveLength(1);
  await f.addComment({ ...pull, number: 100, body: "Page three" });
  expect(await f.comments({ number: 100, cursor: "100" })).toMatchObject({
    value: {
      items: expect.arrayContaining([expect.objectContaining({ body: withFooter("Page three") })]),
    },
  });
});

test("sample pull state changes use the original head and preserve repository ownership", async () => {
  const f = createMockForgeSource(project);
  const check = async (number: number, fields: object) =>
    expect(await f.pullRequest({ number })).toMatchObject({ value: { pullRequest: fields } });
  await f.setDraft(pullRequests.setDraft);
  await check(101, { state: "draft" });
  await f.setDraft({ ...pull, draft: false });
  await check(101, { state: "open" });
  await f.setPullRequestState(pullRequests.setPullRequestState);
  await check(101, { state: "closed" });
  await f.setPullRequestState({ ...pull, state: "open" });
  await check(101, { state: "open" });
  expect(await f.setAutoMerge(pullRequests.setAutoMerge)).toEqual(
    ok({ autoMerge: { enabled: true, method: "rebase" } }),
  );
  await check(106, { autoMerge: true });
  expect(await f.setAutoMerge({ ...pull, number: 106, enabled: false })).toEqual(
    ok({ autoMerge: { enabled: false, method: null } }),
  );
  await check(106, { autoMerge: false });
  const behind = { ...pull, number: 108 };
  await f.setDraft({ ...behind, draft: true });
  await check(108, { state: "draft", mergeable: "draft" });
  await f.setDraft({ ...behind, draft: false });
  await check(108, { state: "open", mergeable: "behind" });
  await f.updateBranch(pullRequests.updateBranch);
  await check(108, {
    headCommit: "b".repeat(40),
    mergeable: "clean",
    threads: [{ outdated: true }],
  });
  expect(await f.merge({ ...pullRequests.merge, number: 105 })).toMatchObject({
    failure: { code: "merge_refused" },
  });
  await check(105, { state: "open" });
  expect(await f.merge({ ...pullRequests.merge, expectedBase: "develop" })).toMatchObject({
    failure: { code: "forge_conflict" },
  });
  expect(await f.merge(pullRequests.merge)).toEqual(ok({ merged: true, commit: "c".repeat(40) }));
  await check(101, { state: "merged", viewer: { canMerge: false } });
  await f.setPullRequestState({ ...pull, number: 118, state: "closed" });
  await f.setPullRequestState({ ...pull, number: 116, state: "closed" });
  for (const refused of [
    await f.updateBranch({ ...pullRequests.updateBranch, number: 118 }),
    await f.setAutoMerge({ ...pullRequests.setAutoMerge, number: 116 }),
    await f.setPullRequestState(pullRequests.setPullRequestState),
    await f.setDraft(pullRequests.setDraft),
    await f.updateBranch({ ...pullRequests.updateBranch, number: 102 }),
    await f.setAutoMerge({ ...pullRequests.setAutoMerge, number: 102 }),
    await f.reply({ ...pullRequests.reply, thread: "t" }),
    await f.resolveThread({ ...pullRequests.resolveThread, thread: "thread-4" }),
  ])
    expect(refused).toMatchObject({ failure: { code: "forge_conflict" } });
  expect(await f.setDraft({ ...pullRequests.setDraft, number: 1 })).toMatchObject({
    failure: { code: "not_found" },
  });
  expect(await f.editIssue({ ...requests.editIssue, number: 101 })).toMatchObject({
    failure: { code: "not_found" },
  });
});

test.each(["lineComment", "review", "updateBranch", "merge", "setAutoMerge"] as const)(
  "sample %s rejects a different head without changing the pull request",
  async (key) => {
    const f = createMockForgeSource(project);
    const p = pullRequests[key];
    const before = await f.pullRequest({ number: p.number });
    const changed = "f".repeat(40);
    const send = {
      lineComment: () => f.lineComment({ ...pullRequests.lineComment, commit: changed }),
      review: () => f.review({ ...pullRequests.review, commit: changed }),
      updateBranch: () => f.updateBranch({ ...pullRequests.updateBranch, expectedHead: changed }),
      merge: () => f.merge({ ...pullRequests.merge, expectedHead: changed }),
      setAutoMerge: () => f.setAutoMerge({ ...pullRequests.setAutoMerge, expectedHead: changed }),
    };
    const result = await send[key]();
    expect(result).toMatchObject({ failure: { code: "forge_conflict" } });
    expect(await f.pullRequest({ number: p.number })).toEqual(before);
  },
);

test("the sample caps recent reviews, threads and replies with exact overflow flags", async () => {
  const f = createMockForgeSource(project);
  for (let i = 0; i < 9; i++) await f.reply(pullRequests.reply);
  const read = async () => {
    const detail = await f.pullRequest({ number: 101 });
    if (!detail.ok) throw Error();
    return methods["forge.pullRequest"].result.parse(detail.value).pullRequest;
  };
  expect((await read()).threads[0]!.commentsMore).toBe(false);
  await f.reply({ ...pullRequests.reply, body: "Latest" });
  const t = (await read()).threads[0]!;
  expect(t.commentsMore).toBe(true);
  expect(t.comments).toHaveLength(10);
  expect(t.comments.at(-1)?.body).toContain("Latest");
  for (let i = 0; i < 50; i++)
    await f.review({ ...pullRequests.review, comments: i === 0 ? [line] : [line, line] });
  const atLimit = await read();
  expect(atLimit.threadsMore).toBe(false);
  expect(atLimit.threads).toHaveLength(100);
  expect(atLimit.reviews).toHaveLength(50);
  await f.review({ ...pullRequests.review, event: "approve" });
  const over = await read();
  expect(over.threadsMore).toBe(true);
  expect(over.threads).toHaveLength(100);
  expect(over.reviews).toHaveLength(50);
  expect(over.reviews[0]?.state).toBe("approved");
});

test("pull summaries from actions qualify linked sessions on the selected machine only", async () => {
  const machine = "123456abcdef";
  const source = createMockSource({ projects: [sampleProject(project)], sessions: [] });
  const sample = createMockForgeSource(project, "s/1");
  source.forge = () => sample;
  const part = {
    source,
    name: "Build",
    translate: translated(machine),
    ready: () => true,
    retired: new AbortController().signal,
  };
  const route = routeForge(machine + "/" + project, (id) => (id === machine ? part : undefined));
  const p = { ...destination, number: 100 };
  for (const r of [
    await route.editPullRequest({
      ...p,
      expectedUpdatedAt: Date.UTC(2026, 9, 1) - 100000,
      title: "Updated",
    }),
    await route.setDraft({ ...p, draft: true }),
    await route.setPullRequestState({ ...p, state: "closed" }),
  ])
    expect(r).toMatchObject({ value: { pullRequest: { sessions: [machine + "/s/1"] } } });
});

const top = 2 ** 31 - 1;
const maxCommit = "A".repeat(64);
const longBody = "🌊".repeat(65503);
const longLine = {
  ...line,
  side: "old" as const,
  body: longBody,
  path: '"'.repeat(4096),
  startLine: 1,
  line: top,
};
const maxReview = {
  ...pullRequests.review,
  commit: maxCommit,
  body: longBody,
  comments: Array.from({ length: 50 }, () => longLine),
};
const threadId = "t-0_=".repeat(40);
const title = "🌊".repeat(256);
const description = "\u0001".repeat(65536);
const largest = {
  ...pullRequests,
  editPullRequest: { ...pullRequests.editPullRequest, title, body: description },
  review: maxReview,
  lineComment: { ...pullRequests.lineComment, ...longLine, commit: maxCommit },
  reply: { ...pullRequests.reply, thread: threadId, body: longBody },
  resolveThread: { ...pullRequests.resolveThread, thread: threadId },
  merge: { ...pullRequests.merge, title, message: description, expectedHead: maxCommit },
};
test.each(Object.keys(pullRequests) as PullWrite[])(
  "the checked bridge enforces the %s request and result limits inside one frame",
  async (key) => {
    const fake = fakeServer(connectedState(1));
    const project = "🌊".repeat(200);
    const source: ForgeSource = createForgeServerSource(fake.server, project);
    const sample = createMockForgeSource("a/b");
    const id = Number.MAX_SAFE_INTEGER;
    const pad = <T extends object>(data: T, mib: number) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ ...data, padding: "" })).length;
      return { ...data, padding: "x".repeat(mib * 1024 * 1024 - bytes) };
    };
    async function check<K extends PullWrite>(op: K, small: Request<K>, big: Request<K>) {
      const method = `forge.${op}` as const;
      const r = await sample[op](small);
      if (!r.ok) throw Error(r.failure.message);
      const params = {
        ...big,
        number: top,
        login: "🌊".repeat(39),
        repository: { forge: "github" as const, owner: "🌊".repeat(39), name: "🌊".repeat(100) },
        target: { project },
      };
      const budget = op === "review" ? 14 : 1;
      expect(encodeMessage({ id, type: "request", method, params }).length).toBeLessThan(
        budget * 1024 * 1024,
      );
      const full = pad(params, budget);
      const response = pad(r.value, 1);
      expect(encodeMessage({ id, type: "request", method, params: full }).length).toBeLessThan(
        maxFrameLength,
      );
      expect(encodeMessage({ id, type: "reply", result: response }).length).toBeLessThan(
        maxFrameLength,
      );
      const pending = source[op](full);
      expect(fake.waiting()).toEqual([method]);
      fake.replyTo(method, readOutcome(method, result(response)));
      expect(await pending).toEqual(r);
      expect(
        readOutcome(method, result({ ...response, padding: response.padding + "x" })).outcome,
      ).toBe("failure");
      for (const fields of [
        { ...full, padding: full.padding + "x" },
        { ...small, number: 0 },
        { ...small, number: top + 1 },
      ]) {
        const rejected = source[op](fields);
        expect(fake.waiting()).toEqual([]);
        expect(await rejected).toMatchObject({ failure: { code: "invalid_params" } });
      }
    }
    await check(key, pullRequests[key], largest[key]);
  },
);

test("the server source rejects invalid pull fields before any dispatch", async () => {
  const fake = fakeServer(connectedState(1));
  const f = createForgeServerSource(fake.server, project);
  const invalid = async (request: Promise<unknown>) => {
    expect(fake.waiting()).toEqual([]);
    expect(await request).toMatchObject({ failure: { code: "invalid_params" } });
  };
  for (const patch of [
    ...["", "/absolute", "../path", "a\0b", "🌊".repeat(1024) + "x"].map((path) => ({ path })),
    { line: 0 },
    { line: top + 1 },
    { startLine: 0 },
    { startLine: 1 },
    { startLine: 2 },
    ...["", " ", forgeCommentFooter, "\ud800", "x\0", "x\u007f", longBody + "x"].map((body) => ({
      body,
    })),
  ]) {
    await invalid(f.lineComment({ ...pullRequests.lineComment, ...patch }));
    await invalid(f.review({ ...pullRequests.review, comments: [{ ...line, ...patch }] }));
    if ("body" in patch) {
      await invalid(f.review({ ...pullRequests.review, ...patch }));
      await invalid(f.reply({ ...pullRequests.reply, ...patch }));
    }
  }
  await invalid(f.review({ ...pullRequests.review, comments: Array(51).fill(line) }));
  for (const thread of ["", "t/1", "t\0", "é", threadId + "x"]) {
    await invalid(f.reply({ ...pullRequests.reply, thread }));
    await invalid(f.resolveThread({ ...pullRequests.resolveThread, thread }));
  }
  for (const commit of [
    head.slice(1),
    head + "f",
    maxCommit.slice(1),
    maxCommit + "0",
    "z".repeat(40),
  ]) {
    await invalid(f.lineComment({ ...pullRequests.lineComment, commit }));
    await invalid(f.review({ ...pullRequests.review, commit }));
    await invalid(f.updateBranch({ ...pullRequests.updateBranch, expectedHead: commit }));
    await invalid(f.merge({ ...pullRequests.merge, expectedHead: commit }));
    await invalid(f.setAutoMerge({ ...pullRequests.setAutoMerge, expectedHead: commit }));
  }
  for (const titleText of ["", " ", "a\nb", "a\rb", "x\0", title + " "]) {
    await invalid(f.merge({ ...pullRequests.merge, title: titleText }));
    await invalid(f.editPullRequest({ ...pullRequests.editPullRequest, title: titleText }));
  }
  for (const body of ["\0", description + " "]) {
    await invalid(f.merge({ ...pullRequests.merge, message: body }));
    await invalid(f.editPullRequest({ ...pullRequests.editPullRequest, body }));
  }
  await invalid(f.editPullRequest({ ...pull, expectedUpdatedAt: 0 }));
  await invalid(f.merge({ ...pullRequests.merge, method: "rebase" }));
});

test("a stale sample edit and a merge on a closed pull leave the original data intact", async () => {
  const f = createMockForgeSource(project);
  const before = await f.pullRequest({ number: 101 });
  expect(
    await f.editPullRequest({ ...pullRequests.editPullRequest, expectedUpdatedAt: 0 }),
  ).toMatchObject({ failure: { code: "forge_conflict" } });
  expect(await f.pullRequest({ number: 101 })).toEqual(before);
  await f.setPullRequestState(pullRequests.setPullRequestState);
  const closed = await f.pullRequest({ number: 101 });
  expect(await f.merge(pullRequests.merge)).toMatchObject({ failure: { code: "merge_refused" } });
  expect(await f.pullRequest({ number: 101 })).toEqual(closed);
});

test.each([
  "inactive",
  "changed login",
  "sign-in failure",
  "different number",
  "different repository",
  "read failure",
])("checking a pull stops on %s", async (mode) => {
  const f = createMockForgeSource(project);
  const result = await f.pullRequest({ number: 101 });
  if (!result.ok) throw Error();
  const read = vi.spyOn(f, "pullRequest");
  const account = vi.spyOn(f, "account");
  if (mode === "sign-in failure")
    account.mockResolvedValueOnce(failed("No access", "forge_signed_out"));
  if (mode === "changed login")
    account.mockResolvedValueOnce(ok({ state: "signed-in", login: "other" }));
  if (mode === "different number")
    read.mockResolvedValueOnce(
      ok({ ...result.value, pullRequest: { ...result.value.pullRequest, number: 102 } }),
    );
  if (mode === "different repository")
    read.mockResolvedValueOnce(
      ok({ ...result.value, repository: { ...result.value.repository, name: "elsewhere" } }),
    );
  if (mode === "read failure") read.mockResolvedValueOnce(failed("Gone", "not_found"));
  const checked = await inspect(f, result.value, "ada", () => mode !== "inactive");
  expect(checked.ok).toBe(false);
  expect(account).toHaveBeenCalledExactlyOnceWith({ refresh: true });
  if (mode === "inactive" || mode === "changed login" || mode === "sign-in failure")
    expect(read).not.toHaveBeenCalled();
  else expect(read).toHaveBeenCalledExactlyOnceWith({ number: 101, refresh: true });
  if (mode === "read failure") expect(checked).toEqual(failed("Gone", "not_found"));
  if (mode === "sign-in failure") expect(checked).toEqual(failed("No access", "forge_signed_out"));
});

test.each(["changed login", "failed account", "matching login"] as const)(
  "a pull conflict refreshes both checks exactly once with a %s",
  async (mode) => {
    const f = createMockForgeSource(project);
    const target = await f.pullRequest({ number: 101 });
    if (!target.ok) throw Error();
    const account = vi.spyOn(f, "account");
    const read = vi.spyOn(f, "pullRequest");
    if (mode === "changed login")
      account.mockResolvedValueOnce(ok({ state: "signed-in", login: "other" }));
    if (mode === "failed account")
      account.mockResolvedValueOnce(failed("No access", "forge_signed_out"));
    const checked = await inspect(f, target.value, "ada", () => true, undefined, true);
    expect(account).toHaveBeenCalledExactlyOnceWith({ refresh: true });
    expect(read).toHaveBeenCalledExactlyOnceWith({ number: 101, refresh: true });
    expect(checked.ok).toBe(mode === "matching login");
  },
);

test.each([true, false])(
  "pull preparation negotiates fetch remote lookup (%s)",
  async (supported) => {
    const fake = fakeServer(connectedState(1));
    const source = createForgeServerSource(
      fake.server,
      project,
      (feature) => supported && feature === "forge-start-remote",
    );
    const params = { kind: "pullRequest" as const, number: 101 };
    const pending = source.startText({ ...params, repository: destination.repository });
    expect(fake.requests[0]!.params).toEqual({
      ...params,
      target,
      ...(supported && { repository: destination.repository }),
    });
    fake.replyTo("forge.startText", result({ text: "Review" }));
    expect((await pending).ok).toBe(!supported);
  },
);

test("stack calls are negotiated and a lost write reply is uncertain", async () => {
  const fake = fakeServer(connectedState(1));
  const request = vi.spyOn(fake.server, "request");
  const old = createForgeServerSource(fake.server, project);
  expect(old.stackMerge).toBe(false);
  expect(await old.previewStackMerge(pull)).toMatchObject({ ok: false });
  expect(fake.requests).toHaveLength(0);
  const source = createForgeServerSource(
    fake.server,
    project,
    (feature) => feature === "github-stack-merge",
  );
  expect(source.stackMerge).toBe(true);
  const preview = source.previewStackMerge(pull);
  expect(fake.requests.at(-1)?.options?.timeoutMs).toBe(45_000);
  const plan = methods["forge.previewStackMerge"].result.parse({
    method: "merge",
    layers: [
      { number: 100, title: "Grid", head: "a", base: "main", headCommit: head, action: "merge" },
      { number: 101, title: "Layout", head: "b", base: "a", headCommit: head, action: "merge" },
    ],
  });
  fake.replyTo("forge.previewStackMerge", result(plan));
  expect(await preview).toEqual(ok(plan));
  const pending = source.mergeStack({ ...pull, ...plan });
  expect(fake.requests.at(-1)?.options?.timeoutMs).toBe(600_000);
  expect(fake.requests.at(-1)?.params).toEqual({ ...pull, ...plan, target });
  fake.replyTo("forge.mergeStack", { outcome: "failure", reason: "connection_lost" });
  expect(await pending).toMatchObject({ failure: { code: "uncertain" } });
  expect(request).toHaveBeenCalledTimes(2);
  expect(fake.requests).toHaveLength(0);
});
