import { writeSavedSetting } from "../saved-settings/store";
import { agentWith } from "../test/agents";
import { sampleBases } from "../sessions/mock-worktrees";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Schedule } from "@whaleshark/protocol";
import { ok, SourceProvider } from "../sessions";
import { TooltipProvider } from "../ui/Tooltip";
import { Editor } from "./Editor";
import { test, expect, vi } from "vite-plus/test";
import { currentView, getHistory, goBack, goForward, showView } from "../history/history";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockSource } from "../sessions/mock";
import { result, flush, sessionEntity } from "../test/server";
import { id, run, sample, setup, summary } from "./fixtures";
import { outcomes, when } from "./Runs";
import { oldScriptAdvice, updateAdvice } from "./source";
import { firstWords } from "./CreateWithAgent";
import { getMemory } from "../new-session/memory";

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const view = () => currentView(getHistory());
const open = () => act(() => showView({ kind: "schedules", machine: "local" }));
async function blank(user: ReturnType<typeof userEvent.setup>) {
  const empty = screen.queryByRole("button", { name: "Blank automation" });
  if (empty) return user.click(empty);
  await user.click(button("New automation"));
  await user.click(await screen.findByRole("menuitem", { name: "Blank automation" }));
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
test("the browser sample supports navigation, keyboard editing, manual runs and deletion", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  await user.click(button("Automations"));
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
  const row = await screen.findByRole("button", { name: "Daily project check" });
  expect(screen.queryByRole("combobox", { name: "Applies to" })).toBeNull();
  for (const item of ["Create with agent…", "Blank automation", "From a template…"]) {
    await user.click(button("New automation"));
    await user.click(await screen.findByRole("menuitem", { name: item }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button("New automation")));
  }
  await user.click(row);
  expect(await screen.findByText(/Scheduled · No work/)).toBeTruthy();
  await user.keyboard("{Enter}");
  await screen.findByLabelText("Name");
  await user.type(screen.getByLabelText("Name"), "r");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(row));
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
  expect(button("Create with agent…")).toBeTruthy();
  act(goBack);
  expect(view().kind).toBe("new");
  act(goForward);
  expect(view().kind).toBe("schedules");
});
const waiting: Schedule = { ...sample, check: { ...sample.check!, approved: false } };
test("a script that waits on an older server says what to update, in the row and the editor", async () => {
  const data = await setup();
  const { user } = renderApp({ source: data.source });
  open();
  const reply = () =>
    act(async () => {
      data.fake.replyTo("schedules.get", result({ schedule: waiting }));
      await flush();
    });
  await reply();
  expect(screen.getByText(oldScriptAdvice)).toBeTruthy();
  await user.click(button(/Actions for/));
  const copy = await screen.findByRole("menuitem", { name: "Duplicate" });
  expect(copy.getAttribute("aria-disabled")).toBe("true");
  await user.click(screen.getByRole("menuitem", { name: "Edit" }));
  await reply();
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(oldScriptAdvice)).toBeTruthy();
  expect(data.requests()).toEqual([]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  button(sample.name).focus();
  await user.keyboard("r");
  await act(async () =>
    data.fake.replyTo("schedules.runNow", {
      outcome: "error",
      code: "not_allowed",
      message: "Read and approve the script first",
    }),
  );
  expect(screen.getByRole("alert").textContent).toBe(oldScriptAdvice);
});
test("a script needs no approval", async () => {
  const { user, reply } = await start();
  expect(screen.queryByText(/approv|allow/i)).toBeNull();
  button(sample.name).focus();
  await user.keyboard("{Enter}");
  await reply();
  expect(screen.getByRole("dialog").textContent).not.toMatch(/approv|allow/i);
});
test("Create with agent opens a new session in the chosen project and sends nothing", async () => {
  const source = createMockSource({
    projects: [project("p1", "Lantern"), project("p2", "Harbour")],
    sessions: [],
  });
  const startSession = vi.spyOn(source, "startSession");
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: "Create with agent…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create with agent" }));
  expect(dialog.queryByText(/replaces the message/)).toBeNull();
  await user.click(dialog.getByRole("combobox", { name: "Project" }));
  await user.click(await screen.findByRole("option", { name: "Harbour" }));
  await user.click(dialog.getByRole("button", { name: "Open new session" }));
  expect(view().kind).toBe("new");
  const field = await screen.findByDisplayValue<HTMLTextAreaElement>(firstWords.trim());
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(field.selectionStart).toBe(firstWords.length);
  expect(getMemory().project).toBe("p2");
  expect(startSession).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  await user.keyboard("runs the tests at 9");
  open();
  await user.click(await screen.findByRole("button", { name: "Create with agent…" }));
  expect(screen.getByText(/replaces the message/)).toBeTruthy();
  await user.click(button("Cancel"));
  expect(getMemory().draft).toBe(firstWords + "runs the tests at 9");
});
test("Create with agent names the agents that cannot make automations and needs a project", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  source.listAgents = () =>
    Promise.resolve(
      ok([
        { ...agentWith("a", {}), name: "Pine", tools: false },
        { ...agentWith("b", {}), name: "Oak", tools: true },
        { ...agentWith("c", {}), name: "Elm", tools: undefined },
      ]),
    );
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: "Create with agent…" }));
  expect(await screen.findByText("Pine cannot make automations.")).toBeTruthy();
  expect(screen.getByText("Add a project first.")).toBeTruthy();
  expect(button("Open new session").hasAttribute("disabled")).toBe(true);
});
test("the editor keeps unsaved inputs on changes, omits unchanged CRLF text and explains server failures", async () => {
  const { user, fake, reply, requests } = await start();
  expect(screen.getByText(/^Every day at 07:00/)).toBeTruthy();
  expect(screen.getByText("Turned off: Timed out")).toBeTruthy();
  button(sample.name).focus();
  await user.keyboard("{Enter}");
  await reply();
  expect(screen.getByText(/Hidden characters/)).toBeTruthy();
  const field = screen.getByLabelText("Name");
  await user.type(field, "r");
  act(() => fake.changed(1, "e", 1, 2, [summary(2)]));
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  expect(screen.getByDisplayValue(sample.name + "r")).toBe(field);
  await reply();
  await reply();
  expect(screen.queryByRole("button", { name: "Keep my changes" })).toBeNull();
  await user.click(button("Save"));
  expect(requests()[0]?.params).toEqual({ id, name: sample.name + "r", ifUpdatedAt: 2 });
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
  expect(requests()[0]?.params).toEqual({
    id,
    name: sample.name + "r",
    script: null,
    ifUpdatedAt: 2,
  });
});
const theirs: Schedule = {
  ...sample,
  prompt: "Theirs",
  updatedAt: 3,
  trigger: {
    kind: "time",
    time: { kind: "daily", times: ["08:30"], days: ["mon"], zone: "Europe/London" },
  },
};
const newer = (seq: number) => ({
  ...summary(seq),
  data: { enabled: false, updatedAt: 3, nextDueAt: null, lastRun: null },
});
async function edit() {
  const data = await start();
  button(sample.name).focus();
  await data.user.keyboard("{Enter}");
  await data.reply();
  return data;
}
test("a change made elsewhere is said, and keeping mine writes only what I touched", async () => {
  const { user, fake, reply, requests } = await edit();
  await user.type(screen.getByLabelText("Name"), "r");
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  await reply(theirs);
  await reply(theirs);
  expect(screen.getByText(/was changed since you opened it/)).toBeTruthy();
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  expect(screen.getByLabelText<HTMLTextAreaElement>(/^Prompt/).value).toBe("Theirs");
  expect(screen.getByLabelText<HTMLInputElement>(/^Times/).value).toBe("08:30");
  await user.click(button("Keep my changes"));
  expect(screen.getByDisplayValue(sample.name + "r")).toBeTruthy();
  await user.click(button("Save"));
  expect(requests().find((r) => r.method === "schedules.update")?.params).toEqual({
    id,
    name: sample.name + "r",
    ifUpdatedAt: 3,
  });
});
test("a refusal by the server shows the newer automation, and it can replace my changes", async () => {
  const { user, fake, reply } = await edit();
  await user.type(screen.getByLabelText("Name"), "r");
  await user.click(button("Save"));
  await act(async () => {
    fake.replyTo("schedules.update", { outcome: "error", code: "conflict", message: "Changed" });
    await flush();
  });
  expect(screen.getByText("The automation just changed. Save again.")).toBeTruthy();
  expect(screen.getByDisplayValue(sample.name + "r")).toBeTruthy();
  await reply(theirs);
  expect(screen.queryByText("The automation just changed. Save again.")).toBeNull();
  await user.click(button("Take the new one"));
  expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(sample.name);
  expect(screen.getByLabelText<HTMLTextAreaElement>(/^Prompt/).value).toBe("Theirs");
  expect(screen.queryByText(/was changed since/)).toBeNull();
  expect(button("Save").hasAttribute("disabled")).toBe(false);
});
test("a form that nobody touched shows the newer automation without a question", async () => {
  const { fake, reply } = await edit();
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  await reply(theirs);
  await reply(theirs);
  expect(screen.getByLabelText<HTMLTextAreaElement>(/^Prompt/).value).toBe("Theirs");
  expect(screen.queryByRole("button", { name: "Keep my changes" })).toBeNull();
});
test("what was typed stays when the automation is removed or cannot be read again", async () => {
  const { user, fake, reply } = await edit();
  await user.type(screen.getByLabelText("Name"), "r");
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  await reply();
  await act(async () => {
    fake.replyTo("schedules.get", { outcome: "error", code: "busy", message: "Try later" });
    await flush();
  });
  expect(screen.getByText("Try later")).toBeTruthy();
  expect(button("Retry")).toBeTruthy();
  act(() => fake.changed(1, "e", 2, 3, [newer(3)]));
  await reply();
  await reply();
  expect(screen.queryByText("Try later")).toBeNull();
  act(() =>
    fake.changed(1, "e", 3, 4, [{ kind: "schedule", id, seq: 4, data: { removed: true } }]),
  );
  expect(screen.getByText(/was removed. Your changes are not saved/)).toBeTruthy();
  expect(screen.getByDisplayValue(sample.name + "r")).toBeTruthy();
  expect(button("Save").hasAttribute("disabled")).toBe(true);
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
  expect(screen.getByLabelText("When it runs")).toBeTruthy();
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
    ifUpdatedAt: expect.any(Number),
    target: { kind: "new", agent: "sample-ready", project: "p1" },
  });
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
test("delete sends at once when asking first is turned off", async () => {
  writeSavedSetting("ask.deleteAutomation", false);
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

test("a row says a recent run in words with the full time on hover", async () => {
  const now = Date.now();
  const row = summary(1);
  row.data.lastRun = { outcome: "sent", at: now - 2 * 3_600_000 };
  const { source, fake } = await setup([row]);
  renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    await flush();
  });
  expect(screen.getByText("2h ago").title).toBe(when(now - 2 * 3_600_000));
});

test("an empty connection offers the templates, a template can bring a script, and a chosen one is saved switched off", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  expect(await screen.findByText(/^No automations on .* yet$/)).toBeTruthy();
  const grid = screen.getByRole("list", { name: "Templates" });
  expect(within(grid).getAllByRole("button")).toHaveLength(10);
  await user.click(within(grid).getByRole("button", { name: /^Failed CI on the main branch/ }));
  expect(
    screen.getByRole("switch", { name: "Run a script first" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.getByText(/^Exit 0 runs the automation/)).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(within(grid).getByRole("button", { name: /^Morning briefing/ }));
  const dialog = within(screen.getByRole("dialog", { name: "New automation" }));
  expect(dialog.getByLabelText("Name")).toHaveProperty("value", "Morning briefing");
  expect(dialog.getByText(/^Next: /)).toBeTruthy();
  expect(dialog.getByRole("switch", { name: "On" }).getAttribute("aria-checked")).toBe("false");
  expect(write).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(write.mock.calls[0]?.[2]).toMatchObject({
    name: "Morning briefing",
    enabled: false,
    trigger: {
      kind: "time",
      time: { kind: "daily", days: ["mon", "tue", "wed", "thu", "fri"], times: ["08:30"] },
    },
    target: { kind: "new", project: "p1" },
  });
  expect(await screen.findByRole("button", { name: "Morning briefing" })).toBeTruthy();
});

test("Last run failed shows only the automations whose last run failed", async () => {
  const other = "b".repeat(22);
  const failed = summary(1, other);
  failed.data.lastRun = { outcome: "failed", at: 1 };
  const { source, fake } = await setup([summary(), failed]);
  const { user } = renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    fake.replyTo("schedules.get", result({ schedule: { ...sample, id: other, name: "Nightly" } }));
    await flush();
  });
  expect(button(sample.name)).toBeTruthy();
  await user.click(button("Last run failed"));
  expect(screen.queryByRole("button", { name: sample.name })).toBeNull();
  expect(button("Nightly")).toBeTruthy();
  await user.click(button("All"));
  await user.type(screen.getByRole("searchbox", { name: "Search automations" }), "zzz");
  expect(screen.getByText("No automations match “zzz”.")).toBeTruthy();
});

test("Duplicate makes a switched off copy named with (copy)", async () => {
  const { source, fake, requests } = await setup();
  const { user } = renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    await flush();
  });
  await user.click(button(/Actions for/));
  await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: { ...sample, enabled: true } }));
    await flush();
  });
  await waitFor(() => expect(requests().map((r) => r.method)).toEqual(["schedules.create"]));
  expect(requests()[0]!.params).toEqual({
    name: "Review builds (copy)",
    enabled: false,
    prompt: sample.prompt,
    trigger: sample.trigger,
    target: sample.target,
    script: sample.check!.script,
  });
});
test("the page's button lies in the header, beside its title", async () => {
  await start();
  const header = document.querySelector("[data-page-title]")!.closest("main > *")!;
  expect(header.contains(button("New automation"))).toBe(true);
});
