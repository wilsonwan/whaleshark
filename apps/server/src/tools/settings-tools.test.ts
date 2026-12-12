import { expect, test, vi } from "vite-plus/test";
import { settingsUpdateParamsSchema, type PriceRow } from "@whaleshark/protocol";
import { Directory } from "../directory.ts";
import { Projects } from "../projects.ts";
import { Secrets } from "../mcp/secrets.ts";
import { questions } from "../fake-scripts.ts";
import { WorktreeCleanup } from "../worktree-cleanup.ts";
import { defaultSettings } from "../settings.ts";
import { agentClosedText, cancelledText, endCalls, needsTurnText, stoppingText } from "./calls.ts";
import { encodedBytes, listed } from "./catalogue.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { settingsTools } from "./settings-tools.ts";
import { tick } from "./test-secrets.ts";
import { setup } from "./test-session-tools.ts";

type Page = {
  entries: { name: string; value: unknown; change: string; part?: number; parts?: number }[];
  next: number | null;
};
const refusal = (code: string) => ({ error: expect.stringMatching(new RegExp("^" + code + ": ")) });
const direct = ["branchPrefix", "priceOverrides", "worktreeIdleDays"];
const confirm = ["worktreeFolder", "worktreeSweep", "continueAfterLimit", "snoozeUntilLimit"];
const protectedNames = [
  "defaultPermissionMode",
  "defaultProjectTrust",
  "subagentDepth",
  "subagentsRunning",
  "subagentFailures",
];
const privateNames = ["agentSettingsAccess", "agentAnswerScope", "allowPortForwardStreams"];
const row = { agent: null, model: "test", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
const prices = Array.from({ length: 200 }, (_, i) => ({
  ...row,
  agent: "a".repeat(64),
  model: String(i).padStart(100, "m"),
}));
const done = { type: "turn-ended", outcome: "done" } as const;

async function scene() {
  const h = setup({ mode: "full-access" });
  const session = h.caller;
  h.sessions.send({ session, text: "go" });
  await tick();
  const person = async (values: object) => {
    h.peer.request(h.peer.sent.length, "settings.update", values);
    await tick();
    expect(h.peer.sent.at(-1)).toMatchObject({ result: {} });
  };
  const items = (id = session) => h.sessions.fetch({ session: id }).items;
  const answer = (choice: string, id = session, request = h.data(id).request!.id) =>
    h.sessions.answer({ session: id, request, answer: { kind: "approval", choice } });
  const read = (names?: string[], offset = 0) =>
    h.result<Page>("settings_read", { ...(names && { names }), offset });
  const update = (values: object, id = session, signal?: AbortSignal) =>
    h.call("settings_update", { values }, id, signal);
  const give = async (value: string) => {
    const pending = h.sessions.askForSecret(
      session,
      { label: "Example", reason: null },
      new AbortController().signal,
    );
    h.sessions.answer({ session, request: items().at(-1)!.id, answer: { kind: "secret", value } });
    await pending;
  };
  return { ...h, person, items, answer, read, update, give };
}

test("strict bounded listings and the grant distinguish reading from changing settings", async () => {
  const catalogue = catalogueOf(firstTools());
  for (const entry of settingsTools) {
    const changes = entry.name === "settings_update";
    expect(entry).toMatchObject({
      core: false,
      area: "settings",
      askFirst: changes,
      needsTurn: changes,
    });
    expect(catalogue.preAllowed.includes(entry.name)).toBe(!changes);
    const { inputSchema } = listed(entry);
    expect(encodedBytes(inputSchema)).toBeLessThanOrEqual(4096);
    expect(inputSchema.additionalProperties).toBe(false);
    if (changes)
      expect(inputSchema.properties).toMatchObject({
        values: {
          minProperties: 1,
          maxProperties: 8,
          additionalProperties: false,
          properties: {
            priceOverrides: {
              maxItems: 200,
              items: {
                additionalProperties: false,
                properties: {
                  agent: { anyOf: [{ maxLength: 64 }, { type: "null" }] },
                  model: { maxLength: 100 },
                },
              },
            },
            branchPrefix: { maxLength: 50 },
          },
        },
      });
    else
      expect(inputSchema.properties).toMatchObject({
        names: { minItems: 1, maxItems: 32, items: { maxLength: 64 } },
        offset: { maximum: 256 },
      });
  }
  const h = setup();
  expect(await h.call("settings_read", {})).toHaveProperty("text");
  expect(await h.call("settings_update", { values: { branchPrefix: "a" } })).toEqual({
    error: needsTurnText,
  });
});

test("unknown names, forged authority and invalid nested values fail without echoing input", async () => {
  const h = await scene();
  const invalid = refusal("invalid_input");
  for (const names of [
    [],
    ["a", "a"],
    ["1"],
    ["a_b"],
    ["a.b"],
    ["x".repeat(65)],
    ["constructor"],
    ["__proto__"],
    ["dictation"],
    ["mcp"],
    ["credentials"],
    ["projects"],
    ["branchPrefix", "unknown"],
  ])
    expect(await h.call("settings_read", { names })).toEqual(invalid);
  for (const offset of [-1, 0.5, 8, 257])
    expect(await h.call("settings_read", { offset })).toEqual(invalid);
  for (const key of [
    "session",
    "sender",
    "approved",
    "personOnly",
    "grant",
    "scope",
    "caller",
    "method",
    "path",
    "values",
    "__proto__",
  ]) {
    const forged = { [key]: "private-unrecognised" };
    for (const [tool, input] of [
      ["settings_read", forged],
      ["settings_update", { values: { branchPrefix: "a" }, ...forged }],
    ] as const) {
      const result = await h.call(tool, input);
      expect(result).toEqual(invalid);
      expect(JSON.stringify(result)).not.toContain("private-unrecognised");
    }
  }
  const inherited: unknown = Object.create({ branchPrefix: "inherited" });
  const inheritedPrice: unknown = Object.create(row);
  for (const values of [
    {},
    inherited,
    { constructor: "x" },
    { ["__proto__"]: "x" },
    { worktreeFolder: "relative" },
    { worktreeFolder: "/" + "é".repeat(2048) },
    { branchPrefix: "é".repeat(26) },
    { branchPrefix: "a", hidden: true },
    { priceOverrides: [inheritedPrice] },
    { priceOverrides: [{ ...row, grant: "hidden" }] },
    { priceOverrides: [{ ...row, ["__proto__"]: true }] },
    { priceOverrides: [row, { ...row, model: "TEST" }] },
    { priceOverrides: [{ ...row, input: 0.0000001 }] },
    { priceOverrides: [...prices, row] },
    { priceOverrides: [{ ...row, agent: "a".repeat(65) }] },
    { priceOverrides: [{ ...row, model: "a".repeat(101) }] },
    { ...defaultSettings },
  ])
    expect(await h.call("settings_update", { values })).toEqual(invalid);
  expect(await h.call("settings_read", Object.create({ names: ["branchPrefix"] }))).toEqual(
    invalid,
  );
  expect(h.items()).toHaveLength(1);
  expect(h.logs.join(" ")).not.toContain("private-unrecognised");
  const [read, update] = settingsTools;
  const names = Array.from({ length: 32 }, (_, i) => "a".repeat(62) + String(i));
  expect(read!.input.safeParse({ names, offset: 256 }).success).toBe(true);
  expect(read!.input.safeParse({ names: [...names, "b"] }).success).toBe(false);
  const eight = Object.fromEntries(Object.entries(defaultSettings).slice(0, 8));
  expect(update!.input.safeParse({ values: eight }).success).toBe(true);
  expect(update!.input.safeParse({ values: { ...eight, worktreeFolder: null } }).success).toBe(
    false,
  );
});

test.each(["default", "widened"])(
  "every setting has an explicit read and write rule with %s access",
  async (access) => {
    const h = await scene();
    await h.person({ agentSettingsAccess: access });
    const readable = [
      ...direct,
      ...confirm,
      ...(access === "widened" ? protectedNames : []),
    ].sort();
    const denied = [...privateNames, ...(access === "widened" ? [] : protectedNames)];
    expect([...readable, ...denied].sort()).toEqual(
      Object.keys(settingsUpdateParamsSchema.shape).sort(),
    );
    const values: Record<string, unknown> = {
      ...defaultSettings,
      priceOverrides: [],
      agentSettingsAccess: access,
    };
    const all = await h.read();
    expect(all).toEqual({
      entries: readable.map((name) => ({
        name,
        value: values[name],
        change: direct.includes(name) ? "direct" : "confirm",
      })),
      next: null,
    });
    expect(await h.read(readable.toReversed())).toEqual(all);
    for (const name of denied) {
      expect(await h.call("settings_read", { names: ["branchPrefix", name] })).toEqual(
        refusal("not_allowed"),
      );
      expect(
        await h.update({ branchPrefix: "new", worktreeSweep: true, [name]: values[name] }),
      ).toEqual(refusal("not_allowed"));
    }
    expect(
      await h.update({ branchPrefix: "ws/", priceOverrides: [], worktreeFolder: null }),
    ).toEqual({ text: '{"updated":[]}' });
    expect(h.items()).toHaveLength(1);
    const proposed: Record<string, unknown> = {
      worktreeFolder: "/new",
      worktreeSweep: true,
      continueAfterLimit: true,
      snoozeUntilLimit: true,
      defaultPermissionMode: "ask",
      defaultProjectTrust: "trusted",
      subagentDepth: 1,
      subagentsRunning: 1,
      subagentFailures: 1,
    };
    for (const name of readable.filter((name) => !direct.includes(name))) {
      const pending = h.update({ [name]: proposed[name] });
      await tick();
      expect(h.data(h.caller).request?.kind).toBe("approval");
      h.answer("deny");
      expect(await pending).toEqual(refusal("not_allowed"));
    }
    expect(await h.read()).toEqual(all);
    expect(h.items().some((item) => item.kind === "notice")).toBe(false);
    expect(h.agent.last().answers).toEqual([]);
  },
);

test("all prices and a maximum byte folder page by entry and reassemble without splitting a code point", async () => {
  const h = await scene();
  const folder = "/" + '"'.repeat(998) + "🐋" + "\\".repeat(3093);
  expect(Buffer.byteLength(folder)).toBe(4096);
  await h.person({ worktreeFolder: folder, agentSettingsAccess: "widened" });
  expect(await h.update({ priceOverrides: prices, branchPrefix: "x".repeat(50) })).toHaveProperty(
    "text",
  );
  let offset = 0;
  const rows: PriceRow[] = [];
  let path = "";
  const selection = ["worktreeFolder", "priceOverrides", "subagentsRunning"];
  for (;;) {
    const page = await h.read(selection, offset);
    for (const entry of page.entries) {
      if (entry.name === "priceOverrides") {
        expect(entry).toMatchObject({
          part: rows.length,
          parts: 200,
          value: [prices[rows.length]],
        });
        rows.push(...(entry.value as PriceRow[]));
      }
      if (entry.name === "worktreeFolder") {
        expect(entry).toMatchObject({ part: Array.from(path).length / 1000, parts: 5 });
        expect(entry.value).not.toMatch(/\p{Cs}/u);
        path += entry.value;
      }
    }
    if (page.next === null) break;
    expect(page.next).toBeGreaterThan(offset);
    offset = page.next;
  }
  expect(rows).toEqual(prices);
  expect(path).toBe(folder);
  await h.person({ agentSettingsAccess: "default" });
  expect(await h.call("settings_read", { names: selection, offset })).toEqual(
    refusal("not_allowed"),
  );
  expect(await h.call("settings_read", { names: ["branchPrefix"], offset: 2 })).toEqual(
    refusal("invalid_input"),
  );
});

test("one immutable escaped decision covers only actual changes, once, even in full access", async () => {
  const h = await scene();
  const folder = '/a\u202e"\\\u200b\u00a0\u2066b';
  const values = {
    worktreeFolder: folder,
    branchPrefix: "new/",
    worktreeIdleDays: 14,
    priceOverrides: [{ ...row }],
  };
  const pending = h.update(values);
  await tick();
  values.branchPrefix = "other/";
  values.priceOverrides[0]!.model = "other";
  const request = h.data(h.caller).request!.id;
  const preview = JSON.stringify([
    { name: "worktreeFolder", old: null, new: folder },
    { name: "branchPrefix", old: "ws/", new: "new/" },
    { name: "priceOverrides", old: [], new: [row] },
  ])
    .replace("\u202e", "\\u202e")
    .replace("\u200b", "\\u200b")
    .replace("\u00a0", "\\u00a0")
    .replace("\u2066", "\\u2066");
  expect(h.items().at(-1)).toMatchObject({
    kind: "request",
    outcome: "open",
    details: {
      kind: "approval",
      title: "Change machine settings?",
      reason: null,
      subject: { kind: "tool", name: "settings_update", input: preview },
      choices: [
        { id: "allow", label: "Allow once", allows: true },
        { id: "deny", label: "Deny", allows: false },
      ],
    },
  });
  expect(h.items().at(-1)).not.toHaveProperty("personOnly");
  expect(await h.update({ worktreeSweep: true })).toEqual(refusal("busy"));
  expect(() => h.answer("forever")).toThrow(expect.objectContaining({ code: "invalid_params" }));
  expect(h.db.prepare("SELECT name FROM settings").all()).toEqual([]);
  h.answer("allow");
  expect(() => h.answer("allow", h.caller, request)).toThrow(
    expect.objectContaining({ code: "request_closed" }),
  );
  const updated = ["worktreeFolder", "branchPrefix", "priceOverrides"];
  expect(await pending).toEqual({ text: JSON.stringify({ updated }) });
  expect(h.items().slice(1)).toMatchObject([
    { kind: "request", outcome: "answered", choice: { label: "Allow once", allows: true } },
    ...updated.map((name) => ({ kind: "notice", text: "Changed the setting " + name + "." })),
  ]);
  expect((await h.read(updated)).entries.map((e) => e.value)).toEqual(["new/", [row], folder]);
  expect(h.agent.last().answers).toEqual([]);
  expect(h.logs.join(" ")).not.toContain("new/");
  const next = h.update({ worktreeFolder: null });
  await tick();
  expect(h.data(h.caller).request!.id).not.toBe(request);
  h.answer("deny");
  expect(await next).toEqual(refusal("not_allowed"));
});

test.each([
  { agentSettingsAccess: "widened" },
  { worktreeFolder: "/other" },
  { branchPrefix: "other/" },
])("changing %j and changing back cancels the decision", async (values) => {
  const h = await scene();
  const pending = h.update({ worktreeFolder: "/example", branchPrefix: "new/" });
  await tick();
  const id = h.data(h.caller).request!.id;
  await h.person(values);
  await h.person({ agentSettingsAccess: "default", worktreeFolder: null, branchPrefix: "ws/" });
  expect(await pending).toEqual(refusal("busy"));
  expect(h.items().at(-1)).toMatchObject({ id, outcome: "cancelled" });
  expect(() => h.answer("allow", h.caller, id)).toThrow(
    expect.objectContaining({ code: "request_closed" }),
  );
  expect((await h.read(["branchPrefix", "worktreeFolder"])).entries.map((e) => e.value)).toEqual([
    "ws/",
    null,
  ]);
});

test("the rolling count follows the session through a replacement grant and expires one name at a time", async () => {
  const h = await scene();
  for (let i = 0; i < 9; i++) {
    expect(await h.update({ worktreeIdleDays: i + 1 })).toHaveProperty("text");
    h.clock.jump(1);
  }
  const pair = { worktreeIdleDays: 10, branchPrefix: "new/" };
  expect(await h.update(pair)).toEqual(refusal("limit_reached"));
  const denied = h.update({ worktreeSweep: true });
  await tick();
  h.answer("deny");
  expect(await denied).toEqual(refusal("not_allowed"));
  const waiting = h.update({ worktreeFolder: "/example" });
  await tick();
  expect(await h.update({ worktreeIdleDays: 10 })).toHaveProperty("text");
  h.answer("allow");
  expect(await waiting).toEqual(refusal("limit_reached"));
  expect(h.items().at(-1)).toMatchObject({
    kind: "notice",
    text: "Changed the setting worktreeIdleDays.",
  });
  expect(h.items().at(-2)).toMatchObject({ outcome: "cancelled" });
  h.tokens.remove(h.grant(h.caller));
  expect(await h.update(pair)).toEqual(refusal("limit_reached"));
  expect(await h.update({ worktreeIdleDays: 10 })).toEqual({ text: '{"updated":[]}' });
  expect(await h.update({ worktreeIdleDays: 11 }, await h.running())).toHaveProperty("text");
  h.clock.jump(3600000 - 10);
  expect(await h.update({ branchPrefix: "new/" })).toEqual(refusal("limit_reached"));
  h.clock.jump(1);
  expect(await h.update(pair)).toEqual(refusal("limit_reached"));
  expect(await h.update({ branchPrefix: "new/" })).toHaveProperty("text");
  expect(await h.update({ branchPrefix: "next/" })).toEqual(refusal("limit_reached"));
});

test.each(["abort", "revoke", "turn", "stop", "shutdown"])(
  "a proposal cannot outlive %s",
  async (how) => {
    const h = await scene();
    const controller = new AbortController();
    const pending = h.update({ worktreeSweep: true }, h.caller, controller.signal);
    await tick();
    const id = h.data(h.caller).request!.id;
    if (how === "abort") controller.abort();
    if (how === "revoke" || how === "shutdown")
      endCalls(h.grant(h.caller), how === "shutdown" ? stoppingText : agentClosedText);
    if (how === "turn") h.agent.report(done);
    if (how === "stop") {
      const stopping = h.sessions.stop({ session: h.caller });
      await tick();
      h.agent.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
    }
    const result = await pending;
    if (how === "abort") expect(result).toEqual({ error: cancelledText });
    else if (how === "revoke") expect(result).toEqual({ error: agentClosedText });
    else expect(result).toHaveProperty("error");
    expect(h.items().find((item) => item.id === id)).toMatchObject({
      outcome: how === "shutdown" ? "open" : "cancelled",
    });
    if (how !== "shutdown")
      expect(() => h.answer("allow", h.caller, id)).toThrow(
        expect.objectContaining({ code: "request_closed" }),
      );
    expect(h.db.prepare("SELECT name FROM settings").all()).toEqual([]);
  },
);

test("too many open requests or an oversized preview yields no partial change", async () => {
  const h = await scene();
  expect(await h.update({ priceOverrides: prices, worktreeSweep: true })).toEqual(
    refusal("limit_reached"),
  );
  for (let i = 0; i < 16; i++)
    h.agent.report({ type: "request", key: String(i), details: { kind: "question", questions } });
  expect(await h.update({ worktreeSweep: true })).toEqual(refusal("limit_reached"));
  expect(h.items()).toHaveLength(17);
  expect(h.db.prepare("SELECT name FROM settings").all()).toEqual([]);
});

test("a secret across a chunk boundary, in a price or escaped in a folder never reaches the agent or a proposal", async () => {
  const h = await scene();
  const secret = "dummy-private-marker";
  const quoted = 'private"marker';
  const path = "/" + "x".repeat(990) + secret;
  await h.give(secret);
  await h.give(quoted);
  await h.give("[secret]");
  for (const values of [
    { branchPrefix: secret },
    { worktreeFolder: "/[secret]" },
    { priceOverrides: [{ ...row, model: secret }] },
    { worktreeFolder: path },
    { worktreeFolder: "/" + JSON.stringify(quoted).slice(1, -1) },
  ])
    expect(await h.update(values)).toEqual(refusal("not_allowed"));
  expect(h.db.prepare("SELECT name FROM settings").all()).toEqual([]);
  await h.person({
    worktreeFolder: path,
    priceOverrides: [...prices.slice(0, 199), { ...row, model: secret }],
  });
  for (const name of ["worktreeFolder", "priceOverrides"]) {
    expect(await h.call("settings_read", { names: [name] })).toEqual(refusal("not_allowed"));
    expect(await h.call("settings_read", { names: [name], offset: 1 })).toEqual(
      refusal("not_allowed"),
    );
  }
  expect(await h.update({ worktreeFolder: null })).toEqual(refusal("not_allowed"));
  expect(await h.update({ priceOverrides: [] })).toEqual(refusal("not_allowed"));
  expect(h.items()).toHaveLength(4);
  for (const text of [JSON.stringify(h.items()), h.logs.join(" ")]) {
    expect(text).not.toContain(secret);
    expect(text).not.toContain("private");
  }
});

test("a secret received after the proposal is checked again before writing", async () => {
  const h = await scene();
  const pending = h.update({ branchPrefix: "newMarker", worktreeSweep: true });
  await tick();
  const id = h.data(h.caller).request!.id;
  await h.give("newMarker");
  h.answer("allow");
  expect(await pending).toEqual(refusal("not_allowed"));
  expect(h.items().find((item) => item.id === id)).toMatchObject({ outcome: "cancelled" });
  expect(h.db.prepare("SELECT name FROM settings").all()).toEqual([]);
  expect(h.logs.join(" ")).not.toContain("newMarker");
});

test("a subagent owns its approval and notices and neither session can decide it by tool", async () => {
  const h = await scene();
  await h.person({ agentAnswerScope: "any", agentSettingsAccess: "widened" });
  const {
    session: { id },
  } = await h.result<{ session: { id: string } }>("subagent_start", { text: "test" });
  await tick();
  const pending = h.update(
    { subagentDepth: 1, defaultPermissionMode: "ask", defaultProjectTrust: "untrusted" },
    id,
  );
  await tick();
  const request = h.data(id).request!.id;
  for (const caller of [h.caller, id]) {
    expect(await h.call("session_answer", { session: id, request, answers: null }, caller)).toEqual(
      refusal("not_allowed"),
    );
    expect(await h.update({ agentAnswerScope: "any" }, caller)).toEqual(refusal("not_allowed"));
    expect(await h.update({ agentSettingsAccess: "widened" }, caller)).toEqual(
      refusal("not_allowed"),
    );
  }
  expect(h.sessions.queue({ session: h.caller }).entries).toEqual([]);
  h.answer("allow", id);
  expect(await pending).toHaveProperty("text");
  expect(h.data(id).mode).toBe("full-access");
  expect(h.items(id).filter((i) => i.kind === "notice")).toHaveLength(3);
  expect(h.items().filter((i) => i.kind === "notice")).toEqual([]);
  expect(await h.call("subagent_start", { text: "nested" }, id)).toEqual(refusal("limit_reached"));
  expect(h.data(id).state).toBe("working");
});

test.each([true, false])(
  "settings, approval and notices share the transaction, rollback %s",
  async (rollback) => {
    const h = await scene();
    await h.person({ continueAfterLimit: true });
    const continues = vi.spyOn(h.sessions, "cancelContinues");
    using sweep = vi.spyOn(WorktreeCleanup.prototype, "settingsChanged");
    const pending = h.update({ worktreeSweep: true, continueAfterLimit: false });
    await tick();
    const changes = h.items();
    expect(continues).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();
    if (rollback) {
      h.db.exec(`CREATE TEMP TRIGGER fail_notice BEFORE INSERT ON timeline_items
      WHEN json_extract(NEW.body,'$.text') = 'Changed the setting worktreeSweep.'
      BEGIN SELECT RAISE(ABORT, 'failed notice'); END`);
      expect(() => h.answer("allow")).toThrow("failed notice");
      expect(await pending).toHaveProperty("error");
      expect(h.failed).toHaveLength(1);
      expect(h.items()).toEqual(changes);
      expect(continues).not.toHaveBeenCalled();
      expect(sweep).not.toHaveBeenCalled();
      expect(h.db.prepare("SELECT * FROM settings").all()).toEqual([
        { name: "continueAfterLimit", value: "true" },
      ]);
    } else {
      h.answer("allow");
      expect(await pending).toHaveProperty("text");
      expect(continues).toHaveBeenCalledOnce();
      expect(sweep).toHaveBeenCalledOnce();
    }
    expect(
      (await h.read(["worktreeSweep", "continueAfterLimit"])).entries.map((e) => e.value),
    ).toEqual([rollback, !rollback]);
  },
);

test("a live grant follows scope for unrelated and deeper sessions, keeping attribution, marks and ceilings", async () => {
  const h = await scene();
  const child = (await h.launch()).session.id;
  const grandchild = (await h.launch({}, child)).session.id;
  await tick();
  const other = await h.running();
  const lower = h.sessions.start({ project: "p", agent: "test", mode: "ask" }).session.id;
  const ask = (id: string, key: string, personOnly?: true) => {
    h.agent.opened
      .find((o) => o.options.sessionId === id)!
      .options.report({
        type: "request",
        key,
        details: { kind: "question", questions },
        personOnly,
      });
    return h.items(id).at(-1)!.id;
  };
  const answer = (session: string, request: string, caller = h.caller, answers: unknown = null) =>
    h.call("session_answer", { session, request, answers }, caller);
  const a = ask(other, "a");
  const b = ask(grandchild, "b");
  const marked = ask(other, "marked", true);
  for (const [id, request] of [
    [other, a],
    [grandchild, b],
  ] as const)
    expect(await answer(id, request)).toEqual(refusal("not_allowed"));
  await h.person({ agentAnswerScope: "any" });
  expect(await answer(other, a, other)).toEqual(refusal("not_allowed"));
  expect(await answer(other, a, lower)).toEqual(refusal("not_allowed"));
  expect(await answer(other, marked)).toEqual(refusal("not_allowed"));
  expect(await answer(other, a, h.caller, [{ chosen: ["pnpm"], written: null }])).toEqual(
    refusal("invalid_input"),
  );
  h.sessions.markRead({ session: other });
  const answers = [
    { chosen: ["pnpm"], written: null },
    { chosen: ["Tests"], written: null },
  ];
  expect(await Promise.all([answer(other, a, h.caller, answers), answer(other, a)])).toEqual([
    { text: '{"outcome":"answered"}' },
    refusal("request_closed"),
  ]);
  expect(h.data(other)).toMatchObject({ unread: false, request: { id: marked } });
  expect(h.items(other).find((i) => i.id === a)).toMatchObject({
    answers,
    answeredBy: { session: h.caller },
  });
  expect(await answer(grandchild, b)).toEqual({ text: '{"outcome":"dismissed"}' });
  expect(h.items(grandchild).at(-1)).toMatchObject({
    outcome: "dismissed",
    answeredBy: { session: h.caller },
  });
  const later = ask(grandchild, "later");
  await h.person({ agentAnswerScope: "started" });
  expect(await answer(grandchild, later)).toEqual(refusal("not_allowed"));
  expect(await answer(grandchild, later, child)).toEqual({ text: '{"outcome":"dismissed"}' });
});

test("reads stay out of the directory, project settings and MCP credentials", async () => {
  const h = await scene();
  const unexpected = (): never => {
    throw new Error("Unexpected lookup");
  };
  using directory = vi.spyOn(Directory.prototype, "subscribe").mockImplementation(unexpected);
  using project = vi.spyOn(Projects.prototype, "worktreeSettings").mockImplementation(unexpected);
  using secrets = vi.spyOn(Secrets.prototype, "values").mockImplementation(unexpected);
  expect((await h.read()).entries).toHaveLength(7);
  for (const name of [
    "projectTrust",
    "dictation",
    "cleanUp",
    "mcp",
    "credentials",
    "tokens",
    "notifications",
    "shortcuts",
  ]) {
    expect(await h.call("settings_read", { names: [name] })).toEqual(refusal("invalid_input"));
    expect(await h.update({ [name]: true })).toEqual(refusal("invalid_input"));
  }
  expect(directory).not.toHaveBeenCalled();
  expect(project).not.toHaveBeenCalled();
  expect(secrets).not.toHaveBeenCalled();
});

test("a 32768 code point decision is shown intact and one more is refused", async () => {
  const h = await scene();
  const priceOverrides = prices.slice(0, 125);
  const render = (folder: string) =>
    JSON.stringify([
      { name: "worktreeFolder", old: null, new: folder },
      { name: "priceOverrides", old: [], new: priceOverrides },
    ]);
  const worktreeFolder = "/🐋" + "a".repeat(32768 - Array.from(render("/🐋")).length);
  expect(await h.update({ priceOverrides, worktreeFolder: worktreeFolder + "x" })).toEqual(
    refusal("limit_reached"),
  );
  const pending = h.update({ priceOverrides, worktreeFolder });
  await tick();
  expect(h.items().at(-1)).toMatchObject({
    kind: "request",
    details: { subject: { input: render(worktreeFolder) } },
  });
  h.answer("deny");
  expect(await pending).toEqual(refusal("not_allowed"));
});
