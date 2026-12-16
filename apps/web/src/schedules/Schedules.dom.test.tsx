import { agentWith } from "../test/agents";
import { createWorkspace } from "../machines/workspace";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { sampleBases } from "../sessions/mock-worktrees";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { commandById, runCommand } from "../commands/registry";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Schedule } from "@whaleshark/protocol";
import { SourceProvider } from "../sessions/data";
import { TooltipProvider } from "../ui/Tooltip";
import { Editor } from "./Editor";
import { test, expect, vi } from "vite-plus/test";
import { currentView, getHistory, goBack, goForward, showView } from "../history/history";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { project, session } from "../test/sessions";
import { createMockSource } from "../sessions/mock";
import { result, flush, sessionEntity } from "../test/server";
import { connected, id, run, sample, setup, summary } from "./fixtures";
import { dayText } from "./timing";
import { outcomes, when } from "./Runs";
import { updateAdvice } from "./source";
import { setAsksFirst } from "../settings/confirmations";

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const view = () => currentView(getHistory());
const open = () => act(() => showView({ kind: "schedules", machine: "local" }));
async function blank(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button("New automation"));
  const opened = await waitFor(
    () =>
      screen.queryByRole("menuitem", { name: "Blank automation" }) ?? screen.getByRole("dialog"),
  );
  if (opened.getAttribute("role") === "menuitem") await user.click(opened);
}
async function start() {
  const data = await setup();
  const { user } = renderApp({ source: data.source });
  open();
  const reply = (schedule = sample) =>
    act(async () => {
      data.fake.replyTo("schedules.get", result({ schedule }));
      await flush();
    });
  await reply();
  return { ...data, user, reply };
}
test("the browser sample supports navigation, keyboard editing, approval, manual runs and deletion", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  await user.click(button("Automations"));
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
  const row = await screen.findByRole("button", { name: "Daily project check" });
  await user.click(row);
  expect(await screen.findByText(/Scheduled · No work/)).toBeTruthy();
  await user.keyboard("{Enter}");
  await screen.findByLabelText("Name");
  await user.type(screen.getByLabelText("Name"), "r");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(row));
  await user.click(button(/Review script for Daily/));
  await user.click(button("Allow this script"));
  await screen.findByRole("button", { name: "Daily project check" });
  await user.click(screen.getByRole("switch", { name: "Run Daily project check on schedule" }));
  const off = await screen.findByRole("button", { name: "Daily project check" });
  expect(screen.getByRole("switch", { name: /Run Daily/ }).getAttribute("aria-checked")).toBe(
    "false",
  );
  off.focus();
  await user.keyboard("r");
  expect(await screen.findByText(/Manual · Sent/)).toBeTruthy();
  button("Daily project check").focus();
  await user.keyboard("{Delete}");
  expect(screen.getByText(/and its run history/)).toBeTruthy();
  await user.click(button("Delete"));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Daily project check" })).toBeNull(),
  );
  expect(button("New automation")).toBeTruthy();
  act(goBack);
  expect(view().kind).toBe("new");
  act(goForward);
  expect(view().kind).toBe("schedules");
});
test("review keeps exact characters and sends only the displayed hash once, then requires another decision after conflict", async () => {
  const { user, fake, reply, requests } = await start();
  await user.click(button(/Review script for/));
  expect(button("Allow this script").hasAttribute("disabled")).toBe(true);
  await reply();
  const preview = screen.getByRole("region", { name: "Check script" });
  expect(preview.textContent).toBe(sample.check!.script);
  for (const code of ["U+202E", "U+200B", "U+001B", "U+0009", "U+000D"])
    expect(preview.querySelector('[data-hidden-character="' + code + '"]')).toBeTruthy();
  await user.click(button("Don't allow"));
  expect(requests()).toEqual([]);
  await user.click(button(/Review script for/));
  await reply();
  const allow = button("Allow this script");
  await user.dblClick(allow);
  expect(requests()).toMatchObject([
    {
      method: "schedules.update",
      params: { id, approveScript: true, scriptSha256: sample.check!.sha256 },
    },
  ]);
  expect(requests()[0]!.params).toEqual({
    id,
    approveScript: true,
    scriptSha256: sample.check!.sha256,
  });
  await act(async () =>
    fake.replyTo("schedules.update", {
      outcome: "error",
      code: "conflict",
      message: "Script changed",
    }),
  );
  expect(button("Allow this script").hasAttribute("disabled")).toBe(true);
  const check = { script: "replacement", sha256: "c".repeat(64), approved: false };
  await reply({ ...sample, check });
  expect(screen.getByText("replacement")).toBeTruthy();
  expect(requests()).toEqual([]);
  act(() => fake.changed(1, "e", 1, 2, [summary(2)]));
  expect(screen.queryByText("replacement")).toBeNull();
  expect(button("Allow this script").hasAttribute("disabled")).toBe(true);
  await reply();
  await reply();
  await user.click(button("Allow this script"));
  expect(requests()[0]?.params).toEqual({
    id,
    approveScript: true,
    scriptSha256: sample.check!.sha256,
  });
});
test("the editor keeps unsaved inputs on changes, omits unchanged CRLF text and explains server failures", async () => {
  const { user, fake, reply, requests } = await start();
  expect(screen.getByText(/^Every day at 07:00/)).toBeTruthy();
  expect(screen.getByText("Timed out")).toBeTruthy();
  button(sample.name).focus();
  await user.keyboard("{Enter}");
  await reply();
  expect(screen.getByText(/still needs a review/)).toBeTruthy();
  expect(screen.getByText(/Hidden characters/)).toBeTruthy();
  const field = screen.getByLabelText("Name");
  await user.type(field, "r");
  act(() => fake.changed(1, "e", 1, 2, [summary(2)]));
  expect(button("Reload")).toBeTruthy();
  expect(screen.getByDisplayValue(sample.name + "r")).toBe(field);
  await reply();
  await user.click(button("Save"));
  expect(requests()[0]?.params).toEqual({ id, name: sample.name + "r" });
  await act(async () =>
    fake.replyTo("schedules.update", {
      outcome: "error",
      code: "invalid_params",
      message: "Invalid name",
    }),
  );
  expect(screen.getByText("Invalid name")).toBeTruthy();
  await user.click(screen.getByRole("switch", { name: "Run a script first" }));
  await user.click(button("Save"));
  expect(requests()[0]?.params).toEqual({ id, name: sample.name + "r", script: null });
});
test("only the row shortcut starts a run, and a busy or refused request has no optimistic success", async () => {
  const { fake, user, requests } = await start();
  const row = button(sample.name);
  const toggle = screen.getByRole("switch", { name: "Run Review builds on schedule" });
  for (const target of [toggle, button(/Actions for/)]) fireEvent.keyDown(target, { key: "r" });
  row.focus();
  fireEvent.keyDown(row, { key: "r", ctrlKey: true });
  fireEvent.keyDown(row, { key: "r", isComposing: true });
  expect(requests()).toEqual([]);
  row.focus();
  await user.keyboard("rr");
  expect(requests()).toMatchObject([{ method: "schedules.runNow", params: { id } }]);
  await act(async () =>
    fake.replyTo("schedules.runNow", {
      outcome: "error",
      code: "busy",
      message: "A run is starting",
    }),
  );
  expect(screen.getByText(/A run is starting/)).toBeTruthy();
  await user.keyboard("r");
  await act(async () =>
    fake.replyTo("schedules.runNow", { outcome: "error", code: "not_allowed", message: "Review" }),
  );
  expect(screen.getByRole("dialog", { name: "Review script" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(toggle);
  expect(requests().at(-1)?.params).toEqual({ id, enabled: true });
});
test("a manual reply appears before history, then pages merge and refresh with the latest outcome", async () => {
  const { user, fake, requests } = await start();
  button(sample.name).focus();
  await user.keyboard("r");
  await act(async () => fake.replyTo("schedules.runNow", result({ run: run(100) })));
  expect(screen.getByText(/Manual · Starting/)).toBeTruthy();
  expect(requests()[0]?.params).toEqual({ id, limit: 50 });
  const runs = Object.keys(outcomes).map((outcome, i) => ({
    ...run(100 - i),
    outcome,
    session: "s",
    reason: "Check complete",
    checkMs: 10,
    checkExit: 0,
    output: "out",
    outputCut: true,
  }));
  await act(async () => fake.replyTo("schedules.runs", result({ runs, more: true })));
  const section = within(screen.getByRole("region", { name: "Run history" }));
  for (const label of Object.values(outcomes))
    expect(section.getAllByText(new RegExp("Manual · " + label))).toHaveLength(1);
  expect(section.getAllByText("Output (shortened)")[0]?.parentElement?.hasAttribute("open")).toBe(
    false,
  );
  expect(section.getByText(/Manual · Failed/).parentElement?.querySelector("button")).toBeTruthy();
  expect(section.getAllByText("Check took 10 ms, exit code 0")).toHaveLength(runs.length);
  const started = screen.getByRole("region", { name: "Run history" }).querySelector("time")!;
  expect(started.getAttribute("title")).toBe(when(runs[0]!.startedAt));
  expect(started.textContent).not.toBe(when(runs[0]!.startedAt));
  await user.click(button("Show more"));
  expect(requests()[0]?.params).toEqual({ id, limit: 50, before: runs.at(-1)!.id });
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [run(1)], more: false })));
  expect(screen.queryByText("Show more")).toBeNull();
  act(() => fake.changed(1, "e", 1, 2, [summary(2)]));
  expect(requests().some((r) => r.method === "schedules.runs")).toBe(true);
});
test("timeline schedule and job labels coexist with sender links without reading the creator", async () => {
  const key = "1".padStart(22, "0");
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("s", { schedule: key, startedBy: "other" }),
      session("other", { unread: true, title: "Creator" }),
    ],
    timelines: {
      s: ["schedule", "job-ended", "limit-reset", "unknown", "schedule"].map((automatic, i) => ({
        kind: "user",
        id: "m" + i,
        time: 100 + i,
        text: "Message " + i,
        automatic,
        automaticId: i === 4 ? id : key,
        ...(i === 0 && { from: { session: "other" } }),
      })),
    },
  });
  const mark = vi.spyOn(source, "markRead");
  const { user } = renderApp({ source });
  act(() => showView({ kind: "session", id: "s" }));
  const name = "Sent by the automation Daily project check";
  expect(await screen.findByRole("article", { name })).toBeTruthy();
  expect(button("Started by the automation Daily project check")).toBeTruthy();
  expect(
    screen.getAllByRole("button", { name: /Open session Creator/ }).length,
  ).toBeGreaterThanOrEqual(2);
  for (const label of [
    "You",
    "Sent when a job ended",
    "Sent by Whaleshark after the limit reset",
    "Sent by a deleted automation",
  ])
    expect(screen.getByRole("article", { name: label })).toBeTruthy();
  expect(mark).not.toHaveBeenCalled();
  await user.click(button(name));
  expect(view()).toEqual({ kind: "schedules", machine: "local", id: key });
});
test("a server without schedule checks offers update advice and no writes", async () => {
  const { source, requests } = await setup([], true);
  renderApp({ source });
  open();
  expect(screen.getByText(updateAdvice)).toBeTruthy();
  expect(requests()).toEqual([]);
  expect(screen.queryByText("New automation")).toBeNull();
});
test("the command pins the filtered machine across filter changes, qualifying links and stripping only the owning prefix on save", async () => {
  const local = localSummary();
  const remote = sshSummary(forgeId, "Forge");
  const machines = fakeMachines([local, { ...remote, selection: 1 }]);
  const store = createMachinesStore(machines.part);
  const part = (title: string) =>
    createMockSource({
      projects: [project("p1")],
      sessions: [
        session("same/id", { title }),
        session("child", { parent: "same/id", title: "Child" }),
        session("hidden", { title: "Archived fixture", archivedAt: 1 }),
      ],
    });
  const a = part("Local session"),
    b = part("Remote session");
  const merged = mergedSource(store, (row) => (row.id === "local" ? a : b));
  const stop = store.start();
  const localWrite = vi.spyOn(a.schedules!, "write"),
    remoteWrite = vi.spyOn(b.schedules!, "write");
  const { user, unmount } = renderApp({ source: merged.root });
  try {
    await waitFor(() => expect(merged.root.getState()?.filter).toBe(forgeId));
    await act(() => runCommand(commandById("schedules.open")));
    expect(view()).toEqual({ kind: "schedules", machine: forgeId });
    await screen.findByRole("button", { name: "Daily project check" });
    act(() => machines.set([{ ...local, selection: 2 }, remote]));
    await waitFor(() => expect(merged.root.getState()?.filter).toBe("local"));
    expect(view()).toEqual({ kind: "schedules", machine: forgeId });
    await blank(user);
    await act(async () => {
      b.put({ sessions: [session("hidden", { title: "Archived fixture", archivedAt: 1 })] });
      await flush();
    });
    await waitFor(() =>
      expect(
        merged.root
          .getState()
          ?.sessions.some((s) => s.title === "Archived fixture" && s.machine === forgeId),
      ).toBe(true),
    );
    await user.type(screen.getByLabelText("Name"), "Continue");
    await user.type(screen.getByLabelText(/Prompt/), "Work");
    await user.click(screen.getByText("Continue a session"));
    await user.click(screen.getByLabelText("Session"));
    await screen.findByRole("option", { name: "Remote session" });
    expect(screen.queryByRole("option", { name: /Archived fixture/ })).toBeNull();
    expect(screen.queryByRole("option", { name: "Child" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Local session" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Remote session" }));
    await user.click(button("Save"));
    expect(remoteWrite).toHaveBeenCalledWith(undefined, "schedules.create", {
      name: "Continue",
      enabled: false,
      prompt: "Work",
      trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
      target: { kind: "self", session: "same/id" },
    });
    expect(localWrite).not.toHaveBeenCalled();
    const second = await screen.findByRole("button", { name: "Continue" });
    button("Daily project check").focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(second);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(button("Daily project check"));
    await user.click(screen.getAllByRole("button", { name: "Remote session" })[0]!);
    expect(view()).toEqual({ kind: "session", id: forgeId + "/same/id" });
    act(goBack);
    await user.click(screen.getByLabelText("Applies to"));
    await user.click(await screen.findByRole("option", { name: /This computer/ }));
    expect(view()).toEqual({ kind: "schedules", machine: "local" });
    expect(await screen.findAllByRole("button", { name: "Local session" })).toHaveLength(1);
  } finally {
    unmount();
    stop();
    merged.close();
  }
});
test("creating a new session uses the offered agent, remote fetch default, hint and local daily zone", async () => {
  const bases = sampleBases();
  bases.defaults.worktreeByDefault = true;
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [],
    bases: { p1: bases },
  });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  await blank(user);
  await user.type(screen.getByLabelText("Name"), "Start work");
  await user.type(screen.getByLabelText(/Prompt/), "Report");
  await user.click(screen.getByText("Daily"));
  expect(screen.getByLabelText("Time zone").textContent).toContain(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  expect(screen.getByRole("checkbox", { name: "Fetch first" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  await user.type(screen.getByLabelText("Branch hint"), "report");
  await user.click(button("Save"));
  expect(screen.queryByRole("alert")?.textContent).toBeUndefined();
  expect(write).toHaveBeenCalledWith(undefined, "schedules.create", {
    name: "Start work",
    enabled: false,
    prompt: "Report",
    trigger: {
      kind: "time",
      time: {
        kind: "daily",
        times: ["09:00"],
        days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    },
    target: {
      kind: "new",
      agent: "sample-ready",
      project: "p1",
      worktree: {
        base: { kind: "remote", remote: "origin", branch: "main", fetch: true },
        hint: "report",
      },
    },
  });
});
test("a failed detail or run read waits for retry and a missing schedule is not polled", async () => {
  const { source, fake, requests } = await setup();
  const { user } = renderApp({ source });
  open();
  await act(async () =>
    fake.replyTo("schedules.get", { outcome: "error", code: "not_found", message: "Gone" }),
  );
  expect(screen.getByText("Gone")).toBeTruthy();
  expect(requests()).toHaveLength(0);
  await user.click(button("Retry"));
  await act(async () => fake.replyTo("schedules.get", result({ schedule: sample })));
  await user.click(button(sample.name));
  await act(async () => fake.replyTo("schedules.runs", { outcome: "failure", reason: "timeout" }));
  await user.click(button("Retry"));
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [], more: false })));
  const history = screen.getByRole("region", { name: "Run history" });
  expect(within(history).getByRole("heading").textContent).toBe(`Runs · ${sample.name}`);
  expect(history.querySelector("p")!.textContent).toBe("No runs yet");
});
test("the plain browser workspace preserves the new session draft and offers no actions while offline", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Unsent draft" },
  });
  await user.click(button("Automations"));
  expect(await screen.findByRole("button", { name: "Daily project check" })).toBeTruthy();
  await user.click(screen.getByRole("combobox", { name: "Applies to" }));
  await user.click(await screen.findByRole("option", { name: /^vps-eu/ }));
  expect(screen.getByText(/Showing the last list read/)).toBeTruthy();
  expect(screen.queryByText("New automation")).toBeNull();
  act(goBack);
  act(goBack);
  expect(screen.getByDisplayValue("Unsent draft")).toBeTruthy();
});
test("an agent schedule stays in its creator's project and the server chooses permissions", async () => {
  const source = createMockSource({
    projects: [project("p1"), project("p2")],
    sessions: [session("s"), session("other", { project: "p2" })],
  });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  const row = await screen.findByRole("button", { name: "Daily project check" });
  row.focus();
  await user.keyboard("{Enter}");
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(await dialog.findByText("New session"));
  expect(dialog.queryByLabelText("Permission mode")).toBeNull();
  expect(dialog.getByText(/lower of the saved cap/)).toBeTruthy();
  await user.click(dialog.getByLabelText("Project"));
  await screen.findByRole("option", { name: "p1" });
  expect(screen.queryByRole("option", { name: "p2" })).toBeNull();
  const search = screen.getByRole("combobox", { name: "Search options" });
  await waitFor(() => expect(document.activeElement).toBe(search));
  await user.keyboard("{Escape}");
  await user.click(button("Save"));
  expect(write.mock.calls[0]?.[2]).toEqual({
    id: "1".padStart(22, "0"),
    target: { kind: "new", agent: "sample-ready", project: "p1" },
  });
});
test("a stale response after navigating away cannot populate a returning view", async () => {
  const { source, fake, requests } = await setup();
  renderApp({ source });
  open();
  act(goBack);
  act(goForward);
  expect(requests()).toHaveLength(2);
  await act(async () => fake.replyTo("schedules.get", result({ schedule: sample })));
  expect(screen.queryByText(sample.name)).toBeNull();
  await act(async () =>
    fake.replyTo("schedules.get", result({ schedule: { ...sample, name: "New name" } })),
  );
  expect(button("New name")).toBeTruthy();
});
test("archived targets resolve without a read and follow the session only on click", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s", { unread: true, title: "Saved" })],
  });
  const mark = vi.spyOn(source, "markRead");
  const { user } = renderApp({ source });
  open();
  await screen.findByRole("button", { name: "Daily project check" });
  act(() =>
    source.put({ sessions: [session("s", { title: "Saved", archivedAt: 1, unread: true })] }),
  );
  const links = await screen.findAllByRole("button", { name: "Saved (archived)" });
  expect(mark).not.toHaveBeenCalled();
  await user.click(links[0]!);
  expect(mark).toHaveBeenCalledExactlyOnceWith("s");
});
test("a failed toggle keeps the server state and a lost reply warns without replay", async () => {
  const { user, fake, requests } = await start();
  const toggle = screen.getByRole("switch", { name: /Run Review/ });
  await user.click(toggle);
  await act(async () =>
    fake.replyTo("schedules.update", {
      outcome: "error",
      code: "invalid_params",
      message: "Choose another time",
    }),
  );
  expect(screen.getByText("Choose another time")).toBeTruthy();
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await user.click(toggle);
  await act(async () =>
    fake.replyTo("schedules.update", { outcome: "failure", reason: "timeout" }),
  );
  expect(screen.getByText(/may have gone through/)).toBeTruthy();
  expect(requests()).toEqual([]);
});
test("a new schedule sends only the selected capabilities and never a fixed branch", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  await blank(user);
  await user.type(screen.getByLabelText("Name"), "Local");
  await user.type(screen.getByLabelText(/Prompt/), "Report");
  async function choose(name: string, option: RegExp) {
    await user.click(screen.getByRole("combobox", { name }));
    await user.click(await screen.findByRole("option", { name: option }));
  }
  await choose("Permission mode", /^Ask for everything/);
  await user.click(screen.getByRole("button", { name: /^Agent and model, / }));
  await user.click(await screen.findByRole("button", { name: /^Sample large/ }));
  screen.getByRole("slider", { name: "Effort" }).focus();
  await user.keyboard("{End}");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("switch", { name: "Run in a new worktree" }));
  await choose("Base", /^release$/);
  await user.click(button("Save"));
  expect(write.mock.calls[0]?.[2]).toMatchObject({
    target: {
      kind: "new",
      agent: "sample-ready",
      mode: "ask",
      model: "sample-large",
      thinkingLevel: "high",
      worktree: { base: { kind: "local", branch: "release" } },
    },
  });
  expect(write.mock.calls[0]?.[2]).not.toHaveProperty("target.worktree.branch");
});
test("a schedule saved with Claude Code's old default entry shows the default model, and keeps its level", async () => {
  const levels = [
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ];
  const source = createMockSource(
    { projects: [project("p1")], sessions: [] },
    {
      agents: [agentWith("claudecode", { models: true })],
      models: {
        claudecode: [
          {
            id: "opus",
            name: "Opus",
            description: null,
            isDefault: true,
            levels,
            defaultLevel: "high",
          },
          { id: "sonnet", name: "Sonnet", description: null, isDefault: false, levels },
        ],
      },
    },
  );
  const original: Schedule = {
    ...sample,
    enabled: true,
    check: undefined,
    createdBy: { kind: "person" },
    target: {
      kind: "new",
      project: "p1",
      agent: "claudecode",
      model: "default",
      thinkingLevel: "high",
    },
  };
  const save = vi.fn();
  const user = userEvent.setup();
  render(
    <SourceProvider source={source}>
      <TooltipProvider>
        <Editor original={original} save={save} disabled={false} />
      </TooltipProvider>
    </SourceProvider>,
  );
  const combobox = (name: string) => screen.getByRole("combobox", { name });
  const picker = () => screen.getByRole("button", { name: /^Agent and model, / });
  const effort = () => screen.getByRole("slider", { name: "Effort" });
  await waitFor(() => expect(picker().textContent).toBe("OpusHigh"));
  await waitFor(() => expect(button("Save").hasAttribute("disabled")).toBe(false));
  await user.click(button("Save"));
  expect(save.mock.lastCall![0].target).toEqual(original.target);
  await user.click(combobox("Permission mode"));
  await user.click(await screen.findByRole("option", { name: "Default" }));
  await user.click(picker());
  effort().focus();
  await user.keyboard("{ArrowLeft}");
  expect(effort().getAttribute("aria-valuetext")).toBe("Low");
  await user.keyboard("{Escape}");
  await user.click(button("Save"));
  expect(save.mock.lastCall![0].target).toMatchObject({ model: "opus", thinkingLevel: "low" });
  await user.click(picker());
  effort().focus();
  await user.keyboard("{ArrowRight}");
  expect(effort().getAttribute("aria-valuetext")).toBe("High, default");
  await user.keyboard("{Escape}");
  await user.click(button("Save"));
  expect(save.mock.lastCall![0].target).toMatchObject({ model: "opus", thinkingLevel: "high" });
});
test("models of several providers name theirs in the list, and in the closed button's name and tooltip", async () => {
  const step = { name: "Step 5", description: null, levels: [] };
  const source = createMockSource(
    { projects: [project("p1")], sessions: [] },
    {
      agents: [agentWith("opencode", { models: true })],
      models: {
        opencode: [
          { ...step, id: "one/step", provider: "First", isDefault: true },
          { ...step, id: "two/step", provider: "Second", isDefault: false },
        ],
      },
    },
  );
  const { user } = renderApp({ source });
  open();
  await blank(user);
  const picker = await screen.findByRole("button", { name: /^Agent and model, .* Step 5, First/ });
  expect(picker.title).toBe("Step 5 · First");
  await user.click(picker);
  const second = await screen.findByRole("group", { name: /^Second/ });
  await user.click(within(second).getByRole("button", { name: /^Step 5/ }));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: /^Agent and model, .* Step 5, Second/ }).title).toBe(
    "Step 5 · Second",
  );
});
test("an agent without models has no model or thinking controls", async () => {
  const source = createMockSource(
    { projects: [project("p1")], sessions: [] },
    { agents: [agentWith("fake", { models: false })] },
  );
  const { user } = renderApp({ source });
  open();
  await blank(user);
  await user.click(await screen.findByRole("button", { name: /^Agent and model, / }));
  expect(await screen.findByText("This agent uses its default model.")).toBeTruthy();
  expect(screen.queryByRole("slider", { name: "Effort" })).toBeNull();
});
test("a menu can open delete and Escape restores its trigger without deleting", async () => {
  const { user, requests } = await start();
  const actions = button(/Actions for/);
  await user.click(actions);
  const item = await screen.findByRole("menuitem", { name: "Delete" });
  fireEvent.keyDown(item, { key: "r" });
  await user.click(item);
  expect(screen.getByRole("dialog", { name: "Delete automation" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(actions));
  expect(requests()).toEqual([]);
});
test("a late run refusal leaves a new schedule draft open", async () => {
  const { user, fake } = await start();
  button(sample.name).focus();
  await user.keyboard("r");
  await blank(user);
  await user.type(screen.getByLabelText("Name"), "My draft");
  await act(async () =>
    fake.replyTo("schedules.runNow", { outcome: "error", code: "not_allowed", message: "Review" }),
  );
  expect(screen.getByRole("dialog").textContent).toContain("New automation");
  expect(screen.getByDisplayValue("My draft")).toBeTruthy();
});
test("a late manual run leaves the newly selected history open", async () => {
  const { user, fake, reply, requests } = await start();
  const other = "b".repeat(22);
  act(() => fake.changed(1, "e", 1, 2, [summary(2, other)]));
  await reply({ ...sample, id: other, name: "Other" });
  button(sample.name).focus();
  await user.keyboard("r");
  await user.click(button("Other"));
  await act(async () => fake.replyTo("schedules.runNow", result({ run: run(1) })));
  expect(button("Other").getAttribute("aria-pressed")).toBe("true");
  expect(
    requests()
      .filter((r) => r.method === "schedules.runs")
      .map((r) => r.params),
  ).toEqual([{ id: other, limit: 50 }]);
});
test.each(["reply", "summary"])("a starting %s blocks Run now until completion", async (origin) => {
  const { user, fake, reply, requests } = await start();
  if (origin === "reply") {
    button(sample.name).focus();
    await user.keyboard("r");
    await act(async () => fake.replyTo("schedules.runNow", result({ run: run(1) })));
  } else {
    const row = summary(2);
    row.data.lastRun = { outcome: "starting", at: 1 };
    act(() => fake.changed(1, "e", 1, 2, [row]));
    await reply();
  }
  button(sample.name).focus();
  await user.keyboard("r");
  expect(requests().filter((r) => r.method === "schedules.runNow")).toEqual([]);
  await user.click(button(/Actions for/));
  expect(
    (await screen.findByRole("menuitem", { name: "Run now" })).getAttribute("aria-disabled"),
  ).toBe("true");
  await user.keyboard("{Escape}");
  const previous = origin === "reply" ? 1 : 2;
  const done = summary(previous + 1);
  done.data.lastRun = { outcome: "sent", at: 1 };
  act(() => fake.changed(1, "e", previous, previous + 1, [done]));
  await reply();
  button(sample.name).focus();
  await user.keyboard("r");
  expect(requests().filter((r) => r.method === "schedules.runNow")).toHaveLength(1);
});
test("reconnecting preserves unsaved edits and requires live data to save", async () => {
  const { user, fake, reply, requests } = await start();
  button(sample.name).focus();
  await user.keyboard("{Enter}");
  await reply();
  await user.type(screen.getByLabelText("Name"), " draft");
  act(() => fake.setState(connected(2)));
  expect(screen.queryByDisplayValue(sample.name + " draft")).toBeTruthy();
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  await act(async () => {
    fake.subscribed(2, { epoch: "e", seq: 2, reset: false, entities: [summary(2)] });
    await flush();
  });
  expect(screen.getByDisplayValue(sample.name + " draft")).toBeTruthy();
  expect(button("Reload")).toBeTruthy();
  expect(requests().map((r) => r.method)).toEqual(["schedules.get"]);
  await act(async () =>
    fake.replyTo("schedules.get", result({ schedule: { ...sample, name: "Other edit" } }, 2)),
  );
  await user.click(button("Save"));
  expect(requests()[0]?.params).toEqual({ id, name: sample.name + " draft" });
});
test.each(["clock rollback", "older manual reply"])(
  "paging follows the server cursor after %s",
  async (scenario) => {
    const { user, fake, requests } = await start();
    if (scenario === "clock rollback") await user.click(button(sample.name));
    else {
      button(sample.name).focus();
      await user.keyboard("r");
      await act(async () => fake.replyTo("schedules.runNow", result({ run: run(1) })));
    }
    const runs = Array.from({ length: 50 }, (_, n) =>
      run(scenario === "clock rollback" ? n + 1 : 60 - n),
    );
    await act(async () => fake.replyTo("schedules.runs", result({ runs, more: true })));
    await user.click(button("Show more"));
    expect(requests()[0]?.params).toEqual({ id, before: runs.at(-1)?.id, limit: 50 });
  },
);
test("an expired once schedule can be renamed but cannot be enabled in Edit", async () => {
  const { user, reply, requests } = await start();
  button(sample.name).focus();
  await user.keyboard("{Enter}");
  await reply({ ...sample, trigger: { kind: "time", time: { kind: "once", at: 1 } } });
  const enabled = screen.getByRole("switch", { name: "On" });
  await user.click(enabled);
  await user.click(button("Save"));
  expect(requests()).toEqual([]);
  expect(screen.getByText(/time has passed/)).toBeTruthy();
  await user.click(enabled);
  await user.type(screen.getByLabelText("Name"), " renamed");
  await user.click(button("Save"));
  expect(requests()[0]?.params).toEqual({ id, name: sample.name + " renamed" });
});
test("Edit names the saved archived session without offering it as a new target", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s", { title: "Saved" })],
  });
  const { user } = renderApp({ source });
  open();
  const row = await screen.findByRole("button", { name: "Daily project check" });
  act(() => source.put({ sessions: [session("s", { title: "Saved", archivedAt: 1 })] }));
  row.focus();
  await user.keyboard("{Enter}");
  const target = await screen.findByRole("combobox", { name: "Session" });
  expect(target.textContent).toBe("Saved (archived)");
  await user.click(target);
  expect(
    (await screen.findByRole("option", { name: "Saved (archived)" })).getAttribute("aria-disabled"),
  ).toBe("true");
});
test("a changed schedule disables an open delete confirmation", async () => {
  const { user, fake, requests } = await start();
  button(sample.name).focus();
  await user.keyboard("{Delete}");
  expect(button("Delete").hasAttribute("disabled")).toBe(false);
  act(() => fake.changed(1, "e", 1, 2, [summary(2)]));
  expect(button("Delete").hasAttribute("disabled")).toBe(true);
  expect(requests().some((r) => r.method === "schedules.delete")).toBe(false);
});
test("a row reads name, time, last result and what needs the person, in the sidebar's look", async () => {
  const row = summary(1);
  row.data.lastRun = { outcome: "failed", at: 1 };
  const { source, fake } = await setup([row]);
  renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    await flush();
  });
  const review = button("Review script for Review builds · Needs you: script approval");
  expect(review.textContent).toBe("Needs you: script approvalReview");
  const icon = (within: Element, state: string) => within.querySelector(`[data-icon="${state}"]`);
  expect(icon(review, "needs-you")).toBeTruthy();
  const last = screen.getByText("Failed");
  expect(last.className).toContain("text-error");
  expect(icon(last.parentElement!.parentElement!, "error")).toBeTruthy();
  const order = [button(sample.name), screen.getByText(/^Every day at 07:00/), last, review];
  for (const [n, element] of order.slice(1).entries())
    expect(
      order[n]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
});
test.each([1, 2])(
  "with %i connections the page offers a choice only between several",
  async (count) => {
    const rows = [localSummary(), sshSummary(forgeId, "Forge")].slice(0, count);
    const store = createMachinesStore(fakeMachines(rows).part);
    const part = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
    const merged = mergedSource(store, () => part);
    const stop = store.start();
    const { unmount } = renderApp({ source: merged.root });
    try {
      await waitFor(() => expect(merged.root.getState()?.machines).toHaveLength(count));
      open();
      expect(await screen.findByRole("button", { name: "New automation" })).toBeTruthy();
      expect(screen.queryAllByRole("combobox", { name: "Applies to" })).toHaveLength(count - 1);
    } finally {
      unmount();
      stop();
      merged.close();
    }
  },
);
test("the editor names the choice of time for a screen reader", async () => {
  const { user } = await start();
  await blank(user);
  expect(screen.getByLabelText("When it runs")).toBeTruthy();
});
test("rows say near dates in words and keep the full date and time on hover", async () => {
  const now = Date.now();
  const row = summary(1);
  row.data.lastRun = { outcome: "sent", at: now - 2 * 3_600_000 };
  row.data.nextDueAt = now + 40 * 86_400_000;
  const { source, fake } = await setup([row]);
  renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    await flush();
  });
  expect(screen.getByText("2h ago").title).toBe(when(now - 2 * 3_600_000));
  expect(screen.getByTitle(when(row.data.nextDueAt)).textContent).toBe(
    dayText(row.data.nextDueAt, now),
  );
});
test("a connection without automations says so", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const { user } = renderApp({ source });
  await user.click(button("Automations"));
  expect(
    await screen.findByRole("heading", { name: /^No automations on .+ yet$/, level: 2 }),
  ).toBeTruthy();
});

test("delete sends at once when asking first is turned off", async () => {
  setAsksFirst("deleteAutomation", false);
  const { user, requests } = await start();
  await user.click(button(/Actions for/));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  expect(screen.queryByRole("dialog", { name: "Delete automation" })).toBeNull();
  expect(requests()).toMatchObject([{ method: "schedules.delete", params: { id } }]);
});
test("a run that started a session shows how that session is doing or ended, once it is known", async () => {
  const { fake, user } = await start();
  await user.click(button(sample.name));
  const started = { ...run(100), outcome: "started" as const, session: "s" };
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [started], more: false })));
  const section = () => within(screen.getByRole("region", { name: "Run history" }));
  expect(section().getByText(/Manual · Started/)).toBeTruthy();
  const states = [
    ["working", "Running"],
    ["done", "Done"],
    ["error", "Error"],
    ["stopped", "Stopped"],
  ] as const;
  for (const [index, [state, label]] of states.entries()) {
    const seq = index + 2;
    act(() =>
      fake.changed(1, "e", seq - 1, seq, [sessionEntity("s", seq, { schedule: id, state })]),
    );
    await waitFor(() => expect(section().getByText(new RegExp(`Manual · ${label}`))).toBeTruthy());
    expect(section().queryByText(/Manual · Started/)).toBeNull();
  }
});

test("closing a dialog opened from the New automation menu puts focus back on that button", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  await user.click(button("Automations"));
  await screen.findByRole("button", { name: "Daily project check" });
  for (const item of ["From a template…", "Blank automation"]) {
    await user.click(button("New automation"));
    await user.click(await screen.findByRole("menuitem", { name: item }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button("New automation")));
  }
});

test("a run time past what a date can hold does not break the run list", async () => {
  const { fake, user } = await start();
  await user.click(button(sample.name));
  const runs = [{ ...run(2), startedAt: Number.MAX_SAFE_INTEGER }, run(1)];
  await act(async () => fake.replyTo("schedules.runs", result({ runs, more: false })));
  const section = within(screen.getByRole("region", { name: "Run history" }));
  expect(section.getAllByText(/Manual · Starting/)).toHaveLength(2);
  const region = screen.getByRole("region", { name: "Run history" });
  expect(region.querySelectorAll("time")).toHaveLength(1);
  expect(region.textContent).not.toContain("NaN");
});

test("a run's time moves on from just now while the list is open", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    const { fake, user } = await start();
    await user.click(button(sample.name));
    const runs = [{ ...run(1), startedAt: Date.now() }];
    await act(async () => fake.replyTo("schedules.runs", result({ runs, more: false })));
    const time = () => screen.getByRole("region", { name: "Run history" }).querySelector("time");
    expect(time()?.textContent).toBe("just now");
    act(() => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(time()?.textContent).toBe("2m ago");
  } finally {
    vi.useRealTimers();
  }
});
