import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Answer, PermissionMode } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { askText } from "./acp-stand-in-scripts.ts";
import {
  begin,
  chooseStartScript,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  waitForExit,
} from "./acp-server-support.ts";
import { agentMode, copilot } from "./copilot.ts";
import {
  addProject,
  connect,
  entityData,
  folder,
  known,
  refusal,
  startSession,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  type RequestItem,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers("all");

let shared: { server: ServerProcess; client: ProtocolClient; project: string } | undefined;

afterEach(() => {
  rmSync(join(folder, "stand-in-script"), { force: true });
  rmSync(join(folder, "release"), { force: true });
});

async function openSession(mode: PermissionMode) {
  if (!shared) {
    const server = await begin("copilot-modes");
    const client = await connect();
    shared = { server, client, project: await addProject(client) };
  }
  const { server, client, project } = shared;
  const session = await startSession(client, copilot.id, project, mode);
  const items = async () => known(await timeline(client, session));
  const ask = async (text: string) => {
    await client.client.call("sessions.send", { session, text });
    return waitForOpenRequests(client, session);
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

test("a Copilot trust question reaches a person at opening and in the turn in auto", async () => {
  const { session, client, project, ask, finish } = await openSession("auto");
  chooseStartScript("trust-ask");
  const [opening] = await ask("trust-ask");
  expect(approval(opening).title).toBe("Trust this folder?");
  expect(sentMethods(session)).not.toContain("session/prompt");
  await client.client.call("sessions.answer", {
    session,
    request: opening.request,
    answer: choose(opening, false),
  });
  const [prompt] = await waitForOpenRequests(client, session);
  expect(prompt.request).not.toBe(opening.request);
  expect(approval(prompt).title).toBe("Trust this folder?");
  const all = await finish(prompt, choose(prompt, true));
  expect(lastAgentText(all)).toBe(askText("allow_once"));
  expect(permissionReplies(session)).toEqual([selected("option-d"), selected("option-c")]);
  expect((await entityData(client, "project", project)).trust).toBe("trusted");
});

test("a late mode change closes Copilot without committing the new mode", async () => {
  const { client, session, server, items } = await openSession("ask");
  chooseStartScript("held-switch");
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForAgentItem(client, session);
  const switching = refusal(client.client.call("sessions.setMode", { session, mode: "auto" }));
  await vi.waitFor(() => expect(sentMethods(session)).toContain("session/set_config_option"), {
    timeout: 10000,
  });
  expect(
    await refusal(client.client.call("sessions.setMode", { session, mode: "ask" })),
  ).toMatchObject({ code: "session_busy" });
  expect(await switching).toMatchObject({ code: "timed_out" });
  releaseStartScript();
  await waitForExit(server, session);
  await waitForState(client, session, "error");
  expect((await items()).at(-1)).toMatchObject({ kind: "turn-end", outcome: "failed" });
  expect((await entityData(client, "session", session)).mode).toBe("ask");
  expect(await turn(client, session, "mode")).toBe("done");
  expect(lastAgentText(await items())).toBe(agentMode);
});

test("Copilot leaves a pending command with the person and offers its lasting grants after the single one", async () => {
  const { client, session, ask, finish, items } = await openSession("ask");
  const [pending] = await ask("copilot-ask");
  expect(approval(pending).choices).toEqual([
    { id: "0", label: "Allow once", allows: true, reach: "once" },
    {
      id: "1",
      label: "Allow — In this folder (the agent will remember this)",
      allows: true,
      reach: "always",
      words: "In this folder",
    },
    {
      id: "2",
      label: "Allow — For this session (the agent will remember this)",
      allows: true,
      reach: "session",
      words: "For this session",
    },
    { id: "3", label: "Deny", allows: false },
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
  const { client, session, ask, finish } = await openSession("ask");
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

test("Copilot asks both questions in full access and accepts dismissal", async () => {
  const { ask, finish } = await openSession("full-access");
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
});

test("Copilot switches to full access without changing the sandbox", async () => {
  const { client, session, items } = await openSession("ask");
  chooseStartScript("sandbox");
  expect(await turn(client, session, "mode")).toBe("done");
  await client.client.call("sessions.setMode", { session, mode: "full-access" });
  expect(await turn(client, session, "copilot-ask")).toBe("done");
  expect(lastAgentText(await items())).toBe(askText("allow_once"));
  expect(permissionReplies(session)).toEqual([selected("once")]);
  expect(
    rawEntries(session).filter((line) => line.includes('"method":"session/set_config_option"')),
  ).toEqual([expect.stringContaining('"configId":"allow_all","value":"on"')]);
});

test("a live Copilot switch into ask returns the next command to a person", async () => {
  const { client, session, ask, finish } = await openSession("auto");
  expect(await turn(client, session, "mode")).toBe("done");
  await client.client.call("sessions.setMode", { session, mode: "ask" });
  const [request] = await ask("copilot-ask");
  const items = await finish(request, choose(request, false));
  expect(lastAgentText(items)).toBe(askText("reject_once"));
  expect((await entityData(client, "session", session)).mode).toBe("ask");
  expect(await turn(client, session, "mode")).toBe("done");
  expect(lastAgentText(known(await timeline(client, session)))).toBe(agentMode);
});
