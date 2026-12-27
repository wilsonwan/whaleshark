import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { askText, secretCanary } from "./acp-stand-in-scripts.ts";
import {
  agentText,
  begin,
  chooseStartScript,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  standInSessions,
  waitForExit,
} from "./acp-server-support.ts";
import { acpTexts } from "./acp-texts.ts";
import { antigravity } from "./antigravity.ts";
import { agentMode, copilot } from "./copilot.ts";
import {
  agentPids,
  addProject,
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
  waitForOpenRequests,
  waitForState,
  type RequestItem,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers("all");

interface Shared {
  readonly server: ServerProcess;
  readonly client: ProtocolClient;
  readonly project: string;
}

let shared: Shared | undefined;
let sharedProject: string | undefined;

async function sharedServer(): Promise<Shared> {
  if (!shared) {
    const server = await begin();
    const client = await connect();
    sharedProject ??= await addProject(client);
    shared = { server, client, project: sharedProject };
  }
  return shared;
}

async function restartSharedServer(): Promise<Shared> {
  if (shared) await stop(shared.server);
  shared = undefined;
  return sharedServer();
}

afterEach(() => {
  expect(readdirSync(home).filter((name) => name !== ".acp-stand-in")).toEqual([]);
  rmSync(join(folder, "stand-in-script"), { force: true });
  rmSync(join(folder, "release"), { force: true });
});

async function openSession(mode: PermissionMode = "accept-edits", hooks = antigravity) {
  const { server, client, project } = await sharedServer();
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

function permissionReplies(session: string) {
  const prefix = "to the agent: ";
  return rawEntries(session).flatMap((line) => {
    if (!line.startsWith(prefix)) return [];
    const { result } = JSON.parse(line.slice(prefix.length)) as { result?: { outcome?: unknown } };
    return result?.outcome ? [result] : [];
  });
}

const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

test("an allowed Antigravity command keeps its subject and leaks none of its metadata", async () => {
  const { session, server, ask, finish } = await openSession();
  const [request] = await ask("agy-command");
  expect(approval(request).subject).toEqual({ kind: "command", command: "cat notes.txt" });
  const items = await finish(request, choose(request, true));
  expect(lastAgentText(items)).toBe(askText("allow_once"));
  expect(items.find((item) => item.kind === "tool")).toMatchObject({ status: "done" });
  expect(JSON.stringify([items, rawEntries(session), server.stderr()])).not.toMatch(
    /toolSummary|WaitMsBeforeAsync|summary-canary|987654321|update-canary|123456789/,
  );
});

describe("permissions", () => {
  test("the two once choices follow their kinds and denying the command declines its tool", async () => {
    const { client, session, ask, finish } = await openSession();
    const from = client.events.length;
    const [request] = await ask("ask");
    expect(approval(request)).toMatchObject({
      title: "pnpm test",
      reason: null,
      subject: { kind: "command", command: "pnpm test" },
      choices: [
        { allows: true, reach: "once" },
        { allows: true, reach: "always" },
        { allows: false },
      ],
    });
    const items = await finish(request, choose(request, false));
    expect(items.find((item) => item.kind === "tool")).toMatchObject({ status: "declined" });
    expect(lastAgentText(items)).toBe(askText("reject_once"));
    expect(states(client, session, from)).toEqual(["working", "needs-you", "working", "done"]);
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
});

test("reconnect, reject an invalid choice, then commit just one of two simultaneous decisions", async () => {
  const { session } = await openSession();
  const asker = await connect();
  await asker.client.call("sessions.send", { session, text: "ask" });
  const [first] = await waitForOpenRequests(asker, session);
  asker.close();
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

test("stop settles both open approvals and keeps the same process", async () => {
  const { client, server, session, ask, items } = await openSession();
  await ask("ask-twice", 2);
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  const all = await items();
  expect(all.filter((item) => item.kind === "request").map((item) => item.outcome)).toEqual([
    "cancelled",
    "cancelled",
  ]);
  expect(all.filter((item) => item.kind === "agent").map(agentText)).toEqual([
    askText("cancelled"),
    askText("cancelled"),
  ]);
  expect(sentMethods(session)).toContain("session/cancel");
  expect(await turn(client, session, "mode")).toBe("done");
  expect(agentPids(server, session)).toHaveLength(1);
});

test("an agent that exits cancels an open approval and question", async () => {
  const { client, session, ask, items } = await openSession();
  const pending = await ask("ask-ending exit", 2);
  expect(pending.map((item) => item.details.kind)).toEqual(["approval", "question"]);
  releaseStartScript();
  await waitForState(client, session, "error");
  const all = await items();
  expect(all.filter((item) => item.kind === "request").map((item) => item.outcome)).toEqual([
    "cancelled",
    "cancelled",
  ]);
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

describe("questions in full access with Antigravity", () => {
  test("the agent receives original values and typed answers, or a decline on dismissal", async () => {
    const { ask, finish } = await openSession("full-access");
    const [request] = await ask("question");
    expect(request.details).toMatchObject({
      kind: "question",
      questions: [
        {
          header: null,
          text: "Choose the finish\nColour",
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

  test("an unsupported property and a URL are declined with one notice each", async () => {
    const { client, session, items } = await openSession("full-access");
    expect(await turn(client, session, "question-other")).toBe("done");
    const all = await items();
    expect(kinds(all)).toEqual(["user", "notice", "agent", "notice", "agent"]);
    expect(all.filter((item) => item.kind === "agent").map(agentText)).toEqual([
      '{"action":"decline"}',
      '{"action":"decline"}',
    ]);
  });
});

describe("switching permission modes", () => {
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

  test("a spontaneous change to plan is reversed before work continues", async () => {
    const { client, session, items } = await openSession("auto");
    expect(await turn(client, session, "mode-self")).toBe("done");
    const all = await items();
    expect(kinds(all)).toEqual(["user", "notice", "agent"]);
    expect(all[1]).toMatchObject({ text: acpTexts.modeChanged(antigravity.name) });
    expect(lastAgentText(all)).toBe("auto");
  });

  test("Copilot in ask restores Agent after changing to autopilot", async () => {
    const { client, session, items } = await openSession("ask", copilot);
    expect(await turn(client, session, "mode-self autopilot")).toBe("done");
    const all = await items();
    expect(all[1]).toMatchObject({ kind: "notice", text: acpTexts.modeChanged(copilot.name) });
    expect(lastAgentText(all)).toBe(agentMode);
    expect(
      rawEntries(session).some(
        (line) =>
          line.includes(
            '"currentModeId":"https://agentclientprotocol.com/protocol/session-modes#autopilot"',
          ) && line.includes("current_mode_update"),
      ),
    ).toBe(true);
    expect(
      rawEntries(session).filter((l) => l.includes('"method":"session/set_config_option"')),
    ).toEqual([expect.stringContaining(JSON.stringify(agentMode))]);
  });
});

describe("folder trust", () => {
  test("an Antigravity trust question reaches a person at opening and in the turn", async () => {
    const { session, client, project, ask, finish } = await openSession("full-access");
    chooseStartScript("trust-ask");
    const [opening] = await ask("trust-ask");
    expect(approval(opening).title).toBe("Trust this folder?");
    expect(sentMethods(session)).not.toContain("session/prompt");
    await client.client.call("sessions.answer", {
      session,
      request: opening.request,
      answer: choose(opening, true),
    });
    const [prompt] = await waitForOpenRequests(client, session);
    expect(prompt.request).not.toBe(opening.request);
    expect(approval(prompt).title).toBe("Trust this folder?");
    const all = await finish(prompt, choose(prompt, false));
    expect(lastAgentText(all)).toBe(askText("reject_once"));
    expect(permissionReplies(session)).toEqual([selected("option-c"), selected("option-d")]);
    expect((await entityData(client, "project", project)).trust).toBe("trusted");
  });

  test("a withdrawn Copilot trust request grants nothing", async () => {
    const { client, session, items, ask } = await openSession("ask", copilot);
    chooseStartScript("held-withdraw");
    await ask("trust-ask withdraw");
    releaseStartScript();
    await waitForState(client, session, "done");
    expect(states(client, session).at(-1)).toBe("done");
    const all = await items();
    expect(all.filter((i) => i.kind === "request")).toMatchObject([{ outcome: "cancelled" }]);
    expect(permissionReplies(session)).toEqual([{ outcome: { outcome: "cancelled" } }]);
  });

  test("a trust change lets the current turn finish, refuses untrusted work and resumes after trust returns", async () => {
    const { client, server, project, session, ask, finish, items } = await openSession();
    const [pending] = await ask("ask");
    const conversations = standInSessions().length;
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    expect(lastAgentText(await finish(pending, choose(pending, true)))).toBe(askText("allow_once"));
    await waitForExit(server, session);
    expect(await turn(client, session, "mode")).toBe("error");
    expect((await items()).at(-1)).toMatchObject({
      error: acpTexts.untrusted(antigravity.name),
      untrusted: true,
    });
    expect(agentPids(server, session)).toHaveLength(1);
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    expect(await turn(client, session, "mode")).toBe("done");
    expect(sentMethods(session)).toContain("session/resume");
    expect(standInSessions()).toHaveLength(conversations);
    expect(agentPids(server, session)).toHaveLength(2);
  });
});

test("an omitted mode uses the server default, then only the missing mode is narrowed until restart", async () => {
  const { client, project } = await sharedServer();
  chooseStartScript("modes-without-auto");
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
  const restarted = await restartSharedServer();
  expect(await modes(restarted.client)).toEqual(["accept-edits", "auto", "full-access"]);
});

test("a secret question is declined and its contents reach neither the app nor the logs", async () => {
  const { client, server, session, items } = await openSession("full-access");
  expect(await turn(client, session, "question-secret")).toBe("done");
  const all = await items();
  expect(all.some((item) => item.kind === "request")).toBe(false);
  expect(lastAgentText(all)).toBe('{"action":"decline"}');
  await stop(server);
  shared = undefined;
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
});
