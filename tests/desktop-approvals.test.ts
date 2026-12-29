import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { approvalCommand } from "../apps/server/src/fake-scripts";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
} from "../apps/server/src/test-support";
import type { TimelineItem } from "../apps/web/src/timeline/model";
import { connectDesktop, live, until, type Desktop } from "./desktop-support";

let folder: { path: string; remove: () => Promise<void> };
let desktop: Desktop | undefined;

beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(async () => {
  desktop?.close();
  desktop = undefined;
  killStartedServers();
  await folder.remove();
});
afterAll(removeIsolatedEnvironment);

describe("approvals and permissions through a real server", () => {
  test("answers a trust request and an approval, then changes the mode, the trust and the settings", async () => {
    const home = join(folder.path, "home");
    const dataDir = join(folder.path, "data");
    const projectFolder = join(home, "whale");
    await mkdir(projectFolder, { recursive: true });
    await writeFile(join(projectFolder, "AGENTS.md"), "Say little.");
    const server = startTestServer("sessions", ["run", "--data-dir", dataDir], {
      env: { HOME: home },
    });
    await server.waitForLog(/^Listening on /m);

    desktop = connectDesktop(join(dataDir, "server.sock"));
    const { source } = desktop;
    await live(desktop);

    const added = await source.addProject(await realpath(projectFolder));
    if (!added.ok) throw new Error(added.failure.message);
    const project = added.value.id;
    const projectOf = () => source.getState()?.projects.find((entry) => entry.id === project);
    await until(() => projectOf()?.trust === "ask", "the project, which asks about trust");
    expect(source.getState()?.settings).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      titleWriter: null,
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      worktreeIdleDays: 14,
      worktreeSweep: false,
      updateAgents: false,
      updateByItself: true,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      allowPortForwardStreams: true,
      archiveAfterMerge: "off",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      onlyHere: [],
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      quickReplies: {},
      usageSources: {},
    });

    const started = await source.startSession({
      project,
      agent: "fake",
      text: "approval",
      mode: "ask",
      model: null,
      thinkingLevel: null,
    });
    if (started.outcome !== "started") throw new Error(JSON.stringify(started));
    const session = started.session;
    const sessionOf = () => source.getState()?.sessions.find((entry) => entry.id === session);
    const items = new Map<string, TimelineItem>();
    const record = (item: TimelineItem) => {
      const before = items.get(item.id);
      if (!before || item.rev > before.rev) items.set(item.id, item);
    };
    source.subscribeTimeline(session, {
      item: record,
      reload: (page) => {
        items.clear();
        page.items.forEach(record);
      },
    });

    await until(
      () => sessionOf()?.state === "needs-you" && sessionOf()?.request?.kind === "trust",
      "the session to need you, for trust",
    );
    expect(sessionOf()).toMatchObject({ agent: "fake", mode: "ask" });
    const trustRequest = sessionOf()!.request!;
    const trust = await source.requestDetails(session, trustRequest.id);
    expect(trust).toMatchObject({ ok: true, value: { kind: "trust", id: trustRequest.id } });
    expect(await source.answer(session, trustRequest.id, { kind: "trust", trusted: true })).toEqual(
      { ok: true, value: undefined },
    );
    await until(() => projectOf()?.trust === "trusted", "the project to be trusted");

    await until(
      () => sessionOf()?.state === "needs-you" && sessionOf()?.request?.kind === "approval",
      "the session to need you, for an approval",
    );
    const approvalRequest = sessionOf()!.request!;
    expect(approvalRequest.id).not.toBe(trustRequest.id);
    const approval = await source.requestDetails(session, approvalRequest.id);
    expect(approval).toMatchObject({
      ok: true,
      value: { kind: "approval", subject: { kind: "command", command: approvalCommand } },
    });
    expect(
      await source.answer(session, approvalRequest.id, { kind: "approval", choice: "once" }),
    ).toEqual({ ok: true, value: undefined });
    await until(() => sessionOf()?.state === "done", "the session to be done");
    expect(
      await source.answer(session, approvalRequest.id, { kind: "approval", choice: "once" }),
    ).toMatchObject({
      ok: false,
      failure: { code: "request_closed" },
    });

    await until(
      () =>
        [...items.values()].some(
          (item) =>
            item.kind === "tool" &&
            item.status === "done" &&
            item.tool.kind === "command" &&
            item.tool.command === approvalCommand,
        ),
      "the command to have run",
    );
    const requests = [...items.values()]
      .filter((item) => item.kind === "request")
      .sort((a, b) => a.seq - b.seq);
    expect(requests).toMatchObject([
      { details: { kind: "trust" }, outcome: "answered", trusted: true },
      { details: { kind: "approval" }, outcome: "answered", choice: { allows: true } },
    ]);

    expect(await source.setMode(session, "accept-edits")).toEqual({ ok: true, value: undefined });
    await until(() => sessionOf()?.mode === "accept-edits", "the new mode");
    expect(await source.setProjectTrust(project, "untrusted")).toEqual({
      ok: true,
      value: undefined,
    });
    await until(() => projectOf()?.trust === "untrusted", "the new trust");
    expect(
      await source.updateSettings({ defaultPermissionMode: "ask", defaultProjectTrust: "trusted" }),
    ).toEqual({ ok: true, value: undefined });
    await until(
      () => source.getState()?.settings?.defaultPermissionMode === "ask",
      "the new default mode",
    );
    expect(source.getState()?.settings).toEqual({
      defaultPermissionMode: "ask",
      defaultProjectTrust: "trusted",
      newSessionAgent: null,
      titleWriter: null,
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      worktreeIdleDays: 14,
      worktreeSweep: false,
      updateAgents: false,
      updateByItself: true,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      allowPortForwardStreams: true,
      archiveAfterMerge: "off",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      onlyHere: [],
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      quickReplies: {},
      usageSources: {},
    });
  }, 60_000);
});
