import { chooseSpeechMachine } from "../dictation/place";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { draftFor } from "../composer/drafts";
import { currentView, getHistory, showView } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { sampleModels as mockModels } from "../sessions/mock";
import { sampleBases } from "../sessions/mock-worktrees";
import { ok } from "../sessions/project-actions";
import { agentWith, allCapabilities } from "../test/agents";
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

test("a picked model, level and permission mode go along to another connection that has them, and a line says when one does not", async () => {
  const { local, remote, there, user, chooseEffort, expectChoices } = await sample();
  await local();
  await chooseModel(user, /^Sample large/);
  await chooseEffort("High");
  await chooseMode(user, "Ask for everything");
  await remote();
  await expectChoices({ mode: "Ask for everything", model: "Sample large", effort: "High" });
  expect(screen.queryByText(/is not on|is not offered/)).toBeNull();
  await local();
  vi.spyOn(there, "listModels").mockResolvedValue(
    ok(mockModels["sample-ready"]!.filter((model) => model.id !== "sample-large")),
  );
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
      "Sample large is not on build-linux; using Sample agent. Ask for everything is not offered by Sample agent on build-linux; using Accept edits.",
    ),
  ).toBeTruthy();
  await chooseModel(user, /^Sample small/);
  expect(screen.queryByText(/is not on build-linux/)).toBeNull();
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

test("a remote start that is not sent acts only on the whole project and the right drafts", async () => {
  const { there, here, remote } = await sample();
  const original = vi.spyOn(here, "startSession");
  const session = build + "/s01";
  const start = vi
    .spyOn(there, "startSession")
    .mockResolvedValue({ outcome: "not-sent", failure: { message: "Declined" }, session });
  write("local text");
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
  expect(view()).toEqual({ kind: "session", id: session });
  expect(draftFor("", build).read().text).toBe("");
  expect(draftFor(session, build).read().text).toBe("remote text");
});
