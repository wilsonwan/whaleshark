import { errorCode, messageKeysFeature } from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { type Chip, draftFor, readUnsent, resetDrafts, resetUnsent, uploaded } from "../composer";
import { currentView, getHistory, goBack, showView } from "../history";
import { writeSavedSetting } from "../saved-settings";
import {
  appFailures,
  noCapabilities,
  rememberIssue,
  type Agent,
  type Bases,
  type StartOutcome,
  type StartRequest,
} from "../sessions";
import { deferred } from "../test/agents";
import {
  createMockDictationSource,
  createMockSource,
  createWorkspace,
  newSessionView,
  renderApp,
} from "../test/app";
import {
  chooseAgent,
  chooseMode,
  chooseModel,
  closePicker,
  effortButton,
  pickerName,
} from "../test/composer-picker";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { connectedState } from "../test/server";
import { project, session } from "../test/sessions";
import { newSessionKey, remember, resetNewSession } from "./memory";
import { startRows } from "./start-rows";

beforeEach(useFastClock);
afterEach(() => resetNewSession());

const build = "000000000001";
const chord = "{Control>}{Shift>}{Enter}{/Shift}{/Control}";

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
const folder = () => screen.getByRole("combobox", { name: "Folder" });
const place = () => screen.getByRole("combobox", { name: "Folder or worktree" });
const options = () => screen.queryByRole("button", { name: "Send options" });
const list = () => screen.queryByRole("list", { name: "Sent from here" });
const rows = () => (list() ? within(list()!).getAllByRole("listitem") : []);
const texts = () => rows().map((row) => row.textContent);
const inRow = (index: number) => within(rows()[index]!);
const press = (row: number, name: string) => inRow(row).getByRole("button", { name });
const saved = (machine = "local") => draftFor(newSessionKey, machine).read();
const newSessionButton = (name: RegExp) =>
  within(screen.getByRole("complementary", { name: "Sidebar" })).getByRole("button", { name });

const agent = (id: string, more: Partial<Agent> = {}): Agent => ({
  id,
  name: `Agent ${id}`,
  state: "ready",
  version: null,
  message: null,
  modes: (["ask", "accept-edits", "full-access"] as const).map((mode) => ({
    mode,
    enforcedBy: "agent" as const,
  })),
  capabilities: { ...noCapabilities, files: true, images: true },
  ...more,
});

interface Call {
  request: StartRequest;
  answer: (outcome: StartOutcome) => Promise<void>;
}

function setup({
  agents = [agent("a"), agent("b")],
  worktrees = false,
}: { agents?: Agent[]; worktrees?: boolean } = {}) {
  const bases: Bases = {
    current: { branch: "main", commit: "abcdef0" },
    local: [{ branch: "main" }, { branch: "release" }],
    remote: [{ remote: "origin", branch: "main" }],
    default: { kind: "remote", remote: "origin", branch: "main", fetch: true },
    truncated: false,
    omitted: 0,
    defaults: { worktreeByDefault: worktrees, defaultBase: null, copyIgnored: [] },
  };
  const source = createMockSource(
    {
      projects: [project("p1", "alpha"), project("p2", "beta")],
      sessions: [session("old", { title: "Old one" })],
      bases: { p1: bases, p2: bases },
    },
    { agent: { reply: () => [], followUp: () => [] }, agents },
  );
  const calls: Call[] = [];
  vi.spyOn(source, "startSession").mockImplementation(
    (request) =>
      new Promise((resolve) => {
        calls.push({
          request,
          answer: (outcome) =>
            act(async () => {
              if (outcome.outcome !== "not-started")
                source.put({
                  sessions: [
                    session(outcome.session, { project: request.project, agent: request.agent }),
                  ],
                });
              resolve(outcome);
            }),
        });
      }),
  );
  return { source, calls };
}

async function open(given = setup()) {
  const app = renderApp({ source: given.source });
  await waitFor(() => expect(pickerName()).not.toContain("Loading"));
  await waitFor(() => expect(place().hasAttribute("data-disabled")).toBe(false));
  return { ...app, ...given };
}

/** The app starts again: all that is left is what the device saved. */
async function restart(app: Awaited<ReturnType<typeof open>>) {
  app.unmount();
  resetDrafts();
  resetUnsent();
  resetNewSession();
  return open(setup());
}

const failure = (message: string, code?: string): StartOutcome => ({
  outcome: "not-started",
  failure: { message, ...(code && { code }) },
});
const started = (id: string): StartOutcome => ({ outcome: "started", session: id });

const refuseToSave = () => {
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  onTestFinished(() => write.mockRestore());
  return write;
};

const file = (id: string): Chip[] =>
  uploaded([{ id, name: id + ".txt", size: 1, kind: "file", mediaType: null }]);

async function choose(
  user: Awaited<ReturnType<typeof open>>["user"],
  what: HTMLElement,
  name: RegExp,
) {
  await user.click(what);
  await user.click(await screen.findByRole("option", { name }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

describe("writing on", () => {
  test("three messages go out with the keyboard only, and the page stays with an empty box", async () => {
    const { user, calls } = await open();
    act(() => box().focus());
    const { index } = getHistory();
    for (const [at, text] of ["First", "Second", "Third"].entries()) {
      await user.keyboard(text + chord);
      expect(calls).toHaveLength(at + 1);
      expect(box().value).toBe("");
      expect(box().readOnly).toBe(false);
      expect(document.activeElement).toBe(box());
    }
    expect(calls.map(({ request }) => request.text)).toEqual(["First", "Second", "Third"]);
    expect(newSessionView()).toBeTruthy();
    expect(currentView(getHistory()).kind).toBe("new");
    expect(getHistory().index).toBe(index);
    expect(texts()).toEqual([
      "Starting the session…Third",
      "Starting the session…Second",
      "Starting the session…First",
    ]);
  });

  test("answers in another order each change their own row, and nothing is marked as read", async () => {
    const { user, calls, source } = await open();
    const read = vi.spyOn(source, "markRead");
    const seen = vi.spyOn(source, "markSeen");
    await user.type(box(), "First" + chord + "Second" + chord + "Third");
    await calls[1]!.answer(started("two"));
    expect(texts()).toEqual(["StartedSecondOpen", "Starting the session…First"]);
    await calls[0]!.answer(failure("The agent is away"));
    expect(texts()).toEqual([
      "StartedSecondOpen",
      "Did not start: The agent is awayFirstPut backRemove",
    ]);
    expect(box().value).toBe("Third");
    expect(document.activeElement).toBe(box());
    expect(read).not.toHaveBeenCalled();
    expect(seen).not.toHaveBeenCalled();
    const said = list()!.parentElement!.querySelector('[role="status"]')!;
    expect([...said.children].map((line) => line.textContent)).toEqual([
      "Started · Second",
      "Did not start: The agent is away · First",
    ]);
  });

  test("a session that is not listed yet counts as starting", async () => {
    const { user, source } = await open();
    vi.mocked(source.startSession).mockResolvedValue(started("late"));
    await user.type(box(), "First" + chord);
    expect(texts()).toEqual(["Starting the session…First"]);
    act(() => source.put({ sessions: [session("late")] }));
    expect(texts()).toEqual(["StartedFirstOpen"]);
    await user.type(box(), "Second" + chord);
    vi.mocked(source.startSession).mockResolvedValue(started("gone"));
    await user.type(box(), "Third" + chord);
    act(() => source.remove({ sessions: ["gone"] }));
    expect(texts()[0]).toBe(
      "Did not start: The new session is no longer on the serverThirdPut backRemove",
    );
  });

  test("the choices stay for the next message, and what belongs to the message does not", async () => {
    const models = agent("claudecode", {
      capabilities: { ...noCapabilities, models: true, files: true },
    });
    const given = setup({ agents: [agent("a"), models] });
    vi.spyOn(given.source, "listModels").mockResolvedValue({
      ok: true,
      value: [
        { id: "small", name: "Small", description: null, isDefault: true, levels: [] },
        {
          id: "large",
          name: "Large",
          description: null,
          isDefault: false,
          fast: true,
          levels: [
            { id: "low", name: "Low" },
            { id: "high", name: "High" },
          ],
        },
      ],
    });
    const { user, calls } = await open(given);
    await choose(user, folder(), /^beta/);
    await waitFor(() => expect(place().hasAttribute("data-disabled")).toBe(false));
    await choose(user, place(), /^In a new worktree/);
    await user.click(screen.getByRole("combobox", { name: "Base" }));
    await user.click(await screen.findByRole("option", { name: /^release/ }));
    await chooseAgent(user, "Agent claudecode");
    await chooseModel(user, /^Large/);
    effortButton()!.focus();
    await user.keyboard("{Enter}{End}");
    await closePicker(user);
    await chooseMode(user, "Accept edits");
    if (screen.queryByRole("dialog")) await closePicker(user);
    act(() =>
      remember({
        prepared: { model: true, mode: true, ultracode: true },
      }),
    );
    act(() =>
      draftFor(newSessionKey, "local").update({
        chips: file("note"),
        excerpts: [{ kind: "quote", source: "Agent", text: "Said" }],
        issue: { project: "p2", number: 7 },
      }),
    );
    await user.type(box(), "First" + chord);
    expect(calls).toHaveLength(1);
    const first = calls[0]!.request;
    expect(first).toMatchObject({
      text: "> Said\n\nFirst",
      attachments: ["note"],
      project: "p2",
      agent: "claudecode",
      model: "large",
      thinkingLevel: "high",
      mode: "accept-edits",
      ultracode: true,
      worktree: { base: { kind: "local", branch: "release" } },
    });
    expect(texts()).toEqual(["Creating the worktree…First"]);
    await calls[0]!.answer(started("one"));
    await user.type(box(), "Second" + chord);
    const { attachments: _, ...rest } = first;
    expect(calls[1]!.request).toEqual({ ...rest, key: expect.any(String), text: "Second" });
    expect(calls[1]!.request.key).not.toBe(first.key);
    expect(saved().issue).toBeUndefined();
  });

  test("speed stays for the next message", async () => {
    const fast = agent("a", { capabilities: { ...noCapabilities, models: true } });
    const given = setup({ agents: [fast] });
    vi.spyOn(given.source, "listModels").mockResolvedValue({
      ok: true,
      value: [
        { id: "m", name: "Model", description: null, isDefault: true, fast: true, levels: [] },
      ],
    });
    const { user, calls } = await open(given);
    const pick = { agent: "a", model: "m", level: null, fast: true };
    act(() => remember({ carried: { model: pick }, prepared: { model: true } }));
    await user.type(box(), "First" + chord + "Second" + chord);
    expect(calls.map(({ request }) => request.fast)).toEqual([true, true]);
  });

  test("the base of a pull request goes with its message, and the next one gets the usual base in a worktree", async () => {
    const { user, calls } = await open();
    const base = { kind: "remote", remote: "origin", branch: "topic" } as const;
    act(() => {
      draftFor(newSessionKey, "local").update({
        text: "Look at it",
        from: { project: "p1", kind: "pullRequest", number: 7 },
        base,
      });
      remember({ draft: "Look at it" });
    });
    await waitFor(() => expect(options()).toBeTruthy());
    act(() => box().focus());
    await user.keyboard(chord);
    expect(calls[0]!.request).toMatchObject({
      from: { kind: "pullRequest", number: 7 },
      worktree: { base },
    });
    await user.keyboard("Next" + chord);
    expect(calls[1]!.request.from).toBeUndefined();
    expect(calls[1]!.request.worktree?.base).toMatchObject({ kind: "remote", branch: "main" });
    await calls[0]!.answer(failure("Later"));
    await user.click(press(1, "Put back"));
    await waitFor(() => expect(options()).toBeTruthy());
    await user.keyboard(chord);
    expect(calls[2]!.request).toMatchObject({
      text: "Look at it",
      from: { kind: "pullRequest", number: 7 },
      worktree: { base },
    });
  });
});

describe("the key and the menu", () => {
  test("the menu sends both ways and gives the cursor back to the box", async () => {
    const { user, calls } = await open();
    expect(options()).toBeNull();
    await user.type(box(), "First");
    await user.click(options()!);
    expect(await screen.findByRole("menuitem", { name: /^Send\s*Enter/ })).toBeTruthy();
    const another = await screen.findByRole("menuitem", { name: /Send and start another/ });
    expect(another.textContent).toContain("Ctrl+Shift+Enter");
    await user.click(another);
    expect(calls).toHaveLength(1);
    expect(box().value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(box()));
    await user.type(box(), "Second");
    await user.click(options()!);
    await user.click(await screen.findByRole("menuitem", { name: /^Send\s*Enter/ }));
    expect(box().value).toBe("Second");
    await calls[1]!.answer(started("two"));
    await waitFor(() => expect(currentView(getHistory())).toEqual({ kind: "session", id: "two" }));
  });

  test("a held key, text composition and quick presses start one session at most", async () => {
    const { user, calls } = await open();
    await user.type(box(), "First");
    const key = { key: "Enter", ctrlKey: true, shiftKey: true };
    fireEvent.keyDown(box(), { ...key, repeat: true });
    fireEvent.keyDown(box(), { ...key, isComposing: true });
    expect(calls).toHaveLength(0);
    act(() => {
      fireEvent.keyDown(box(), key);
      fireEvent.keyDown(box(), key);
    });
    fireEvent.keyDown(box(), key);
    expect(calls).toHaveLength(1);
    expect(box().value).toBe("");
  });

  test("with Return for new lines only a chosen key works, and the menu always does", async () => {
    writeSavedSetting("composer.returnKey", "newline");
    const { user, calls } = await open();
    await user.type(box(), "First" + chord);
    expect(calls).toHaveLength(0);
    await user.click(options()!);
    const another = await screen.findByRole("menuitem", { name: /Send and start another/ });
    expect(another.textContent).toBe("Send and start another");
    await user.click(another);
    expect(calls.map(({ request }) => request.text)).toEqual(["First"]);
    act(() => writeSavedSetting("keyboard.shortcuts", { "session.sendNext": "Alt+J" }));
    await user.type(box(), "Second{Alt>}j{/Alt}");
    expect(calls).toHaveLength(2);
  });

  test.each([
    ["an empty box", () => {}, ""],
    [
      "an upload on its way",
      () =>
        draftFor(newSessionKey, "local").update({
          chips: [
            {
              state: "uploading",
              file: { name: "a", size: 1, kind: "file" },
              controller: new AbortController(),
            },
          ],
        }),
      "Text",
    ],
    [
      "a failed upload",
      () =>
        draftFor(newSessionKey, "local").update({
          chips: [{ state: "failed", file: { name: "a", size: 1, kind: "file" }, message: "No" }],
        }),
      "Text",
    ],
  ])("%s starts nothing", async (_, prepare, text) => {
    const { user, calls } = await open();
    if (text) await user.type(box(), text);
    act(prepare);
    act(() => box().focus());
    await user.keyboard(chord);
    expect(options()).toBeNull();
    expect(send().getAttribute("aria-disabled")).toBe("true");
    expect(calls).toHaveLength(0);
    expect(box().value).toBe(text);
  });

  test("an agent that cannot run is refused as with Send, and the message can be had back", async () => {
    const { user, calls, source } = await open();
    const agents = vi.spyOn(source, "listAgents");
    await user.type(box(), "First" + chord);
    await calls[0]!.answer(failure("Agent a is not signed in", errorCode.agentUnavailable));
    expect(texts()).toEqual(["Did not start: Agent a is not signed inFirstPut backRemove"]);
    await waitFor(() => expect(agents).toHaveBeenCalled());
  });

  test("on the page for a new automation it asks for an automation and stays there", async () => {
    const { user, calls } = await open();
    act(() => showView({ kind: "new", automation: true }));
    await user.type(box(), "Every Monday, look" + chord);
    expect(calls[0]!.request.text).toBe("Make an automation: Every Monday, look");
    expect(currentView(getHistory())).toEqual({ kind: "new", automation: true });
    expect(box().value).toBe("");
    await calls[0]!.answer(failure("Later"));
    await user.click(press(0, "Put back"));
    expect(box().value).toBe("Every Monday, look");
  });
});

describe("while speaking", () => {
  async function openMicrophone(pieces: string[]) {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    await machinesConnected(workspace.source, 2);
    act(() => showView({ kind: "usage" }));
    const ticks = new Set<() => void>();
    let chunk: (samples: Int16Array) => void = () => {};
    workspace.tools.get("local")!.dictation = createMockDictationSource({
      pieces,
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
      microphone: {
        start: async (_device, emit) => {
          chunk = emit;
          return async () => {};
        },
        inputs: async () => [],
        watchInputs: () => () => {},
      },
    });
    act(() => showView({ kind: "new" }));
    await waitFor(() => expect(pickerName()).not.toContain("Loading"));
    const starts = vi
      .spyOn(workspace.source.forMachine!("local"), "startSession")
      .mockReturnValue(new Promise(() => {}));
    const tick = () =>
      act(async () => {
        for (const run of ticks) run();
      });
    const speak = (samples: Int16Array) => act(async () => chunk(samples));
    return { user, starts, tick, speak };
  }

  test("the key finishes dictation first and then sends the words in the background", async () => {
    const { user, starts, tick } = await openMicrophone(["Fix the build"]);
    await user.click(await screen.findByRole("button", { name: "Dictate" }));
    await waitFor(() => expect(options()).toBeTruthy());
    act(() => box().focus());
    await user.keyboard(chord);
    expect(starts).not.toHaveBeenCalled();
    await tick();
    await waitFor(() => expect(starts).toHaveBeenCalledOnce());
    expect(starts.mock.calls[0]![0].text).toBe("Fix the build");
    expect(currentView(getHistory()).kind).toBe("new");
    expect(box().value).toBe("");
    expect(texts()).toEqual(["Starting the session on workstation…Fix the build"]);
  });

  test("the key finishes a recording first and then sends it in the background", async () => {
    writeSavedSetting("dictation.sendRecordings", true);
    const { user, starts, speak } = await openMicrophone([]);
    await chooseModel(user, /^Sample listener/);
    await user.click(await screen.findByRole("button", { name: "Record" }));
    await speak(new Int16Array(16_000).fill(4000));
    await waitFor(() => expect(options()).toBeTruthy());
    act(() => box().focus());
    await user.keyboard(chord);
    await waitFor(() => expect(starts).toHaveBeenCalledOnce());
    expect(starts.mock.calls[0]![0].attachments).toHaveLength(1);
    expect(currentView(getHistory()).kind).toBe("new");
    expect(texts()).toEqual(["Starting the session on workstation…Recording.wav"]);
    expect(saved().chips).toEqual([]);
  });

  test("a voice conversation has only the usual Send", async () => {
    const { user, starts } = await openMicrophone([]);
    await user.click(await screen.findByRole("button", { name: "Voice conversation" }));
    await screen.findByRole("region", { name: "Voice conversation" });
    await user.type(box(), "First");
    expect(send().getAttribute("aria-disabled")).toBeNull();
    expect(options()).toBeNull();
    await user.keyboard(chord);
    expect(starts).not.toHaveBeenCalled();
    expect(box().value).toBe("First");
  });
});

describe("when it goes wrong", () => {
  const quote = { kind: "quote", source: "Agent", text: "Said" } as const;

  test("Put back restores the whole message with its folder, and changes places with another", async () => {
    const { user, calls } = await open();
    await choose(user, folder(), /^beta/);
    act(() =>
      draftFor(newSessionKey, "local").update({
        text: "First line\nand more",
        chips: file("note"),
        excerpts: [quote],
        issue: { project: "p2", number: 7 },
      }),
    );
    act(() => remember({ draft: "First line\nand more" }));
    await waitFor(() => expect(options()).toBeTruthy());
    act(() => box().focus());
    await user.keyboard(chord);
    await calls[0]!.answer(failure("The agent is away"));
    expect(texts()).toEqual(["Did not start: The agent is awayFirst linePut backRemove"]);
    await choose(user, folder(), /^alpha/);
    await user.type(box(), "Another");
    for (let times = 0; times < 2; times++) {
      await user.click(press(0, "Put back"));
      expect(box().value).toBe("First line\nand more");
      expect(document.activeElement).toBe(box());
      expect(folder().textContent).toContain("beta");
      expect(saved()).toMatchObject({
        chips: [{ state: "ready", file: { id: "note" } }],
        excerpts: [quote],
        issue: { project: "p2", number: 7 },
      });
      expect(texts()).toEqual(["Not sentAnotherPut backRemove"]);
      await user.click(press(0, "Put back"));
      expect(box().value).toBe("Another");
      expect(folder().textContent).toContain("alpha");
      expect(saved()).toMatchObject({ chips: [], excerpts: [] });
      expect(saved().issue).toBeUndefined();
      expect(texts()).toEqual(["Not sentFirst linePut backRemove"]);
    }
  });

  test("Put back gives a key as it was written, and the saved copy lacks it", async () => {
    const { user, calls } = await open();
    const key = "ghp_" + "a1B2".repeat(9);
    fireEvent.change(box(), { target: { value: "Use " + key } });
    await user.click(box());
    await user.keyboard(chord);
    expect(calls[0]!.request.text).toBe("Use " + key);
    expect(JSON.stringify(localStorage)).not.toContain(key);
    await calls[0]!.answer(failure("Later"));
    await user.click(press(0, "Put back"));
    expect(box().value).toBe("Use " + key);
  });

  test("a failed fetch keeps its retry until its own folder comes back", async () => {
    const { source, user, calls } = await open(setup({ worktrees: true }));
    await user.type(box(), "First" + chord);
    await calls[0]!.answer(failure("Fetching failed", "fetch_failed"));
    await choose(user, folder(), /beta/);
    await user.type(box(), "Next");
    const name = "Start without fetching";
    const retry = press(0, name);
    const alpha = project("p1", "alpha");
    act(() => {
      source.put({ projects: [{ ...alpha, archived: true }] });
      fireEvent.click(retry);
    });
    expect(inRow(0).queryByRole("button", { name })).toBeNull();
    expect(press(0, "Put back")).toBeTruthy();
    expect(calls).toHaveLength(1);
    act(() => source.put({ projects: [alpha] }));
    await user.click(press(0, name));
    expect(calls[1]!.request).toMatchObject({
      project: "p1",
      text: "First",
      worktree: { base: { fetch: false } },
    });
    await calls[1]!.answer(started("one"));
    expect(box().value).toBe("Next");
    expect(folder().textContent).toContain("beta");
  });

  test("Start without fetching sends the same request once more without fetching", async () => {
    const { user, calls } = await open(setup({ worktrees: true }));
    await user.type(box(), "First" + chord);
    const { request } = calls[0]!;
    const base = { kind: "remote", remote: "origin", branch: "main", fetch: true };
    expect(request.worktree).toEqual({ base });
    await calls[0]!.answer(failure("Fetching failed", "fetch_failed"));
    expect(box().value).toBe("");
    await user.type(box(), "Next");
    await user.click(press(0, "Start without fetching"));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.request).toEqual({
      ...request,
      key: expect.any(String),
      worktree: { base: { ...base, fetch: false } },
    });
    expect(texts()).toEqual(["Creating the worktree…First"]);
    expect(box().value).toBe("Next");
    await calls[1]!.answer(started("one"));
    expect(texts()).toEqual(["StartedFirstOpen"]);
    expect(saved().kept).toEqual([]);
  });

  test("a message whose answer got lost goes again with its key and counts as started", async () => {
    const given = setup();
    vi.spyOn(given.source, "getConnection").mockReturnValue({
      source: "server",
      live: true,
      machine: "test machine",
      tooOld: false,
      state: connectedState(1, undefined, [messageKeysFeature]),
    });
    const again = vi.spyOn(given.source, "send").mockResolvedValue({ ok: true, value: undefined });
    const { user, calls } = await open(given);
    await user.type(box(), "First" + chord);
    await calls[0]!.answer({
      outcome: "not-sent",
      session: "one",
      keyed: true,
      failure: { message: appFailures.timeout },
    });
    const { key } = calls[0]!.request;
    await waitFor(() =>
      expect(again).toHaveBeenCalledExactlyOnceWith("one", "First", "start", [], undefined, key),
    );
    expect(texts()).toEqual(["StartedFirstOpen"]);
  });

  test("a lost message whose retry cannot be saved stays in its row", async () => {
    const { user, calls, source } = await open();
    vi.spyOn(source, "queue").mockReturnValue(new Promise(() => {}));
    await user.type(box(), "First" + chord);
    const set = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((name, value) => {
      if (name.startsWith("whaleshark.unsent.")) throw new DOMException("", "QuotaExceededError");
      set(name, value);
    });
    onTestFinished(() => write.mockRestore());
    await calls[0]!.answer({
      outcome: "not-sent",
      session: "one",
      failure: { message: appFailures.timeout },
    });
    expect(texts()[0]).toMatch(/^Started without its message: It is not known.*Put backRemove$/);
    expect(draftFor("one", "local").read().failure).toMatch(/still in New session/);
    await user.click(press(0, "Put back"));
    expect(box().value).toBe("First");
  });

  test("a refused message is in the box of its session with the reason", async () => {
    const { user, calls } = await open();
    act(() => rememberIssue("p1", { number: 7, state: "open", stateReason: null }));
    await user.type(box(), "First");
    act(() => draftFor(newSessionKey, "local").update({ chips: file("note") }));
    await user.keyboard(chord);
    const copied = { files: 1, bytes: 4, limit: null, skippedCount: 1, skipped: [] };
    await calls[0]!.answer({
      outcome: "not-sent",
      session: "one",
      copied,
      failure: { message: "The agent said no" },
    });
    expect(texts()).toEqual(["Started without its message: The agent said noFirstOpen"]);
    expect(saved().kept).toEqual([]);
    expect(draftFor("one", "local").read()).toMatchObject({
      text: "First",
      failure: "The agent said no",
      copied,
      chips: [{ state: "ready", file: { id: "note" } }],
    });
    await user.click(press(0, "Open"));
    await waitFor(() => expect(currentView(getHistory())).toEqual({ kind: "session", id: "one" }));
    await waitFor(() => expect(document.activeElement).toBe(box()));
    expect(box().value).toBe("First");
  });

  test.each(["taken", "unsaved"])(
    "a refused message stays in its row when the box of its session is %s",
    async (why) => {
      const { user, calls } = await open();
      await user.type(box(), "First" + chord);
      if (why === "taken") draftFor("one", "local").update({ text: "Mine" });
      else {
        const set = localStorage.setItem.bind(localStorage);
        const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((name, value) => {
          if (name.includes('"one"')) throw new DOMException("", "QuotaExceededError");
          set(name, value);
        });
        onTestFinished(() => write.mockRestore());
      }
      await calls[0]!.answer({
        outcome: "not-sent",
        session: "one",
        failure: { message: "Declined." },
      });
      expect(texts()).toEqual(["Started without its message: Declined.FirstOpenPut backRemove"]);
      expect(draftFor("one", "local").read()).toMatchObject({
        text: why === "taken" ? "Mine" : "",
        failure: "Declined. Your first message is still in New session.",
      });
      await user.click(press(0, "Put back"));
      expect(box().value).toBe("First");
      expect(rows()).toEqual([]);
    },
  );

  test("nothing is sent when the device cannot save, and the text stays", async () => {
    const { user, calls } = await open();
    await user.type(box(), "First");
    refuseToSave();
    await user.keyboard(chord);
    expect(calls).toHaveLength(0);
    expect(box().value).toBe("First");
    expect(
      screen.getByText("Could not save the message on this device, so nothing was sent."),
    ).toBeTruthy();
  });

  test("the 21st message that did not start is not sent, and the box says why", async () => {
    const { user, calls, source } = await open();
    vi.mocked(source.startSession).mockResolvedValue(failure("Later"));
    for (let count = 0; count < 20; count++) {
      fireEvent.change(box(), { target: { value: "Task " + count } });
      act(() => box().focus());
      await user.keyboard(chord);
    }
    expect(rows()).toHaveLength(20);
    vi.mocked(source.startSession).mockClear();
    await user.type(box(), "One more" + chord);
    expect(source.startSession).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(box().value).toBe("One more");
    expect(screen.getByText(/^20 messages are starting or did not start/)).toBeTruthy();
  });

  test("a broken connection leaves it open whether the session started", async () => {
    const { user, calls } = await open();
    await user.type(box(), "First" + chord);
    await calls[0]!.answer(failure(appFailures.connection_lost));
    expect(texts()).toEqual([
      "May have started. Look in the list of sessions first.FirstPut backRemove",
    ]);
    await user.click(press(0, "Put back"));
    expect(box().value).toBe("First");
    expect(saved().uncertainRemoval).toBeUndefined();
  });

  test("a connection that breaks before the session is listed does not leave the row waiting", async () => {
    const { user, source } = await open();
    let tell = () => {};
    vi.spyOn(source, "subscribeConnection").mockImplementation((listener) => {
      tell = listener;
      return () => {};
    });
    vi.mocked(source.startSession).mockResolvedValue(started("late"));
    await user.type(box(), "First" + chord);
    const connection = vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      live: false,
      machine: "test machine",
      tooOld: false,
      state: connectedState(1),
    });
    act(() => tell());
    expect(startRows()[0]?.stage).toEqual({ state: "unsure" });
    connection.mockRestore();
    act(() => source.put({ sessions: [session("late")] }));
    expect(startRows()[0]?.stage).toEqual({ state: "started", session: "late" });
  });

  test("Remove offers Undo for a while and leaves the cursor in the box", async () => {
    const { user, calls } = await open();
    await user.type(box(), "First" + chord);
    await calls[0]!.answer(failure("Later"));
    await user.click(press(0, "Remove"));
    expect(document.activeElement).toBe(box());
    expect(saved().kept).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(texts()).toEqual(["Did not start: LaterFirstPut backRemove"]);
    expect(saved().kept).toHaveLength(1);
    await user.click(press(0, "Remove"));
    await waitFor(() => expect(list()).toBeNull(), { timeout: 8000 });
    expect(saved().kept).toEqual([]);
  });
});

describe("later", () => {
  test("after a restart both a message on its way and a failed one are back, and nothing goes out", async () => {
    const app = await open();
    await app.user.type(box(), "First" + chord + "Second" + chord);
    await app.calls[1]!.answer(failure("Later"));
    const next = await restart(app);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(texts()).toEqual([
      "Not sentSecondPut backRemove",
      "May have started. Look in the list of sessions first.FirstPut backRemove",
    ]);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(next.calls).toHaveLength(0);
    await next.user.click(press(1, "Put back"));
    expect(box().value).toBe("First");
    expect(next.calls).toHaveLength(0);
  });

  test("Open shows the session, and Back leads to what was begun meanwhile", async () => {
    const { user, calls } = await open();
    await user.type(box(), "First" + chord);
    await calls[0]!.answer(started("one"));
    await user.type(box(), "Begun");
    await user.click(press(0, "Open"));
    await waitFor(() => expect(currentView(getHistory())).toEqual({ kind: "session", id: "one" }));
    await waitFor(() => expect(document.activeElement).toBe(box()));
    await act(async () => goBack());
    expect(newSessionView()).toBeTruthy();
    expect(box().value).toBe("Begun");
    expect(list()).toBeNull();
  });

  test("away from the page a success leaves nothing behind, and a failure its row and a mark", async () => {
    const { user, calls } = await open();
    await user.type(box(), "First" + chord + "Second" + chord);
    await act(async () => showView({ kind: "session", id: "old" }));
    await calls[0]!.answer(started("one"));
    expect(newSessionButton(/^New session$/)).toBeTruthy();
    await calls[1]!.answer(failure("Later"));
    const button = newSessionButton(/^New session, 1 not started$/);
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "old" });
    await user.click(button);
    expect(texts()).toEqual(["Did not start: LaterSecondPut backRemove"]);
    expect(newSessionButton(/^New session$/)).toBeTruthy();
  });

  test("at most five started sessions stay, each can be dismissed, and all go with the page", async () => {
    const { user, calls } = await open();
    for (let count = 0; count < 6; count++) {
      await user.type(box(), "Task " + count + chord);
      await calls[count]!.answer(started("s" + count));
    }
    expect(texts()).toEqual([5, 4, 3, 2, 1].map((count) => `StartedTask ${count}Open`));
    await user.click(press(0, "Dismiss"));
    expect(document.activeElement).toBe(box());
    expect(rows()).toHaveLength(4);
    await act(async () => showView({ kind: "session", id: "old" }));
    await act(async () => showView({ kind: "new" }));
    expect(list()).toBeNull();
  });

  test("another window leaves a message alone until the first one is done with it", async () => {
    const held = new Set<string>();
    const waiting = new Map<string, () => void>();
    const request = vi.fn(
      async (name: string, how: LockOptions, work: (lock: Lock | null) => unknown) => {
        if (held.has(name) && how.ifAvailable) return work(null);
        if (held.has(name)) await new Promise<void>((resolve) => waiting.set(name, resolve));
        return work({ name, mode: "exclusive" });
      },
    );
    Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "locks"));
    const at = Date.now() - 1000;
    const kept = [{ at, text: "Theirs", files: [], uncertainRemoval: true, project: "p1" }];
    localStorage.setItem(
      "whaleshark.draft." + JSON.stringify(["local", ""]),
      JSON.stringify({ at, text: "", kept }),
    );
    const name = "whaleshark.starting." + JSON.stringify(["local", at]);
    held.add(name);
    await open();
    expect(list()).toBeNull();
    held.delete(name);
    await act(async () => waiting.get(name)!());
    expect(texts()).toEqual([
      "May have started. Look in the list of sessions first.TheirsPut backRemove",
    ]);
    held.add(name);
    await act(async () => fireEvent.click(press(0, "Put back")));
    expect(box().value).toBe("");
    expect(saved().kept).toHaveLength(1);
  });
});

describe("with two computers", () => {
  async function openTwo() {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    await machinesConnected(workspace.source, 2);
    const there = workspace.source.forMachine!(build);
    const here = workspace.source.forMachine!("local");
    const connect = async (name: RegExp) => {
      await user.click(screen.getByRole("combobox", { name: "Connection" }));
      await user.click(await screen.findByRole("option", { name }));
      await waitFor(() => expect(pickerName()).not.toContain("Loading"));
    };
    return { user, workspace, here, there, connect };
  }

  test("a row names its computer, and Put back leads to the computer where it was written", async () => {
    const { user, there, here, connect } = await openTwo();
    const answer = deferred<StartOutcome>();
    const start = vi.spyOn(there, "startSession").mockReturnValue(answer.promise);
    const other = vi.spyOn(here, "startSession");
    await connect(/^build-linux/);
    await user.type(box(), "Over there");
    await waitFor(() => expect(options()).toBeTruthy());
    await user.keyboard(chord);
    expect(start).toHaveBeenCalledOnce();
    expect(box().value).toBe("");
    const wasFor = folder().textContent;
    expect(texts()).toEqual(["Starting the session on build-linux…Over there"]);
    expect(screen.getByRole("combobox", { name: "Connection" }).textContent).toContain(
      "build-linux",
    );
    await connect(/^workstation/);
    expect(texts()).toEqual(["Starting the session on build-linux…Over there"]);
    await user.type(box(), "Over here");
    await act(async () => answer.resolve(failure("Later")));
    expect(texts()).toEqual(["Did not start on build-linux: LaterOver therePut backRemove"]);
    await user.click(press(0, "Put back"));
    await waitFor(() => expect(box().value).toBe("Over there"));
    expect(screen.getByRole("combobox", { name: "Connection" }).textContent).toContain(
      "build-linux",
    );
    expect(folder().textContent).toBe(wasFor);
    await waitFor(() => expect(document.activeElement).toBe(box()));
    expect(texts()).toEqual(["Not sent. Written on workstation.Over herePut backRemove"]);
    await user.click(press(0, "Put back"));
    await waitFor(() => expect(box().value).toBe("Over here"));
    expect(texts()).toEqual(["Not sent. Written on build-linux.Over therePut backRemove"]);
    expect(other).not.toHaveBeenCalled();
  });

  test.each([
    { last: "Remove", actions: ["Remove"] },
    { last: "Undo", actions: ["Remove", "Undo"] },
  ])(
    "$last on a row while the usual Send is on its way leaves nothing of the sent message",
    async ({ actions }) => {
      const { user, there, connect } = await openTwo();
      const start = vi.spyOn(there, "startSession").mockResolvedValue(failure("Later"));
      await connect(/^build-linux/);
      await user.type(box(), "First");
      await waitFor(() => expect(options()).toBeTruthy());
      await user.keyboard(chord);
      expect(rows()).toHaveLength(1);
      const answer = deferred<StartOutcome>();
      start.mockReturnValue(answer.promise);
      await user.type(box(), "Usual one{Enter}");
      expect(start).toHaveBeenCalledTimes(2);
      for (const name of actions) await user.click(screen.getByRole("button", { name }));
      expect(saved(build).kept).toHaveLength(actions.length - 1);
      await act(async () => answer.resolve(started(build + "/s01")));
      await waitFor(() => expect(currentView(getHistory()).kind).not.toBe("new"));
      expect(saved(build).text).toBe("");
      expect(saved(build).kept).toHaveLength(actions.length - 1);
    },
  );

  test("a started session stays in its row while the person changes computers", async () => {
    const { user, there, connect } = await openTwo();
    vi.spyOn(there, "startSession").mockResolvedValue(started(build + "/s01"));
    await connect(/^build-linux/);
    await user.type(box(), "Over there");
    await waitFor(() => expect(options()).toBeTruthy());
    await user.keyboard(chord);
    expect(texts()).toEqual(["Started on build-linuxOver thereOpen"]);
    await connect(/^workstation/);
    expect(texts()).toEqual(["Started on build-linuxOver thereOpen"]);
    expect(readUnsent({ machine: build, session: build + "/s01" }).messages).toEqual([]);
  });
});
