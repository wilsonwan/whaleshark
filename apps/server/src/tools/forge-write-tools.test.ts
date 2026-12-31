import {
  type PermissionMode,
  methodExamples,
  methods,
  errorCode,
  maxForgeCommentLength,
  forgeCommentFooter,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { checkCheckout } from "../forge-read.ts";
import { questions } from "../fake-scripts.ts";
import { setupHandlers } from "../test-connection.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import {
  ToolCalls,
  needsTurnText,
  agentClosedText,
  endCalls,
  cancelledText,
  type ToolCallsOptions,
} from "./calls.ts";
import { listed, encodedBytes, catalogueProblem } from "./catalogue.ts";
import { firstTools } from "./first-tools.ts";
import { catalogueOf, findMatches } from "./find-tools.ts";
import { type ForgeTools, invalidInput } from "./forge-tools.ts";
import { forgeWriteTools } from "./forge-write-tools.ts";
import { setup } from "./test-session-tools.ts";
import { tick } from "./test-secrets.ts";
import { testTools } from "./test-catalogue.ts";
import { maxBodyBytes } from "./relay-buffers.ts";

const catalogue = catalogueOf(testTools());
const max = 2 ** 31 - 1;
const whale = "🐋";
const number = 42;
const basic = { title: "Report", body: "" };
const line = { path: "src/file", line: 2, startLine: 1, side: "old", body: "comment" };
const review = { number, commit: "a".repeat(40), event: "approve", body: "", comments: [line] };
const merge = { number, method: "squash" };
const inputs: Record<string, object> = {
  pull_request_link: { number },
  pull_request_unlink: { number },
  issue_link: { number },
  issue_unlink: { number },
  pull_request_create: basic,
  pull_request_review: review,
  pull_request_merge: merge,
  ci_rerun: { run: "opaque" },
  issue_create: basic,
  issue_comment: { number, body: "comment" },
  issue_update: { number, state: "open" },
};
const repository = { forge: "github", owner: "test-owner", name: "project" } as const;
const login = "test-login";
const checkout = {
  gitDir: "/repo",
  dev: 1n,
  ino: 2n,
  head: review.commit,
  branch: "topic",
  remote: "origin",
  host: "example.test",
};
const secret = "test-secret-373";
const pull = {
  ...methods["forge.pullRequest"].result.parse(methodExamples["forge.pullRequest"].result[0])
    .pullRequest,
  number,
  state: "open" as const,
  base: "main",
  headCommit: review.commit,
  mergeMethods: ["squash" as const],
};
const issue = methods["forge.issue"].result.parse(methodExamples["forge.issue"].result[0]).issue;
function harness(overrides: Partial<ForgeTools> = {}, mode: PermissionMode = "full-access") {
  const h = setup({ mode });
  let options!: Omit<ToolCallsOptions, "log">;
  setupHandlers({
    onTools: (tools) => {
      options = tools;
    },
  });
  const secrets = new GivenSecrets();
  secrets.add(1, secret);
  const destination = vi.fn(async () => ({ repository, login, checkout }));
  const submit = vi.fn<ForgeTools["forge.merge"]>(async () => ({ merged: true, commit: null }));
  const forge: ForgeTools = {
    ...options.forge!(),
    destination,
    "forge.pullRequest": async () => ({ pullRequest: pull, repository }),
    "forge.merge": submit,
    linkIssue: vi.fn(),
    ...overrides,
  };
  const logs: string[] = [];
  const calls = new ToolCalls({
    ...options,
    sessions: () => h.sessions,
    forge: () => forge,
    catalogue,
    clock: h.clock,
    log: (line) => logs.push(line),
    conversation: () => ({
      ...h.optionsForTools.conversation!(),
      scrub: (_, text, options) => secrets.scrub(text, options),
    }),
  });
  const call = (
    name: string,
    args: unknown,
    signal = new AbortController().signal,
    id = h.caller,
  ) => calls.call(h.grant(id), { name, args, signal, load: () => {} });
  const start = async () => {
    h.sessions.send({ session: h.caller, text: "go" });
    await tick();
  };
  return { ...h, secrets, launcherCall: h.call, call, start, submit, forge, destination, logs };
}
function accepts(name: string, args: object, valid = true) {
  expect(catalogue.entries.get(name)!.input.safeParse(args).success, name).toBe(valid);
}
test("watch is discoverable, strictly boolean and always asks during a turn", async () => {
  const name = "pull_request_watch";
  const tool = catalogue.entries.get(name)!;
  expect(tool).toMatchObject({ core: false, askFirst: true, area: "forge", needsTurn: true });
  expect(catalogue.preAllowed).not.toContain(name);
  expect(findMatches(name, firstTools()).names).toContain(name);
  expect(encodedBytes(listed(tool).inputSchema)).toBeLessThanOrEqual(4096);
  for (const args of [{}, { on: 1 }, { on: true, session: "other" }]) accepts(name, args, false);
  const change = vi.fn(async () => ({ watch: null }));
  const h = harness({
    watches: { target: () => ({ repository, number, title: "Title", version: "1:1" }), change },
  });
  expect(await h.call(name, { on: true })).toEqual({ error: needsTurnText });
  await h.start();
  for (let i = 0; i < 16; i++)
    h.agent.report({ type: "request", key: String(i), details: { kind: "question", questions } });
  expect(await h.call(name, { on: false })).toEqual({
    error: expect.stringMatching(/^limit_reached:/),
  });
  expect(change).not.toHaveBeenCalled();
});
test("eleven strict bounded forge writes load by name with adapter permissions", () => {
  expect(catalogueProblem([...catalogue.entries.values()])).toBeUndefined();
  expect(forgeWriteTools.map((t) => t.name).sort()).toEqual(Object.keys(inputs).sort());
  for (const tool of forgeWriteTools) {
    const { name } = tool;
    expect(tool).toMatchObject({
      core: false,
      askFirst: true,
      area: "forge",
      needsTurn: name === "pull_request_merge",
    });
    expect(catalogue.preAllowed).not.toContain(name);
    expect(findMatches(name, firstTools()).names).toContain(name);
    expect(encodedBytes(listed(tool).inputSchema)).toBeLessThanOrEqual(4096);
    accepts(name, inputs[name]!);
    for (const field of ["target", "repository", "login", "session", "tool", "unknown"])
      accepts(name, { ...inputs[name], [field]: 1 }, false);
    if ("number" in inputs[name]!)
      for (const n of [0, 1, max, max + 1, "1", 1.5])
        accepts(name, { ...inputs[name], number: n }, n === 1 || n === max);
  }
});
const createResult = { number, url: null, created: true };

test("creating a pull request only pushes for an explicit boolean true", async () => {
  const name = "pull_request_create";
  for (const push of [null, 1, 0, "true", "false", {}]) accepts(name, { ...basic, push }, false);
  accepts(name, { ...basic, push: true });
  expect(catalogue.asksPerson).not.toContain(name);
  const create = vi.fn<ForgeTools["create"]>(async () => createResult);
  const h = harness({ create });
  for (const args of [basic, { ...basic, push: false }]) {
    expect(await h.call(name, args)).toEqual({ text: JSON.stringify(createResult) });
    const [target, fields] = create.mock.lastCall!;
    expect(target.tool.push).toBeUndefined();
    expect(fields).toEqual({ ...basic, draft: false });
  }
  expect(await h.call(name, { ...basic, push: true })).toEqual({
    error: expect.stringMatching(/^not_allowed: .*running turn/),
  });
  expect(create).toHaveBeenCalledTimes(2);
});

function pushHarness(
  mode: PermissionMode,
  path: string | null = "/checkout/hidden\u202e/pre-push",
) {
  return harness(
    {
      create: async ({ tool }) => {
        await tool.push!.approve("topic", "origin", path === null ? null : [path]);
        return createResult;
      },
    },
    mode,
  );
}

test.each(["ask", "auto", "accept-edits"] as const)(
  "push approval in %s is for one push only",
  async (mode) => {
    const h = pushHarness(mode);
    await h.start();
    const session = h.caller;
    const pending = h.call("pull_request_create", { ...basic, push: true });
    await tick();
    const request = h.data(session).request!.id;
    const item = h.sessions.fetch({ session }).items.find((entry) => entry.id === request);
    if (item?.kind !== "request" || item.details.kind !== "approval")
      throw Error("missing approval");
    expect(item.details.choices).toEqual([
      { id: "allow", label: "Allow once", allows: true, reach: "once" },
      { id: "deny", label: "Do not push", allows: false },
    ]);
    expect(item.details.subject).toEqual({
      kind: "tool",
      name: "pull_request_create",
      input: '{"branch":"topic","remote":"origin","hooks":["/checkout/hidden\\u202e/pre-push"]}',
    });
    h.sessions.answer({ session, request, answer: { kind: "approval", choice: "deny" } });
    expect(await pending).toEqual({ error: expect.stringMatching(/^not_allowed:/) });
  },
);

test.each(["ask", "auto", "accept-edits", "full-access"] as const)(
  "a configured pre-push command has no safe path preview in %s",
  async (mode) => {
    const h = pushHarness(mode, null);
    await h.start();
    const result = await h.call("pull_request_create", { ...basic, push: true });
    expect(result).toEqual(
      mode === "full-access"
        ? { text: JSON.stringify(createResult) }
        : { error: expect.stringMatching(/^not_allowed: .*configured pre-push command/) },
    );
    expect(h.data(h.caller).request).toBeFalsy();
  },
);

test("secret, ambiguous and over-budget previews cannot ask or push", async () => {
  for (const path of ["/" + secret, "a\nb", whale.repeat(2048), "https://example.test/repo"]) {
    const h = pushHarness("ask", path);
    await h.start();
    expect(await h.call("pull_request_create", { ...basic, push: true })).toEqual({
      error: expect.stringMatching(/^not_allowed: .*preview/),
    });
    expect(h.data(h.caller).request).toBeFalsy();
  }
});

test("full access lets Git run a hook and a full request queue stops a push in ask mode", async () => {
  for (const mode of ["full-access", "ask"] as const) {
    const h = pushHarness(mode);
    await h.start();
    for (let i = 0; i < 16; i++)
      h.agent.report({ type: "request", key: String(i), details: { kind: "question", questions } });
    const result = await h.call("pull_request_create", { ...basic, push: true });
    expect(result).toEqual(
      mode === "full-access"
        ? { text: JSON.stringify(createResult) }
        : { error: expect.stringMatching(/^limit_reached: Could not get approval/) },
    );
  }
});

test("a mode change invalidates a pending push even on allow", async () => {
  const h = pushHarness("ask");
  await h.start();
  const session = h.caller;
  const pending = h.call("pull_request_create", { ...basic, push: true });
  await tick();
  const request = h.data(session).request!.id;
  await h.sessions.setMode({ session, mode: "full-access" });
  h.sessions.answer({ session, request, answer: { kind: "approval", choice: "allow" } });
  expect(await pending).toEqual({ error: expect.stringMatching(/^not_allowed: .*mode changed/) });
});

test("cancelling the tool withdraws the push question", async () => {
  const h = pushHarness("ask");
  await h.start();
  const controller = new AbortController();
  const pending = h.call("pull_request_create", { ...basic, push: true }, controller.signal);
  await tick();
  const request = h.data(h.caller).request!.id;
  controller.abort();
  expect(await pending).toEqual({ error: cancelledText });
  expect(
    h.sessions.fetch({ session: h.caller }).items.find((row) => row.id === request),
  ).toMatchObject({ outcome: "cancelled" });
});

test("titles, descriptions, branch bytes, run identifiers and metadata count raw input", () => {
  for (const name of ["issue_create", "pull_request_create"]) {
    accepts(name, { title: whale.repeat(256), body: whale.repeat(65536) });
    for (const title of [
      "",
      " ",
      "x\0",
      "a\nb",
      "a\rb",
      "a\u2028",
      "a\u2029",
      "a\u0085",
      " " + whale.repeat(256),
    ])
      accepts(name, { ...basic, title }, false);
    for (const body of ["a\0", whale.repeat(65537)]) accepts(name, { ...basic, body }, false);
  }
  const base = whale.repeat(63) + "abc";
  accepts("pull_request_create", { ...basic, base });
  for (const value of [base + "a", "-b", "x..y", "a\0", ""])
    accepts("pull_request_create", { ...basic, base: value }, false);
  accepts("ci_rerun", { run: whale.repeat(40), failedOnly: false });
  for (const run of ["", whale.repeat(41), "x\0", 1]) accepts("ci_rerun", { run }, false);
  for (const [field, count, length] of [
    ["assignees", 10, 39],
    ["labels", 50, 100],
  ] as const) {
    const list = Array.from(
      { length: count },
      (_, i) => String(i).padStart(2, "0") + whale.repeat(length - 2),
    );
    for (const [name, input] of [
      ["issue_create", basic],
      ["issue_update", { number }],
    ] as const) {
      accepts(name, { ...input, [field]: list });
      accepts(name, { ...input, [field]: [] });
      for (const value of [
        [...list, "extra"],
        ["X", "x"],
        [" "],
        ["a\0"],
        ["x\t"],
        [""],
        [whale.repeat(length + 1)],
      ])
        accepts(name, { ...input, [field]: value }, false);
    }
  }
  for (const field of ["milestone", "parent"])
    for (const value of [null, 0, 1, max, max + 1])
      accepts("issue_create", { ...basic, [field]: value }, value !== 0 && value !== max + 1);
});
test("review lines, paths, commits and bodies have strict limits", () => {
  const path = whale.repeat(1024);
  const body = whale.repeat(maxForgeCommentLength);
  for (const commit of ["a".repeat(40), "F".repeat(64)])
    accepts("pull_request_review", {
      ...review,
      commit,
      body,
      event: "request-changes",
      comments: Array(50).fill({ ...line, path, line: max, startLine: max - 1 }),
    });
  for (const commit of [
    "a".repeat(39),
    "a".repeat(41),
    "a".repeat(63),
    "a".repeat(65),
    "x".repeat(40),
  ])
    accepts("pull_request_review", { ...review, commit }, false);
  for (const bad of [
    { path: path + "x" },
    { path: "../file" },
    { path: "a\0" },
    { side: "both" },
    { unknown: true },
    { startLine: 0 },
    { startLine: 2 },
    { startLine: 3 },
    { line: 0 },
    { line: max + 1 },
    { body: "" },
  ])
    accepts("pull_request_review", { ...review, comments: [{ ...line, ...bad }] }, false);
  accepts("pull_request_review", { ...review, comments: Array(51).fill(line) }, false);
  for (const event of ["comment", "request-changes", "other"])
    accepts("pull_request_review", { ...review, event }, false);
  for (const value of [
    body,
    "a\t\r\n",
    body + "x",
    " ",
    "\0",
    "\ud800",
    "x\u007f",
    forgeCommentFooter,
  ]) {
    const ok = value === body || value === "a\t\r\n";
    accepts("issue_comment", { number, body: value }, ok);
    accepts("pull_request_review", { ...review, body: value }, ok);
    accepts("pull_request_review", { ...review, comments: [{ ...line, body: value }] }, ok);
  }
});
test("edits and duplicate closure require precisely their companion fields", () => {
  for (const fields of [
    {},
    { body: "" },
    { title: "title" },
    { state: "open", reason: "completed" },
    { labels: [], reason: "duplicate", duplicateOf: 1 },
    { state: "closed", reason: "duplicate" },
    { state: "closed", reason: "duplicate", duplicateOf: number },
    { state: "closed", duplicateOf: 1 },
    { labels: [], expectedUpdatedAt: 1 },
    { milestone: 0 },
    { milestone: max + 1 },
    { state: "other" },
    { state: "closed", reason: "invalid" },
  ])
    accepts("issue_update", { number, ...fields }, false);
  for (const expectedUpdatedAt of [0, Number.MAX_SAFE_INTEGER, -1, 1.2, 2 ** 53])
    accepts(
      "issue_update",
      { number, expectedUpdatedAt, body: "" },
      expectedUpdatedAt === 0 || expectedUpdatedAt === Number.MAX_SAFE_INTEGER,
    );
  for (const duplicateOf of [0, 1, max, max + 1])
    accepts(
      "issue_update",
      { number, state: "closed", reason: "duplicate", duplicateOf },
      duplicateOf === 1 || duplicateOf === max,
    );
});
test("the encoded review fits exactly once, rejecting escapes and secrets before resolution", async () => {
  const submit = vi.fn<ForgeTools["forge.review"]>(async () => ({
    review: { state: "approved", submittedAt: 1 },
  }));
  const h = harness({ "forge.review": submit });
  const name = "pull_request_review";
  const args = {
    ...review,
    body: whale.repeat(65000),
    comments: [{ ...line, body: '"'.repeat(100) }],
  };
  const remaining =
    maxBodyBytes -
    encodedBytes({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
  args.comments[0]!.body += "x".repeat(remaining);
  expect(await h.call(name, args)).toHaveProperty("text");
  for (const body of [
    args.comments[0]!.body + "x",
    secret,
    "ghp_fake",
    "Authorization: fake",
    "https://me:pw@example.test/",
  ]) {
    expect(await h.call(name, { ...args, comments: [{ ...line, body }] })).toEqual({
      error: invalidInput,
    });
  }
  expect(submit).toHaveBeenCalledTimes(1);
  expect(h.destination).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ target: { session: h.caller }, repository, login, ...args }),
  );
  for (const value of [login, secret, line.path, review.commit, "ghp_fake"])
    expect(h.logs.join("")).not.toContain(value);
});
test("warnings survive escaping, secrets and unsafe URLs never leave the session", async () => {
  const warning = secret + "ghp_example " + "\u0001".repeat(1000);
  const create = vi.fn<ForgeTools["forge.createIssue"]>(async () => ({
    issue: { ...issue, url: "https://example.org/?token=private" },
    metadataFailed: warning,
    parentFailed: warning,
  }));
  const h = harness({ "forge.createIssue": create });
  const result = await h.call("issue_create", basic);
  if (!("text" in result)) throw Error("missing result");
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(8192);
  expect(JSON.parse(result.text)).toEqual({
    number: issue.number,
    metadataFailed: expect.stringContaining("[secret]"),
    parentFailed: expect.stringContaining("[secret]"),
  });
  for (const value of [secret, "ghp_example", "private"])
    expect(result.text.includes(value)).toBe(false);
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ ...basic, labels: [], assignees: [], milestone: null, parent: null }),
  );
});
test("an unsafe identifier fails closed and diagnostics are fixed", async () => {
  const h = harness({
    "forge.addComment": async () => ({ comment: { ...pull.commentPage.items[0]!, id: secret } }),
    "forge.rerunRun": async () => {
      throw new MethodError(errorCode.forgeNoPermission, secret + "\nraw");
    },
  });
  expect(await h.call("issue_comment", inputs.issue_comment)).toEqual({
    error: expect.stringMatching(/^forge_failed:/),
  });
  expect(await h.call("ci_rerun", { run: "opaque" })).toEqual({
    error: expect.stringMatching(/^forge_no_permission: [^\n]+$/),
  });
  expect(h.logs.join("")).not.toContain(secret);
});
test("no turn, disallowed method, draft and sixteen pending questions cannot merge", async () => {
  const h = harness();
  expect(await h.call("pull_request_merge", merge)).toEqual({ error: needsTurnText });
  expect(h.destination).not.toHaveBeenCalled();
  await h.start();
  const result = vi.fn();
  await Promise.race([
    h.call("pull_request_merge", { number, method: "merge" }).then(result),
    tick(),
  ]);
  expect(result).toHaveBeenCalledWith({
    error: invalidInput,
  });
  h.forge["forge.pullRequest"] = async () => ({
    repository,
    pullRequest: { ...pull, state: "draft" },
  });
  expect(await h.call("pull_request_merge", merge)).toEqual({
    error: expect.stringMatching(/^forge_failed:/),
  });
  h.forge["forge.pullRequest"] = async () => ({ repository, pullRequest: pull });
  for (let i = 0; i < 16; i++)
    h.agent.report({ type: "request", key: String(i), details: { kind: "question", questions } });
  result.mockClear();
  await Promise.race([h.call("pull_request_merge", merge).then(result), tick()]);
  expect(result).toHaveBeenCalledWith({
    error: expect.stringMatching(/^limit_reached:/),
  });
  expect(h.submit).not.toHaveBeenCalled();
});
test.each(["cancel", "revoke", "turn", "watch-cancel", "watch-revoke", "watch-turn"])(
  "the launcher and adapter cannot settle a person-only request before %s",
  async (how) => {
    const change = vi.fn(async () => ({ watch: null }));
    const h = harness({
      watches: {
        target: () => ({
          repository,
          number,
          title: secret + "\u202e" + whale.repeat(200),
          version: "1:0",
        }),
        change,
      },
      "forge.pullRequest": async () => ({
        repository,
        pullRequest: { ...pull, title: secret + "\u202e" + whale.repeat(200) },
      }),
    });
    const session = (await h.launch()).session.id;
    await tick();
    const controller = new AbortController();
    const pending = how.startsWith("watch-")
      ? h.call("pull_request_watch", { on: true }, controller.signal, session)
      : h.call("pull_request_merge", merge, controller.signal, session);
    await tick();
    const request = h.data(session).request!.id;
    const items = () => h.sessions.fetch({ session }).items;
    const item = items().at(-1)!;
    expect(JSON.stringify(item).includes(secret)).toBe(false);
    if (
      item.kind !== "request" ||
      item.details.kind !== "approval" ||
      item.details.subject.kind !== "tool"
    )
      throw Error("no preview");
    const input = item.details.subject.input!;
    expect(input).toContain("\\u202e");
    expect(Array.from(JSON.parse(input).title)).toHaveLength(120);
    h.agent.report({ type: "request-withdrawn", key: request });
    for (const answers of [null, [{ chosen: [], written: "merge" }]])
      expect(await h.launcherCall("session_answer", { session, request, answers })).toEqual({
        error: expect.stringMatching(/^not_allowed:/),
      });
    expect(h.data(session).request!.id).toBe(request);
    if (how.endsWith("cancel")) controller.abort();
    if (how.endsWith("revoke")) endCalls(h.grant(session), agentClosedText);
    if (how.endsWith("turn")) h.agent.report({ type: "turn-ended", outcome: "done" });
    const result = await pending;
    expect(result).toHaveProperty("error");
    if (how.endsWith("cancel")) expect(result).toEqual({ error: cancelledText });
    expect(items().find((row) => row.id === request)).toMatchObject({ outcome: "cancelled" });
    expect(() =>
      h.sessions.answer({ session, request, answer: { kind: "approval", choice: "merge" } }),
    ).toThrow();
    expect(h.submit).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  },
);

test("destination limits and unsafe identities are checked before forwarding", async () => {
  const send = vi.fn<ForgeTools["forge.createIssue"]>(async () => ({ issue }));
  const h = harness({ "forge.createIssue": send });
  for (const [key, limit] of [
    ["owner", 39],
    ["name", 100],
    ["login", 39],
  ] as const) {
    for (const value of ["", whale.repeat(limit), whale.repeat(limit + 1), secret, "x\0"]) {
      h.forge.destination = async () => ({
        checkout,
        login: key === "login" ? value : login,
        repository: key === "login" ? repository : { ...repository, [key]: value },
      });
      const result = await h.call("issue_create", basic);
      expect("text" in result).toBe(Array.from(value).length === limit);
    }
  }
  expect(send).toHaveBeenCalledTimes(3);
});

test.each(["cancel", "revoke"])("no further metadata after %s during an edit", async (how) => {
  const controller = new AbortController();
  const labels = vi.fn<ForgeTools["forge.setLabels"]>();
  const h = harness({ "forge.setLabels": labels });
  h.forge["forge.editIssue"] = async () => {
    if (how === "cancel") controller.abort();
    else endCalls(h.grant(h.caller), agentClosedText);
    return { issue };
  };
  expect(
    await h.call(
      "issue_update",
      { number, title: "Edit", expectedUpdatedAt: 0, labels: [] },
      controller.signal,
    ),
  ).toEqual({ error: how === "cancel" ? cancelledText : agentClosedText });
  await tick();
  expect(labels).not.toHaveBeenCalled();
});

test("a lost metadata reply preserves earlier fields and stops before state", async () => {
  const state = vi.fn<ForgeTools["forge.setIssueState"]>();
  const labels = vi.fn<ForgeTools["forge.setLabels"]>(async () => ({ labels: [] }));
  const h = harness({
    "forge.setLabels": labels,
    "forge.setIssueState": state,
    "forge.setMilestone": async (params) => {
      params.tool!.outcome.status = "sent";
      throw new MethodError(errorCode.timedOut, secret);
    },
  });
  const result = await h.call("issue_update", {
    number,
    labels: [],
    milestone: null,
    state: "open",
  });
  if (!("text" in result)) throw Error("missing partial result");
  expect(JSON.parse(result.text)).toEqual({
    number,
    applied: ["labels"],
    code: "timed_out",
    message: expect.stringContaining("may have happened"),
  });
  expect(labels).toHaveBeenCalledWith(
    expect.objectContaining({ labels: [], number, repository, login }),
  );
  expect(state).not.toHaveBeenCalled();
  expect(h.logs).toHaveLength(1);
  expect(h.logs[0]).toContain("timed_out");
});

test("clearing sets, reopening and the default close reason preserve omitted fields", async () => {
  const state = vi.fn<ForgeTools["forge.setIssueState"]>(async ({ state }) => ({
    issue: { ...issue, state },
  }));
  const h = harness({
    "forge.setIssueState": state,
    "forge.setAssignees": async () => ({ assignees: [] }),
    "forge.setMilestone": async () => ({ milestone: null }),
  });
  expect(
    await h.call("issue_update", { number, state: "open", assignees: [], milestone: null }),
  ).toEqual({
    text: JSON.stringify({ number, applied: ["assignees", "milestone", "state"], state: "open" }),
  });
  expect(state.mock.calls[0]![0]).not.toHaveProperty("reason");
  await h.call("issue_update", { number, state: "closed" });
  expect(state.mock.calls[1]![0]).toMatchObject({ number, state: "closed", reason: "completed" });
});

test("the returned run is authoritative and provider failures never include diagnostics", async () => {
  const run = methods["forge.rerunRun"].result.parse(
    methodExamples["forge.rerunRun"].result[0],
  ).run;
  const rerun = vi.fn<ForgeTools["forge.rerunRun"]>(async () => ({ run }));
  const h = harness({ "forge.rerunRun": rerun });
  expect(await h.call("ci_rerun", { run: "opaque", failedOnly: false })).toEqual({
    text: JSON.stringify({ run: run.id, status: run.status }),
  });
  expect(rerun).toHaveBeenCalledWith(
    expect.objectContaining({ run: "opaque", failedOnly: false, repository, login }),
  );
  for (const code of [
    "forge_unavailable",
    "forge_signed_out",
    "forge_rate_limited",
    "merge_refused",
    "not_found",
    "invalid_params",
    "unrecognised",
  ]) {
    rerun.mockRejectedValueOnce(new MethodError(code, secret + "\nraw diagnostic"));
    const result = await h.call("ci_rerun", { run: "opaque" });
    if (!("error" in result)) throw Error("expected refusal");
    const prefix =
      code === "invalid_params" ? "invalid_input" : code === "unrecognised" ? "forge_failed" : code;
    expect(result.error.startsWith(prefix + ": ")).toBe(true);
    expect(result.error).not.toMatch(/\n|raw diagnostic|test-secret/);
    expect(result.error.length).toBeLessThanOrEqual(1024);
  }
});

test.each(["gitDir", "remote", "host"])("checkout comparison includes %s", (field) => {
  expect(() => checkCheckout({ ...checkout, [field]: "elsewhere" }, checkout)).toThrow(
    expect.objectContaining({ code: errorCode.forgeConflict }),
  );
});

test.each(["cancellation", "a newly given value"])(
  "merge checks for %s immediately after approval",
  async (change) => {
    const h = harness();
    await h.start();
    const controller = new AbortController();
    const pending = h.call("pull_request_merge", merge, controller.signal);
    await tick();
    h.sessions.answer({
      session: h.caller,
      request: h.data(h.caller).request!.id,
      answer: { kind: "approval", choice: "merge" },
    });
    if (change === "cancellation") controller.abort();
    else h.secrets.add(1, pull.headCommit);
    expect(await pending).toEqual({
      error: change === "cancellation" ? cancelledText : expect.stringMatching(/^forge_failed:/),
    });
    await tick();
    expect(h.submit).not.toHaveBeenCalled();
  },
);

test.each([
  ["pull_request", "pullRequest"],
  ["issue", "issue"],
] as const)("%s links and unlinks take one number or one address", async (prefix, kind) => {
  const link = vi.fn<ForgeTools["link"]>(async () => ({
    number,
    title: "Title",
    state: "open",
    linkedBy: "tool",
  }));
  const unlink = vi.fn<ForgeTools["unlink"]>(async () => ({ number, unlinked: true }));
  const h = harness({ link, unlink });
  const url = "https://github.com/acme/widget/pull/42";
  for (const [name, action] of [
    [prefix + "_link", link],
    [prefix + "_unlink", unlink],
  ] as const) {
    for (const input of [{}, { number, url }, { number: 0 }]) accepts(name, input, false);
    for (const input of [{ number }, { url }]) {
      expect(await h.call(name, input)).not.toHaveProperty("error");
      expect(action.mock.lastCall?.slice(1)).toEqual([kind, input]);
    }
  }
});
