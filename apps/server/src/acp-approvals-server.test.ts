import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { addedPath, askText, secretCanary } from "./acp-stand-in-scripts.ts";
import {
  agentText,
  begin,
  chooseStartScript,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  standInSessions,
  storedReference,
  waitForExit,
} from "./acp-server-support.ts";
import { acpTexts } from "./acp-texts.ts";
import { antigravity } from "./antigravity.ts";
import { agentMode, copilot } from "./copilot.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  folder,
  home,
  kinds,
  known,
  refusal,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  type RequestItem,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

afterEach(() => {
  expect(readdirSync(home).filter((name) => name !== ".acp-stand-in")).toEqual([]);
});

async function openSession(
  mode: PermissionMode = "accept-edits",
  setup = "acp",
  hooks = antigravity,
) {
  const server = await begin(setup);
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, hooks.id, project, mode);
  const items = async () => known(await timeline(client, session));
  const ask = async (text: string, count = 1) => {
    await client.client.call("sessions.send", { session, text });
    return waitForOpenRequests(client, session, count);
  };
  const finish = async (request: RequestItem, answer: Answer) => {
    const from = client.events.length;
    await client.client.call("sessions.answer", { session, request: request.request, answer });
    await waitForState(client, session, "done", from);
    return items();
  };
  return { client, server, session, project, items, ask, finish };
}

function approval(item: RequestItem) {
  if (item.details.kind !== "approval") throw new Error("Expected an approval");
  return item.details;
}

function choose(item: RequestItem, allows: boolean): Answer {
  const choice = approval(item).choices.find((option) => option.allows === allows);
  if (!choice) throw new Error("The approval is missing a choice");
  return { kind: "approval", choice: choice.id };
}

test("a saved ask session reopens in accept-edits with one notice", async () => {
  const { server, session, client, project } = await openSession();
  expect(await refusal(startSession(client, antigravity.id, project, "ask"))).toMatchObject({
    code: "mode_unavailable",
  });
  const other = await startSession(client, copilot.id, project, "ask");
  expect(await turn(client, session, "mode")).toBe("done");
  await stop(server);
  const db = new DatabaseSync(join(dataDir, "server.db"));
  db.prepare("UPDATE sessions SET mode = 'ask' WHERE id = ?").run(session);
  db.close();
  for (let i = 0; i < 2; i++) {
    const next = await begin();
    const peer = await connect();
    expect((await entityData(peer, "session", other)).mode).toBe("ask");
    expect(known(await timeline(peer, other))).toEqual([]);
    expect((await entityData(peer, "session", session)).mode).toBe("accept-edits");
    expect(
      known(await timeline(peer, session)).filter((item) => item.kind === "notice"),
    ).toMatchObject([{ text: expect.stringMatching(/ask.*accept-edits/) }]);
    expect(await turn(peer, session, "mode")).toBe("done");
    expect(lastAgentText(known(await timeline(peer, session)))).toBe("default");
    await stop(next);
  }
});

test.each([true, false])("Antigravity command allowed %s", async (allow) => {
  const { session, server, ask, finish } = await openSession();
  const [request] = await ask("agy-command");
  expect(approval(request).subject).toEqual({ kind: "command", command: "cat notes.txt" });
  const items = await finish(request, choose(request, allow));
  expect(lastAgentText(items)).toBe(askText(allow ? "allow_once" : "reject_once"));
  expect(items.find((item) => item.kind === "tool")).toMatchObject({
    status: allow ? "done" : "declined",
  });
  expect(JSON.stringify([items, rawEntries(session), server.stderr()])).not.toMatch(
    /toolSummary|WaitMsBeforeAsync|summary-canary|987654321|update-canary|123456789/,
  );
});

describe("permissions", () => {
  test.each(["before", "after"])(
    "a request %s the command kind keeps its original subject",
    async (when) => {
      const { ask, finish } = await openSession();
      const [request] = await ask("ask-late " + when);
      const subject = approval(request).subject;
      expect(subject.kind).toBe(when === "before" ? "tool" : "command");
      const items = await finish(request, choose(request, true));
      expect(items.filter((i) => i.kind === "tool")).toMatchObject([
        { status: "done", tool: { kind: "command", command: "ls" } },
      ]);
      expect(items.find((i) => i.kind === "request")?.details).toMatchObject({ subject });
    },
  );
  test("the two once choices follow their kinds and denying the command declines its tool", async () => {
    const { client, session, ask, finish } = await openSession();
    const from = client.events.length;
    const [request] = await ask("ask");
    expect(approval(request)).toMatchObject({
      title: "pnpm test",
      reason: null,
      subject: { kind: "command", command: "pnpm test" },
      choices: [{ allows: true }, { allows: false }],
    });
    const items = await finish(request, choose(request, false));
    expect(items.find((item) => item.kind === "tool")).toMatchObject({ status: "declined" });
    expect(lastAgentText(items)).toBe(askText("reject_once"));
    expect(states(client, session, from)).toEqual(["working", "needs-you", "working", "done"]);
  });

  test("the approval gets the edit's diff from the earlier tool update", async () => {
    const { ask, finish } = await openSession();
    const [request] = await ask("ask-edit");
    expect(approval(request).subject).toMatchObject({
      kind: "edit",
      changes: [{ path: addedPath }],
      changesOmitted: 0,
    });
    const items = await finish(request, choose(request, true));
    expect(items.find((item) => item.kind === "tool")).toMatchObject({
      status: "done",
      tool: { kind: "edit", changes: [{ path: addedPath }] },
    });
    expect(lastAgentText(items)).toBe(askText("allow_once"));
  });

  test("only a person can pick the remembered allow choice", async () => {
    const { ask, finish } = await openSession();
    const [request] = await ask("ask-always-only");
    expect(approval(request).choices).toMatchObject([
      { allows: true, label: expect.stringMatching(/ \(the agent will remember this\)$/u) },
      { allows: false },
    ]);
    const items = await finish(request, choose(request, true));
    expect(lastAgentText(items)).toBe(askText("allow_always"));
    expect(items.find((item) => item.kind === "tool")).toMatchObject({ status: "done" });
  });

  test("the only denial survives the eight-choice limit", async () => {
    const { ask, finish } = await openSession();
    const [request] = await ask("ask-many");
    const { choices } = approval(request);
    expect(choices).toHaveLength(8);
    expect(choices.filter((choice) => choice.allows)).toHaveLength(7);
    expect(lastAgentText(await finish(request, choose(request, false)))).toBe(
      askText("reject_once"),
    );
  });

  test("a one-sided request is cancelled with a notice and no approval", async () => {
    const { client, session, items, server } = await openSession();
    expect(await turn(client, session, "ask-one-sided")).toBe("done");
    const all = await items();
    expect(kinds(all)).toEqual(["user", "tool:command", "notice", "agent"]);
    expect(all[2]).toMatchObject({ text: acpTexts.unshown(antigravity.name) });
    expect(lastAgentText(all)).toBe(askText("cancelled"));
    expect(
      server
        .stderr()
        .split("\n")
        .filter((line) => line.includes(acpTexts.unshown(antigravity.name))),
    ).toHaveLength(1);
  });

  test("a verified child asks on the parent, and an unrelated session gets cancelled", async () => {
    const { ask, finish } = await openSession();
    const [request] = await ask("subagent-ask");
    expect(approval(request).reason).toBe("From a subagent.");
    const all = await finish(request, choose(request, true));
    expect(all.filter((item) => item.kind === "request")).toHaveLength(1);
    expect(all.filter((item) => item.kind === "agent").map(agentText)).toEqual([
      askText("allow_once"),
      askText("cancelled"),
    ]);
  });

  test("the second decision runs its command while the first request stays open", async () => {
    const { client, session, ask, finish, items } = await openSession();
    const [first, second] = await ask("ask-twice", 2);
    await client.client.call("sessions.answer", {
      session,
      request: second.request,
      answer: choose(second, true),
    });
    await waitForAgentItem(client, session);
    const open = await items();
    expect(open.filter((item) => item.kind === "tool")).toMatchObject([
      { status: "running", tool: { command: "pnpm lint" } },
      { status: "done", tool: { command: "pnpm test" } },
    ]);
    expect(lastAgentText(open)).toBe(askText("allow_once"));
    expect((await waitForOpenRequests(client, session)).map((item) => item.request)).toEqual([
      first.request,
    ]);
    expect(lastAgentText(await finish(first, choose(first, false)))).toBe(askText("reject_once"));
  });
});

test("reconnect, reject an invalid choice, then commit just one of two simultaneous decisions", async () => {
  const { client, session, ask } = await openSession();
  const [first] = await ask("ask");
  client.close();
  const one = await connect();
  const two = await connect();
  expect(await waitForOpenRequests(one, session)).toEqual([first]);
  const answer = (peer: ProtocolClient, given: Answer) =>
    peer.client.call("sessions.answer", { session, request: first.request, answer: given });
  expect(await refusal(answer(one, { kind: "approval", choice: "missing" }))).toMatchObject({
    code: "invalid_params",
  });
  expect(await waitForOpenRequests(two, session)).toEqual([first]);
  const results = await Promise.allSettled([
    answer(one, choose(first, true)),
    answer(two, choose(first, false)),
  ]);
  expect(results.filter((result) => result.status === "rejected")).toMatchObject([
    { reason: { failure: { code: "request_closed" } } },
  ]);
  await waitForState(one, session, "done");
  const all = known(await timeline(one, session));
  expect(lastAgentText(all)).toBe(
    askText(results[0]?.status === "fulfilled" ? "allow_once" : "reject_once"),
  );
  expect(all.filter((item) => item.kind === "request")).toMatchObject([{ outcome: "answered" }]);
});

test("a withdrawal cancels the request and leaves the stream usable", async () => {
  const { client, session, items } = await openSession();
  await client.client.call("sessions.send", { session, text: "ask-withdraw" });
  await waitForState(client, session, "done");
  const all = await items();
  expect(all.filter((item) => item.kind === "request")).toMatchObject([{ outcome: "cancelled" }]);
  expect(lastAgentText(all)).toBe(askText("cancelled"));
  expect(await turn(client, session, "mode")).toBe("done");
});

test.each([
  ["ask", 1],
  ["ask-twice", 2],
  ["question", 1],
] as const)("stop settles all of %s and keeps the same process", async (text, count) => {
  const { client, server, session, ask, items } = await openSession();
  await ask(text, count);
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  const all = await items();
  expect(all.filter((item) => item.kind === "request").map((item) => item.outcome)).toEqual(
    Array(count).fill("cancelled"),
  );
  expect(all.filter((item) => item.kind === "agent").map(agentText)).toEqual(
    Array(count).fill(text === "question" ? '{"action":"cancel"}' : askText("cancelled")),
  );
  expect(sentMethods(session)).toContain("session/cancel");
  expect(await turn(client, session, "mode")).toBe("done");
  expect(agentPids(server, session)).toHaveLength(1);
});

test.each([
  ["ask-ending", "done"],
  ["ask-ending exit", "error"],
  ["ask-ending eof", "error"],
] as const)("%s cancels an open approval and question", async (script, state) => {
  const { client, session, ask, items } = await openSession();
  const pending = await ask(script, 2);
  expect(pending.map((item) => item.details.kind)).toEqual(["approval", "question"]);
  releaseStartScript();
  await waitForState(client, session, state);
  const all = await items();
  expect(all.filter((item) => item.kind === "request").map((item) => item.outcome)).toEqual([
    "cancelled",
    "cancelled",
  ]);
  if (state === "done") {
    await vi.waitFor(
      () => {
        const sent = rawEntries(session).filter((entry) => entry.startsWith("to the agent: "));
        expect(sent.filter((entry) => entry.includes('"outcome":"cancelled"'))).toHaveLength(1);
        expect(sent.filter((entry) => entry.includes('"action":"cancel"'))).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
  }
  expect(await turn(client, session, "mode")).toBe("done");
});

test("the seventeenth simultaneous permission fails the turn and cancels all sixteen requests", async () => {
  const { client, session, items } = await openSession();
  await client.client.call("sessions.send", { session, text: "ask-flood" });
  await waitForState(client, session, "error");
  const all = await items();
  expect(all.filter((item) => item.kind === "request").map((item) => item.outcome)).toEqual(
    Array(16).fill("cancelled"),
  );
  expect(all.at(-1)).toMatchObject({
    kind: "turn-end",
    outcome: "failed",
    error: acpTexts.overflow(antigravity.name),
  });
});

test("SIGTERM cancels the approval and the next send resumes the same session", async () => {
  const { server, session, ask } = await openSession();
  const [pending] = await ask("ask");
  const reference = storedReference(session);
  await stop(server);
  await begin();
  const client = await connect();
  expect(
    known(await timeline(client, session)).find((item) => item.kind === "request"),
  ).toMatchObject({ request: pending.request, outcome: "cancelled" });
  expect(await turn(client, session, "mode")).toBe("done");
  expect(sentMethods(session)).toContain("session/resume");
  expect(standInSessions()).toEqual([reference]);
  expect(lastAgentText(known(await timeline(client, session)))).toBe("default");
});

describe("questions in full access with Antigravity", () => {
  const hooks = antigravity;
  test("the agent receives original values and typed answers, or a decline on dismissal", async () => {
    const { ask, finish } = await openSession("full-access", "acp", hooks);
    const [request] = await ask("question");
    expect(request.details).toMatchObject({
      kind: "question",
      questions: [
        {
          header: "Choose the finish",
          text: "Colour",
          multiple: false,
          options: [{ label: "Red" }, { label: "Blue" }],
        },
        {
          header: null,
          text: "features",
          multiple: true,
          options: [{ label: "matte" }, { label: "striped" }],
        },
        { header: null, text: "bright", options: [{ label: "Yes" }, { label: "No" }] },
        { header: null, text: "note\nAdd a note", written: true, options: [] },
      ],
    });
    const answers = [
      { chosen: ["Blue"], written: null },
      { chosen: ["striped", "matte"], written: null },
      { chosen: ["No"], written: null },
      { chosen: [], written: "Leave to dry" },
    ];
    const answered = await finish(request, { kind: "question", answers });
    expect(JSON.parse(lastAgentText(answered))).toEqual({
      action: "accept",
      content: { colour: "b", features: ["striped", "matte"], bright: false, note: "Leave to dry" },
    });
    const [next] = await ask("question");
    expect(
      JSON.parse(lastAgentText(await finish(next, { kind: "question", answers: null }))),
    ).toEqual({ action: "decline" });
  });

  test("an unsupported property and a URL are cancelled with one notice each", async () => {
    const { client, session, items } = await openSession("full-access", "acp", hooks);
    expect(await turn(client, session, "question-other")).toBe("done");
    const all = await items();
    expect(kinds(all)).toEqual(["user", "notice", "agent", "notice", "agent"]);
    expect(all.filter((item) => item.kind === "agent").map(agentText)).toEqual([
      '{"action":"cancel"}',
      '{"action":"cancel"}',
    ]);
  });

  test.each(["question-secret", "question-secret form", "question-secret field"])(
    "%s is cancelled and its contents reach neither the app nor the logs",
    async (script) => {
      const { client, server, session, items } = await openSession("full-access", "acp", hooks);
      expect(await turn(client, session, script)).toBe("done");
      const all = await items();
      expect(all.some((item) => item.kind === "request")).toBe(false);
      expect(lastAgentText(all)).toBe('{"action":"cancel"}');
      await stop(server);
      for (const text of [
        server.stdout(),
        server.stderr(),
        JSON.stringify(client.events),
        JSON.stringify(all),
      ])
        expect(text.includes(secretCanary)).toBe(false);
      for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
        expect(file.name.includes(secretCanary)).toBe(false);
        if (file.isFile())
          expect(readFileSync(join(file.parentPath, file.name)).includes(secretCanary)).toBe(false);
      }
    },
  );
});

describe("switching permission modes", () => {
  test.each(["acp", "acp-modes-only"])(
    "stored, live, and between-turn switches in %s",
    async (setup) => {
      const { client, session, items, server, ask, finish } = await openSession(
        "accept-edits",
        setup,
      );
      const switchTo = (mode: PermissionMode) =>
        client.client.call("sessions.setMode", { session, mode });
      await switchTo("auto");
      expect(agentPids(server, session)).toEqual([]);
      expect(await turn(client, session, "mode")).toBe("done");
      expect(lastAgentText(await items())).toBe("auto");
      await switchTo("full-access");
      expect(await turn(client, session, "mode")).toBe("done");
      expect(lastAgentText(await items())).toBe("default");
      await switchTo("auto");
      await client.client.call("sessions.send", { session, text: "slow" });
      const messages = async () =>
        (await items()).filter((item) => item.kind === "agent").map(agentText);
      await vi.waitFor(async () => expect((await messages()).at(-1)).toMatch(/^Working/u), {
        timeout: 10_000,
      });
      await switchTo("accept-edits");
      await vi.waitFor(
        async () => expect((await messages()).filter((text) => text === "default")).toHaveLength(2),
        {
          timeout: 10_000,
        },
      );
      await client.client.call("sessions.stop", { session });
      const [pending] = await ask("ask");
      expect(lastAgentText(await finish(pending, choose(pending, true)))).toBe(
        askText("allow_once"),
      );
      expect(agentPids(server, session)).toHaveLength(1);
    },
  );

  test("switching to full access leaves the current approval open, then grants the next command once", async () => {
    const { client, session, ask, finish, items } = await openSession("accept-edits");
    const [pending] = await ask("ask");
    await client.client.call("sessions.setMode", { session, mode: "full-access" });
    expect(await waitForOpenRequests(client, session)).toEqual([pending]);
    expect(lastAgentText(await finish(pending, choose(pending, false)))).toBe(
      askText("reject_once"),
    );
    expect(await turn(client, session, "ask")).toBe("done");
    const all = await items();
    expect(all.filter((item) => item.kind === "request")).toHaveLength(1);
    expect(lastAgentText(all)).toBe(askText("allow_once"));
  });

  test.each(["acp", "acp-modes-only"])(
    "a spontaneous change to plan is reversed before work continues in %s",
    async (setup) => {
      const { client, session, items } = await openSession("auto", setup);
      expect(await turn(client, session, "mode-self")).toBe("done");
      const all = await items();
      expect(kinds(all)).toEqual(["user", "notice", "agent"]);
      expect(all[1]).toMatchObject({ text: acpTexts.modeChanged(antigravity.name) });
      expect(lastAgentText(all)).toBe("auto");
    },
  );

  test("an omitted mode uses the server default, then only the missing mode is narrowed until restart", async () => {
    const server = await begin();
    chooseStartScript("modes-without-auto");
    const client = await connect();
    const project = await addProject(client);
    await client.client.call("settings.update", { defaultPermissionMode: "auto" });
    const session = await startSession(client, antigravity.id, project);
    expect((await entityData(client, "session", session)).mode).toBe("auto");
    expect(await turn(client, session, "mode")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: acpTexts.modeUnavailable(antigravity.name),
    });
    expect(sentMethods(session)).not.toContain("session/prompt");
    const modes = async (peer: ProtocolClient) =>
      (await peer.client.call("agents.list", {})).agents
        .find((agent) => agent.id === antigravity.id)
        ?.permissionModes?.map((entry) => entry.mode);
    expect(await modes(client)).toEqual(["accept-edits", "full-access"]);
    expect(await refusal(startSession(client, antigravity.id, project, "auto"))).toMatchObject({
      code: "mode_unavailable",
    });
    const next = await startSession(client, antigravity.id, project);
    expect((await entityData(client, "session", next)).mode).toBe("accept-edits");
    await stop(server);
    await begin();
    expect(await modes(await connect())).toEqual(["accept-edits", "auto", "full-access"]);
  });
});

test.each([
  [antigravity, true, "full-access"],
  [copilot, true, "ask"],
  [copilot, false, "ask"],
  [copilot, true, "auto"],
  [copilot, false, "auto"],
  [copilot, true, "full-access"],
  [copilot, false, "full-access"],
] as const)(
  "agent trust questions reach a person with $name, initial grant $1 in $2",
  async (hooks, grant, mode) => {
    const { session, client, project, ask, finish } = await openSession(
      mode,
      mode === "full-access" ? "acp" : "copilot-modes",
      hooks,
    );
    chooseStartScript("trust-ask");
    const [opening] = await ask("trust-ask");
    expect(approval(opening).title).toBe("Trust this folder?");
    expect(sentMethods(session)).not.toContain("session/prompt");
    await client.client.call("sessions.answer", {
      session,
      request: opening.request,
      answer: choose(opening, grant),
    });
    const [prompt] = await waitForOpenRequests(client, session);
    expect(prompt.request).not.toBe(opening.request);
    expect(approval(prompt).title).toBe("Trust this folder?");
    const all = await finish(prompt, choose(prompt, !grant));
    expect(lastAgentText(all)).toBe(askText(grant ? "reject_once" : "allow_once"));
    expect(permissionReplies(session)).toEqual([
      selected(grant ? "option-c" : "option-d"),
      selected(grant ? "option-d" : "option-c"),
    ]);
    expect((await entityData(client, "project", project)).trust).toBe("trusted");
  },
);

test("a trust change lets the current turn finish, refuses untrusted work and resumes after trust returns", async () => {
  const { client, server, project, session, ask, finish, items } = await openSession();
  const [approval] = await ask("ask");
  await client.client.call("projects.setTrust", { project, trust: "untrusted" });
  expect(lastAgentText(await finish(approval, choose(approval, true)))).toBe(askText("allow_once"));
  await waitForExit(server, session);
  expect(await turn(client, session, "mode")).toBe("error");
  expect((await items()).at(-1)).toMatchObject({ error: acpTexts.untrusted(antigravity.name) });
  expect(agentPids(server, session)).toHaveLength(1);
  await client.client.call("projects.setTrust", { project, trust: "trusted" });
  expect(await turn(client, session, "mode")).toBe("done");
  expect(sentMethods(session)).toContain("session/resume");
  expect(standInSessions()).toHaveLength(1);
  expect(agentPids(server, session)).toHaveLength(2);
});

test.each([
  [antigravity, "acp"],
  [copilot, "copilot-modes"],
] as const)(
  "a late mode change closes $name without committing the new mode",
  async (hooks, setup) => {
    const { client, session, server, items } = await openSession(
      hooks === copilot ? "ask" : "accept-edits",
      setup,
      hooks,
    );
    chooseStartScript("held-switch");
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const switching = refusal(client.client.call("sessions.setMode", { session, mode: "auto" }));
    await vi.waitFor(() => expect(sentMethods(session)).toContain("session/set_config_option"), {
      timeout: 10000,
    });
    expect(
      await refusal(
        client.client.call("sessions.setMode", {
          session,
          mode: hooks === copilot ? "ask" : "full-access",
        }),
      ),
    ).toMatchObject({ code: "session_busy" });
    expect(await switching).toMatchObject({ code: "timed_out" });
    releaseStartScript();
    await waitForExit(server, session);
    await waitForState(client, session, "error");
    expect((await items()).at(-1)).toMatchObject({ kind: "turn-end", outcome: "failed" });
    expect((await entityData(client, "session", session)).mode).toBe(
      hooks === copilot ? "ask" : "accept-edits",
    );
    expect(await turn(client, session, "mode")).toBe("done");
    expect(lastAgentText(await items())).toBe(hooks === copilot ? agentMode : "default");
  },
);

test.each([
  ["question", "ask-ending eof question"],
  ["approval", "ask-ending eof trust"],
])("Copilot ending stdout withdraws an unanswered %s and ends the turn", async (kind, text) => {
  const { session, client, items } = await openSession("ask", "acp", copilot);
  await client.client.call("sessions.send", { session, text });
  const [request] = await waitForOpenRequests(client, session);
  expect(request.details.kind).toBe(kind);
  releaseStartScript();
  await waitForState(client, session, "error");
  expect((await items()).filter((i) => i.kind === "request")).toMatchObject([
    { outcome: "cancelled" },
  ]);
});

const copilotModes = [
  { mode: "ask", enforcedBy: "agent" },
  { mode: "auto", enforcedBy: "agent" },
  { mode: "full-access", enforcedBy: "agent" },
];

async function copilotOffers(client: ProtocolClient) {
  return (await client.client.call("agents.list", {})).agents.find((a) => a.id === copilot.id)
    ?.permissionModes;
}

function permissionReplies(session: string) {
  const prefix = "to the agent: ";
  return rawEntries(session).flatMap((line) => {
    if (!line.startsWith(prefix)) return [];
    const { result } = JSON.parse(line.slice(prefix.length)) as { result?: { outcome?: unknown } };
    return result?.outcome ? [result] : [];
  });
}

const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

test("the Copilot modes narrow only the missing judge until restart", async () => {
  const server = await begin("copilot-modes");
  const client = await connect();
  expect(await copilotOffers(client)).toEqual(copilotModes);
  expect(standInSessions()).toEqual([]);
  chooseStartScript("modes-without-auto");
  const session = await startSession(client, copilot.id, await addProject(client), "auto");
  expect(await turn(client, session, "copilot-judge")).toBe("error");
  expect(sentMethods(session)).not.toContain("session/prompt");
  expect(await copilotOffers(client)).toEqual([copilotModes[0], copilotModes[2]]);
  await stop(server);
  await begin("copilot-modes");
  expect(await copilotOffers(await connect())).toEqual(copilotModes);
});

test("Copilot keeps ask and auto available when Allow All is missing", async () => {
  const { client, session } = await openSession("ask", "copilot-modes", copilot);
  chooseStartScript("no-on");
  expect(await turn(client, session, "mode")).toBe("done");
  expect(
    await refusal(client.client.call("sessions.setMode", { session, mode: "full-access" })),
  ).toMatchObject({ code: "mode_unavailable" });
  expect(await copilotOffers(client)).toEqual([copilotModes[0], copilotModes[1]]);
  await client.client.call("sessions.setMode", { session, mode: "auto" });
  expect(await turn(client, session, "mode")).toBe("done");
  expect(
    rawEntries(session).filter((line) => line.includes('"method":"session/set_config_option"')),
  ).toEqual([expect.stringContaining('"configId":"allow_all","value":"auto"')]);
});

test("Copilot leaves a pending command with the person and never selects a lasting grant", async () => {
  const { client, session, ask, finish, items } = await openSession(
    "ask",
    "copilot-modes",
    copilot,
  );
  const [pending] = await ask("copilot-ask");
  expect(approval(pending).choices).toEqual([
    { id: "0", label: "Allow — Once", allows: true },
    { id: "1", label: "Deny — No", allows: false },
  ]);
  await client.client.call("sessions.setMode", { session, mode: "auto" });
  expect(await waitForOpenRequests(client, session)).toEqual([pending]);
  const denied = await finish(pending, choose(pending, false));
  expect(denied.find((i) => i.kind === "tool")).toMatchObject({ status: "declined" });
  const [next] = await ask("copilot-ask");
  await finish(next, choose(next, true));
  expect((await items()).filter((i) => i.kind === "request")).toHaveLength(2);
  const [unknown] = await ask("copilot-ask unknown");
  expect(approval(unknown).subject.kind).toBe("tool");
  await finish(unknown, choose(unknown, false));
  expect(permissionReplies(session)).toEqual([selected("no"), selected("once"), selected("no")]);
});

test("a sibling edit and the command passed on by the judge both need the person", async () => {
  const { client, session, ask, finish } = await openSession("ask", "copilot-modes", copilot);
  const [path] = await ask("copilot-path");
  expect(approval(path).subject).toMatchObject({
    kind: "edit",
    changes: [{ path: join(folder, "..", "sibling", "notes.txt") }],
  });
  await finish(path, choose(path, true));
  await client.client.call("sessions.setMode", { session, mode: "auto" });
  const [command] = await ask("copilot-judge");
  expect(approval(command).subject).toEqual({ kind: "command", command: "pnpm test" });
  const all = await finish(command, choose(command, false));
  expect(all.filter((i) => i.kind === "tool")).toMatchObject([
    { status: "done", tool: { kind: "edit" } },
    { status: "done", tool: { command: "ls" } },
    { status: "declined", tool: { command: "pnpm test" } },
  ]);
  expect(permissionReplies(session)).toEqual([selected("once"), selected("no")]);
});

test.each(["ask", "auto", "full-access"] as const)(
  "Copilot asks both questions in %s and accepts dismissal",
  async (mode) => {
    const { ask, finish } = await openSession(mode, "copilot-modes", copilot);
    const [form] = await ask("copilot-question");
    expect(form.details).toMatchObject({
      kind: "question",
      questions: [{ options: [{ label: "Red" }, { label: "Blue" }] }, { written: true }],
    });
    const answers = [
      { chosen: ["Blue"], written: null },
      { chosen: [], written: "A note" },
    ];
    expect(JSON.parse(lastAgentText(await finish(form, { kind: "question", answers })))).toEqual({
      action: "accept",
      content: { colour: "Blue", note: "A note" },
    });
    const [next] = await ask("copilot-question");
    expect(
      JSON.parse(lastAgentText(await finish(next, { kind: "question", answers: null }))),
    ).toEqual({ action: "decline" });
  },
);

test.each(["mode-refused", "mode-error"] as const)(
  "Copilot keeps a verified mode after %s",
  async (script) => {
    const { client, session, items } = await openSession("ask", "copilot-modes", copilot);
    chooseStartScript(script);
    expect(await turn(client, session, "mode")).toBe("done");
    const error = await refusal(client.client.call("sessions.setMode", { session, mode: "auto" }));
    expect(error.code).toBe(script === "mode-refused" ? "mode_unavailable" : "agent_unavailable");
    if (script === "mode-error") {
      const evidence = rawEntries(session).filter(
        (line) =>
          line.includes('"method":"session/set_config_option"') ||
          line.includes('"sessionUpdate":"config_option_update"'),
      );
      expect(evidence).toEqual([
        expect.stringContaining('"id":"contextTier"'),
        expect.stringContaining('"value":"auto"'),
        expect.stringContaining('"currentValue":"auto"'),
        expect.stringContaining('"value":"off"'),
        expect.stringContaining('"currentValue":"off"'),
      ]);
    }
    expect(await copilotOffers(client)).toEqual(
      script === "mode-refused" ? [copilotModes[0], copilotModes[2]] : copilotModes,
    );
    expect(await turn(client, session, "mode")).toBe("done");
    expect(lastAgentText(await items())).toBe(agentMode);
  },
);

test.each(["sandbox", "unknown-sandbox", "sandbox-off"])(
  "Copilot switches to full access without changing %s",
  async (script) => {
    const { client, session, items } = await openSession("ask", "copilot-modes", copilot);
    chooseStartScript(script);
    expect(await turn(client, session, "mode")).toBe("done");
    await client.client.call("sessions.setMode", { session, mode: "full-access" });
    expect(await turn(client, session, "copilot-ask")).toBe("done");
    expect(lastAgentText(await items())).toBe(askText("allow_once"));
    expect(permissionReplies(session)).toEqual([selected("once")]);
    expect(
      rawEntries(session).filter((line) => line.includes('"method":"session/set_config_option"')),
    ).toEqual([expect.stringContaining('"configId":"allow_all","value":"on"')]);
  },
);

test.each([
  ["ask", "plan"],
  ["ask", "autopilot"],
  ["auto", "plan"],
  ["full-access", "plan"],
] as const)("Copilot in %s restores Agent after changing to %s", async (start, mode) => {
  const { client, session, items } = await openSession(start, "acp", copilot);
  expect(await turn(client, session, "mode-self " + mode)).toBe("done");
  const all = await items();
  expect(all[1]).toMatchObject({ kind: "notice", text: acpTexts.modeChanged(copilot.name) });
  expect(lastAgentText(all)).toBe(agentMode);
  expect(
    rawEntries(session).some(
      (line) =>
        line.includes(
          '"currentModeId":"https://agentclientprotocol.com/protocol/session-modes#' + mode + '"',
        ) && line.includes("current_mode_update"),
    ),
  ).toBe(true);
  expect(
    rawEntries(session).filter((l) => l.includes('"method":"session/set_config_option"')),
  ).toEqual([
    ...(start === "ask"
      ? []
      : [expect.stringContaining('"value":"' + (start === "auto" ? "auto" : "on") + '"')]),
    expect.stringContaining(JSON.stringify(agentMode)),
  ]);
});

test("a withdrawn Copilot trust request grants nothing", async () => {
  const { client, session, items, ask } = await openSession("ask", "acp", copilot);
  chooseStartScript("held-withdraw");
  await ask("trust-ask withdraw");
  releaseStartScript();
  await waitForState(client, session, "done");
  expect(states(client, session).at(-1)).toBe("done");
  const all = await items();
  expect(all.filter((i) => i.kind === "request")).toMatchObject([{ outcome: "cancelled" }]);
  expect(permissionReplies(session)).toEqual([{ outcome: { outcome: "cancelled" } }]);
});

test("a live Copilot switch into ask returns the next command to a person", async () => {
  const { client, session, ask, finish } = await openSession("auto", "copilot-modes", copilot);
  expect(await turn(client, session, "mode")).toBe("done");
  await client.client.call("sessions.setMode", { session, mode: "ask" });
  const [request] = await ask("copilot-ask");
  const items = await finish(request, choose(request, false));
  expect(lastAgentText(items)).toBe(askText("reject_once"));
  expect((await entityData(client, "session", session)).mode).toBe("ask");
  expect(await turn(client, session, "mode")).toBe("done");
  expect(lastAgentText(known(await timeline(client, session)))).toBe(agentMode);
});
