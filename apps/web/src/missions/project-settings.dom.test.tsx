import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import type { Entity, Mission } from "@whaleshark/protocol";
import { currentView, getHistory, renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, friendsSource, missionId } from "../test/missions";
import { connectedState } from "../test/server";
import { project as folder } from "../test/sessions";
import { failed, ok, type SessionSource } from "../sessions";
import { sessionDraft } from "../composer";
import { openProjectSettings } from "./settings";

const title = "First release for friends";
const place = { machine: "local", id: missionId };

function sourceWith(
  fields: Partial<Mission> = {},
  options: Parameters<typeof friendsSource>[0] = {},
) {
  const { mission } = friends();
  return friendsSource({
    missions: [{ ...mission, mission: { ...mission.mission, ...fields } }],
    ...options,
  });
}

const dialog = () => within(screen.getByRole("dialog", { name: "Project settings" }));
const isOpen = () => screen.queryByRole("dialog", { name: "Project settings" }) !== null;
const button = (name: string | RegExp) => dialog().getByRole("button", { name });
const box = (name: string) => dialog().getByRole<HTMLTextAreaElement>("textbox", { name });
const missionOf = async (source: SessionSource) =>
  (await source.missions!.call("missions.get", { id: missionId })).mission;

async function open(source = sourceWith(), at?: Parameters<typeof openProjectSettings>[1]) {
  const app = renderApp({ source });
  const { user } = app;
  const isListed = (await missionOf(source)).archivedAt === null;
  if (!isListed) act(() => openProjectSettings(place, at));
  else
    await user.click(
      within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
        name: title,
      }),
    );
  const gear = isListed
    ? await screen.findByRole("button", { name: /^Project settings/ })
    : document.body;
  if (!isListed) await screen.findByRole("dialog");
  else if (at) act(() => openProjectSettings(place, at, () => gear));
  else await user.click(gear);
  await waitFor(() => expect(dialog().getAllByRole("tab").length).toBeGreaterThan(3));
  await vi.waitFor(() =>
    expect(
      screen.getByRole("dialog", { name: "Project settings" }).contains(document.activeElement),
    ).toBe(true),
  );
  return { ...app, gear, call: vi.spyOn(source.missions!, "call") };
}

const updates = (call: Awaited<ReturnType<typeof open>>["call"]) =>
  call.mock.calls.flatMap(([method, params]) => (method === "missions.update" ? [params] : []));

const change = (source: SessionSource, fields: Partial<Mission>) =>
  act(async () => {
    await source.missions!.call("missions.update", { id: missionId, ...fields } as never);
  });

/** Puts a text into a field without typing each letter. */
async function fill(user: Awaited<ReturnType<typeof open>>["user"], name: string, text: string) {
  await user.click(box(name));
  await user.clear(box(name));
  await user.paste(text);
}

function goAway(source: SessionSource) {
  act(() =>
    source.missions!.sync({
      source: "server",
      live: false,
      machine: null,
      tooOld: false,
      state: { ...connectedState(0), state: "lost" },
    } as never),
  );
}

describe("sections", () => {
  test("the list has all sections, moves with the arrows and gives the focus back at the end", async () => {
    const { user, gear } = await open();
    const tabs = dialog().getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "General",
      "Notifications",
      "Memory",
      "Places to work",
      "Usage",
    ]);
    expect(document.activeElement).toBe(tabs[0]);
    expect(dialog().getByText(title)).toBeTruthy();
    await user.keyboard("{ArrowDown}");
    expect(dialog().getByRole("heading", { name: "Notifications" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(isOpen()).toBe(false));
    await vi.waitFor(() => expect(document.activeElement).toBe(gear));
  });

  test("a text that is asked for gets the focus, and an unknown section is General", async () => {
    await open(sourceWith(), { part: "goal" });
    expect(document.activeElement).toBe(box("Goal"));
    act(() => openProjectSettings(place, { section: "general", part: "rules" }));
    expect(document.activeElement).toBe(box("Rules"));
    act(() => openProjectSettings(place, { section: "later" as never }));
    expect(dialog().getByRole("heading", { name: "General" })).toBeTruthy();
  });

  test("it closes when the project goes away", async () => {
    const { source } = await open();
    act(() =>
      source.missions!.apply([
        {
          kind: "mission",
          id: missionId,
          seq: 1_000_000,
          data: { removed: true },
        } as unknown as Entity,
      ]),
    );
    await waitFor(() => expect(isOpen()).toBe(false));
  });
});

describe("saving at once", () => {
  test("quick presses end in the last number without a conflict", async () => {
    const { user, source } = await open();
    const larger = button("Threads at once: larger");
    await user.click(larger);
    await user.click(larger);
    await user.click(larger);
    expect(dialog().getByText("7")).toBeTruthy();
    await waitFor(async () => expect((await missionOf(source)).maxSessions).toBe(7));
    expect(dialog().queryByRole("alert")).toBeNull();
  });

  test("only the changed field is saved, and a failure brings the old value back", async () => {
    const { user, call } = await open(sourceWith({ continueAfterLimit: true }));
    const limit = () => dialog().getByRole("switch", { name: "Go on after a usage limit" });
    await user.click(limit());
    expect(updates(call)).toEqual([
      { id: missionId, continueAfterLimit: false, ifUnchanged: { continueAfterLimit: true } },
    ]);
    await waitFor(() => expect(limit().getAttribute("aria-checked")).toBe("false"));
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.click(limit());
    expect(await dialog().findByText("The disk is full.")).toBeTruthy();
    expect(limit().getAttribute("aria-checked")).toBe("false");
  });

  test("messages with other projects are turned off and on again at once", async () => {
    const { user, source, call } = await open(sourceWith({ projectMessages: true }));
    const messages = () => dialog().getByRole("switch", { name: "Messages with other projects" });
    dialog().getByText(
      "You are asked before a message is sent. Turning this off also forgets what you always allowed.",
    );
    for (const next of [false, true]) {
      await user.click(messages());
      expect(updates(call).at(-1)).toEqual({
        id: missionId,
        projectMessages: next,
        ifUnchanged: { projectMessages: !next },
      });
      await waitFor(async () => expect((await missionOf(source)).projectMessages).toBe(next));
      expect(messages().getAttribute("aria-checked")).toBe(String(next));
    }
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.click(messages());
    expect(await dialog().findByText("The disk is full.")).toBeTruthy();
    expect(messages().getAttribute("aria-checked")).toBe("true");
  });

  test("a server that knows no messages between projects has no switch for them", async () => {
    const source = sourceWith({ projectMessages: true, continueAfterLimit: true });
    const known = source.missions!.missions();
    const { user } = await open(source);
    vi.spyOn(source.missions!, "missions").mockReturnValue({ ...known, hasMessages: false });
    await user.click(dialog().getByRole("tab", { name: "Memory" }));
    await user.click(dialog().getByRole("tab", { name: "General" }));
    expect(dialog().getByRole("switch", { name: "Go on after a usage limit" })).toBeTruthy();
    expect(dialog().queryByRole("switch", { name: "Messages with other projects" })).toBeNull();
  });

  test("a change on another device shows at once", async () => {
    const { source } = await open();
    await change(source, { title: "Second release", maxSessions: 9 });
    await waitFor(() => expect(box("Name").value).toBe("Second release"));
    expect(dialog().getByText("9")).toBeTruthy();
  });
});

describe("the name", () => {
  test("Enter saves it, Escape gives it back, and none gives the old one back", async () => {
    const { user, source, call } = await open();
    await fill(user, "Name", "  Second release ");
    await user.keyboard("{Enter}");
    await waitFor(async () => expect((await missionOf(source)).title).toBe("Second release"));
    expect(updates(call)[0]).toEqual({
      id: missionId,
      title: "Second release",
      ifUnchanged: { title },
    });
    await user.type(box("Name"), " half");
    await user.keyboard("{Escape}");
    expect(isOpen()).toBe(true);
    expect(box("Name").value).toBe("Second release");
    await user.clear(box("Name"));
    await user.tab();
    expect(box("Name").value).toBe("Second release");
    expect(updates(call)).toHaveLength(1);
  });

  test("leaving it saves, keeps the goal of another device, and asks after a conflict", async () => {
    const { user, source } = await open();
    await change(source, { goal: "New goal" });
    await fill(user, "Name", "Mine");
    await user.tab();
    await waitFor(async () =>
      expect(await missionOf(source)).toMatchObject({ title: "Mine", goal: "New goal" }),
    );
    await fill(user, "Name", "Mine again");
    await change(source, { title: "Theirs" });
    expect(await dialog().findByText("This changed on another device.")).toBeTruthy();
    expect(box("Name").value).toBe("Mine again");
    await user.click(button("Save mine"));
    await waitFor(async () => expect((await missionOf(source)).title).toBe("Mine again"));
    expect(dialog().queryByText("This changed on another device.")).toBeNull();
  });
});

describe("long texts", () => {
  const rules = friends().mission.mission.rules;

  test("Discard does not save through leaving the text, and leaving it saves", async () => {
    const { user, source, call } = await open();
    expect(dialog().queryByRole("button", { name: "Save" })).toBeNull();
    await user.type(box("Rules"), " More");
    await user.click(button("Discard"));
    expect(box("Rules").value).toBe(rules);
    expect(updates(call)).toEqual([]);
    await fill(user, "Rules", "Be brief.");
    expect(dialog().getByText("9 / 8000")).toBeTruthy();
    await user.tab({ shift: true });
    await waitFor(async () => expect((await missionOf(source)).rules).toBe("Be brief."));
    await waitFor(() => expect(dialog().queryByRole("button", { name: "Save" })).toBeNull());
    await fill(user, "Rules", "Be kind.");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(async () => expect((await missionOf(source)).rules).toBe("Be kind."));
  });

  test("going to another window saves nothing", async () => {
    const { user, call } = await open();
    await user.type(box("Rules"), " More");
    act(() => {
      box("Rules").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(updates(call)).toEqual([]);
  });

  test("one that is too long is kept, marked in the list, and asked about when closing", async () => {
    const { user, call } = await open();
    await fill(user, "Rules", "a".repeat(8010));
    expect(dialog().getByRole("alert").textContent).toBe("8010 / 8000 · 10 characters too long");
    expect(button("Save").getAttribute("aria-disabled")).toBe("true");
    await user.click(dialog().getByRole("tab", { name: "Memory" }));
    expect(dialog().getByRole("tab", { name: /^General, Not saved yet/ })).toBeTruthy();
    await user.click(button("Close"));
    const question = within(await screen.findByRole("dialog", { name: "Save what you wrote?" }));
    expect(question.queryByRole("button", { name: "Save" })).toBeNull();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(question.getByRole("button", { name: "Keep editing" })),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Save what you wrote?")).toBeNull());
    expect(isOpen()).toBe(true);
    await user.click(dialog().getByRole("tab", { name: /^General/ }));
    expect(box("Rules").value).toHaveLength(8010);
    await user.click(button("Close"));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(updates(call)).toEqual([]);
  });

  test("closing saves what can be saved, and closes after the server took it", async () => {
    const { user, source, call } = await open();
    await fill(user, "Rules", "a".repeat(7990));
    let finish = () => {};
    call.mockImplementationOnce(
      () => new Promise<never>((_, reject) => (finish = () => reject(new Error("No room.")))),
    );
    await user.click(button("Close"));
    expect(isOpen()).toBe(true);
    await act(async () => finish());
    const question = within(await screen.findByRole("dialog", { name: "Save what you wrote?" }));
    expect(question.getByText("Rules cannot be saved: No room.")).toBeTruthy();
    await user.click(question.getByRole("button", { name: "Keep editing" }));
    await user.click(button("Save"));
    await waitFor(async () => expect((await missionOf(source)).rules).toHaveLength(7990));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(isOpen()).toBe(false));
  });

  test("Escape asks about unsaved words, and Save saves them", async () => {
    const { user, source } = await open();
    await fill(user, "Rules", "Be brief.");
    await user.keyboard("{Escape}");
    const question = within(await screen.findByRole("dialog", { name: "Save what you wrote?" }));
    await user.click(question.getByRole("button", { name: "Save" }));
    await waitFor(async () => expect((await missionOf(source)).rules).toBe("Be brief."));
    expect(isOpen()).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(box("Rules")));
  });

  test("a text that is written and taken back is not saved", async () => {
    const { user, call } = await open();
    await user.type(box("Rules"), "a{Backspace}");
    await user.click(button("Close"));
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(updates(call)).toEqual([]);
  });

  test.each(["Rules", "Goal"])("%s of another device show beside the words", async (name) => {
    const key = name === "Goal" ? "goal" : "rules";
    const { user, source } = await open(sourceWith(), { part: key });
    await fill(user, name, "Mine");
    await change(source, { [key]: "Theirs" });
    const other = await dialog().findByRole("group", { name: "The other text" });
    expect(other.textContent).toBe("Theirs");
    expect(box(name).value).toBe("Mine");
    await user.click(button("Use the other text"));
    expect(box(name).value).toBe("Theirs");
    await fill(user, name, "Mine");
    await change(source, { [key]: "Theirs again" });
    await user.click(await dialog().findByRole("button", { name: "Save mine" }));
    await waitFor(async () => expect((await missionOf(source))[key]).toBe("Mine"));
  });

  test("the words stay while the computer is away, and can be saved after", async () => {
    const { user, source } = await open();
    await fill(user, "Rules", "Mine");
    goAway(source);
    expect(await dialog().findByRole("group", { name: "Not connected" })).toBeTruthy();
    expect(box("Rules").value).toBe("Mine");
    expect(button("Save").getAttribute("aria-disabled")).toBe("true");
    act(() => source.missions!.sync({ source: "sample" }));
    await user.click(await dialog().findByRole("button", { name: "Save" }));
    await waitFor(async () => expect((await missionOf(source)).rules).toBe("Mine"));
  });
});

describe("models", () => {
  const group = (name: string) => dialog().getByRole("group", { name });
  const coordinator = (source: SessionSource) =>
    source.getState()!.sessions.find(({ id }) => id === "chat")!;

  test("the coordinator gets another model of its own agent, and the default again", async () => {
    const { user, source } = await open();
    const own = within(group("Coordinator’s model"));
    await user.click(await own.findByRole("button", { name: /^Agent and model, Sample agent/ }));
    await user.click(await screen.findByRole("button", { name: "Sample small" }));
    await waitFor(() => expect(coordinator(source).model).toBe("sample-small"));
    await user.click(await own.findByRole("button", { name: "Use default" }));
    await waitFor(() => expect(coordinator(source).model).toBeNull());
    expect(own.queryByRole("button", { name: "Use default" })).toBeNull();
  });

  async function chooseWorker(user: Awaited<ReturnType<typeof open>>["user"], name: RegExp) {
    const own = within(group("Threads’ model"));
    await user.click(await own.findByRole("button", { name: /^Agent and model, Sample agent/ }));
    await user.click(await screen.findByRole("button", { name }));
  }
  const question = () =>
    screen.findByRole("dialog", { name: "Change the open threads too?" }, { timeout: 5000 });

  test("the open threads stay as they are, or change with the ones that work", async () => {
    const { user, source, call } = await open();
    const set = vi.spyOn(source, "setModel");
    await chooseWorker(user, /^Sample small/);
    const first = within(await question());
    expect(first.getByText(/uses more of your plan/)).toBeTruthy();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(first.getByRole("button", { name: "Only new threads" })),
    );
    await user.click(first.getByRole("button", { name: "Only new threads" }));
    expect(set).not.toHaveBeenCalled();
    expect(updates(call)[0]).toMatchObject({ worker: { model: "sample-small" } });

    await chooseWorker(user, /^Sample listener/);
    const second = within(await question());
    set.mockResolvedValueOnce(failed("It is busy."));
    await user.click(second.getByRole("button", { name: /^Change \d threads$/ }));
    const row = await dialog().findByText(/^Not changed: .+ \(It is busy\.\)$/);
    expect(row).toBeTruthy();
    const changed = set.mock.calls.map(([id]) => id);
    expect(changed).toContain("laptop");
    expect(changed).not.toContain("chat");
    await user.click(button("Try again"));
    await waitFor(() => expect(dialog().queryByText(/^Not changed/)).toBeNull());
    expect(source.getState()!.sessions.find(({ id }) => id === "laptop")!.model).toBe("sample-ear");
  });
});

describe("notifications", () => {
  test("a level is saved, also while the project is archived", async () => {
    const { user, call } = await open(sourceWith({ archivedAt: Date.now() }), {
      section: "notifications",
    });
    await user.click(dialog().getByRole("radio", { name: /^Nothing/ }));
    expect(updates(call)).toEqual([{ id: missionId, notify: "nothing" }]);
    await waitFor(() =>
      expect(
        dialog()
          .getByRole("radio", { name: /^Nothing/ })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  test("an older server sends no level, no switch for limits and no pause", async () => {
    const { user } = await open(sourceWith({ notify: undefined }), { section: "notifications" });
    expect(dialog().getByText(/is too old to choose this/)).toBeTruthy();
    expect(dialog().queryByRole("tab", { name: "Advanced" })).toBeNull();
    await user.click(dialog().getByRole("tab", { name: "General" }));
    expect(dialog().queryByRole("switch", { name: /usage limit/ })).toBeNull();
    expect(dialog().queryByRole("switch", { name: /other projects/ })).toBeNull();
  });
});

describe("the memory", () => {
  test("a goal nobody gave is an empty box, and a given one cannot be taken away", async () => {
    const { user, source, call } = await open(sourceWith({ goal: title, standIn: ["goal"] }), {
      section: "memory",
    });
    expect(box("Goal").value).toBe("");
    await user.click(box("Goal"));
    await user.paste("Five friends use it");
    await user.tab({ shift: true });
    await waitFor(async () => expect((await missionOf(source)).goal).toBe("Five friends use it"));
    expect(updates(call)[0]).toMatchObject({ ifUnchanged: { goal: title } });
    await waitFor(() => expect(box("Goal").value).toBe("Five friends use it"));
    await user.clear(box("Goal"));
    await user.tab({ shift: true });
    expect(box("Goal").value).toBe("Five friends use it");
    expect(dialog().getByText(/cannot be taken away again/)).toBeTruthy();
  });

  test("a file opens in the place of the list, is changed, removed and brought back", async () => {
    const { user, source } = await open(sourceWith(), { section: "memory" });
    const read = async () =>
      (await source.missions!.call("missions.readFile", { id: missionId, name: "signing.md" }))
        .text;
    expect(dialog().queryByRole("button", { name: "Remove Overview" })).toBeNull();
    await user.click(button(/^signing/));
    await dialog().findByRole("textbox", { name: "signing" });
    await fill(user, "signing", "It lasts until May.");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(async () => expect(await read()).toBe("It lasts until May."));
    await waitFor(() => expect(dialog().queryByRole("button", { name: "Save" })).toBeNull());
    await user.keyboard("{Escape}");
    expect(isOpen()).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(button(/^signing/)));
    await user.click(button("Remove signing"));
    expect(await dialog().findByText("Removed")).toBeTruthy();
    await expect(read()).rejects.toThrow();
    await user.click(button("Undo, signing"));
    await dialog().findByRole("button", { name: "Remove signing" });
    expect(await read()).toBe("It lasts until May.");
  });

  test("a removed file can come back after another one was read, until the section is left", async () => {
    const { user } = await open(sourceWith(), { section: "memory" });
    const removed = () => dialog().queryByRole("button", { name: "Undo, signing" });
    await user.click(button("Remove signing"));
    await dialog().findByText("Removed");
    await user.click(button(/^Overview/));
    await user.click(await dialog().findByRole("button", { name: "Back to the files" }));
    expect(removed()).toBeTruthy();
    await user.click(dialog().getByRole("tab", { name: "General" }));
    await user.click(dialog().getByRole("tab", { name: "Memory" }));
    expect(button(/^Overview/)).toBeTruthy();
    expect(removed()).toBeNull();
  });

  test("Undo is refused when a file of that name came meanwhile", async () => {
    const { user, source } = await open(sourceWith(), { section: "memory" });
    await user.click(button("Remove signing"));
    await dialog().findByText("Removed");
    await act(async () => {
      await source.missions!.call("missions.writeFile", {
        id: missionId,
        name: "signing.md",
        text: "New",
      });
    });
    await user.click(button("Undo, signing"));
    expect(await dialog().findByText(/There is a new file with this name/)).toBeTruthy();
    expect(button("Remove signing")).toBeTruthy();
  });

  test("Remove is not there when the server would delete the file for good", async () => {
    const source = sourceWith();
    const old = source.missions!.missions();
    vi.spyOn(source.missions!, "missions").mockReturnValue({ ...old, keepsFiles: false });
    await open(source, { section: "memory" });
    expect(button(/^signing/)).toBeTruthy();
    expect(dialog().queryByRole("button", { name: "Remove signing" })).toBeNull();
  });

  test("a wish goes to the coordinator as a message, and leaves its message box alone", async () => {
    const { user, source } = await open(sourceWith(), { section: "memory" });
    const send = vi.spyOn(source, "send");
    act(() => sessionDraft(source, "chat").update({ text: "Half a thought" }));
    const wish = () => box("What should the coordinator remember or forget?");
    send.mockResolvedValueOnce(failed("No room."));
    await user.click(wish());
    await user.keyboard("Forget the old{Shift>}{Enter}{/Shift}certificate{Enter}");
    expect(await dialog().findByText("No room.")).toBeTruthy();
    expect(wish().value).toBe("Forget the old\ncertificate");
    await user.click(button("Send"));
    expect(await dialog().findByText("Sent")).toBeTruthy();
    expect(wish().value).toBe("");
    expect(send.mock.lastCall!.slice(0, 2)).toEqual([
      "chat",
      "About the memory of this project:\nForget the old\ncertificate",
    ]);
    expect(sessionDraft(source, "chat").read().text).toBe("Half a thought");
  });
});

describe("places to work", () => {
  const at = { section: "places" } as const;

  test("folders are added and removed, but never the one of the coordinator", async () => {
    const { user, source } = await open(
      (() => {
        const made = sourceWith();
        act(() => made.put({ projects: [{ ...folder("private"), withoutFolder: true }] }));
        return made;
      })(),
      at,
    );
    expect(await dialog().findByText("The coordinator works here")).toBeTruthy();
    expect(dialog().queryByRole("button", { name: "Remove whale" })).toBeNull();
    await user.click(dialog().getByRole("combobox", { name: "Add a folder" }));
    expect(screen.queryByRole("option", { name: /private/ })).toBeNull();
    await user.click(await screen.findByRole("option", { name: /website/ }));
    await waitFor(async () => expect((await missionOf(source)).folders).toEqual(["p1", "p2"]));
    await user.click(await dialog().findByRole("button", { name: "Remove website" }));
    await waitFor(async () => expect((await missionOf(source)).folders).toEqual(["p1"]));
  });

  async function openAndClone() {
    const others = [{ owner: "ada", name: "engine", private: false, description: "" }];
    const app = await open(sourceWith({}, { repositories: { others } }), at);
    const { user } = app;
    await user.click(await dialog().findByRole("button", { name: "Find, make or clone one…" }));
    const add = within(await screen.findByRole("dialog", { name: "Add folder" }));
    await user.click(add.getByRole("textbox"));
    await user.paste("https://github.com/ada/engine.git");
    await user.click(await add.findByRole("button", { name: /^Clone/ }));
    await dialog().findByRole("list", { name: "Repositories on their way" });
    return app;
  }
  const slow = { timeout: 6000 };
  const isOnItsWay = () =>
    dialog().queryByRole("list", { name: "Repositories on their way" }) !== null;

  test("a repository is cloned, and its folder joins the project when it is there", async () => {
    useFastClock();
    const { source } = await openAndClone();
    await waitFor(async () => expect((await missionOf(source)).folders).toHaveLength(2), slow);
    expect(await dialog().findByRole("button", { name: "Remove engine" })).toBeTruthy();
    expect(isOnItsWay()).toBe(false);
  });

  test("a cloned repository also joins while another section is open", async () => {
    useFastClock();
    const { user, source } = await openAndClone();
    await user.click(dialog().getByRole("tab", { name: "General" }));
    expect((await missionOf(source)).folders).toHaveLength(1);
    await waitFor(async () => expect((await missionOf(source)).folders).toHaveLength(2), slow);
    await user.click(dialog().getByRole("tab", { name: "Places to work" }));
    expect(await dialog().findByRole("button", { name: "Remove engine" })).toBeTruthy();
    expect(isOnItsWay()).toBe(false);
  });

  test("a cloned repository that could not join meanwhile says so later", async () => {
    useFastClock();
    const { user, call } = await openAndClone();
    await user.click(dialog().getByRole("tab", { name: "General" }));
    call.mockRejectedValue(new Error("The disk is full."));
    await waitFor(() => expect(updates(call)).toHaveLength(1), slow);
    await user.click(dialog().getByRole("tab", { name: "Places to work" }));
    expect(await dialog().findByText("The disk is full.")).toBeTruthy();
  });

  test("an agent that is turned off is named as such", async () => {
    const source = sourceWith();
    await open(source, at);
    expect(await dialog().findByText("It is connected, and its agents are ready.")).toBeTruthy();
    await act(async () => {
      await source.updateSettings({ agentPreferences: { "sample-ready": { off: true } } });
    });
    expect(await dialog().findByText("Sample agent is turned off.")).toBeTruthy();
    expect(button("Open the settings of Sample agent")).toBeTruthy();
    expect(dialog().queryByText(/is not on this computer/)).toBeNull();
  });

  test("a folder that was removed is named, marked, and gives way to another one", async () => {
    const gone = [{ id: "old", name: "old site", path: "/code/old" }];
    const { user, source, gear } = await open(sourceWith({ goneFolders: gone }), at);
    expect(gear.getAttribute("aria-label")).toBe("Project settings, a folder is gone");
    expect(dialog().getByRole("tab", { name: "Places to work, A folder is gone" })).toBeTruthy();
    expect(dialog().getByText("/code/old")).toBeTruthy();
    const call = vi.spyOn(source.missions!, "call");
    await user.click(button("Remove old site"));
    expect(updates(call)[0]).toMatchObject({ folders: ["p1"], ifUnchanged: { folders: ["p1"] } });
    await user.click(dialog().getByRole("combobox", { name: "Choose another folder" }));
    await user.click(await screen.findByRole("option", { name: /website/ }));
    await waitFor(async () => expect((await missionOf(source)).folders).toEqual(["p1", "p2"]));
  });

  test("a folder that is not at its place can be placed again", async () => {
    const source = sourceWith();
    vi.spyOn(source, "projectMissing").mockResolvedValue(ok(true));
    await open(source, at);
    expect(await dialog().findByText(/is not at its place any more/)).toBeTruthy();
    expect(button("Choose another place")).toBeTruthy();
  });

  test("a copy for each thread is saved for the folder", async () => {
    const source = sourceWith();
    const save = vi.spyOn(source, "setWorktreeSettings");
    const { user } = await open(source, at);
    const copy = await dialog().findByRole("switch", { name: "A copy for each thread, whale" });
    await user.click(copy);
    expect(save).toHaveBeenCalledWith("p1", { worktreeByDefault: true });
    await waitFor(() => expect(copy.getAttribute("aria-checked")).toBe("true"));
  });
});

test("an archived project can be read, and brought back from its settings", async () => {
  const { user, source } = await open();
  await user.click(button("Archive the project"));
  await user.click(await screen.findByRole("button", { name: "Archive" }));
  const back = await dialog().findByRole("button", { name: "Bring back" });
  expect(box("Rules").readOnly).toBe(true);
  expect(dialog().queryByRole("button", { name: "Archive the project" })).toBeNull();
  await user.click(back);
  await waitFor(() => expect(box("Rules").readOnly).toBe(false));
  expect((await missionOf(source)).archivedAt).toBeNull();
  expect(currentView(getHistory()).kind).toBe("mission");
});

test("the project is read first, and again after a failure", async () => {
  const source = sourceWith();
  const app = renderApp({ source });
  vi.spyOn(source.missions!, "known").mockReturnValue(undefined);
  const failure = vi.spyOn(source.missions!, "failure").mockReturnValue(undefined);
  act(() => openProjectSettings(place));
  expect(await dialog().findByText("Reading the project…")).toBeTruthy();
  failure.mockReturnValue("Not now.");
  act(() => source.missions!.apply([]));
  act(() => openProjectSettings(place));
  await app.user.click(await dialog().findByRole("button", { name: "Try again" }));
});

test("a project that was never read says that its computer is away, and is read once that is back", async () => {
  const source = sourceWith();
  renderApp({ source });
  goAway(source);
  act(() => openProjectSettings(place));
  const away = within(await dialog().findByRole("group", { name: "Not connected" }));
  expect(away.getByText(/ is not connected\. /)).toBeTruthy();
  expect(dialog().queryByText("Reading the project…")).toBeNull();
  act(() => source.missions!.sync({ source: "sample" }));
  expect(await dialog().findByRole("heading", { name: "General" })).toBeTruthy();
  expect(dialog().queryByRole("group", { name: "Not connected" })).toBeNull();
});
