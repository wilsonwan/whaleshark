import { chooseSpeechMachine } from "../dictation/place";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { draftFor } from "../composer/drafts";
import { currentView, getHistory, showView } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import type { Agent, Bases, Model, SessionSource } from "../sessions/data";
import { sampleModels as mockModels } from "../sessions/mock";
import { sampleBases } from "../sessions/mock-worktrees";
import { ok, type Outcome } from "../sessions/project-actions";
import { agentWith, allCapabilities, deferred, sampleModels } from "../test/agents";
import { renderApp } from "../test/app";
import {
  chooseMode,
  chooseModel,
  closePicker,
  effort,
  effortSlider,
  modeButton,
  modelRows,
  openPicker,
  pickerName,
} from "../test/composer-picker";
import { machinesConnected } from "../test/connections";
import { getMemory } from "./memory";

const build = "000000000001";
const picker = (name: string) => screen.getByRole("combobox", { name });
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
const write = (value: string) => fireEvent.change(message(), { target: { value } });
const view = () => currentView(getHistory());

async function sample() {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const here = workspace.source.forMachine!("local");
  const there = workspace.source.forMachine!(build);
  async function choose(name: string, option: RegExp) {
    await user.click(picker(name));
    await user.click(await screen.findByRole("option", { name: option }));
  }
  async function chooseEffort(name: string) {
    await openPicker(user);
    effortSlider()!.focus();
    await user.keyboard("{End}");
    expect(effort()).toBe(name);
    await closePicker(user);
  }
  async function expectChoices(choices: { mode: string; model: string; effort: string | null }) {
    const dialog = await openPicker(user);
    expect(modeButton()!.title).toBe(choices.mode);
    expect(
      (await dialog.findByRole("button", { name: new RegExp("^" + choices.model) })).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(effort() ?? null).toBe(choices.effort);
    await closePicker(user);
  }
  return {
    chooseEffort,
    expectChoices,
    workspace,
    here,
    there,
    user,
    choose,
    remote: () => choose("Connection", /^build-linux/),
    local: () => choose("Connection", /^workstation/),
  };
}

test("the remembered project selects a machine until a person chooses one, then each keeps its own project and agent options", async () => {
  const { local, remote, choose } = await sample();
  act(() => showView({ kind: "session", id: build + "/s01" }));
  act(() => showView({ kind: "new" }));
  expect(picker("Connection").textContent).toBe("build-linux");
  expect(picker("Project").textContent).toContain("whaleshark");
  await choose("Project", /^api-gateway/);
  await local();
  await choose("Project", /^whaleshark/);
  write("local only");
  act(() => showView({ kind: "session", id: build + "/s02" }));
  act(() => showView({ kind: "new" }));
  expect(picker("Connection").textContent).toContain("workstation");
  expect(message().value).toBe("local only");
  await remote();
  expect(picker("Project").textContent).toContain("api-gateway");
});

test("model, permission and base choices are restored only when still offered on that machine", async () => {
  const { local, remote, choose, there, user, chooseEffort, expectChoices } = await sample();
  await remote();
  await chooseMode(user, "Ask for everything");
  await chooseModel(user, /^Sample large/);
  await chooseEffort("High");
  fireEvent.click(screen.getByRole("checkbox", { name: "Worktree" }));
  await choose("Base", /^release$/);
  write("remote only");
  await local();
  expect(message().value).toBe("");
  await expectChoices({ mode: "Ask for everything", model: "Sample large", effort: "High" });
  expect(screen.getByRole("checkbox", { name: "Worktree" }).getAttribute("aria-checked")).toBe(
    "false",
  );
  await remote();
  await expectChoices({ mode: "Ask for everything", model: "Sample large", effort: "High" });
  expect(picker("Base").textContent).toBe("release");
  expect(message().value).toBe("remote only");
  await local();
  vi.spyOn(there, "listModels").mockResolvedValue(ok([]));
  const next = sampleBases();
  next.local = [];
  vi.spyOn(there, "listBases").mockResolvedValue(ok(next));
  await remote();
  await waitFor(() => expect(pickerName()).toBe("Agent and model, Sample agent Sample agent"));
  await openPicker(user);
  expect(modelRows().map((row) => row.text)).toEqual(["Agent's default"]);
  expect(effortSlider()).toBeNull();
  await closePicker(user);
  expect(picker("Base").textContent).toBe("origin/main");
});

test("a picked model and level go along to another connection that has them, and a line says when one does not", async () => {
  const { local, remote, there, user, chooseEffort, expectChoices } = await sample();
  await local();
  await chooseModel(user, /^Sample large/);
  await chooseEffort("High");
  await remote();
  await expectChoices({ mode: "Full access", model: "Sample large", effort: "High" });
  expect(screen.queryByText(/is not on/)).toBeNull();
  await local();
  vi.spyOn(there, "listModels").mockResolvedValue(
    ok(mockModels["sample-ready"]!.filter((model) => model.id !== "sample-large")),
  );
  await remote();
  expect(
    await screen.findByText("Sample large is not on build-linux; using Sample agent."),
  ).toBeTruthy();
  await chooseModel(user, /^Sample small/);
  expect(screen.queryByText(/is not on build-linux/)).toBeNull();
});

test("a picked permission mode goes along to another connection, or its strictest mode with a line", async () => {
  const { local, remote, there, user, expectChoices } = await sample();
  await local();
  await chooseMode(user, "Ask for everything");
  await remote();
  await expectChoices({ mode: "Ask for everything", model: "Sample large", effort: "Not set" });
  expect(screen.queryByText(/is not offered/)).toBeNull();
  await local();
  vi.spyOn(there, "listAgents").mockResolvedValue(
    ok([
      {
        ...agentWith("sample-ready", allCapabilities),
        name: "Sample agent",
        modes: [
          { mode: "accept-edits", enforcedBy: "agent" },
          { mode: "full-access", enforcedBy: "agent" },
        ],
      },
    ]),
  );
  await remote();
  expect(
    await screen.findByText(
      "Ask for everything is not offered by Sample agent on build-linux; using Accept edits.",
    ),
  ).toBeTruthy();
  await expectChoices({ mode: "Accept edits", model: "Sample large", effort: "Not set" });
});

test("late setup, model, agent and base listings cannot repopulate an abandoned visit", async () => {
  const { local, remote, there, here } = await sample();
  const agent = agentWith("sample-ready", allCapabilities);
  const models = deferred<Outcome<readonly Model[]>>();
  const bases = deferred<Outcome<Bases>>();
  const agents = deferred<Outcome<readonly Agent[]>>();
  const setups = deferred<Awaited<ReturnType<SessionSource["setupRuns"]>>>();
  vi.spyOn(there, "setupRuns").mockReturnValueOnce(setups.promise);
  const list = vi
    .spyOn(there, "listAgents")
    .mockResolvedValueOnce(ok([agent]))
    .mockReturnValueOnce(agents.promise);
  vi.spyOn(there, "listModels").mockReturnValueOnce(models.promise);
  vi.spyOn(there, "listBases").mockReturnValueOnce(bases.promise);
  const start = vi.spyOn(here, "startSession");
  await remote();
  write("build");
  expect(send().disabled).toBe(true);
  expect(there.listModels).toHaveBeenCalledWith("sample-ready");
  await local();
  expect(pickerName()).toContain("Sample agent");
  await remote();
  expect(list).toHaveBeenCalledTimes(2);
  expect(send().disabled).toBe(true);
  await local();
  const stale = sampleBases();
  stale.defaults.worktreeByDefault = true;
  await act(async () => {
    models.resolve(ok(sampleModels));
    bases.resolve(ok(stale));
    agents.resolve(ok([{ ...agent, name: "Stale agent" }]));
    setups.resolve({ ok: false, failure: { message: "Stale setup" } });
  });
  expect(message().value).toBe("");
  expect(start).not.toHaveBeenCalled();
  await remote();
  expect(pickerName()).toBe("Agent and model, Sample agent Sample large");
  expect(screen.queryByText("Stale setup")).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Base" })).toBeNull();
  expect(message().value).toBe("build");
  expect(send().disabled).toBe(false);
});

test("audio and text stay on the selected machine when dictation is interrupted by a switch", async () => {
  chooseSpeechMachine(build);
  const { workspace, user, remote, local } = await sample();
  const here = vi.spyOn(workspace.tools.get("local")!.dictation, "begin");
  const voice = workspace.tools.get(build)!.dictation;
  const begin = vi.spyOn(voice, "begin"),
    cancel = vi.spyOn(voice, "cancel");
  await remote();
  write("before");
  await user.click(screen.getByRole("button", { name: "Dictate" }));
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(begin.mock.calls[0]?.[1]).toEqual({
    agent: "sample-ready",
    project: picker("Project").textContent!.split(" · ")[0],
    engine: "local",
  });
  expect(send().disabled).toBe(true);
  await local();
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  expect(message().value).toBe("");
  expect(here).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Dictate" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
});

test.each(["started", "not-sent", "occupied", "not-started", "waiting"] as const)(
  "a remote %s result acts only on the whole project and the right drafts",
  async (outcome) => {
    const { there, here, remote, local } = await sample();
    const original = vi.spyOn(here, "startSession");
    const session = build + "/s01";
    const failure = { message: "Declined" };
    const start = vi
      .spyOn(there, "startSession")
      .mockResolvedValue(
        outcome === "not-started"
          ? { outcome, failure }
          : outcome === "not-sent" || outcome === "occupied"
            ? { outcome: "not-sent", failure, session }
            : { outcome: "started", session: outcome === "waiting" ? build + "/later" : session },
      );
    write("local text");
    if (outcome === "occupied") draftFor(session, build).update({ text: "kept" });
    await remote();
    write("remote text");
    await waitFor(() => expect(send().disabled).toBe(false));
    const project = picker("Project").textContent!.split(" · ")[0];
    await act(async () => {
      fireEvent.click(send());
    });
    expect(start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ project: build + "/" + project, text: "remote text" }),
    );
    expect(original).not.toHaveBeenCalled();
    expect(draftFor("", "local").read().text).toBe("local text");
    if (outcome === "waiting") {
      expect(getMemory().starting).toBe(true);
      await local();
      expect(getMemory().starting).toBe(false);
      expect(message().value).toBe("local text");
    } else if (outcome === "occupied" || outcome === "not-started") {
      expect(view().kind).toBe("new");
      expect(message().value).toBe("remote text");
      if (outcome === "occupied") expect(draftFor(session, build).read().text).toBe("kept");
      else expect(screen.getByText(failure.message)).toBeTruthy();
    } else {
      expect(view()).toEqual({ kind: "session", id: session });
      expect(draftFor("", build).read().text).toBe("");
      if (outcome === "not-sent") expect(draftFor(session, build).read().text).toBe("remote text");
    }
  },
);

test("opening a conversation on another machine abandons the previous New session upload", async () => {
  const { here, local } = await sample();
  const pending = deferred<Awaited<ReturnType<SessionSource["upload"]>>>();
  const upload = vi.spyOn(here, "upload").mockReturnValue(pending.promise);
  const file = new File(["abc"], "note.txt", { type: "text/plain" });
  fireEvent.drop(message(), { dataTransfer: { files: [file] } });
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  act(() => showView({ kind: "session", id: build + "/s01" }));
  act(() => showView({ kind: "new" }));
  expect(picker("Connection").textContent).toBe("build-linux");
  await act(async () =>
    pending.resolve(
      ok({
        id: "old",
        name: file.name,
        size: file.size,
        kind: "file",
        mediaType: null,
      }),
    ),
  );
  expect(draftFor("", build).read().chips).toEqual([]);
  await local();
  expect(upload.mock.calls[0]![2].aborted).toBe(true);
  expect(draftFor("", "local").read().chips).toMatchObject([{ state: "failed" }]);
});

test("remounting the composer keeps the workspace connected and its controls usable", async () => {
  const workspace = createWorkspace({});
  const first = renderApp({ workspace });
  await screen.findByRole("combobox", { name: "Project" });
  first.unmount();
  const { user } = renderApp({ workspace });
  await screen.findByRole("combobox", { name: "Project" });
  expect(picker("Connection").textContent).toContain("workstation");
  await user.click(picker("Connection"));
  await user.click(await screen.findByRole("option", { name: /^build-linux/ }));
  expect(picker("Connection").textContent).toBe("build-linux");
  expect(picker("Project").textContent).not.toContain(" · ");
  expect(screen.getByRole("checkbox", { name: "Worktree" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Agent and model/ })).toBeTruthy();
  expect(screen.queryByText("Choose a connection to start a session.")).toBeNull();
});
