import { expect, test } from "vite-plus/test";
import {
  entityListSchema,
  featuresInUse,
  isMethodName,
  methodExamples,
  serverFeatures,
  supportedFeatures,
  webhooksFeature,
  webhookMethods,
  webhookFilterSchema,
  webhookValue,
  validWebhookPath,
  matchesWebhook,
  deliverySchema,
  maxWebhookBodyBytes,
  maxWebhookHeaderBytes,
  maxWebhookKeptBytes,
  maxWebhookPromptBytes,
  webhookDays,
  webhookTimeoutMs,
  webhookSkewSeconds,
  webhookPort,
} from "./index.ts";

const create = webhookMethods["webhooks.create"];
const plan = create.params.parse(methodExamples["webhooks.create"].params[0]);
const hook = create.result.parse(methodExamples["webhooks.create"].result[0]).webhook;
const key = { id: hook.id, ifUpdatedAt: hook.updatedAt };
const history = webhookMethods["webhooks.deliveries"].result;
const started = history.parse(methodExamples["webhooks.deliveries"].result[0]).deliveries[0]!;

test("the eleven calls have examples and dispatch and are announced in both hellos", () => {
  expect(webhooksFeature).toBe("webhooks");
  expect(serverFeatures).toContain(webhooksFeature);
  expect(supportedFeatures).toContain(webhooksFeature);
  expect(Object.keys(webhookMethods)).toHaveLength(11);
  for (const name of Object.keys(webhookMethods) as (keyof typeof webhookMethods)[]) {
    expect(isMethodName(name)).toBe(true);
    const examples = methodExamples[name];
    for (const kind of ["params", "result"] as const) {
      expect(examples[kind].length).toBeGreaterThan(0);
      for (const value of examples[kind])
        expect(webhookMethods[name][kind].parse(value)).toEqual(value);
    }
  }
});

test("a connection uses webhooks only when both ends know them", () => {
  const app = { features: [...supportedFeatures] };
  const hub = { features: [...serverFeatures] };
  const older = { features: ["guests"] };
  expect(featuresInUse(app, hub)).toContain(webhooksFeature);
  expect(featuresInUse(older, hub)).not.toContain(webhooksFeature);
  expect(featuresInUse(app, older)).not.toContain(webhooksFeature);
});

test("sessions can name a webhook and an older server can leave it out", () => {
  const data = {
    project: "repo",
    agent: "codex",
    title: "",
    state: "idle",
    created: 1,
    lastActivity: 1,
  };
  const session = { kind: "session", id: "run", seq: 1, data };
  const fromHook = { ...session, id: "other", data: { ...data, webhook: hook.id } };
  expect(entityListSchema.parse([session, fromHook])).toMatchObject([session, fromHook]);
});

test("the directory tells apps to refresh without carrying the webhook", () => {
  const item = { kind: "webhooks", id: "machine", seq: 1, data: { revision: 1 } };
  expect(
    entityListSchema.parse([
      { ...item, data: { revision: 1, secret: "ignored" } },
      { ...item, data: { revision: -1 } },
      { ...item, kind: "future" },
    ]),
  ).toEqual([item]);
});

test("only an outside audience can confirm a public name", () => {
  const set = webhookMethods["webhooks.set"].params;
  for (const to of ["network", "anyone"])
    expect(set.safeParse({ on: true, to }).success).toBe(true);
  for (const change of [
    { on: false, to: "anyone" },
    { on: true, to: "here" },
    { on: true, to: "network", name: "http://example.com" },
  ])
    expect(set.safeParse({ name: "hooks.kite.ts.net", ...change }).success).toBe(false);
});

test("creation defaults to off and ten per hour with an optional filter and model", () => {
  const input = {
    name: "Build",
    project: "repo",
    prompt: "Fix",
    agent: "codex",
    mode: "auto",
    sender: "other",
  };
  expect(create.params.parse(input)).toEqual({
    ...input,
    enabled: false,
    perHour: 10,
    model: null,
    thinkingLevel: null,
    filter: null,
  });
  for (const perHour of [1, 60])
    expect(
      create.params.safeParse({
        ...input,
        name: "😀".repeat(60),
        prompt: "😀".repeat(8000),
        perHour,
        mode: "accept-edits",
      }).success,
    ).toBe(true);
  expect(create.params.safeParse({ ...input, thinkingLevel: "high" }).success).toBe(false);
});

test("creation and edits reject invalid choices, unrestricted modes and extra switches", () => {
  const update = webhookMethods["webhooks.update"].params;
  for (const bad of [
    { name: "x".repeat(61) },
    { name: " " },
    { prompt: " " },
    { prompt: "x".repeat(8001) },
    { mode: "full-access" },
    { mode: "unknown" },
    { sender: "unsigned" },
    { signature: false },
    { perHour: 0 },
    { perHour: 61 },
    { perHour: 1.5 },
    { project: "no-folder" },
    { agent: "!" },
    { model: null, thinkingLevel: "high" },
    { worktree: false },
    { secret: "test" },
    { filter: { events: [], conditions: [], code: "true" } },
  ]) {
    expect(create.params.safeParse({ ...plan, ...bad }).success).toBe(false);
    expect(update.safeParse({ ...key, ...bad }).success).toBe(false);
  }
  for (const bad of [
    key,
    { id: hook.id, enabled: true },
    { ...key, ifUpdatedAt: -1, enabled: true },
  ])
    expect(update.safeParse(bad).success).toBe(false);
  expect(update.parse({ ...key, filter: null })).toEqual({ ...key, filter: null });
});

test("filters bound both lists and accept only dotted names and list positions", () => {
  const item = { path: "a.b-c.0._1", op: "is", text: "text" };
  const events = Array(10).fill("push");
  const conditions = Array(10).fill(item);
  expect(webhookFilterSchema.parse({ events, conditions })).toEqual({ events, conditions });
  for (const bad of [
    { events: [...events, "x"], conditions },
    { events, conditions: [...conditions, item] },
    { events, conditions: [{ ...item, op: "matches" }] },
  ])
    expect(webhookFilterSchema.safeParse(bad).success).toBe(false);
  for (const path of [
    "",
    "a.",
    ".a",
    "a..b",
    "a.01",
    "a.-1",
    "a[0]",
    "a.*",
    "a()",
    "a".repeat(257),
  ]) {
    expect(validWebhookPath(path)).toBe(false);
    expect(webhookFilterSchema.safeParse({ events, conditions: [{ ...item, path }] }).success).toBe(
      false,
    );
  }
  expect(webhookValue({}, "toString")).toBeUndefined();
  expect(webhookValue([], "length")).toBeUndefined();
  expect(webhookValue(["x"], "0")).toBe("x");
});

test("events are alternatives and all conditions must match literal data", () => {
  const body = {
    action: "opened",
    issue: { state: "open", labels: [{ name: "bugfix" }], title: null },
  };
  expect(matchesWebhook(null, null, body)).toBe(true);
  const filter = { ...plan.filter!, events: ["issues", "other"] };
  expect(matchesWebhook(filter, "other", body)).toBe(true);
  for (const name of [null, "issue"]) expect(matchesWebhook(filter, name, body)).toBe(false);
  for (const change of [
    { state: "closed" },
    { state: undefined },
    { labels: [] },
    { title: undefined },
  ])
    expect(matchesWebhook(filter, "issues", { ...body, issue: { ...body.issue, ...change } })).toBe(
      false,
    );
  expect(matchesWebhook(filter, "issues", { ...body, action: "reopened" })).toBe(false);
  for (const value of [false, 0, ".*"]) {
    const literal = {
      events: [],
      conditions: [{ path: "key", op: "is" as const, text: String(value) }],
    };
    expect(matchesWebhook(literal, null, { key: value })).toBe(true);
    expect(matchesWebhook(literal, null, { key: "anything" })).toBe(false);
  }
});

test("secrets appear only on creation and rotation and lists stop at twenty", () => {
  const list = webhookMethods["webhooks.list"].result;
  expect(list.safeParse({ webhooks: Array(20).fill(hook) }).success).toBe(true);
  expect(list.safeParse({ webhooks: Array(21).fill(hook) }).success).toBe(false);
  expect(list.safeParse({ webhooks: [{ ...hook, secret: "once" }] }).success).toBe(false);
  for (const method of [create, webhookMethods["webhooks.newSecret"]])
    expect(method.result.safeParse({ webhook: hook }).success).toBe(false);
});

test("history contains at most a hundred outcomes and only small bodies can be kept", () => {
  expect(history.safeParse({ deliveries: Array(100).fill(started) }).success).toBe(true);
  expect(history.safeParse({ deliveries: Array(101).fill(started) }).success).toBe(false);
  expect(deliverySchema.safeParse({ ...started, bytes: 65536 }).success).toBe(true);
  const base = { id: started.id, at: 0, deliveryId: null, event: null, bytes: 1, kept: true };
  for (const bad of [
    { outcome: "started" },
    { outcome: "filtered", bytes: 65537 },
    { outcome: "too-large" },
    { outcome: "wrong-signature" },
    { outcome: "failed" },
    { outcome: "filtered", body: "raw" },
    { outcome: "off", session: "s" },
  ])
    expect(deliverySchema.safeParse({ ...base, ...bad }).success).toBe(false);
  expect(
    deliverySchema.safeParse({ ...base, outcome: "too-large", bytes: 262145, kept: false }).success,
  ).toBe(true);
  expect([
    maxWebhookBodyBytes,
    maxWebhookHeaderBytes,
    maxWebhookKeptBytes,
    maxWebhookPromptBytes,
    webhookDays,
    webhookTimeoutMs,
    webhookSkewSeconds,
    webhookPort,
  ]).toEqual([262144, 16384, 65536, 32768, 30, 10000, 300, 8443]);
});

test("grouping is optional, explicitly clearable and negotiated separately", () => {
  const grouping = { path: "issue.id", seconds: 120 };
  const update = webhookMethods["webhooks.update"].params;
  for (const schema of [create.params, update]) {
    const base = schema === create.params ? plan : { ...key, enabled: true };
    expect(schema.parse(base)).not.toHaveProperty("coalesce");
    for (const coalesce of [
      null,
      grouping,
      { ...grouping, seconds: 10 },
      { ...grouping, seconds: 3600 },
    ])
      expect(schema.parse({ ...base, coalesce })).toMatchObject({ coalesce });
    for (const coalesce of [
      { ...grouping, path: "a..b" },
      ...[9, 10.5, 3601].map((seconds) => ({ ...grouping, seconds })),
    ])
      expect(schema.safeParse({ ...base, coalesce }).success).toBe(false);
  }
  const hub = { features: [...serverFeatures] },
    app = { features: [...supportedFeatures] },
    old = { features: ["webhooks"] };
  expect(featuresInUse(app, hub)).toContain("webhook-deliveries");
  expect(featuresInUse(old, hub)).not.toContain("webhook-deliveries");
  expect(featuresInUse(app, old)).not.toContain("webhook-deliveries");
});

test("delivery detail bounds headers and bodies and grouped outcomes require their own data", () => {
  const detail = webhookMethods["webhooks.delivery"].result;
  const data = { delivery: started, headers: null, prompt: null, body: null };
  expect(detail.parse(data)).toEqual(data);
  expect(detail.safeParse({ ...data, headers: { authorization: "no" } }).success).toBe(false);
  expect(detail.safeParse({ ...data, body: "a".repeat(65537) }).success).toBe(false);
  const sample = webhookMethods["webhooks.preview"].params;
  expect(sample.safeParse({ id: hook.id, event: null, body: "🐳".repeat(65536) }).success).toBe(
    true,
  );
  expect(sample.safeParse({ id: hook.id, event: null, body: "🐳".repeat(65537) }).success).toBe(
    false,
  );
  const base = { id: started.id, at: 0, deliveryId: null, event: null, bytes: 1, kept: true };
  for (const outcome of ["waiting", "superseded"])
    expect(deliverySchema.safeParse({ ...base, outcome }).success).toBe(false);
  expect(
    deliverySchema.parse({ ...base, outcome: "filtered", reason: "Missing issue.id" }),
  ).toMatchObject({ reason: "Missing issue.id" });
});
