import { verifyItem, checkedSource } from "./identity";
import { methods, forgeCommentFooter, maxFrameLength, encodeMessage } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { project as sampleProject } from "../test/sessions";
import { readOutcome } from "../desktop/server";
import { connectedState, fakeServer, result } from "../test/server";
import { createMockSource } from "../sessions/mock";
import { translated } from "../sessions/whole-id";
import { ok, failed, appFailures } from "../sessions/project-actions";
import { createForgeServerSource } from "./server-source";
import { createMockForgeSource } from "./mock-source";
import { routeForge, type Read, type Request, type Write, type ForgeSource } from "./source";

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
const requests = {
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
  logSearch: { job: "51", text: "Build" },
} satisfies { [K in Read | Write]: Request<K> };
test.each(Object.keys(requests) as (Read | Write)[])(
  "checked request, reply and failures for %s",
  async (key) => {
    const fake = fakeServer(connectedState(1));
    const source = createMockSource({ projects: [sampleProject(project)], sessions: [] });
    const machine = "123456abcdef";
    source.forge = (id) => createForgeServerSource(fake.server, id);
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
      if (key === "account") expect(fake.requests[0]!.params).not.toHaveProperty("target");
      fake.replyTo(method, result(value));
      expect(await pending).toEqual(sample);
      for (const code of ["unknown_method", "forge_rate_limited"]) {
        const refused = server[key](p);
        fake.replyTo(method, { outcome: "error", code, message: "Wait" });
        expect(await refused).toEqual(
          failed(
            code === "unknown_method"
              ? "This server cannot show the forge yet. Update the server."
              : "Wait",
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

test("routes opaque projects and linked ids once, rejecting malformed and retired routes", async () => {
  const controller = new AbortController();
  const machine = "123456abcdef";
  const source = createMockSource({
    projects: [sampleProject(project), sampleProject("😀".repeat(200))],
    sessions: [],
  });
  const forge = vi.fn((id: string) => createMockForgeSource(id, "local/a/b"));
  source.forge = forge;
  const part = {
    source,
    name: "Machine",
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
  const sessions = [machine + "/local/a/b"];
  expect(await view.pullRequests({ limit: 1 })).toMatchObject({ value: { items: [{ sessions }] } });
  expect(await view.pullRequest({ number: 100 })).toMatchObject({
    value: { pullRequest: { sessions } },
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
  expect(await f.addComment({ ...requests.addComment, number: 100 })).toMatchObject({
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
  expect(await f.comments({ number: 101 })).toMatchObject({ failure: { code: "not_found" } });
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
