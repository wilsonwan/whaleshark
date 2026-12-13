import { verifyItem, checkedSource } from "./identity";
import { methods } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { project as sampleProject } from "../test/sessions";
import { readOutcome } from "../desktop/server";
import { connectedState, fakeServer, result } from "../test/server";
import { createMockSource } from "../sessions/mock";
import { translated } from "../sessions/whole-id";
import { ok, failed, appFailures } from "../sessions/project-actions";
import { createForgeServerSource } from "./server-source";
import { createMockForgeSource } from "./mock-source";
import { routeForge, type Read, type Request } from "./source";

const project = "a/b",
  target = { project };
const requests = {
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
} satisfies { [K in Read]: Request<K> };
test.each(Object.keys(requests) as Read[])(
  "checked request, reply and failures for %s",
  async (key) => {
    const fake = fakeServer(connectedState(1));
    const server = createForgeServerSource(fake.server, project);
    const mock = createMockForgeSource(project);
    async function check<K extends Read>(key: K, p: Request<K>) {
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
      const lost = server[key](p);
      fake.replyTo(method, { outcome: "failure", reason: "timeout" });
      expect(await lost).toEqual(failed(appFailures.timeout));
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
