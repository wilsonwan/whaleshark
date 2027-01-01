import { writeSavedSetting } from "../saved-settings/store";
import { agentWith } from "../test/agents";
import { sampleBases } from "../sessions/mock-worktrees";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Schedule } from "@whaleshark/protocol";
import { ok, SourceProvider } from "../sessions";
import { TooltipProvider } from "../ui/Tooltip";
import { Editor } from "./Editor";
import { anotherTime } from "./TimingFields";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { setupUser, useFastClock } from "../test/fast-clock";
import { currentView, getHistory, goBack, goForward, showView } from "../history/history";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockSource } from "../sessions/mock";
import { onLocal, result, flush, sessionEntity } from "../test/server";
import { id, run, sample, setup, summary } from "./fixtures";
import { when } from "./Runs";
import { outcomes } from "./results";
import { oldScriptAdvice, updateAdvice } from "./source";
import { getMemory, pickedIn } from "../new-session/memory";

beforeEach(useFastClock);

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const rowOf = (name = sample.name) => button(new RegExp(`^${name}, `));
const queryRow = (name = sample.name) =>
  screen.queryByRole("button", { name: new RegExp(`^${name}, `) });
const history = () => within(screen.getByRole("region", { name: "Runs" }));
const more = async (user: ReturnType<typeof setupUser>, name: string) => {
  await user.click(button("More actions"));
  await user.click(await screen.findByRole("menuitem", { name }));
};
const view = () => currentView(getHistory());
const open = () => act(() => showView({ kind: "schedules", machine: "local" }));
async function blank(user: ReturnType<typeof setupUser>) {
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
const daily = "Daily project check";
async function startSample() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  await user.click(button("Automations"));
  const row = await screen.findByRole("button", { name: /^Daily project check, / });
  return { user, row };
}
test("New automation opens a blank one or a template, and takes the focus back when it closes", async () => {
  const { user } = await startSample();
  expect(screen.queryByRole("combobox", { name: "Applies to" })).toBeNull();
  for (const item of ["Blank automation", /^Morning briefing/]) {
    await user.click(button("New automation"));
    await user.click(await screen.findByRole("menuitem", { name: item }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button("New automation")));
  }
});
test("an automation edit survives a visit to Settings", async () => {
  const { user, row } = await startSample();
  await user.click(row);
  await user.click(button("Edit"));
  await user.type(await screen.findByLabelText("Name"), " draft");
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("group", { name: "General" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.keyboard("{Escape}");
  expect(within(await screen.findByRole("dialog")).getByLabelText("Name")).toHaveProperty(
    "value",
    daily + " draft",
  );
});

test("Enter on a row opens its details with their title in focus, and Edit takes the focus back", async () => {
  const { user, row } = await startSample();
  row.focus();
  await user.keyboard("{Enter}");
  expect(view()).toMatchObject({ kind: "schedules", id: expect.any(String) });
  const title = await screen.findByRole("heading", { name: daily });
  await waitFor(() => expect(document.activeElement).toBe(title));
  expect(await history().findByRole("button", { name: /^No work/ })).toBeTruthy();
  await user.click(button("Edit"));
  await user.type(await screen.findByLabelText("Name"), "r");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("Edit")));
});
test("an automation is switched off in its details and runs by a key from the list", async () => {
  const { user, row } = await startSample();
  await user.click(row);
  await user.click(
    await screen.findByRole("switch", { name: "Run Daily project check on schedule" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: /Run Daily/ }).getAttribute("aria-checked")).toBe(
      "false",
    ),
  );
  expect(rowOf(daily).getAttribute("aria-label")).toContain(", off");
  rowOf(daily).focus();
  await user.keyboard("r");
  expect(await history().findByRole("button", { name: /^Sent/ })).toBeTruthy();
});
test("Delete on a row asks first and leads back to the list, and back and forward go past it", async () => {
  const { user, row } = await startSample();
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
  await user.click(row);
  await screen.findByRole("heading", { name: daily });
  rowOf(daily).focus();
  await user.keyboard("{Delete}");
  expect(screen.getByText(/and its run history/)).toBeTruthy();
  await user.click(button("Delete"));
  await waitFor(() => expect(queryRow(daily)).toBeNull());
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
  expect(button("Create with agent")).toBeTruthy();
  act(goBack);
  act(goBack);
  expect(view().kind).toBe("new");
  act(goForward);
  expect(view().kind).toBe("schedules");
});
const waiting: Schedule = { ...sample, check: { ...sample.check!, approved: false } };
test("a script that waits on an older server says what to update, in the details and the editor", async () => {
  const data = await setup();
  const { user } = renderApp({ source: data.source });
  open();
  const reply = () =>
    act(async () => {
      data.fake.replyTo("schedules.get", result({ schedule: waiting }));
      await flush();
    });
  await reply();
  await user.click(rowOf());
  expect(screen.getByText(oldScriptAdvice)).toBeTruthy();
  await user.click(button("More actions"));
  const copy = await screen.findByRole("menuitem", { name: "Duplicate" });
  expect(copy.getAttribute("aria-disabled")).toBe("true");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await user.click(button("Edit"));
  await reply();
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(oldScriptAdvice)).toBeTruthy();
  expect(data.requests().map((r) => r.method)).toEqual(["schedules.runs"]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  rowOf().focus();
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
  await user.click(rowOf());
  expect(screen.queryByText(/approv|allow/i)).toBeNull();
  await user.click(button("Edit"));
  await reply();
  expect(screen.getByRole("dialog").textContent).not.toMatch(/approv|allow/i);
});
test("Create with agent opens a page that asks what should run, and sends the wish with its intent", async () => {
  const source = createMockSource({
    projects: [project("p1", "Lantern"), project("p2", "Harbour")],
    sessions: [],
  });
  const startSession = vi.spyOn(source, "startSession");
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: "Create with agent" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(view()).toEqual({ kind: "new", automation: true });
  expect(
    await screen.findByRole("heading", { name: "What should run automatically?" }),
  ).toBeTruthy();
  const field = await screen.findByPlaceholderText("Say what to do, and when");
  await waitFor(() => expect(document.activeElement).toBe(field));
  await user.click(await screen.findByRole("combobox", { name: "Folder" }));
  await user.click(await screen.findByRole("option", { name: "Harbour" }));
  await user.type(field, "run the tests at 9");
  act(() => showView({ kind: "new" }));
  expect(screen.getByRole("heading", { name: "What should your agent do?" })).toBeTruthy();
  expect(getMemory().draft).toBe("run the tests at 9");
  act(() => goBack());
  expect(startSession).not.toHaveBeenCalled();
  await user.click(await screen.findByRole("button", { name: "Send" }));
  expect(startSession.mock.lastCall?.[0]).toMatchObject({
    project: "p2",
    text: "Make an automation: run the tests at 9",
  });
});
test("an agent that cannot make automations is named, and one that can takes its place", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  source.listAgents = () =>
    Promise.resolve(
      ok([
        { ...agentWith("a", {}), name: "Pine", tools: false },
        { ...agentWith("b", {}), name: "Oak", tools: true },
      ]),
    );
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: "Create with agent" }));
  expect(await screen.findByText("Pine cannot make automations.")).toBeTruthy();
  await user.type(screen.getByPlaceholderText("Say what to do, and when"), "tidy up");
  const send = () => screen.getByRole("button", { name: "Send" });
  const disabled = () => send().matches("[disabled], [aria-disabled=true]");
  expect(disabled()).toBe(true);
  await user.click(button("Use Oak"));
  expect(screen.queryByText("Pine cannot make automations.")).toBeNull();
  expect(pickedIn(getMemory()).model?.agent).toBe("b");
  expect(getMemory().kept).toEqual({});
  expect(disabled()).toBe(false);
  act(() => showView({ kind: "new" }));
  expect(screen.queryByRole("button", { name: "Use Oak" })).toBeNull();
});
test("the editor keeps unsaved inputs on changes, omits unchanged CRLF text and explains server failures", async () => {
  const { user, fake, reply, requests } = await start();
  await user.click(rowOf());
  expect(screen.getByText(/^Every day at 07:00.* · off$/)).toBeTruthy();
  expect(screen.getByText("Turned off: Timed out")).toBeTruthy();
  await user.click(button("Edit"));
  await reply();
  expect(screen.getByText(/Hidden characters/)).toBeTruthy();
  const field = screen.getByLabelText("Name");
  await user.type(field, "r");
  act(() => fake.changed(1, "e", 1, 2, [summary(2)]));
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  expect(screen.getByDisplayValue(sample.name + "r")).toBe(field);
  await reply();
  expect(screen.queryByRole("button", { name: "Keep my changes" })).toBeNull();
  await user.click(button("Save"));
  expect(requests().find((r) => r.method === "schedules.update")?.params).toEqual({
    id,
    name: sample.name + "r",
    ifUpdatedAt: 2,
  });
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
  expect(requests().find((r) => r.method === "schedules.update")?.params).toEqual({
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
  await data.user.click(rowOf());
  await data.user.click(button("Edit"));
  await data.reply();
  return data;
}
test.each(["create", "update"] as const)(
  "the prompt stops accepting edits until schedules.%s replies",
  async (method) => {
    const { user, fake, requests } = await (method === "create" ? start() : edit());
    if (method === "create") {
      await user.click(rowOf());
      await more(user, "Duplicate");
    }
    const prompt = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Prompt" });
    fireEvent.change(prompt, { target: { value: "Check builds." } });
    await user.click(button("Save"));
    expect(requests().find((r) => r.method === `schedules.${method}`)?.params).toMatchObject({
      prompt: "Check builds.",
    });
    await user.type(prompt, "!");
    const displayed = prompt.value;
    const schedule = {
      ...sample,
      id: method === "create" ? "c".repeat(22) : id,
      prompt: "Check builds.",
    };
    await act(async () => {
      fake.replyTo(`schedules.${method}`, result({ schedule }));
      await flush();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(displayed).toBe(schedule.prompt);
  },
);
test("a change made elsewhere is said, and keeping mine writes only what I touched", async () => {
  const { user, fake, reply, requests } = await edit();
  await user.type(screen.getByLabelText("Name"), "r");
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  await reply(theirs);
  await reply(theirs);
  expect(screen.getByText(/was changed since you opened it/)).toBeTruthy();
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Prompt/ }).value).toBe(
    "Theirs",
  );
  expect(screen.getByLabelText<HTMLInputElement>("Time").value).toBe("08:30");
  await user.click(button("Keep my changes"));
  expect(screen.getByDisplayValue(sample.name + "r")).toBeTruthy();
  await user.click(button("Save"));
  expect(requests().find((r) => r.method === "schedules.update")?.params).toEqual({
    id,
    name: sample.name + "r",
    ifUpdatedAt: 3,
  });
});
test("a clock edit preserves daily timing only for an existing automation", async () => {
  const { user, fake, reply, requests } = await start();
  await user.click(button("New automation"));
  await user.click(await screen.findByRole("menuitem", { name: /^Pick this up tomorrow/ }));
  const dialog = within(await screen.findByRole("dialog"));
  const once = () => dialog.getByLabelText<HTMLInputElement>("Date and time").value;
  const tomorrow = once();
  const prompt = dialog.getByLabelText("Prompt");
  fireEvent.change(prompt, { target: { value: "Every weekday at 8:30, tell me what changed" } });
  fireEvent.change(dialog.getByLabelText("Time"), { target: { value: "10:00" } });
  fireEvent.change(prompt, { target: { value: "Tell me what changed" } });
  expect(once()).toBe(tomorrow);
  await user.click(button("Cancel"));

  await user.click(rowOf());
  await user.click(button("Edit"));
  await reply();
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "10:00" } });
  const hourly: Schedule = {
    ...theirs,
    trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
  };
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  await reply(hourly);
  await reply(hourly);
  await user.click(button("Keep my changes"));
  await user.click(button("Save"));
  expect(requests().find((r) => r.method === "schedules.update")?.params).toEqual({
    id,
    trigger: { kind: "time", time: { ...sample.trigger.time, times: ["10:00"] } },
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
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Prompt/ }).value).toBe(
    "Theirs",
  );
  expect(screen.queryByText(/was changed since/)).toBeNull();
  expect(button("Save").hasAttribute("disabled")).toBe(false);
});
test("a form that nobody touched shows the newer automation without a question", async () => {
  const { fake, reply } = await edit();
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  await reply(theirs);
  await reply(theirs);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Prompt/ }).value).toBe(
    "Theirs",
  );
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
  rowOf().focus();
  await user.keyboard("r");
  await act(async () => fake.replyTo("schedules.runNow", result({ run: run(100) })));
  expect(view()).toMatchObject({ id });
  expect(history().getByText("Starting")).toBeTruthy();
  expect(requests()[0]?.params).toEqual({ id, limit: 50 });
  const runs = Object.keys(outcomes).map((outcome, i) => ({
    ...run(100 - i),
    outcome,
    session: "s",
    reason: "Check complete",
    checkMs: 10,
    checkExit: 0,
    output: outcome === "sent" ? "a".repeat(2048) : "out",
    outputCut: outcome !== "sent",
  }));
  await act(async () => fake.replyTo("schedules.runs", result({ runs, more: true })));
  for (const [word] of Object.values(outcomes))
    expect(
      history().getByRole("button", { name: new RegExp(`^${word} · Check complete`) }),
    ).toBeTruthy();
  const failed = history().getByRole("button", { name: /^Failed · Check complete/ });
  const opened = within(failed.closest("li")!);
  const details = opened.getByRole("button", { name: "Details" });
  expect(details.getAttribute("aria-expanded")).toBe("false");
  await user.click(details);
  expect(opened.getByText(/^Failed · Started by hand · /)).toBeTruthy();
  expect(opened.getByText("Script took 10 ms, exit code 0")).toBeTruthy();
  expect(opened.getByText("Output (shortened)")).toBeTruthy();
  expect(opened.getByText("out")).toBeTruthy();
  const sent = history().getByRole("button", { name: /^Sent · Check complete/ });
  const delivered = within(sent.closest("li")!);
  await user.click(delivered.getByRole("button", { name: "Details" }));
  expect(delivered.getByText(/^Output/).textContent).toBe("Output (preview)");
  const started = screen.getByRole("region", { name: "Runs" }).querySelector("time")!;
  expect(started.getAttribute("title")).toBe(when(runs[0]!.startedAt));
  expect(started.textContent).not.toBe(when(runs[0]!.startedAt));
  await user.click(button("Show more"));
  expect(requests()[0]?.params).toEqual({ id, limit: 50, before: runs.at(-1)!.id });
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [run(1)], more: false })));
  expect(screen.queryByText("Show more")).toBeNull();
  act(() => fake.changed(1, "e", 1, 2, [summary(2)]));
  expect(requests().some((r) => r.method === "schedules.runs")).toBe(true);
});
test("a new run keeps older output open and Show more continues from the oldest run", async () => {
  const { user, fake, requests } = await start();
  await user.click(rowOf());
  const page = (newest: number) => {
    const runs = Array.from({ length: 50 }, (_, i) => ({
      ...run(newest - i),
      reason: `Build ${newest - i}`,
      output: `Log ${newest - i}`,
    }));
    return act(async () => fake.replyTo("schedules.runs", result({ runs, more: true })));
  };
  await page(150);
  await user.click(button("Show more"));
  await page(100);
  await user.click(history().getByText(/Build 76$/));
  const updated = summary(2);
  updated.data.updatedAt = theirs.updatedAt;
  updated.data.lastRun = { outcome: "starting", at: 151 };
  act(() => fake.changed(1, "e", 1, 2, [updated]));
  await act(async () => fake.replyTo("schedules.get", result({ schedule: theirs })));
  await page(151);
  expect(history().getByText(/Build 151$/)).toBeTruthy();
  expect(history().getByText("Log 76").closest("[hidden]")).toBeNull();
  await user.click(button("Show more"));
  expect(requests().find((r) => r.method === "schedules.runs")?.params).toEqual({
    id,
    limit: 50,
    before: run(51).id,
  });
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
test("a new automation explains why the folder needs a commit", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [],
    bases: {
      p1: {
        ...sampleBases(),
        current: { branch: "main", commit: null },
        local: [],
        remote: [],
        default: { kind: "current" },
      },
    },
  });
  const { user } = renderApp({ source });
  open();
  await blank(user);
  await screen.findByText("You can use a worktree after the first commit.");
  expect(screen.getByLabelText("Run in a new worktree").hasAttribute("data-disabled")).toBe(true);
});
test("the worktree choice skips private folders and loads bases for an ordinary folder", async () => {
  const source = createMockSource({
    projects: [{ ...project("private"), withoutFolder: true }],
    sessions: [],
  });
  vi.spyOn(source, "listBases").mockReturnValue(new Promise(() => {}));
  const { user } = renderApp({ source });
  open();
  await blank(user);
  expect(screen.getByLabelText("Run in a new worktree")).toBeTruthy();
  expect(screen.queryByText("Loading worktree bases…")).toBeNull();
  act(() => source.put({ projects: [project("p1")] }));
  expect(await screen.findByText("Loading worktree bases…")).toBeTruthy();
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
  await user.click(button("On days"));
  expect(screen.getByLabelText("Time zone").textContent).toContain(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  expect(screen.getByRole("checkbox", { name: "Fetch first" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(screen.queryByLabelText("Branch hint")).toBeNull();
  await user.click(button("Add a branch hint"));
  await user.type(screen.getByLabelText("Branch hint"), "report");
  await user.click(button("Save"));
  expect(screen.queryByRole("alert")?.textContent).toBeUndefined();
  expect(write).toHaveBeenCalledWith(undefined, "schedules.create", {
    name: "Start work",
    enabled: true,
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
test.each(["offered", "chosen"])("the %s remote respects Fetch first being off", async (choice) => {
  writeSavedSetting("newSession.fetchFirst", false);
  const bases = sampleBases();
  bases.defaults.worktreeByDefault = true;
  bases.default =
    choice === "offered"
      ? { kind: "remote", remote: "origin", branch: "main", fetch: true }
      : { kind: "current" };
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
  if (choice === "chosen") {
    await user.click(screen.getByLabelText("Base"));
    await user.click(await screen.findByRole("option", { name: "origin/main" }));
  }
  const fetch = screen.getByRole("checkbox", { name: "Fetch first" });
  expect(fetch.getAttribute("aria-checked")).toBe("false");
  await user.click(button("Save"));
  expect(write).toHaveBeenCalledWith(
    undefined,
    "schedules.create",
    expect.objectContaining({
      target: expect.objectContaining({
        worktree: { base: { kind: "remote", remote: "origin", branch: "main", fetch: false } },
      }),
    }),
  );
});
test("a sentence sets the days, the time and the name, and what is set by hand stays", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  await blank(user);
  const dialog = within(await screen.findByRole("dialog", { name: "New automation" }));
  const pressed = () =>
    within(dialog.getByRole("group", { name: "Days" }))
      .getAllByRole("button", { pressed: true })
      .map((day) => day.getAttribute("aria-label"));
  const prompt = (value: string) =>
    fireEvent.change(dialog.getByLabelText("Prompt"), { target: { value } });
  const text = "Every weekday at 8:30, tell me what changed";
  prompt(text);
  expect(pressed()).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
  expect(dialog.getByLabelText<HTMLInputElement>("Time").value).toBe("08:30");
  expect(dialog.getByText("from what you wrote")).toBeTruthy();
  expect(dialog.getByLabelText<HTMLInputElement>("Name").placeholder).toBe("Tell me what changed");
  await user.click(button("Friday"));
  expect(dialog.getByText("time from what you wrote")).toBeTruthy();
  prompt(text.replace("8:30", "10:00"));
  expect(pressed()).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday"]);
  expect(dialog.getByLabelText<HTMLInputElement>("Time").value).toBe("10:00");
  await waitFor(() => expect(button("Save").hasAttribute("disabled")).toBe(false));
  await user.click(button("Save"));
  expect(write.mock.lastCall?.[2]).toMatchObject({
    name: "Tell me what changed",
    enabled: true,
    prompt: text.replace("8:30", "10:00"),
    trigger: { time: { days: ["mon", "tue", "wed", "thu"], times: ["10:00"] } },
  });
});
test("editing an hourly prompt keeps the next run until the interval changes", async () => {
  vi.setSystemTime(new Date(2026, 0, 5, 9, 50));
  const user = setupUser();
  const original: Schedule = {
    ...sample,
    enabled: true,
    disabledReason: null,
    nextDueAt: new Date(2026, 0, 5, 10).getTime(),
    trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
  };
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  render(
    <SourceProvider source={source}>
      <TooltipProvider>
        <Editor original={original} save={vi.fn()} disabled={false} />
      </TooltipProvider>
    </SourceProvider>,
  );
  const preview = () => screen.getByText(/^Next: /).textContent;
  expect(preview()).toBe("Next: today, 10:00");
  await user.type(screen.getByLabelText("Prompt"), " again");
  expect(preview()).toBe("Next: today, 10:00");
  await user.click(screen.getByRole("combobox", { name: "How often" }));
  await user.click(await screen.findByRole("option", { name: "Every 2 hours" }));
  expect(preview()).toBe("Next: today, 11:50");
});
test("an interval is chosen in words, and one that the list lacks stays", async () => {
  const save = vi.fn();
  const user = setupUser();
  const original: Schedule = {
    ...sample,
    trigger: { kind: "time", time: { kind: "every", minutes: 45 } },
  };
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  render(
    <SourceProvider source={source}>
      <TooltipProvider>
        <Editor original={original} save={save} disabled={false} />
      </TooltipProvider>
    </SourceProvider>,
  );
  const often = screen.getByRole("combobox", { name: "How often" });
  expect(often.textContent).toContain("Every 45 minutes");
  expect(screen.queryByRole("spinbutton")).toBeNull();
  await user.type(screen.getByLabelText("Prompt"), "Every day at 9:00, look again");
  expect(screen.queryByText(/from what you wrote/)).toBeNull();
  await user.click(often);
  await user.click(await screen.findByRole("option", { name: "Every 2 hours" }));
  await waitFor(() => expect(button("Save").hasAttribute("disabled")).toBe(false));
  await user.click(button("Save"));
  expect(save.mock.lastCall![0].trigger.time).toEqual({ kind: "every", minutes: 120 });
});
test("days are round buttons, times are fields with one more to add, and rare choices stand under More", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  await blank(user);
  const more = button("More");
  const rare = document.getElementById(more.getAttribute("aria-controls")!)!;
  expect(rare.hidden).toBe(true);
  expect(within(rare).getByLabelText("Run a script first")).toBeTruthy();
  await user.type(screen.getByLabelText("Name"), "Start work");
  await user.type(screen.getByLabelText("Prompt"), "Report");
  await user.click(button("On days"));
  for (const day of ["Saturday", "Sunday"]) await user.click(button(day));
  expect(button("Saturday").getAttribute("aria-pressed")).toBe("false");
  expect(button("Monday").getAttribute("aria-pressed")).toBe("true");
  await user.click(button("Add a time"));
  await user.click(button("Add a time"));
  await user.click(button("Remove 10:00"));
  await user.click(button("Every…"));
  await user.click(button("On days"));
  await waitFor(() => expect(button("Save").hasAttribute("disabled")).toBe(false));
  await user.click(button("Save"));
  expect(write.mock.lastCall?.[2]).toMatchObject({
    trigger: {
      time: { days: ["mon", "tue", "wed", "thu", "fri"], times: ["09:00", "11:00"] },
    },
  });
});
test("a problem under More opens it", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const { user } = renderApp({ source });
  open();
  await blank(user);
  await user.type(screen.getByLabelText("Name"), "Start work");
  await user.type(screen.getByLabelText("Prompt"), "Report");
  await user.click(button("More"));
  await user.click(screen.getByRole("switch", { name: "Run a script first" }));
  await user.click(button("More"));
  expect(button("More").getAttribute("aria-expanded")).toBe("false");
  await waitFor(() => expect(button("Save").hasAttribute("disabled")).toBe(false));
  await user.click(button("Save"));
  expect(button("More").getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("alert").textContent).toMatch(/^Check script must be/);
});
test("one more time is an hour later, and never one that is there", () => {
  expect(anotherTime(["07:30"])).toBe("08:30");
  expect(anotherTime(["23:15"])).toBe("00:00");
  expect(anotherTime(["09:00", "08:00"])).toBe("00:00");
  expect(anotherTime([""])).toBe("01:00");
});
test("the first automation stands beside the list without being opened, and later the last one opened", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
  const other = "c".repeat(22);
  const { source, fake } = await setup([summary(), summary(1, other)]);
  const { user } = renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    fake.replyTo("schedules.get", result({ schedule: { ...sample, id: other, name: "Nightly" } }));
    await flush();
  });
  const beside = () => document.querySelector<HTMLElement>('[data-column="preview"]');
  expect(beside()?.querySelector("h2")?.textContent).toBe(sample.name);
  expect(rowOf().getAttribute("aria-current")).toBe("true");
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
  await user.click(rowOf("Nightly"));
  expect(beside()).toBeNull();
  await user.keyboard("{Escape}");
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
  expect(beside()?.querySelector("h2")?.textContent).toBe("Nightly");
  vi.restoreAllMocks();
});
test("retrying an initial detail read from the list also restores the open page", async () => {
  const { source, fake } = await setup();
  const { user } = renderApp({ source });
  act(() => showView({ kind: "schedules", machine: "local", id }));
  await act(async () =>
    fake.replyTo("schedules.get", { outcome: "error", code: "busy", message: "Try later" }),
  );
  expect(screen.getByText("Automation unavailable")).toBeTruthy();
  await user.click(within(screen.getByRole("list", { name: /Automations/ })).getByText("Retry"));
  await act(async () => fake.replyTo("schedules.get", result({ schedule: sample })));
  expect(screen.getByRole("region", { name: "Prompt" }).textContent).toContain("changes");
});
test("a row menu stays closed after a change elsewhere", async () => {
  const { user, fake, reply } = await start();
  await user.pointer({ keys: "[MouseRight]", target: rowOf() });
  await screen.findByRole("menu");
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  expect(screen.queryByRole("menu")).toBeNull();
  await reply(theirs);
  expect(screen.queryByRole("menu")).toBeNull();
});
test("a failed refresh hides the old prompt and actions until retry", async () => {
  const { user, fake, reply } = await start();
  await user.click(rowOf());
  expect(screen.getByRole("region", { name: "Prompt" }).textContent).toContain("changes");
  act(() => fake.changed(1, "e", 1, 2, [newer(2)]));
  await act(async () =>
    fake.replyTo("schedules.get", { outcome: "error", code: "busy", message: "Try later" }),
  );
  expect(screen.queryByRole("region", { name: "Prompt" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  expect(queryRow()).toBeNull();
  await user.click(within(screen.getByRole("list", { name: /Automations/ })).getByText("Retry"));
  await reply(theirs);
  expect(screen.getByRole("region", { name: "Prompt" }).textContent).toBe("Theirs");
  expect(button("Run now")).toBeTruthy();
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
  await user.click(rowOf());
  await act(async () => fake.replyTo("schedules.runs", { outcome: "failure", reason: "timeout" }));
  await user.click(button("Retry"));
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [], more: false })));
  expect(history().getByText("No runs yet")).toBeTruthy();
});
test("an agent schedule stays in its creator's project and the server chooses permissions", async () => {
  const source = createMockSource({
    projects: [project("p1"), project("p2")],
    sessions: [session("s"), session("other", { project: "p2" })],
  });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: /^Daily project check, / }));
  await user.click(button("Edit"));
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(await dialog.findByText("New session"));
  expect(dialog.queryByLabelText("Permission mode")).toBeNull();
  expect(dialog.getByText(/lower of the saved cap/)).toBeTruthy();
  await user.click(dialog.getByLabelText("Folder"));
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
async function editTarget(target: Schedule["target"], capabilities = {}) {
  const bases = sampleBases();
  bases.remote.push({ remote: "origin", branch: "release" });
  const source = createMockSource(
    {
      projects: [project("p1"), project("p2")],
      sessions: ["s", "other"].map((id) => session(id, { agent: "claudecode" })),
      bases: { p1: bases },
    },
    {
      agents: [
        { ...agentWith("claudecode", capabilities), modes: [{ mode: "ask", enforcedBy: "agent" }] },
      ],
    },
  );
  const store = source.schedules!;
  const { schedule } = await store.write(undefined, "schedules.create", {
    name: sample.name,
    prompt: sample.prompt,
    enabled: true,
    trigger: sample.trigger,
    target,
  });
  const row = () => store.snapshot().rows.get(schedule.id)!;
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: /^Review builds, / }));
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  async function keep(next: Schedule["target"]) {
    await act(async () => {
      await store.write(row(), "schedules.update", { id: schedule.id, target: next });
    });
    await user.click(await screen.findByRole("button", { name: "Keep my changes" }));
    await user.click(button("Save"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return (await store.get(row(), new AbortController().signal)).target;
  }
  return { user, keep, source };
}

test("keeping permissions preserves Ultracode and the folder chosen elsewhere", async () => {
  const target = { kind: "new", project: "p1", agent: "claudecode", ultracode: true } as const;
  const { user, keep } = await editTarget({ ...target, mode: "ask" });
  await user.click(await screen.findByRole("combobox", { name: "Permissions" }));
  await user.click(await screen.findByRole("option", { name: "Default" }));
  const latest = { ...target, project: "p2" };
  expect(await keep({ ...latest, mode: "ask" })).toEqual(latest);
});

test("keeping Fetch first saves the branch chosen elsewhere", async () => {
  const base = { kind: "remote", remote: "origin", branch: "main", fetch: true } as const;
  const target = { kind: "new", project: "p1", agent: "claudecode", worktree: { base } } as const;
  const { user, keep } = await editTarget(target);
  await user.click(await screen.findByRole("checkbox", { name: "Fetch first" }));
  const release = { ...base, branch: "release" };
  expect(await keep({ ...target, worktree: { base: release } })).toEqual({
    ...target,
    worktree: { base: { ...release, fetch: false } },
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
  const user = setupUser();
  render(
    <SourceProvider source={source}>
      <TooltipProvider>
        <Editor original={original} save={save} disabled={false} />
      </TooltipProvider>
    </SourceProvider>,
  );
  const combobox = (name: string) => screen.getByRole("combobox", { name });
  const picker = () => screen.getByRole("button", { name: /^Agent and model, / });
  const effort = () => screen.getByRole("button", { name: /^Effort, / });
  await waitFor(() => expect(picker().textContent).toBe("Opus"));
  await waitFor(() => expect(button("Save").hasAttribute("disabled")).toBe(false));
  await user.click(button("Save"));
  expect(save.mock.lastCall![0].target).toEqual(original.target);
  await user.click(combobox("Permissions"));
  await user.click(await screen.findByRole("option", { name: "Default" }));
  await user.click(effort());
  effort().focus();
  await user.keyboard("{ArrowLeft}");
  expect(effort().textContent).toBe("Low");
  await user.keyboard("{Escape}");
  await user.click(button("Save"));
  expect(save.mock.lastCall![0].target).toMatchObject({ model: "opus", thinkingLevel: "low" });
  await user.click(effort());
  effort().focus();
  await user.keyboard("{ArrowRight}");
  expect(effort().textContent).toBe("High");
  await user.keyboard("{Escape}");
  await user.click(button("Save"));
  expect(save.mock.lastCall![0].target).toMatchObject({ model: "opus", thinkingLevel: "high" });
});
const intoSession = (delivery?: "queue" | "steer" | "fresh") =>
  ({ kind: "self", session: "s", ...(delivery && { delivery }) }) as const;
const group = (name: string) => within(screen.getByRole("group", { name }));
const pick = (user: ReturnType<typeof setupUser>, name: string, choice: string) =>
  user.click(group(name).getByRole("button", { name: choice }));
const chosen = (name: string) =>
  group(name)
    .getAllByRole("button")
    .find((each) => each.getAttribute("aria-pressed") === "true")?.textContent;
const working = "While the agent works";
async function editDelivery(target: Schedule["target"], features = ["schedule-delivery"]) {
  const data = await setup(undefined, false, features);
  const { user } = renderApp({ source: data.source });
  open();
  const reply = (schedule: Schedule = { ...sample, target }) =>
    act(async () => {
      data.fake.replyTo("schedules.get", result({ schedule }));
      await flush();
    });
  await reply();
  await user.click(rowOf());
  const sent = (method = "schedules.update") =>
    data.requests().find((r) => r.method === method)?.params;
  const edit = async () => {
    await user.click(button("Edit"));
    await reply();
  };
  return { ...data, user, reply, sent, edit };
}

test.each([
  { from: undefined, each: "Goes on", while: "Join in", sends: "steer" },
  { from: undefined, each: "Starts fresh", while: undefined, sends: "fresh" },
  { from: "steer", each: "Goes on", while: "Wait", sends: "queue" },
  { from: "fresh", each: "Goes on", while: "Wait", sends: "queue" },
  { from: "fresh", each: "Goes on", while: "Join in", sends: "steer" },
] as const)("from $from, $each and $while send $sends", async (choice) => {
  const { user, sent, edit } = await editDelivery(intoSession(choice.from));
  await edit();
  expect(chosen("Runs as")).toBe("One session");
  await pick(user, "Each run", choice.each);
  if (choice.while) await pick(user, working, choice.while);
  await user.click(button("Save"));
  expect(sent()).toEqual({ id, target: intoSession(choice.sends), ifUpdatedAt: 2 });
});

test.each([false, true])(
  "an automation keeps its session title when the agent is off (folder override %s)",
  async (folder) => {
    const { source, user } = await editTarget(intoSession());
    await act(async () => {
      if (folder)
        await source.setProjectChoices("p1", {
          agentOverride: { agent: "claudecode", enabled: false },
        });
      else await source.updateSettings({ agentPreferences: { claudecode: { off: true } } });
    });
    const field = screen.getByRole("combobox", { name: "Session" });
    expect(field.textContent).toContain("Session s");
    await user.click(field);
    const saved = await screen.findByRole("option", { name: /^Session s/ });
    expect(saved.getAttribute("aria-disabled") === "true").toBe(folder);
    const other = screen.queryByRole("option", { name: "Session other" });
    if (folder) expect(other).toBeNull();
    else {
      await user.click(other!);
      expect(field.textContent).toContain("Session other");
    }
  },
);

test("starting fresh takes the second line away, and going on brings back what it held", async () => {
  const { user, edit } = await editDelivery(intoSession());
  await edit();
  expect(chosen("Each run")).toBe("Goes on");
  expect(chosen(working)).toBe("Wait");
  expect(screen.getByText("The agent remembers the runs before.")).toBeTruthy();
  expect(screen.getByText("Sent when the agent has finished.")).toBeTruthy();
  await pick(user, working, "Join in");
  expect(screen.getByText(/except while it waits for your answer/)).toBeTruthy();
  await pick(user, "Each run", "Starts fresh");
  expect(screen.queryByRole("group", { name: working })).toBeNull();
  expect(screen.getByText(/without the earlier conversation/)).toBeTruthy();
  await pick(user, "Each run", "Goes on");
  expect(chosen(working)).toBe("Join in");
});

test("a new automation that waits says nothing about it", async () => {
  const { user, sent } = await editDelivery(intoSession());
  await more(user, "Duplicate");
  await screen.findByRole("dialog", { name: "New automation" });
  await pick(user, working, "Join in");
  await pick(user, working, "Wait");
  await user.click(button("Save"));
  expect(sent("schedules.create")).toMatchObject({ prompt: sample.prompt });
  expect(Reflect.get(Object(sent("schedules.create")), "target")).toEqual(intoSession());
});

test("another name alone sends no target", async () => {
  const { user, sent, edit } = await editDelivery(intoSession("fresh"));
  await edit();
  await user.type(screen.getByLabelText("Name"), "r");
  await user.click(button("Save"));
  expect(sent()).toEqual({ id, name: sample.name + "r", ifUpdatedAt: 2 });
});

test("a copy keeps how it reaches the session, and the details say it", async () => {
  const { user, sent } = await editDelivery(intoSession("steer"));
  const runsAs = screen.getByRole("heading", { name: "Runs as" }).parentElement!;
  expect(runsAs.textContent).toMatch(/Goes on in .* and joins the running turn/);
  await more(user, "Duplicate");
  await screen.findByRole("dialog", { name: "New automation" });
  expect(chosen(working)).toBe("Join in");
  await user.click(button("Save"));
  expect(sent("schedules.create")).toMatchObject({ target: intoSession("steer") });
});

test("an older server gets and shows none of these choices", async () => {
  const { user, sent, edit } = await editDelivery(intoSession(), []);
  expect(screen.getByText(/^Goes on in/)).toBeTruthy();
  await edit();
  expect(chosen("Runs as")).toBe("One session");
  for (const name of ["Each run", working])
    expect(screen.queryByRole("group", { name })).toBeNull();
  await user.type(screen.getByLabelText("Name"), "r");
  await user.click(button("Save"));
  expect(sent()).toEqual({ id, name: sample.name + "r", ifUpdatedAt: 2 });
});

test("an agent that takes no messages in a turn is named, and joining can still be chosen", async () => {
  const { user, keep } = await editTarget(intoSession());
  const note =
    "claudecode takes no messages while it works, so this one waits until it has finished.";
  await screen.findByRole("group", { name: working });
  expect(screen.queryByText(note)).toBeNull();
  await pick(user, working, "Join in");
  expect(await screen.findByText(note)).toBeTruthy();
  expect(await keep({ kind: "self", session: "other" })).toEqual({
    kind: "self",
    session: "other",
    delivery: "steer",
  });
});

test("keeping another session keeps the way that was chosen elsewhere", async () => {
  const { user, keep } = await editTarget(intoSession(), { steer: true });
  await user.click(await screen.findByRole("combobox", { name: "Session" }));
  await user.click(await screen.findByRole("option", { name: /other/ }));
  expect(await keep(intoSession("fresh"))).toEqual({
    kind: "self",
    session: "other",
    delivery: "fresh",
  });
});

test("delete sends at once when asking first is turned off", async () => {
  writeSavedSetting("ask.deleteAutomation", false);
  const { user, requests } = await start();
  rowOf().focus();
  await user.keyboard("{Delete}");
  expect(screen.queryByRole("dialog", { name: "Delete automation" })).toBeNull();
  expect(requests()).toMatchObject([{ method: "schedules.delete", params: { id } }]);
});
test("a run that started a session shows how that session is doing or ended, once it is known", async () => {
  const { fake, user } = await start();
  await user.click(rowOf());
  const started = { ...run(100), outcome: "started" as const, session: "s" };
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [started], more: false })));
  expect(history().getByRole("button", { name: /^Started · / })).toBeTruthy();
  const states = [
    ["working", "Working"],
    ["needs-you", "Needs you"],
    ["done", "Done"],
    ["error", "Failed"],
    ["stopped", "Stopped"],
  ] as const;
  for (const [index, [state, label]] of states.entries()) {
    const seq = index + 2;
    act(() =>
      fake.changed(1, "e", seq - 1, seq, [
        sessionEntity("s", seq, {
          schedule: id,
          state,
          ...(state === "needs-you" && { request: { kind: "command", id: "q" } }),
        }),
      ]),
    );
    await waitFor(() =>
      expect(history().getByRole("button", { name: new RegExp(`^${label} · `) })).toBeTruthy(),
    );
    expect(history().queryByRole("button", { name: /^Started · / })).toBeNull();
  }
});

test("a message queued in a busy session says Sent in the list and history", async () => {
  const now = Date.now();
  const row = summary(1);
  row.data.lastRun = { outcome: "sent", at: now - 2 * 3_600_000 };
  const { source, fake } = await setup([row]);
  fake.changed(1, "e", 1, 2, [
    sessionEntity("s", 2, { state: "working", queue: { count: 1, version: 1 } }),
    sessionEntity("previous", 2, { schedule: id, state: "working" }),
  ]);
  const { user } = renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    await flush();
  });
  expect(rowOf().getAttribute("aria-label")).toContain("Working");
  expect(rowOf().getAttribute("aria-label")).toContain("Sent 2h ago");
  expect(screen.getByText("Sent 2h ago").title).toBe(when(now - 2 * 3_600_000));
  await user.click(rowOf());
  const sent = { ...run(row.data.lastRun.at), outcome: "sent" as const, session: "s" };
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [sent], more: false })));
  expect(history().getByRole("button", { name: /^Sent · / })).toBeTruthy();
});

test("only the empty Automations page centres its header with the templates", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  renderApp({ source, width: 3840 });
  open();
  await screen.findByText(/^No automations on .* yet$/);
  const title = () => document.querySelector("[data-page-title]")!;
  expect(title().closest(".basis-280")).toBeTruthy();
  act(() => showView({ kind: "new" }));
  expect(title().closest(".basis-280")).toBeNull();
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
  expect(dialog.getByText("Off")).toBeTruthy();
  const on = dialog.getByRole("switch", { name: "Run on schedule" });
  expect(on.getAttribute("aria-checked")).toBe("false");
  expect(dialog.queryByText(/^Next: /)).toBeNull();
  await user.click(on);
  expect(dialog.getByText("On")).toBeTruthy();
  expect(on.getAttribute("aria-checked")).toBe("true");
  expect(dialog.getByText(/^Next: .*08:30$/)).toBeTruthy();
  await user.click(on);
  expect(dialog.getByText("Off")).toBeTruthy();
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
  expect(await screen.findByRole("button", { name: /^Morning briefing, / })).toHaveProperty(
    "ariaCurrent",
    "true",
  );
  expect(await screen.findByRole("heading", { name: "Morning briefing" })).toBeTruthy();
  const [row] = source.schedules!.snapshot().rows.values();
  act(() =>
    source.schedules!.apply([
      { kind: "schedule", id: row!.id, seq: row!.seq + 1, data: { removed: true } },
    ]),
  );
  expect(screen.getByRole("heading", { name: "This automation was deleted" })).toBeTruthy();
  await user.click(button("Show list"));
  expect(screen.getByText(/^No automations on .* yet$/)).toBeTruthy();
});

const writtenAutomation = "Every Friday at 7pm, count the birds";
async function writeAndClose() {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const { user } = renderApp({ source });
  open();
  await screen.findByText(/^No automations on .* yet$/);
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Prompt" });
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await blank(user);
  fireEvent.change(field(), { target: { value: writtenAutomation } });
  await user.type(screen.getByLabelText("Name"), "Birds");
  await user.keyboard("{Escape}");
  await closed();
  return { user, closed, prompt: () => field().value };
}
test("what was written in a new automation is there again after the form closed, and not in a template", async () => {
  const { user, closed, prompt } = await writeAndClose();
  await user.click(button(/^Morning briefing/));
  expect(prompt()).not.toContain("birds");
  await user.keyboard("{Escape}");
  await closed();
  await blank(user);
  expect(prompt()).toBe(writtenAutomation);
  expect(screen.getByLabelText("Name")).toHaveProperty("value", "Birds");
});
test.each(["Cancel", "Save"])("%s ends what was written in a new automation", async (end) => {
  const { user, closed, prompt } = await writeAndClose();
  await blank(user);
  expect(prompt()).toBe(writtenAutomation);
  await user.click(button(end));
  await closed();
  await blank(user);
  expect(prompt()).toBe("");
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
  expect(rowOf()).toBeTruthy();
  const choose = async (name: string) => {
    await user.click(screen.getByRole("combobox", { name: "Show" }));
    await user.click(await screen.findByRole("option", { name }));
  };
  await choose("Last run failed");
  expect(queryRow()).toBeNull();
  expect(rowOf("Nightly").dataset["tone"]).toBe("failed");
  await choose("All");
  await user.type(screen.getByRole("searchbox", { name: "Search automations" }), "zzz");
  expect(screen.getByText("No automations match “zzz”.")).toBeTruthy();
});

async function twoAutomations() {
  const other = "b".repeat(22);
  const { source, fake } = await setup([summary(), summary(1, other)]);
  const { user } = renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    fake.replyTo("schedules.get", result({ schedule: { ...sample, id: other, name: "Nightly" } }));
    await flush();
  });
  return { user, fake };
}
test("another copy can be edited but not saved while the first copy is saving", async () => {
  const { user, fake } = await twoAutomations();
  await user.click(rowOf());
  await more(user, "Duplicate");
  await user.click(button("Save"));
  await user.keyboard("{Escape}");
  await user.click(rowOf("Nightly"));
  await more(user, "Duplicate");
  const name = screen.getByLabelText("Name");
  expect(button("Save")).toHaveProperty("disabled", true);
  await user.type(name, "!");
  expect(name).toHaveProperty("value", "Nightly (copy)!");
  const copy = { ...sample, id: "c".repeat(22), name: "Review builds (copy)" };
  await act(async () => {
    fake.replyTo("schedules.create", result({ schedule: copy }));
    await flush();
  });
  expect(button("Save")).toHaveProperty("disabled", false);
  expect(screen.getByLabelText("Name")).toBe(name);
});
test("Duplicate opens the form with a switched off copy, and only Save makes it", async () => {
  const { user, fake, reply, requests } = await start();
  await user.click(rowOf());
  await more(user, "Duplicate");
  const dialog = within(await screen.findByRole("dialog", { name: "New automation" }));
  expect(dialog.getByLabelText("Name")).toHaveProperty("value", "Review builds (copy)");
  expect(dialog.getByRole("switch", { name: "Run on schedule", checked: false })).toBeTruthy();
  expect(requests().some((r) => r.method === "schedules.create")).toBe(false);
  await user.click(dialog.getByRole("button", { name: "Save" }));
  const create = requests().find((r) => r.method === "schedules.create")!;
  expect(create.params).toEqual({
    name: "Review builds (copy)",
    enabled: false,
    prompt: sample.prompt,
    trigger: sample.trigger,
    target: sample.target,
    script: sample.check!.script,
  });
  const copy = { ...sample, id: "c".repeat(22), name: "Review builds (copy)" };
  await act(async () => {
    fake.replyTo("schedules.create", result({ schedule: copy }));
    fake.changed(1, "e", 1, 2, [summary(2, copy.id)]);
    await flush();
  });
  if (requests().some((r) => r.method === "schedules.get")) await reply(copy);
  await waitFor(() => expect(view()).toMatchObject({ id: copy.id }));
  expect(await screen.findByRole("heading", { name: copy.name })).toBeTruthy();
  act(() =>
    fake.changed(1, "e", 2, 3, [
      { kind: "schedule", id: copy.id, seq: 3, data: { removed: true } },
    ]),
  );
  expect(screen.getByRole("heading", { name: "This automation was deleted" })).toBeTruthy();
  await user.click(button("Show list"));
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
});
test("a right click offers what the details offer under More actions", async () => {
  const { user, requests } = await start();
  await user.pointer({ keys: "[MouseRight]", target: rowOf() });
  const names = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(rowOf()));
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
  await user.click(rowOf());
  await user.click(button("More actions"));
  expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(names);
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  await screen.findByRole("dialog", { name: "Delete automation" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("More actions")));
  expect(requests().some((r) => r.method === "schedules.delete")).toBe(false);
});
test("the arrow keys move in the list, and back and forward go through the chosen ones", async () => {
  const { user } = await twoAutomations();
  rowOf().focus();
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(rowOf("Nightly"));
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("heading", { name: "Nightly" })).toBeTruthy();
  await user.click(rowOf());
  act(goBack);
  expect(screen.getByRole("heading", { name: "Nightly" })).toBeTruthy();
  act(goForward);
  expect(screen.getByRole("heading", { name: sample.name })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
});
test("the details say what it does, and a script opens in full with hidden characters marked", async () => {
  const { user } = await start();
  await user.click(rowOf());
  expect(screen.getByRole("region", { name: "Prompt" }).textContent).toContain("changes");
  for (const fact of ["Runs as", "Model", "Runs on", "Made by", "Script first"])
    expect(screen.getByRole("heading", { name: fact })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Worktree" })).toBeNull();
  expect(screen.queryByText("Show all")).toBeNull();
  await user.click(button("Show the script"));
  const dialog = await screen.findByRole("dialog", { name: "Script first" });
  expect(within(dialog).getByText("Hidden characters are marked.")).toBeTruthy();
  expect(dialog.textContent).toContain("exit 1");
  expect(within(dialog).queryByRole("textbox")).toBeNull();
});
test("a long prompt shows its first lines until all of it is asked for", async () => {
  const data = await setup();
  const { user } = renderApp({ source: data.source });
  open();
  await act(async () => {
    const prompt = Array.from({ length: 30 }, (_, i) => `Line ${i}`).join("\n");
    data.fake.replyTo("schedules.get", result({ schedule: { ...sample, prompt } }));
    await flush();
  });
  await user.click(rowOf());
  await user.click(button("Show all"));
  expect(button("Show less").getAttribute("aria-expanded")).toBe("true");
});
test("a link to an automation that is gone says so", async () => {
  const { user } = await start();
  act(() => showView({ kind: "schedules", machine: "local", id: "z".repeat(22) }));
  expect(screen.getByRole("heading", { name: "This automation was deleted" })).toBeTruthy();
  await user.click(button("Show list"));
  expect(view()).toEqual({ kind: "schedules", machine: "local" });
});
test("while disconnected the list and the details last read stay, without buttons that write", async () => {
  const { user, fake, requests } = await start();
  await user.click(rowOf());
  await act(async () => fake.replyTo("schedules.runs", result({ runs: [run(5)], more: false })));
  const asked = requests().length;
  act(() => fake.setState({ state: "not-running", connectedBefore: true, ...onLocal }));
  expect(screen.getByText(/Showing the last list read/)).toBeTruthy();
  expect(rowOf()).toBeTruthy();
  expect(screen.getByRole("region", { name: "Prompt" }).textContent).toContain("changes");
  expect(history().getByText("Starting")).toBeTruthy();
  for (const name of ["Run now", "Edit", "More actions", "New automation"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  rowOf().focus();
  await user.keyboard("r{Delete}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests()).toHaveLength(asked);
});

test("where the list is alone, one button beside the search creates, and an open automation has none", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(344);
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const { user } = renderApp({ source });
  open();
  const row = await screen.findByRole("button", { name: /^Daily project check, / });
  expect(screen.queryByRole("button", { name: "Create with agent" })).toBeNull();
  const creator = button("New automation");
  expect(creator.parentElement!.contains(screen.getByLabelText("Search automations"))).toBe(true);
  await blank(user);
  await screen.findByRole("dialog", { name: "New automation" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("New automation")));
  await user.click(row);
  await screen.findByRole("heading", { name: "Daily project check" });
  expect(screen.queryByRole("button", { name: "New automation" })).toBeNull();
  await user.click(button("Show list"));
  await user.click(button("New automation"));
  await user.click(await screen.findByRole("menuitem", { name: "Create with agent" }));
  expect(view()).toMatchObject({ kind: "new", automation: true });
});
