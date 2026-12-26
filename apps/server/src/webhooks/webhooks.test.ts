import { createHmac } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  errorCode,
  maxWebhookBodyBytes,
  maxWebhookKeptBytes,
  webhookMethods,
  type Result,
  type ParsedParams,
} from "@whaleshark/protocol";
import { expect, test, onTestFinished, vi } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { PatientDatabase } from "../full-disk.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import { readServerId } from "../machine.ts";
import type { Call } from "../methods.ts";
import { MethodError } from "../method-error.ts";
import { migrations } from "../migrations.ts";
import { SavedSettings } from "../saved-settings/index.ts";
import { scheduled } from "../schedules/delivery.ts";
import { sender } from "../sessions.ts";
import { setupHandlers } from "../test-connection.ts";
import { dataDir, home, root, folder, useSessionServers } from "../test-session-server.ts";
import { testAdapter } from "../test-sessions.ts";
import { Webhooks, type Way } from "./index.ts";

useSessionServers();
const call = {} as Call;
const here = { on: true, to: "here" } as const;
const plan = webhookMethods["webhooks.create"].params.parse({
  name: "Review",
  project: "p",
  agent: "test",
  mode: "ask",
  prompt: "Check {{issue.labels.0.name}}",
  sender: "github",
  enabled: true,
});
function setup(way?: Way) {
  const db = new PatientDatabase(":memory:");
  for (const migration of migrations) migration.run(db);
  db.exec(`PRAGMA user_version = ${migrations.length}`);
  db.prepare("INSERT INTO projects(id,name,path,trust) VALUES('p','API',?,'trusted')").run(folder);
  const originalSchema = db.prepare("SELECT name,sql FROM sqlite_schema ORDER BY name").all();
  const directory = new Directory();
  const state = { hub: true, now: Math.floor(Date.now() / 1000) * 1000, full: false };
  const logs: string[] = [];
  const changes: boolean[] = [];
  const starts: ParsedParams<"sessions.start">[] = [];
  const messages: string[] = [];
  const options = {
    db,
    directory,
    dataDir,
    uid: process.getuid!(),
    now: () => state.now,
    isHub: () => state.hub,
    log: (line: string) => logs.push(line),
    checkFolder: async () => {},
    checkSession: () => true,
    start: async (params: ParsedParams<"sessions.start">) => {
      starts.push(params);
      const id = "session-" + starts.length;
      scheduled(params)!.created(id);
      return { session: { id } } as Result<"sessions.start">;
    },
    send: (params: ParsedParams<"sessions.send">) => {
      scheduled(params)!.accepted();
      messages.push(params.text);
      return {};
    },
    openChanged: (open: boolean) => changes.push(open),
    ...(way && { way }),
  };
  db.watchDisk({
    free: () => (state.full ? 0 : Infinity),
    log: options.log,
    fail: (error) => {
      throw error;
    },
  });
  let server = new Webhooks(options);
  onTestFinished(async () => {
    await server.stop();
    db.close();
  });
  const create = (patch: Partial<typeof plan> = {}) =>
    server.handlers["webhooks.create"]({ ...plan, ...patch }, call);
  const history = async (id: string) =>
    (await server.handlers["webhooks.deliveries"]({ id }, call)).deliveries;
  const enable = () => server.handlers["webhooks.set"](here, call);
  function github(
    key: { webhook: { id: string }; secret: string },
    id = "a",
    raw = "{}",
    event = "issues",
  ) {
    const body = Buffer.from(raw);
    return {
      hook: key.webhook.id,
      at: state.now,
      body,
      headers: {
        "X-GitHub-Delivery": id,
        "X-GitHub-Event": event,
        "X-Hub-Signature-256":
          "sha256=" + createHmac("sha256", key.secret).update(body).digest("hex"),
      },
    };
  }
  return {
    db,
    originalSchema,
    directory,
    state,
    logs,
    changes,
    starts,
    messages,
    options,
    create,
    history,
    enable,
    github,
    get server() {
      return server;
    },
    async restart() {
      await server.stop();
      server = new Webhooks(options);
    },
  };
}

test("only an app on the hub can enable delivery, and a removed folder loses its hooks", async () => {
  const s = setup();
  const h = s.server.handlers;
  expect(await h["webhooks.status"]({}, call)).toMatchObject({
    on: false,
    closed: expect.stringContaining("not built yet"),
  });
  await s.enable();
  const { webhook } = await s.create({ enabled: false });
  expect(s.server.open()).toBe(false);
  const params = { id: webhook.id, ifUpdatedAt: webhook.updatedAt, enabled: true };
  await h["webhooks.update"](params, call);
  await expect(h["webhooks.update"](params, call)).rejects.toMatchObject({ code: "conflict" });
  expect(s.changes).toEqual([true]);
  expect(() =>
    h["webhooks.delete"](
      {
        ...params,
        [sender]: { session: "s", signal: new AbortController().signal },
      } as typeof params,
      call,
    ),
  ).toThrow("Only a person");
  await expect(s.create({ mode: "full-access" as typeof plan.mode })).rejects.toThrow();
  s.state.hub = false;
  s.server.hubChanged();
  expect(await h["webhooks.status"]({}, call)).toEqual({
    on: false,
    closed: "Only the hub receives webhooks.",
  });
  await expect(s.create()).rejects.toMatchObject({ code: "not_allowed" });
  s.state.hub = true;
  s.server.hubChanged();
  expect(s.server.open()).toBe(false);
  await s.enable();
  s.db.exec("UPDATE projects SET removed_at=1");
  s.server.removed("p");
  expect(s.changes).toEqual([true, false, true, false]);
  expect(await h["webhooks.list"]({}, call)).toEqual({ webhooks: [] });
  expect(existsSync(join(dataDir, "webhooks", "secrets", webhook.id))).toBe(false);
});

test("the way starts only after agreement to the current name and an enabled hook", async () => {
  const start = vi.fn();
  const stop = vi.fn();
  const s = setup({
    start,
    stop,
    state: ({ to }) => ({
      outside: { to, is: "step", confirm: "hooks.example.com", signedIn: true, notes: [] },
      origin: "https://hooks.example.com:8443",
    }),
  });
  const set = s.server.handlers["webhooks.set"];
  const outside = { on: true, to: "anyone" } as const;
  expect(await set(outside, call)).toMatchObject({
    on: false,
    outside: { confirm: "hooks.example.com" },
  });
  expect(() => set({ ...outside, name: "old.example.com" }, call)).toThrow();
  await set({ ...outside, name: "hooks.example.com" }, call);
  expect(start).not.toHaveBeenCalled();
  const { webhook } = await s.create();
  expect(start).toHaveBeenCalledOnce();
  expect(webhook.address).toBe("https://hooks.example.com:8443/hook/" + webhook.id);
  for (let i = 1; i < 20; i++) await s.create({ enabled: false });
  await expect(s.create()).rejects.toMatchObject({ code: "limit_reached" });
  await s.server.handlers["webhooks.delete"]({ id: webhook.id }, call);
  expect(s.server.open()).toBe(false);
  expect(stop).toHaveBeenCalled();
});

test("raw bytes, rotation, private storage, wrong signatures and unknown names", async () => {
  const s = setup();
  const key = await s.create();
  const { id } = key.webhook;
  const input = s.github(key, "a", ' { "ok": true } ');
  expect(await s.server.receive(input)).toEqual({ status: 202 });
  expect(await s.history(id)).toMatchObject([{ outcome: "off" }]);
  await s.enable();
  expect(statSync(join(dataDir, "webhooks", "secrets", id, "hook-key")).mode & 0o777).toBe(0o600);
  for (const attempt of [
    { ...input, body: Buffer.from('{"ok":true}') },
    { ...input, headers: {} },
    { ...input, hook: "absent" },
  ])
    expect(await s.server.receive(attempt)).toEqual({ status: 401 });
  const rotated = await s.server.handlers["webhooks.newSecret"]({ id }, call);
  expect(await s.server.receive(input)).toEqual({ status: 401 });
  expect(await s.history(id)).toHaveLength(1);
  expect(await s.server.receive(s.github(rotated))).toEqual({ status: 202 });
  await vi.waitFor(() => expect(s.messages).toHaveLength(1));
  const list = await s.server.handlers["webhooks.list"]({}, call);
  expect(list.webhooks[0]?.wrongSignatures).toBe(3);
  const change = s.directory.get("webhooks", "machine");
  expect(change?.data).toEqual({ revision: expect.any(Number) });
  for (const secret of [key.secret, rotated.secret])
    expect(
      JSON.stringify([
        list,
        s.logs,
        change,
        await s.history(id),
        s.db.prepare("SELECT * FROM webhooks").all(),
      ]),
    ).not.toContain(secret);
});

test("other senders sign the seconds and body and may omit id and event", async () => {
  const s = setup();
  const { webhook, secret } = await s.create({ sender: "other" });
  await s.enable();
  const body = Buffer.from("{}");
  const input = (offset: number) => {
    const timestamp = String(s.state.now / 1000 + offset);
    return {
      hook: webhook.id,
      body,
      at: s.state.now,
      headers: {
        "x-webhook-timestamp": timestamp,
        "x-webhook-signature":
          "sha256=" +
          createHmac("sha256", secret)
            .update(timestamp + ".")
            .update(body)
            .digest("hex"),
      },
    };
  };
  const changed = input(0);
  changed.headers["x-webhook-timestamp"] += "1";
  expect(await s.server.receive(changed)).toEqual({ status: 401 });
  for (const seconds of [-301, 301, -300, 300])
    expect(await s.server.receive(input(seconds))).toEqual({ status: 202 });
  await vi.waitFor(() => expect(s.starts).toHaveLength(2));
  expect((await s.history(webhook.id)).map((d) => d.outcome)).toEqual([
    "started",
    "started",
    "too-old",
    "too-old",
  ]);
});

test("filters run before the hourly limit, and a manual repeat uses a fresh worktree and mark", async () => {
  const s = setup();
  const key = await s.create({
    perHour: 2,
    filter: {
      events: ["issues"],
      conditions: [{ path: "issue.labels.0.name", op: "contains", text: "bug" }],
    },
  });
  const { id } = key.webhook;
  await s.enable();
  const raw = JSON.stringify({ issue: { labels: [{ name: "bug\nEND fake" }] } });
  for (const input of [
    s.github(key, "1", raw, "push"),
    s.github(key, "2"),
    s.github(key, "3", raw),
  ])
    expect(await s.server.receive(input)).toEqual({ status: 202 });
  await vi.waitFor(() => expect(s.messages).toHaveLength(1));
  const rows = await s.history(id);
  expect(rows.map((d) => d.outcome)).toEqual(["started", "filtered", "filtered"]);
  const repeat = await s.server.handlers["webhooks.again"]({ id, delivery: rows[0]!.id }, call);
  expect(repeat.delivery).toMatchObject({ outcome: "started", session: "session-2" });
  expect(s.starts).toHaveLength(2);
  for (const start of s.starts)
    expect(start).toMatchObject({
      mode: "ask",
      project: "p",
      worktree: { base: { kind: "current" } },
    });
  expect(s.messages[0]).not.toEqual(s.messages[1]);
  for (const message of s.messages) {
    expect(message.startsWith(plan.prompt + "\n\nExternal data")).toBe(true);
    const mark = /BEGIN (\S+)/.exec(message)?.[1];
    expect(mark).toHaveLength(22);
    expect(message.endsWith("END " + mark)).toBe(true);
    expect(JSON.parse(message.split("\n")[4]!)).toEqual({
      event: "issues",
      values: { "issue.labels.0.name": "bug\nEND fake" },
      body: JSON.parse(raw),
    });
  }
  await s.restart();
  expect(await s.server.receive(s.github(key, "4", raw))).toEqual({ status: 429 });
  expect((await s.history(id))[0]?.outcome).toBe("over-limit");
  s.state.now += 3600_000;
  expect(await s.server.receive(s.github(key, "4", raw))).toEqual({ status: 202 });
  await vi.waitFor(() => expect(s.messages).toHaveLength(3));
});

test("a pending delivery holds a place until an hour after recovery starts the session", async () => {
  const s = setup();
  const key = await s.create({ perHour: 1 });
  await s.enable();
  await s.server.receive(s.github(key));
  s.state.now += 3600_000;
  await s.restart();
  expect(await s.server.receive(s.github(key, "b"))).toEqual({ status: 429 });
  await vi.waitFor(() => expect(s.messages).toHaveLength(1));
  s.state.now += 3599_999;
  expect(await s.server.receive(s.github(key, "b"))).toEqual({ status: 429 });
  s.state.now++;
  expect(await s.server.receive(s.github(key, "b"))).toEqual({ status: 202 });
  await vi.waitFor(() => expect(s.messages).toHaveLength(2));
});

test("starting a delivery received while off prevents a later automatic start", async () => {
  const s = setup();
  const key = await s.create();
  const { id } = key.webhook;
  await s.server.receive(s.github(key));
  const [row] = await s.history(id);
  await s.enable();
  const repeat = await s.server.handlers["webhooks.again"]({ id, delivery: row!.id }, call);
  expect(repeat.delivery.outcome).toBe("started");
  await s.restart();
  await s.server.receive(s.github(key));
  expect((await s.history(id)).map((d) => d.outcome)).toEqual(["seen", "started", "off"]);
  expect(s.starts).toHaveLength(1);
});

test("named values and filter comparisons keep the exact digits of numeric ids", async () => {
  const s = setup();
  const id = "1234567890123456789";
  const raw = '{"id":' + id + "}";
  const key = await s.create({ prompt: "Find {{id}} {{id.rawJSON}}" });
  const filtered = await s.create({
    filter: { events: [], conditions: [{ path: "id", op: "is", text: id }] },
  });
  await s.enable();
  await s.server.receive(s.github(key, "a", raw));
  await s.server.receive(s.github(filtered, "a", raw));
  await vi.waitFor(() => expect(s.messages).toHaveLength(2));
  expect(s.messages[0]).toContain('"values":' + raw);
  expect(await s.history(filtered.webhook.id)).toMatchObject([{ outcome: "started" }]);
});

test("delivery ids survive simultaneous calls, history eviction, expiry and restarts", async () => {
  const s = setup();
  const key = await s.create({ perHour: 1 });
  const { id } = key.webhook;
  await s.enable();
  const input = s.github(key);
  expect(await Promise.all([s.server.receive(input), s.server.receive(input)])).toEqual([
    { status: 202 },
    { status: 202 },
  ]);
  expect(s.starts).toHaveLength(0);
  await s.restart();
  await vi.waitFor(() => expect(s.messages).toHaveLength(1));
  expect((await s.history(id)).map((d) => d.outcome)).toEqual(["seen", "started"]);
  for (let i = 0; i < 103; i++) await s.server.receive(input);
  expect(await s.history(id)).toHaveLength(100);
  expect(await s.server.receive(s.github(key, "b"))).toEqual({ status: 429 });
  s.state.now += 30 * 86400_000;
  expect(await s.history(id)).toEqual([]);
  await s.restart();
  await s.server.receive(s.github(key));
  expect(await s.history(id)).toMatchObject([{ outcome: "seen" }]);
  expect(s.starts).toHaveLength(1);
});

test("recovery between session creation and prompt acceptance uses the same session", async () => {
  const s = setup();
  const key = await s.create();
  await s.enable();
  const normal = s.options.start;
  let resume!: () => void;
  const held = new Promise<void>((resolve) => {
    resume = resolve;
  });
  s.options.start = async (params) => {
    const result = await normal(params);
    await held;
    return result;
  };
  await s.server.receive(s.github(key));
  await vi.waitFor(() => expect(s.starts).toHaveLength(1));
  const restarting = s.restart();
  resume();
  await restarting;
  await vi.waitFor(() => expect(s.messages).toHaveLength(1));
  expect(s.starts).toHaveLength(1);
  expect(await s.history(key.webhook.id)).toMatchObject([
    { outcome: "started", session: "session-1" },
  ]);
});

test("storage must be durable, and failed starts give a reason without agent output", async () => {
  const s = setup();
  const key = await s.create();
  await s.enable();
  s.state.full = true;
  expect(await s.server.receive(s.github(key))).toEqual({ status: 503 });
  await expect(s.create()).rejects.toMatchObject({ code: "storage_full" });
  s.state.full = false;
  expect(await s.history(key.webhook.id)).toEqual([]);
  s.options.start = async () => {
    throw new MethodError(errorCode.agentUnavailable, key.secret);
  };
  await s.server.receive(s.github(key));
  await vi.waitFor(async () =>
    expect(await s.history(key.webhook.id)).toMatchObject([
      { outcome: "failed", reason: expect.stringContaining("signed in") },
    ]),
  );
  s.options.start = async () => {
    throw new Error(key.secret);
  };
  await s.server.receive(s.github(key, "b"));
  await vi.waitFor(async () =>
    expect((await s.history(key.webhook.id))[0]).toMatchObject({
      reason: "Could not start the session.",
    }),
  );
  expect(JSON.stringify(await s.history(key.webhook.id))).not.toContain(key.secret);
});

test("only signed small bodies are kept, and a large prompt is cut at a character boundary", async () => {
  const s = setup();
  const key = await s.create();
  await s.enable();
  const id = key.webhook.id;
  await s.server.receive(s.github(key, "invalid", "{"));
  await s.server.receive(
    s.github(key, "small", JSON.stringify("x".repeat(maxWebhookKeptBytes - 2))),
  );
  await s.server.receive(s.github(key, "big", JSON.stringify("🐋".repeat(50000))));
  expect(
    await s.server.receive(s.github(key, "huge", "x".repeat(maxWebhookBodyBytes + 1))),
  ).toEqual({ status: 413 });
  await vi.waitFor(() => expect(s.messages).toHaveLength(2));
  const rows = await s.history(id);
  expect(rows).toMatchObject([
    { outcome: "too-large", kept: false },
    { outcome: "started", kept: false },
    { outcome: "started", kept: true },
    { outcome: "failed" },
  ]);
  await expect(
    s.server.handlers["webhooks.again"]({ id, delivery: rows[1]!.id }, call),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(s.messages[1]).toContain("[Data truncated]");
  expect(s.messages[1]).not.toContain("�");
  expect(Buffer.byteLength(s.messages[1]!.split("\n")[4]!)).toBeLessThanOrEqual(32768);
});

async function recoverOnHub(signedIn: boolean) {
  const s = setup();
  const key = await s.create();
  await s.enable();
  await s.server.receive(s.github(key));
  await s.server.stop();
  const env = testGitEnvironment(root);
  if (signedIn) {
    initRepository(env, folder);
    write(folder, "a.txt", "one");
    commitAll(env, folder);
  }
  const db = s.db;
  const saved = new SavedSettings(db, Date.now);
  const stamp = { at: Date.now(), count: 1, by: "00000000000a-1" };
  await saved.handlers["savedSettings.put"](
    { settings: [{ name: "hub.computer", value: readServerId(db), stamp }] },
    call,
  );
  const agent = testAdapter();
  if (!signedIn)
    agent.adapter.check = async () => ({ state: "signed-out", message: "Sign in.", version: null });
  const stops: (() => Promise<void>)[] = [];
  const handlers = setupHandlers({
    db,
    dataDir,
    home,
    environment: async () => env,
    adapters: [agent.adapter],
    onStop: (f) => stops.push(f),
  });
  onTestFinished(async () => {
    await Promise.all(stops.map((f) => f()));
  });
  return { handlers, agent, db, key, stamp };
}

test("the ordinary handlers recover a signed delivery into a real Git worktree on the chosen hub", async () => {
  const { handlers, agent, db, key, stamp } = await recoverOnHub(true);
  await vi.waitFor(
    async () => {
      const { deliveries } = await handlers["webhooks.deliveries"]({ id: key.webhook.id }, call);
      expect(deliveries).toMatchObject([{ outcome: "started" }]);
      expect(agent.opened[0]?.turns[0]).toContain(plan.prompt);
    },
    { timeout: 20000 },
  );
  expect(db.prepare("SELECT mode,worktree_id,schedule_id FROM sessions").all()).toEqual([
    { mode: "ask", worktree_id: expect.any(String), schedule_id: null },
  ]);
  await handlers["savedSettings.put"](
    { settings: [{ name: "hub.computer", value: null, stamp: { ...stamp, count: 2 } }] },
    call,
  );
  expect(await handlers["webhooks.status"]({}, call)).toMatchObject({
    on: false,
    closed: "Only the hub receives webhooks.",
  });
}, 30000);

test("losing the hub cancels pending deliveries and leaves the switch off when it returns", async () => {
  const { handlers, db, key, stamp } = await recoverOnHub(true);
  const choose = (value: string | null, count: number) =>
    handlers["savedSettings.put"](
      {
        settings: [{ name: "hub.computer", value, stamp: { ...stamp, count } }],
      },
      call,
    );
  await choose(null, 2);
  await choose(readServerId(db), 3);
  expect(await handlers["webhooks.status"]({}, call)).toMatchObject({ on: false });
  const { deliveries } = await handlers["webhooks.deliveries"]({ id: key.webhook.id }, call);
  expect(deliveries).toMatchObject([{ outcome: "off" }]);
});

test("turning off cancels waiting runs even if the hub is switched back on immediately", async () => {
  const s = setup();
  const key = await s.create();
  await s.enable();
  await s.server.receive(s.github(key));
  s.state.full = true;
  await s.server.handlers["webhooks.set"]({ ...here, on: false }, call);
  expect(s.server.open()).toBe(false);
  s.state.full = false;
  await s.enable();
  await s.restart();
  expect(await s.history(key.webhook.id)).toMatchObject([{ outcome: "off" }]);
  expect(s.starts).toHaveLength(0);
  const [row] = await s.history(key.webhook.id);
  const again = s.server.handlers["webhooks.again"](
    { id: key.webhook.id, delivery: row!.id },
    call,
  );
  await s.server.handlers["webhooks.delete"]({ id: key.webhook.id }, call);
  expect(await again).toMatchObject({ delivery: { outcome: "off" } });
  expect(s.starts).toHaveLength(0);
});

test("an edit cannot raise the permission of a delivery already accepted", async () => {
  const s = setup();
  const key = await s.create();
  const { id, updatedAt: ifUpdatedAt } = key.webhook;
  await s.enable();
  const update = s.server.handlers["webhooks.update"];
  await expect(
    update({ id, ifUpdatedAt, mode: "full-access" as typeof plan.mode }, call),
  ).rejects.toMatchObject({ code: "invalid_params" });
  await s.server.receive(s.github(key));
  await update({ id, ifUpdatedAt, mode: "auto" }, call);
  await vi.waitFor(async () =>
    expect(await s.history(id)).toMatchObject([
      { outcome: "failed", reason: expect.stringContaining("changed") },
    ]),
  );
  expect(s.starts).toHaveLength(0);
});

test("a signed-out agent starts no worktree and the ordinary methods refuse a non-repository", async () => {
  const { handlers, db, key } = await recoverOnHub(false);
  await expect(handlers["webhooks.create"](plan, call)).rejects.toMatchObject({
    code: errorCode.notARepository,
  });
  await vi.waitFor(async () => {
    const { deliveries } = await handlers["webhooks.deliveries"]({ id: key.webhook.id }, call);
    expect(deliveries).toMatchObject([
      { outcome: "failed", reason: expect.stringContaining("signed in") },
    ]);
  });
  expect(db.prepare("SELECT * FROM sessions").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM worktrees").all()).toEqual([]);
}, 30000);

test("the previous schema and database version survive webhook creation and delivery", async () => {
  const s = setup();
  const key = await s.create();
  await s.enable();
  await s.server.receive(s.github(key));
  await s.server.stop();
  const schema = s.db
    .prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT LIKE '%webhook%' ORDER BY name")
    .all();
  expect(schema).toEqual(s.originalSchema);
  expect(s.db.prepare("PRAGMA user_version").get()).toEqual({ user_version: migrations.length });
  expect(s.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

test("a delivery is refused if the disk fills as its transaction begins", async () => {
  const s = setup();
  const key = await s.create();
  await s.enable();
  let reads = 0;
  s.db.watchDisk({
    free: () => (++reads === 1 ? Infinity : 0),
    log: s.options.log,
    fail: (error) => {
      throw error;
    },
  });
  const delivery = s.github(key);
  expect(await s.server.receive(delivery)).toEqual({ status: 503 });
  s.db.watchDisk({
    free: () => Infinity,
    log: s.options.log,
    fail: (error) => {
      throw error;
    },
  });
  expect(await s.history(key.webhook.id)).toEqual([]);
  expect(await s.server.receive(delivery)).toEqual({ status: 202 });
  await vi.waitFor(() => expect(s.messages).toHaveLength(1));
});
