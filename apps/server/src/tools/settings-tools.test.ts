import { getEventListeners } from "node:events";
import { expect, test, vi } from "vite-plus/test";
import { settingsUpdateParamsSchema, type PriceRow } from "@whaleshark/protocol";
import { Directory } from "../directory.ts";
import { Projects } from "../projects.ts";
import { Secrets } from "../mcp/secrets.ts";
import { questions } from "../fake-scripts.ts";
import { WorktreeCleanup } from "../worktree-cleanup.ts";
import * as requests from "../requests.ts";
import { sender } from "../sessions.ts";
import * as results from "./session-results.ts";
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
const direct = ["branchNaming", "branchPrefix", "priceOverrides", "worktreeIdleDays"];
const confirm = [
  "branchInstructions",
  "gitTextStyle",
  "gitTextRules",
  "pullRequestTemplate",
  "dropAgentCredit",
  "displayName",
  "displayIcon",
  "newSessionAgent",
  "worktreeFolder",
  "worktreeSweep",
  "continueAfterLimit",
  "snoozeUntilLimit",
  "promptSuggestions",
  "keepAwake",
];
const protectedNames = [
  "defaultPermissionMode",
  "defaultProjectTrust",
  "subagentDepth",
  "subagentsRunning",
  "subagentFailures",
];
const privateNames = [
  "gitAutoPull",
  "projectsFolder",
  "keepRecord",
  "archiveAfterMerge",
  "archiveInactive",
  "archiveIdleDays",
  "archiveKeepPullRequests",
  "archiveOnClose",
  "agentSettingsAccess",
  "agentAnswerScope",
  "windowsShell",
  "agentBrowserAccess",
  "prepareWorktrees",
  "allowPortForwardStreams",
  "discoverSessionPorts",
  "agentPreferences",
  "updateByItself",
  "updateAgents",
  "checkAgentUpdates",
  "quickReplies",
  "usageSources",
  "modelAliases",
  "onlyModels",
  "agentDetails",
  "titleWriter",
  "gitTextWriter",
  "dictationWriter",
  "titleInstructions",
  "titleApi",
];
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
            branchNaming: { maxLength: 8 },
            branchInstructions: { maxLength: 480 },
            gitTextStyle: { maxLength: 12 },
            gitTextRules: { maxLength: 2000 },
            displayName: { maxLength: 64 },
            displayIcon: { maxLength: 32 },
            newSessionAgent: {
              anyOf: [
                {
                  additionalProperties: false,
                  properties: {
                    agent: { maxLength: 64 },
                    model: { anyOf: [{ maxLength: 100 }, { type: "null" }] },
                    thinkingLevel: { anyOf: [{ maxLength: 32 }, { type: "null" }] },
                  },
                },
                { type: "null" },
              ],
            },
            worktreeFolder: { anyOf: [{ maxLength: 4096 }, { type: "null" }] },
            defaultPermissionMode: { maxLength: 64 },
            defaultProjectTrust: { maxLength: 9 },
            agentSettingsAccess: { maxLength: 7 },
            agentAnswerScope: { maxLength: 7 },
          },
        },
      });
    else
      expect(inputSchema.properties).toMatchObject({
        names: { minItems: 1, maxItems: 32, uniqueItems: true, items: { maxLength: 64 } },
        offset: { maximum: 256 },
      });
  }
  const h = setup();
  expect(await h.call("settings_read", {})).toHaveProperty("text");
  expect(await h.call("settings_update", { values: { branchPrefix: "a" } })).toEqual({
    error: needsTurnText,
  });
});

test("the model API methods are not agent tools", async () => {
  const h = await scene();
  for (const name of ["titleApi.setKey", "titleApi.removeKey", "titleApi.state", "titleApi.check"])
    expect(await h.call(name, {})).toEqual({ unknownTool: name });
  expect(await h.update({ titleWriter: "api" })).toEqual(refusal("not_allowed"));
});

test("the receiver of the record is out of an agent's reach", async () => {
  const h = await scene();
  for (const name of ["record.receiver", "record.setReceiver", "record.testReceiver"])
    expect(await h.call(name, {})).toEqual({ unknownTool: name });
});

test("the settings that follow a person are out of an agent's reach", async () => {
  const h = await scene();
  for (const name of ["savedSettings.subscribe", "savedSettings.put"])
    expect(await h.call(name, {})).toEqual({ unknownTool: name });
  for (const name of ["theme", "sameEverywhere", "savedSettings"]) {
    expect(await h.call("settings_read", { names: [name] })).toEqual(refusal("invalid_input"));
    expect(await h.update({ [name]: "dark" })).toEqual(refusal("invalid_input"));
  }
});

test("unknown names, forged authority and invalid nested values fail without echoing input", async () => {
  const h = await scene();
  const invalid = refusal("invalid_input");
  for (const names of [
    [],
    ["branchPrefix", "branchPrefix"],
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
  for (const offset of [-1, 0.5, 19, 257])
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
    { displayName: "a".repeat(65) },
    { displayName: "a\u0007" },
    { displayIcon: "toaster" },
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
  for (const name of ["", "9a", "a.", "a-b", "a b", "aé", "a".repeat(65)])
    expect(read!.input.safeParse({ names: [name] }).success).toBe(false);
  expect(read!.input.safeParse({ names: ["X", "y0"] }).success).toBe(true);
  for (const offset of [-1, 1.1, 257])
    expect(read!.input.safeParse({ offset }).success).toBe(false);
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
      Object.keys(settingsUpdateParamsSchema.shape)
        .filter((name) => name !== "scope" && name !== "changed")
        .sort(),
    );
    const values: Record<string, unknown> = {
      ...defaultSettings,
      gitTextWriter: null,
      dictationWriter: null,
      titleApi: { kind: "openai", address: "https://example.org", model: "example" },
      priceOverrides: [],
      modelAliases: [],
      displayName: "",
      displayIcon: "",
      windowsShell: "git-bash",
      prepareWorktrees: true,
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
    for (const [at, name] of denied.entries()) {
      if (at === 20) h.clock.jump(60_000);
      expect(await h.call("settings_read", { names: ["branchPrefix", name] })).toEqual(
        refusal("not_allowed"),
      );
      expect(
        await h.update({ branchPrefix: "new", worktreeSweep: true, [name]: values[name] }),
      ).toEqual(
        refusal(
          [
            "titleApi",
            "gitTextWriter",
            "dictationWriter",
            "titleInstructions",
            "projectsFolder",
            "keepRecord",
            "windowsShell",
            "updateByItself",
            "quickReplies",
            "usageSources",
            "modelAliases",
            "agentDetails",
            "agentPreferences",
            "archiveAfterMerge",
            "archiveInactive",
            "archiveIdleDays",
            "archiveKeepPullRequests",
            "archiveOnClose",
            "updateAgents",
            "checkAgentUpdates",
          ].includes(name)
            ? "invalid_input"
            : "not_allowed",
        ),
      );
    }
    expect(
      await h.update({ branchPrefix: "whaleshark/", priceOverrides: [], worktreeFolder: null }),
    ).toEqual({ text: '{"updated":[]}' });
    expect(h.items()).toHaveLength(1);
    h.clock.jump(60_000);
    const proposed: Record<string, unknown> = {
      branchInstructions: "Start with the issue number.",
      gitTextStyle: "custom",
      gitTextRules: "Start every title with TEA:\nIn English.",
      pullRequestTemplate: false,
      dropAgentCredit: true,
      displayName: "Studio",
      displayIcon: "laptop",
      newSessionAgent: { agent: "fake", model: null, thinkingLevel: null, fast: false },
      worktreeFolder: "/new",
      worktreeSweep: true,
      continueAfterLimit: true,
      snoozeUntilLimit: true,
      promptSuggestions: false,
      keepAwake: false,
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
  using opened = vi.spyOn(requests, "settingsRequest");
  const pending = h.update(values);
  await tick();
  expect(opened.mock.results[0]?.value).toMatchObject({
    id: h.data(h.caller).request!.id,
    kind: "approval",
    personOnly: true,
    settle: expect.any(Function),
  });
  expect(opened.mock.results[0]?.value).not.toHaveProperty("key");
  values.branchPrefix = "other/";
  values.priceOverrides[0]!.model = "other";
  const request = h.data(h.caller).request!.id;
  const preview = JSON.stringify([
    { name: "worktreeFolder", old: null, new: folder },
    { name: "branchPrefix", old: "whaleshark/", new: "new/" },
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
      title: "Change this connection's settings?",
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
  expect(h.db.prepare("SELECT name, value FROM settings ORDER BY name").all()).toEqual([
    { name: "branchPrefix", value: JSON.stringify("new/") },
    { name: "priceOverrides", value: JSON.stringify([row]) },
    { name: "worktreeFolder", value: JSON.stringify(folder) },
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

test("the agent and model of new sessions change only once a person allows it", async () => {
  const h = await scene();
  const newSessionAgent = { agent: "fake", model: "fake-small", thinkingLevel: null, fast: false };
  expect(
    await h.update({ newSessionAgent: { ...newSessionAgent, model: null, fast: true } }),
  ).toEqual(refusal("invalid_input"));
  const refused = h.update({ newSessionAgent });
  await tick();
  h.answer("deny");
  expect(await refused).toEqual(refusal("not_allowed"));
  const allowed = h.update({ newSessionAgent });
  await tick();
  expect((await h.read(["newSessionAgent"])).entries[0]!.value).toBeNull();
  h.answer("allow");
  expect(await allowed).toEqual({ text: JSON.stringify({ updated: ["newSessionAgent"] }) });
  expect((await h.read(["newSessionAgent"])).entries).toEqual([
    { name: "newSessionAgent", value: newSessionAgent, change: "confirm" },
  ]);
});

test.each([
  { agentSettingsAccess: "widened" },
  { worktreeFolder: "/other" },
  { branchPrefix: "other/" },
  { worktreeIdleDays: 15, snoozeUntilLimit: true },
])("changing %j and changing back cancels the decision", async (values) => {
  const h = await scene();
  const pending = h.update({
    worktreeFolder: "/example",
    branchPrefix: "new/",
    worktreeIdleDays: 14,
  });
  await tick();
  const id = h.data(h.caller).request!.id;
  await h.person(values);
  expect(h.items().at(-1)).toMatchObject({ id, outcome: "cancelled" });
  await h.person({
    agentSettingsAccess: "default",
    worktreeFolder: null,
    branchPrefix: "whaleshark/",
    worktreeIdleDays: 14,
  });
  expect(await pending).toEqual(refusal("busy"));
  expect(h.items().at(-1)).toMatchObject({ id, outcome: "cancelled" });
  expect(() => h.answer("allow", h.caller, id)).toThrow(
    expect.objectContaining({ code: "request_closed" }),
  );
  expect((await h.read(["branchPrefix", "worktreeFolder"])).entries.map((e) => e.value)).toEqual([
    "whaleshark/",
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
  expect((await h.read()).entries).toHaveLength(18);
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

test("price changes count only when the stored JSON changes", async () => {
  const h = await scene();
  await h.person({ priceOverrides: [row] });
  for (let i = 0; i < 10; i++) {
    expect(await h.update({ priceOverrides: [{ ...row, cacheRead: i % 2 ? 0 : -0 }] })).toEqual({
      text: '{"updated":[]}',
    });
  }
  expect(h.items()).toHaveLength(1);
  expect(await h.update({ branchPrefix: "changed" })).toHaveProperty("text");
});

test("a held value in preview spelling stays out of reads and proposals", async () => {
  const h = await scene();
  await h.give("dummy marker");
  const worktreeFolder = "/dummy\\u0020marker";
  await h.person({ worktreeFolder });
  expect(await h.call("settings_read", { names: ["worktreeFolder"] })).toEqual(
    refusal("not_allowed"),
  );
  await h.person({ worktreeFolder: null });
  const pending = h.update({ worktreeFolder });
  await tick();
  expect(h.data(h.caller).request).toBeNull();
  expect(await pending).toEqual(refusal("not_allowed"));
});

test("a new held value is removed from a cancelled preview in both spellings", async () => {
  const h = await scene();
  const pending = h.update({ worktreeFolder: "/dummy marker/dummy\\u0020marker" });
  await tick();
  const id = h.data(h.caller).request!.id;
  await h.give("dummy marker");
  h.answer("allow");
  expect(await pending).toEqual(refusal("not_allowed"));
  const cancelled = h.items().find((item) => item.id === id);
  expect(cancelled).toMatchObject({ outcome: "cancelled" });
  expect(JSON.stringify(cancelled)).not.toContain("dummy");
  expect(h.db.prepare("SELECT name FROM settings").all()).toEqual([]);
});

test("the preview escapes blank glyphs, marks, separators and directional controls", async () => {
  const h = await scene();
  const folder = "/\u2800\u034f\u0301\u3164\u205f\u202e\u{e0001}\u200c\ue000";
  const pending = h.update({ worktreeFolder: folder });
  await tick();
  const item = h.items().at(-1);
  expect(item).toMatchObject({
    details: {
      subject: {
        input: JSON.stringify([{ name: "worktreeFolder", old: null, new: folder }]).replace(
          folder,
          "/\\u2800\\u034f\\u0301\\u3164\\u205f\\u202e\\udb40\\udc01\\u200c\\ue000",
        ),
      },
    },
  });
  h.answer("deny");
  expect(await pending).toEqual(refusal("not_allowed"));
});

test("only plain nested data and dense arrays reach the settings schemas", () => {
  const [read, update] = settingsTools;
  const extra = Object.assign([row], { extra: true });
  const sparse = Object.assign(Array<unknown>(1), { extra: row });
  const inherited = Object.setPrototypeOf([row], Object.create(Array.prototype));
  const reordered = new Proxy([row, { ...row, model: "second" }], {
    ownKeys: () => ["1", "0", "length"],
  });
  const getter = vi.fn(() => "x");
  const hidden = Object.defineProperty({ branchPrefix: "x" }, "worktreeFolder", { get: getter });
  const accessor = Object.defineProperty({ ...row }, "model", { enumerable: true, get: getter });
  const deep = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("Inspected beyond a price row");
      },
    },
  );
  for (const values of [
    { branchPrefix: "x", worktreeFolder: undefined },
    { branchPrefix: "x", [Symbol()]: true },
    hidden,
    ...[extra, sparse, inherited, reordered, [accessor], [{ ...row, model: deep }]].map(
      (priceOverrides) => ({
        priceOverrides,
      }),
    ),
  ])
    expect(update!.input.safeParse({ values }).success).toBe(false);
  expect(getter).not.toHaveBeenCalled();
  for (const key of ["prototype", "constructor", "__proto__"]) {
    const bad = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("Inspected a prototype field");
        },
      },
    );
    expect(read!.input.safeParse({ [key]: bad }).success).toBe(false);
  }
  expect(read!.input.safeParse({ names: undefined }).success).toBe(false);
  expect(
    read!.input.safeParse(Object.assign(Object.create(null), { names: ["branchPrefix"] })).success,
  ).toBe(true);
});

test("one price and a two-part folder retain their part numbers through the end offset", async () => {
  const h = await scene();
  const first = "/" + "a".repeat(999);
  const names = ["priceOverrides", "worktreeFolder"];
  await h.person({ priceOverrides: [row], worktreeFolder: first });
  expect((await h.read(names)).entries).toEqual([
    { name: "priceOverrides", change: "direct", value: [row], part: 0, parts: 1 },
    { name: "worktreeFolder", change: "confirm", value: first },
  ]);
  await h.person({ worktreeFolder: first + "🐋" });
  expect(await h.read(names, 1)).toEqual({
    entries: [
      { name: "worktreeFolder", change: "confirm", value: first, part: 0, parts: 2 },
      { name: "worktreeFolder", change: "confirm", value: "🐋", part: 1, parts: 2 },
    ],
    next: null,
  });
  expect(await h.read(names, 3)).toEqual({ entries: [], next: null });
});

test("the final page must advance, fit in 8192 bytes and pass scrubbing", async () => {
  const h = await scene();
  using page = vi.spyOn(results, "pageFrom");
  page.mockReturnValueOnce({ entries: [], next: 1 });
  expect(await h.call("settings_read", { offset: 1 })).toEqual(refusal("limit_reached"));
  const size = (bytes: number) => ({
    entries: ["x".repeat(bytes - encodedBytes({ entries: [""], next: null }))],
    next: null,
  });
  page.mockReturnValueOnce(size(8192));
  expect(await h.read()).toEqual(size(8192));
  page.mockReturnValueOnce(size(8193));
  expect(await h.call("settings_read", {})).toEqual(refusal("limit_reached"));
  await h.give('"change":"direct"');
  expect(await h.call("settings_read", {})).toEqual(refusal("not_allowed"));
});

test("a batch charges each changed name and leaves unchanged names free", async () => {
  const h = await scene();
  for (let i = 1; i <= 5; i++) {
    const pending = h.update({
      branchPrefix: "b" + i,
      worktreeSweep: i % 2 === 1,
      worktreeIdleDays: 14,
    });
    await tick();
    h.answer("allow");
    expect(await pending).toEqual({ text: '{"updated":["branchPrefix","worktreeSweep"]}' });
  }
  expect(await h.update({ branchPrefix: "other" })).toEqual(refusal("limit_reached"));
  expect(h.items().filter((item) => item.kind === "notice")).toHaveLength(10);
  expect(await h.update({ worktreeSweep: true })).toEqual({ text: '{"updated":[]}' });
});

test("the sixteenth request can be a settings decision and a full turn can retry", async () => {
  const h = await scene();
  for (let i = 0; i < 15; i++)
    h.agent.report({ type: "request", key: String(i), details: { kind: "question", questions } });
  for (const choice of ["deny", "allow"]) {
    const pending = h.update({ worktreeSweep: true });
    await tick();
    const item = h.items().at(-1)!;
    expect(item).toMatchObject({ kind: "request", outcome: "open", details: { kind: "approval" } });
    h.answer(choice, h.caller, item.id);
    expect(await pending).toEqual(
      choice === "deny" ? refusal("not_allowed") : { text: '{"updated":["worktreeSweep"]}' },
    );
  }
});

test("shutdown settles a pending decision without closing its recovery item", async () => {
  const h = await scene();
  const pending = h.update({ worktreeSweep: true });
  await tick();
  await h.sessions.close();
  expect(await pending).toEqual(refusal("busy"));
  expect(
    h.db
      .prepare("SELECT body FROM timeline_items WHERE json_extract(body, '$.kind') = 'request'")
      .get()?.body,
  ).toContain('"outcome":"open"');
  expect(h.db.prepare("SELECT name FROM settings").all()).toEqual([]);
});

test("a settings caller is valid only on its live, unstopped turn", async () => {
  const h = await scene();
  const session = h.caller;
  const signal = new AbortController().signal;
  const from = { [sender]: { session, signal } };
  const caller = h.sessions.settingsCaller(from);
  caller.check();
  h.agent.report(done);
  expect(() => h.sessions.settingsCaller(from)).toThrow(needsTurnText);
  h.sessions.send({ session, text: "another" });
  await tick();
  expect(() => caller.check()).toThrow("no longer running");
  const current = h.sessions.settingsCaller(from);
  current.check();
  const stopping = h.sessions.stop({ session });
  expect(() => current.check()).toThrow("no longer running");
  h.agent.report({ type: "turn-ended", outcome: "interrupted" });
  await stopping;
  await h.sessions.archive({ session, archived: true });
  expect(() => current.check()).toThrow("no longer running");
});

test("both abort listeners detach and an old withdrawal cannot cancel another proposal", async () => {
  const h = await scene();
  const signal = new AbortController().signal;
  const caller = h.sessions.settingsCaller({ [sender]: { session: h.caller, signal } });
  const stale = new AbortController().signal;
  const pending = caller.confirm(
    {
      kind: "approval",
      title: "Change this connection's settings?",
      reason: null,
      subject: { kind: "tool", name: "settings_update", input: "[]" },
      choices: [{ id: "deny", label: "Deny", allows: false }],
    },
    stale,
    () => {
      throw new Error("unexpected approval");
    },
  );
  const [withdraw] = getEventListeners(signal, "abort");
  expect(getEventListeners(stale, "abort")).toEqual([withdraw]);
  h.answer("deny");
  await expect(pending).rejects.toMatchObject({ code: "not_allowed" });
  expect(getEventListeners(signal, "abort")).toEqual([]);
  expect(getEventListeners(stale, "abort")).toEqual([]);
  const next = h.update({ worktreeSweep: true });
  await tick();
  const before = h.items();
  withdraw!();
  expect(h.items()).toEqual(before);
  h.answer("allow");
  expect(await next).toHaveProperty("text");
});
