import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode, restartAgentFeature } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { CutOffStore } from "./cut-off.ts";
import { FolderFiles } from "./going-back/folder-files.ts";
import { PointStore } from "./going-back/store.ts";
import { begin, setup as projectSetup } from "./missions/test-missions.ts";
import { SessionStore } from "./session-store.ts";
import { commandApproval, projectId, setup, tick } from "./sessions-test-support.ts";
import { readSkills } from "./skills/read.ts";
import { temporaryFolder } from "./test-support.ts";
import { setup as server } from "./tools/test-session-tools.ts";

const done = { type: "turn-ended", outcome: "done" } as const;
const busy = { code: errorCode.sessionBusy };

test("restart closes just the chosen idle agent and resumes its conversation with the new configuration", async () => {
  let format = "short";
  const h = setup({ variables: () => ({ env: { FORMAT: format }, secrets: [] }) });
  const store = new SessionStore(h.db);
  const {
    session: { id: session },
  } = h.sessions.start({
    project: projectId,
    agent: "test",
    mode: "accept-edits",
    model: "large",
    thinkingLevel: "high",
  });
  h.sessions.send({ session, text: "Remember the name Juniper." });
  await tick();
  const first = h.last();
  expect(first.options.env.FORMAT).toBe("short");
  h.report({ type: "reference", reference: "garden" });
  h.report({ type: "context", used: 7, limit: 100 });
  h.report(done);
  const other = await h.running("Keep working");
  const second = h.last();
  const before = store.session(session);
  const history = h.items(session);
  format = "long";
  const restart = () => h.sessions.restartIdleAgent({ session });
  expect(await restart()).toEqual({});
  expect(first.closes).toBe(1);
  expect(await restart()).toEqual({});
  expect(first.closes).toBe(1);
  expect(h.opened).toHaveLength(2);
  expect(h.items(session)).toEqual(history);
  expect(store.session(session)).toEqual(before);
  expect(second.closes).toBe(0);
  expect(h.state(other)).toBe("working");
  second.options.report(done);
  h.sessions.send({ session, text: "What was the name?" });
  await tick();
  expect(h.opened).toHaveLength(3);
  expect(h.last().options).toMatchObject({
    sessionId: session,
    reference: "garden",
    folder: first.options.folder,
    mode: "accept-edits",
    model: "large",
    thinkingLevel: "high",
    env: { FORMAT: "long" },
  });
  expect(h.last().turns).toEqual(["What was the name?"]);
  h.report(done);
  h.sessions.send({ session: other, text: "Continue" });
  await tick();
  expect(second.turns).toEqual(["Keep working", "Continue"]);
  expect(h.failed).toEqual([]);
});

test("restart leaves an agent that cannot resume available for the next message", async () => {
  const h = setup();
  h.manual.canResume = false;
  const session = await h.running();
  await expect(h.sessions.restartIdleAgent({ session })).rejects.toMatchObject(busy);
  h.report({ type: "reference", reference: "garden" });
  h.report(done);
  await expect(h.sessions.restartIdleAgent({ session })).rejects.toMatchObject({
    code: errorCode.unsupported,
    message: "This agent cannot resume the conversation after a restart. It is still open.",
  });
  expect(h.last().closes).toBe(0);
  h.sessions.send({ session, text: "Continue" });
  await tick();
  expect(h.opened).toHaveLength(1);
  expect(h.last().turns).toEqual(["go", "Continue"]);
  h.report(done);
});

test("an unopened agent stays closed and two restarts wait for the same close", async () => {
  const h = setup();
  const session = h.sessions.start({ project: projectId, agent: "test" }).session.id;
  const restart = () => h.sessions.restartIdleAgent({ session });
  await restart();
  expect(h.opened).toHaveLength(0);
  h.sessions.send({ session, text: "First" });
  await tick();
  h.report(done);
  let finish!: () => void;
  h.failures.holdClose = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const finished: number[] = [];
  const both = [1, 2].map((number) => restart().then(() => finished.push(number)));
  await tick();
  expect(h.last().closes).toBe(1);
  expect(finished).toEqual([]);
  finish();
  await Promise.all(both);
  expect(finished).toHaveLength(2);
  expect(h.last().turns).toEqual(["First"]);
});

test("a message sent during the close waits and reaches the resumed agent once", async () => {
  const h = setup();
  const session = await h.running();
  h.report({ type: "reference", reference: "garden" });
  h.report(done);
  let finish!: () => void;
  h.failures.holdClose = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const closing = h.sessions.restartIdleAgent({ session });
  h.sessions.send({ session, text: "Next" });
  await tick();
  expect(h.opened).toHaveLength(1);
  expect(h.last().turns).toEqual(["go"]);
  await expect(h.sessions.restartIdleAgent({ session })).rejects.toMatchObject(busy);
  finish();
  await closing;
  await tick();
  expect(h.opened).toHaveLength(2);
  expect(h.last().options.reference).toBe("garden");
  expect(h.last().turns).toEqual(["Next"]);
  h.report(done);
  expect(h.last().closes).toBe(0);
});

test("restart retries a failed close on the same agent and retains the conversation reference", async () => {
  const h = setup();
  const session = await h.running();
  const first = h.last();
  h.report({ type: "reference", reference: "orchard" });
  h.report(done);
  h.failures.onClose = () => {
    throw new Error("Adapter details");
  };
  await expect(h.sessions.restartIdleAgent({ session })).rejects.toMatchObject({
    code: errorCode.agentUnavailable,
    message: "The agent could not close. Try again.",
  });
  expect(first.closes).toBe(1);
  delete h.failures.onClose;
  await h.sessions.restartIdleAgent({ session });
  expect(first.closes).toBe(2);
  await h.sessions.restartIdleAgent({ session });
  expect(first.closes).toBe(2);
  expect(h.opened).toHaveLength(1);
  h.sessions.send({ session, text: "Continue" });
  await tick();
  expect(h.last().options.reference).toBe("orchard");
  expect(h.last().turns).toEqual(["Continue"]);
});

test("a message waiting for a failed restart cannot open a second agent", async () => {
  const h = setup();
  const session = await h.running();
  const first = h.last();
  h.report(done);
  h.failures.onClose = () => {
    throw new Error("Adapter details");
  };
  const closing = h.sessions.restartIdleAgent({ session });
  h.sessions.send({ session, text: "Next" });
  await expect(closing).rejects.toMatchObject({ code: errorCode.agentUnavailable });
  await tick();
  expect(h.opened).toHaveLength(1);
  expect(first.closes).toBe(1);
  expect(first.turns).toEqual(["go"]);
  expect(h.state(session)).toBe("error");
  delete h.failures.onClose;
  h.sessions.send({ session, text: "Next" });
  await tick();
  expect(first.closes).toBe(2);
  expect(h.opened).toHaveLength(2);
  expect(h.last().turns).toEqual(["Next"]);
});

test("held messages stay in the queue and their order and version do not change", async () => {
  const h = setup();
  const session = await h.running();
  for (const text of ["One", "Two"]) h.sessions.send({ session, text, delivery: "queue" });
  h.report({ type: "turn-ended", outcome: "failed", error: "Please try later" });
  const before = h.sessions.queue({ session });
  expect(before.entries.map(({ text }) => text)).toEqual(["One", "Two"]);
  await h.sessions.restartIdleAgent({ session });
  await tick();
  expect(h.sessions.queue({ session })).toEqual(before);
  expect(h.opened).toHaveLength(1);
  expect(h.last().turns).toEqual(["go"]);
});

test("turns, requests between turns, background work, holds and moves each prevent a restart", async () => {
  const h = setup();
  const session = await h.running();
  const restart = () => h.sessions.restartIdleAgent({ session });
  await expect(restart()).rejects.toMatchObject(busy);
  h.report(done);
  h.report({ type: "request", key: "check", details: commandApproval, background: true });
  const request = h.directory.get("session", session)!.data.request!.id;
  await expect(restart()).rejects.toMatchObject(busy);
  h.sessions.answer({ session, request, answer: { kind: "approval", choice: "yes" } });
  await tick();
  const work = { key: "watch", kind: "command" as const, text: "watch", since: h.clock.now() };
  h.report({ type: "background", works: [work] });
  expect(h.state(session)).toBe("done");
  await expect(restart()).rejects.toMatchObject(busy);
  h.report({ type: "background", works: [{ ...work, end: { at: h.clock.now(), how: "done" } }] });
  h.sessions.setHold(session, { reason: "Waiting", until: h.clock.now() + 1000 });
  await expect(restart()).rejects.toMatchObject(busy);
  h.sessions.setHold(session, undefined);
  const release = h.sessions.claimMove(session);
  await expect(restart()).rejects.toMatchObject(busy);
  release();
  const moving = h.sessions.claimComputerMove(session);
  await expect(restart()).rejects.toMatchObject(busy);
  moving.release();
  expect(h.last().closes).toBe(0);
  await restart();
  expect(h.last().closes).toBe(1);
});

test("a subagent being started blocks restart before its session is known", async () => {
  const h = setup();
  const session = h.sessions.start({ project: projectId, agent: "test" }).session.id;
  const data = () => h.directory.get("session", session)!.data;
  const reservation = h.sessions.conversation().reserveChild(session, new AbortController().signal);
  await expect(h.sessions.restartIdleAgent({ session })).rejects.toMatchObject(busy);
  expect(data()).toMatchObject({ state: "idle", hasRunningSubagents: true });
  reservation.release();
  expect(data().hasRunningSubagents).toBeFalsy();
  await expect(h.sessions.restartIdleAgent({ session })).resolves.toEqual({});
});

test("the directory follows a subagent that keeps working between turns and can run again", async () => {
  const h = setup({ capabilities: { subagents: true } });
  const session = await h.running();
  const data = () => h.directory.get("session", session)!.data;
  const content = {
    kind: "subagent",
    name: null,
    description: "Check the build",
    depth: 1,
    status: "running",
    progress: null,
    duration: null,
    result: null,
    resultCut: false,
  } as const;
  const change = { type: "item-changed", key: "checks", content } as const;
  h.report({ ...change, type: "item-added" });
  h.report(done);
  await expect(h.sessions.restartIdleAgent({ session })).rejects.toMatchObject(busy);
  expect(data()).toMatchObject({ state: "done", hasRunningSubagents: true });
  h.report({ ...change, content: { ...content, status: "done", duration: 30 } });
  expect(data().hasRunningSubagents).toBeFalsy();
  h.report(change);
  expect(data().hasRunningSubagents).toBe(true);
  h.report({ type: "exited", code: 0, signal: null });
  expect(data().hasRunningSubagents).toBeFalsy();
  await expect(h.sessions.restartIdleAgent({ session })).resolves.toEqual({});
});

test("an unconfirmed command keeps restart disabled until it ends", async () => {
  const h = setup();
  const session = await h.running();
  const data = () => h.directory.get("session", session)!.data;
  h.report({ type: "background-files", running: true });
  h.report(done);
  await expect(h.sessions.restartIdleAgent({ session })).rejects.toMatchObject(busy);
  expect(data()).toMatchObject({ state: "done", unconfirmedCommands: true });
  h.report({ type: "background-files", running: false });
  expect(data().unconfirmedCommands).toBeFalsy();
  h.report({ type: "background-files", running: true });
  expect(data().unconfirmedCommands).toBe(true);
  h.report({ type: "background-files", running: false });
  await expect(h.sessions.restartIdleAgent({ session })).resolves.toEqual({});
});

test("the agent opens during a slow snapshot and gets the message after it", async () => {
  let finish!: () => void;
  const snapshot = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const wait = vi.spyOn(FolderFiles.prototype, "settledSoon").mockReturnValue(snapshot);
  onTestFinished(() => wait.mockRestore());
  const h = server();
  const session = await h.running();
  expect(wait).toHaveBeenCalledWith(session);
  expect(h.agent.last().turns).toEqual([]);
  finish();
  await tick();
  expect(h.agent.last().turns).toEqual(["go"]);
});

test("after a restart the review starts at the message after the notice", async () => {
  const first = setup({ copies: true });
  const session = await first.running();
  first.report(done);
  new CutOffStore(first.db).save(session, [{ kind: "command", text: "build" }]);
  const next = setup({ db: first.db, copies: true });
  next.sessions.send({ session, text: "Continue" });
  await tick();
  expect(next.items(session).slice(-2)).toMatchObject([
    { kind: "notice" },
    { kind: "user", text: "Continue" },
  ]);
  const turns = new PointStore(first.db).reviewTurns(session);
  expect(turns[0]?.turn).toBe(next.items(session).at(-1)?.seq);
});

test("missing, archived and unnegotiated requests fail on the server", async () => {
  const h = server({ features: [restartAgentFeature] });
  const restart = (id: number, session: string) => {
    h.peer.request(id, "sessions.restartAgent", { session });
    return h.peer.reply(id);
  };
  expect(await restart(1, "missing")).toMatchObject({ error: { code: errorCode.notFound } });
  const session = await h.running();
  expect(await restart(2, session)).toMatchObject({ error: busy });
  h.agent.report(done);
  await h.sessions.archive({ session, archived: true });
  expect(await restart(3, session)).toMatchObject({ error: { code: errorCode.sessionArchived } });
  const old = server();
  old.peer.request(1, "sessions.restartAgent", { session: old.caller });
  expect(await old.peer.reply(1)).toMatchObject({ error: { code: errorCode.unsupported } });
});

test("a session brought back on its own still belongs to its archived project", async () => {
  const h = projectSetup({ features: [restartAgentFeature] });
  const { id, chief } = await begin(h);
  await h.end(chief);
  await h.ask("missions.archive", { id, archived: true });
  await h.sessions.archive({ session: chief, archived: false });
  expect(h.data(chief).archivedAt).toBeNull();
  await expect(h.sessions.restartIdleAgent({ session: chief })).rejects.toMatchObject({
    code: errorCode.sessionArchived,
  });
});

test("a newly installed skill can use the fact in the original conversation after restart", async () => {
  const folder = await temporaryFolder();
  onTestFinished(folder.remove);
  const h = server({ features: [restartAgentFeature], folder: folder.path });
  const facts = new Map<string, string>();
  const discovered: string[][] = [];
  let finishTurn!: () => void;
  const open = h.agent.adapter.open.bind(h.agent.adapter);
  h.agent.adapter.open = async (options) => {
    const opened = await open(options);
    const skills = await readSkills([join(options.folder, "skills")], {});
    discovered.push(skills.map(({ name }) => name));
    const fact = options.reference && facts.get(options.reference);
    return {
      ...opened,
      async startTurn(text, attachments) {
        await opened.startTurn(text, attachments);
        if (text.startsWith("Name: ")) {
          facts.set("plant", text.slice(6));
          options.report({ type: "reference", reference: "plant" });
        }
        const skill = skills.find(({ name }) => text === "/" + name);
        if (skill?.description && fact)
          options.report({
            type: "item-added",
            key: "label",
            content: {
              kind: "agent",
              author: "Tester",
              model: null,
              streaming: false,
              text: skill.description.replace("{name}", fact),
            },
          });
        options.report(done);
        finishTurn();
      },
    };
  };
  const session = h.caller;
  const send = async (id: number, text: string) => {
    const finished = new Promise<void>((resolve) => {
      finishTurn = resolve;
    });
    h.peer.request(id, "sessions.send", { session, text });
    expect(await h.peer.reply(id)).toMatchObject({ result: {} });
    await finished;
  };
  await send(1, "Name: Juniper");
  expect(discovered).toEqual([[]]);
  const skill = join(folder.path, "skills", "label");
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: label\ndescription: Plant label for {name}\n---\nFill in the name from the conversation.",
  );
  h.peer.request(2, "sessions.restartAgent", { session });
  expect(await h.peer.reply(2)).toMatchObject({ result: {} });
  expect(h.agent.opened).toHaveLength(1);
  await send(3, "/label");
  expect(discovered).toEqual([[], ["label"]]);
  expect(h.failed).toEqual([]);
  h.peer.request(4, "timeline.fetch", { session });
  expect(await h.peer.reply(4)).toMatchObject({
    result: {
      items: [
        { kind: "user", text: "Name: Juniper" },
        { kind: "user", text: "/label" },
        { kind: "agent", text: "Plant label for Juniper" },
      ],
    },
  });
});
