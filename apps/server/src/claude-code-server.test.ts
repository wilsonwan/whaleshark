import { mkdirSync, writeFileSync } from "node:fs";
import {
  type Answer,
  type KnownItem,
  type PermissionMode,
  type TimelineItem,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { claudeCodeId, claudeCodeName, notInstalledText, tooOldText } from "./claude-code.ts";
import {
  askTwiceText,
  closingText,
  defaultText,
  defaultThinking,
  malformedText,
  standInModel,
  subagentAskText,
  subagentReportText,
} from "./claude-code-stand-in-scripts.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  folder,
  isRunning,
  kinds,
  known,
  start,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
  type RequestItem,
} from "./test-session-server.ts";
import { oldStandInVersion, programChangedFile, standInVersion } from "./test-setups.ts";
import type { ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const claude = (
  client: Awaited<ReturnType<typeof connect>>,
  project?: string,
  mode?: PermissionMode,
) => startSession(client, claudeCodeId, project, mode);

type Client = Awaited<ReturnType<typeof connect>>;

function withoutRunFields(items: TimelineItem[]): unknown[] {
  return items.map(({ id: _id, seq: _seq, rev: _rev, time: _time, ...rest }) =>
    rest.kind === "tool" ? { ...rest, duration: null } : rest,
  );
}

const canary = "canary-value-4711";

describe("on one server", () => {
  useSessionServers("all");

  let shared: Promise<{ server: ServerProcess; client: Client; project: string }> | undefined;

  async function startShared() {
    const server = await start("sessions", {
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      WHALESHARK_CANARY: canary,
      CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1",
    });
    const client = await connect();
    return { server, client, project: await addProject(client, "trusted") };
  }

  const serve = () => (shared ??= startShared());

  describe("a turn", () => {
    test("default goes working then done, and the timeline holds every item in its final version", async () => {
      const { server, client, project } = await serve();
      const session = await claude(client, project);
      expect(states(client, session)).toEqual(["idle"]);

      expect(await turn(client, session, "default")).toBe("done");
      expect(states(client, session)).toEqual(["idle", "working", "working", "done"]);
      const plans = client.events.flatMap((event) =>
        event.name === "directory.changed"
          ? event.data.entities.flatMap((entity) =>
              entity.kind === "session" && entity.id === session && entity.data.plan
                ? [entity.data.plan]
                : [],
            )
          : [],
      );
      expect(plans.at(-1)).toEqual([{ text: "Read", state: "done" }]);
      const items = await timeline(client, session);
      checkOrder(items);
      expect(kinds(items)).toEqual([
        "user",
        "thinking",
        "agent",
        "tool:command",
        "tool:read",
        "tool:search",
        "tool:search",
        "tool:fetch",
        "tool:search",
        "tool:edit",
        "tool:edit",
        "tool:other",
        "tool:other",
        "agent",
      ]);
      const [user, thinking, message] = known(items);
      expect(user).toMatchObject({ kind: "user", text: "default" });
      expect(thinking).toMatchObject({ text: defaultThinking.join(""), streaming: false });
      expect(message).toMatchObject({
        author: claudeCodeName,
        model: standInModel,
        text: defaultText.join(""),
        streaming: false,
      });
      const end = known(items).at(-1);
      expect(end).toMatchObject({ text: closingText, streaming: false });

      expect(server.stderr()).toMatch(
        new RegExp(
          `^Started the session ${session} in the project \\S+ with the agent ${claudeCodeId}$`,
          "m",
        ),
      );
      expect(server.stderr()).toMatch(
        new RegExp(
          `^Starting Claude Code ${standInVersion} at \\S+ for session ${session} in the mode full-access, with the setting sources user, project, local$`,
          "m",
        ),
      );
      await server.waitForLog(
        new RegExp(`^Claude Code in session ${session} reports version "${standInVersion}"$`, "m"),
      );
      expect(server.stderr()).not.toContain("Here is the plan");
      expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);

      expect(await turn(client, session, "default")).toBe("done");
      const again = (await timeline(client, session)).slice(items.length);
      expect(withoutRunFields(again)).toEqual(withoutRunFields(items));
      expect(new Set(agentPids(server, session)).size).toBe(1);
    });

    test("malformed: the valid text is shown, the turn ends normally, and each broken line is logged once", async () => {
      const { server, client, project } = await serve();
      const session = await claude(client, project);
      expect(await turn(client, session, "malformed")).toBe("done");
      await server.waitForLog(/an assistant message block of an unknown type/);
      const dropped = server
        .stderr()
        .match(new RegExp(`^Dropped an event of session ${session}: .*$`, "gm"));
      expect(dropped).toEqual(
        [
          "a line from Claude Code that is not JSON",
          "a line from Claude Code that is not an object",
          "a message of an unknown type",
          "an assistant message that does not match its schema",
          "a tool result for a tool call never seen",
          "an assistant message block of an unknown type",
        ].map((reason) => `Dropped an event of session ${session}: ${reason}`),
      );
      const items = known(await timeline(client, session));
      expect(kinds(items)).toEqual(["user", "agent"]);
      expect(items[1]).toMatchObject({ text: malformedText, streaming: false });
      expect(await client.client.call("ping", {})).toEqual({});
    });

    test("env: no CLAUDECODE or CLAUDE_CODE_ENTRYPOINT, no values, and the session's folder", async () => {
      const { server, client, project } = await serve();
      const session = await claude(client, project);
      expect(await turn(client, session, "env")).toBe("done");
      const [, message] = known(await timeline(client, session));
      if (message?.kind !== "agent") throw new Error("expected a message");
      const [names = "", rest = ""] = message.text.split("\ncwd: ");
      const [working = "", sources = ""] = rest.split("\nsources: ");
      const list = names.split("\n");
      expect(list).toContain("WHALESHARK_CANARY");
      expect(list).toContain("HOME");
      for (const removed of [
        "CLAUDECODE",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_AGENT_SDK_VERSION",
        "CLAUDE_CODE_RESUME_INTERRUPTED_TURN",
        "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
      ]) {
        expect(list).not.toContain(removed);
      }
      expect(working).toBe(folder);
      expect(sources).toBe("user, project, local");
      expect(message.text).not.toContain(canary);
      expect(server.stderr()).not.toContain(canary);
    });
  });

  describe("stop", () => {
    test("a stop sent before Claude Code has sent anything ends the turn as stopped, with no agent message", async () => {
      const { client, project } = await serve();
      const session = await claude(client, project);
      const sent = client.client.call("sessions.send", { session, text: "default" });
      const stopped = client.client.call("sessions.stop", { session });
      await sent;
      await stopped;
      expect(states(client, session).at(-1)).toBe("stopped");
      const items = known(await timeline(client, session));
      expect(kinds(items)).not.toContain("agent");
      expect(items.at(-1)).toEqual(
        expect.objectContaining({ kind: "turn-end", outcome: "stopped" }),
      );
    });
  });

  async function answerRequest(
    client: Client,
    session: string,
    item: RequestItem,
    answer: Answer,
  ): Promise<void> {
    await client.client.call("sessions.answer", { session, request: item.request, answer });
  }

  const allowOnce: Answer = { kind: "approval", choice: "allow-once" };

  function approvalOf(item: RequestItem | undefined) {
    if (item?.details.kind !== "approval") throw new Error("expected an approval");
    return item.details;
  }

  function toolsOf(items: KnownItem[]) {
    return items.filter((item) => item.kind === "tool");
  }

  function lastAgentText(items: KnownItem[]): string {
    const item = items.filter((each) => each.kind === "agent").at(-1);
    if (item?.kind !== "agent") throw new Error("The agent said nothing");
    return item.text;
  }

  const commandOfApproval = (item: RequestItem | undefined) => {
    const { subject } = approvalOf(item);
    if (subject.kind !== "command") throw new Error("expected a command");
    return subject.command;
  };

  test("a step that the check of auto mode refused leaves a question, and its answer goes on", async () => {
    const { client, project } = await serve();
    const session = await claude(client, project, "auto");
    await client.client.call("sessions.send", { session, text: "auto-refused" });
    const [question] = await waitForOpenRequests(client, session);
    expect(states(client, session).at(-1)).toBe("needs-you");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "agent", "request"]);
    expect(items[1]).toMatchObject({ status: "declined" });
    expect(question?.details).toMatchObject({
      questions: [
        {
          text: "Auto did not allow this step: Running git push --force origin main. What should the agent do now?",
        },
      ],
    });
    await answerRequest(client, session, question!, {
      kind: "question",
      answers: [{ chosen: [], written: "default" }],
    });
    await waitForState(client, session, "done");
    const after = known(await timeline(client, session));
    expect(after[3]).toMatchObject({ kind: "request", outcome: "answered" });
    expect(after[4]).toMatchObject({ kind: "user", text: "default" });
    expect(lastAgentText(after)).toBe(closingText);
  });

  describe("approvals", () => {
    test("a Write approval shows the file it replaces and the lines it removes", async () => {
      const { client, project } = await serve();
      const session = await claude(client, project, "ask");
      mkdirSync(`${folder}/src`, { recursive: true });
      writeFileSync(`${folder}/src/new.ts`, "first\nsecond\n");
      await client.client.call("sessions.send", { session, text: "ask-edit" });
      const [edit] = await waitForOpenRequests(client, session);
      await answerRequest(client, session, edit!, allowOnce);
      const [write] = await waitForOpenRequests(client, session);
      expect(approvalOf(write)).toMatchObject({
        asks: "Replace all of new.ts?",
        subject: {
          changes: [
            {
              hunks: [
                {
                  lines: [
                    { kind: "removed", text: "first" },
                    { kind: "removed", text: "second" },
                    { kind: "added", text: "export const created = true;" },
                  ],
                },
              ],
            },
          ],
        },
      });
      await answerRequest(client, session, write!, allowOnce);
      await waitForState(client, session, "done");
    });

    test("ask-twice: two requests are open at once, and answering the second first runs its tool first", async () => {
      const { client, project } = await serve();
      const session = await claude(client, project, "ask");
      await client.client.call("sessions.send", { session, text: "ask-twice" });
      const open = await waitForOpenRequests(client, session, 2);
      const one = open.find((item) => commandOfApproval(item) === "echo one");
      const two = open.find((item) => commandOfApproval(item) === "echo two");
      expect(one).toBeDefined();
      expect(two).toBeDefined();
      await answerRequest(client, session, two as RequestItem, allowOnce);
      await vi.waitFor(async () => {
        const items = known(await timeline(client, session));
        const commands = new Map(
          toolsOf(items).map((item) => [
            item.tool.kind === "command" ? item.tool.command : "",
            item,
          ]),
        );
        expect(commands.get("echo two")).toMatchObject({ status: "done" });
        expect(commands.get("echo one")).toMatchObject({ status: "running" });
      });
      expect(states(client, session).at(-1)).toBe("needs-you");
      await answerRequest(client, session, one as RequestItem, allowOnce);
      await waitForState(client, session, "done");
      expect(lastAgentText(known(await timeline(client, session)))).toBe(askTwiceText);
    });

    test("ask-reads: files to read wait together, and each says so and takes its own answer", async () => {
      const { client, project } = await serve();
      const session = await claude(client, project, "ask");
      await client.client.call("sessions.send", { session, text: "ask-reads" });
      const open = await waitForOpenRequests(client, session, 3);
      const marks = open
        .map(approvalOf)
        .map(({ reads, edits, outside }) => [reads, edits, outside]);
      expect(marks).toEqual([
        ["/etc/hosts", undefined, true],
        ["/etc/hostname", undefined, true],
        ["notes.md", undefined, undefined],
      ]);
      const [first, ...others] = open;
      await Promise.all([
        answerRequest(client, session, first!, { kind: "approval", choice: "deny" }),
        ...others.map((item) => answerRequest(client, session, item, allowOnce)),
      ]);
      await waitForState(client, session, "done");
      const items = known(await timeline(client, session));
      const closed = items.filter((item): item is RequestItem => item.kind === "request");
      expect(closed.map((item) => item.choice?.allows)).toEqual([false, true, true]);
      expect(closed[0]!.rev).toBeGreaterThan(closed[2]!.seq);
    });

    test("subagent-ask: the subagent stays running throughout its approval", async () => {
      const { client, project } = await serve();
      const session = await claude(client, project, "ask");
      await client.client.call("sessions.send", { session, text: "subagent-ask" });
      const open = await waitForOpenRequests(client, session);
      expect(open).toHaveLength(1);
      expect(approvalOf(open[0]).reason).toBe("From a subagent.");
      expect((await timeline(client, session))[2]).toMatchObject({
        kind: "subagent",
        status: "running",
      });
      await answerRequest(client, session, open[0] as RequestItem, allowOnce);
      await waitForState(client, session, "done");
      const items = known(await timeline(client, session));
      expect(kinds(items)).toEqual(["user", "agent", "subagent", "request", "agent"]);
      expect(items[2]).toMatchObject({ status: "done", result: subagentReportText });
      expect(lastAgentText(items)).toBe(subagentAskText);
    });
  });

  describe("trust", () => {
    test("a trust change between turns closes the process, and the next send resumes the conversation with the new sources", async () => {
      const { server, client, project } = await serve();
      const session = await claude(client, project, "ask");
      expect(await turn(client, session, "mode")).toBe("done");
      expect(lastAgentText(known(await timeline(client, session)))).toContain(
        "sources: user, project, local\n",
      );
      const [pid] = agentPids(server, session);
      await client.client.call("projects.setTrust", { project, trust: "untrusted" });
      await waitUntilGone(pid as number);
      expect(isRunning(pid as number)).toBe(false);
      expect(await turn(client, session, "mode")).toBe("done");
      const text = lastAgentText(known(await timeline(client, session)));
      expect(text).toContain("sources: user\n");
      expect(text).toMatch(/resumed: [0-9a-f-]{36}$/);
      expect(agentPids(server, session)).toHaveLength(2);
    });
  });
});

describe("a program changed after the session started", () => {
  useSessionServers();

  test.each([
    ["claude-code-missing-later", notInstalledText],
    ["claude-code-old-later", tooOldText(oldStandInVersion, "2.1.341")],
  ])(
    "a program changed to %s after the session started fails the next turn with its text, and nothing starts",
    async (setup, error) => {
      const server = await start(setup);
      const client = await connect();
      const session = await claude(client);
      writeFileSync(programChangedFile(dataDir), "");
      expect(await turn(client, session, "default")).toBe("error");
      const items = known(await timeline(client, session));
      expect(kinds(items)).toEqual(["user", "turn-end"]);
      expect(items[1]).toMatchObject({ outcome: "failed", error });
      expect(server.stderr()).not.toContain("Started the agent process");
    },
  );
});
