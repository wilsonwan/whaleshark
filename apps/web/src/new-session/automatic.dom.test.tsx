import type { Entity, Result } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import type { Microphone } from "../dictation";
import { deviceVoice } from "../read-aloud";
import { chunks, hush, joined, voice } from "../test/sound";
import { draftFor, newSessionKey } from "../composer";
import { createMockDictationSource } from "../test/app";
import { writeSavedSetting } from "../saved-settings";
import { deferred } from "../test/agents";
import { chooseMode, closePicker, shownMode } from "../test/composer-picker";
import { hubFeatures, type Computer } from "../test/hub";
import { openApp } from "../test/hub-app";
import { agent, flush, machine, sessionEntity } from "../test/server";
import { resetNewSession } from "./memory";
import { chooseTarget } from "./start";

beforeEach(() => {
  localStorage.clear();
  resetNewSession();
});

type Choice = Result<"computerLinks.choose">;

const atlas = (
  id: string,
  seq = 1,
  archived = false,
  agentOverrides?: Record<string, boolean>,
): Entity => ({
  kind: "project",
  id,
  seq,
  data: {
    name: "atlas",
    path: "/work/atlas",
    trust: "ask",
    sharedKey: "github.com/acme/atlas",
    ...(archived && { archived: true }),
    ...(agentOverrides && { agentOverrides }),
  },
});

async function setArchived(computer: Computer, id: string, archived: boolean) {
  const seq = archived ? 2 : 3;
  await act(async () => {
    computer.emit({
      name: "directory.changed",
      data: { epoch: "e", previous: seq - 1, seq, entities: [atlas(id, seq, archived)] },
    });
    await flush();
  });
}

/** Kiln shares its work. Lamp has the same project under another id. */
async function start(
  shares = true,
  dictation = createMockDictationSource({ ticker: () => () => {} }),
  copilot = false,
) {
  let choose = (): Choice | Promise<Choice> => ({ state: "none", message: "Not set" });
  const { user, computers, workspace } = openApp(["Kiln", "Lamp"], (all) => {
    for (const [index, one] of all.entries()) {
      if (copilot && index === 0) one.connect([...hubFeatures, "copilot-options"]);
      const entities = [machine(one.name, 1), atlas(`p${index + 1}`)];
      if (index === 1)
        entities.push({
          kind: "project",
          id: "p3",
          seq: 1,
          data: { name: "local", path: "/work/local", trust: "ask" },
        });
      Object.assign(one.answers, {
        "directory.subscribe": () => ({ epoch: "e", seq: 1, reset: true, entities }),
        "timeline.fetch": () => ({ items: [], older: false }),
        "agents.list": () => ({
          agents: [
            {
              ...(copilot ? agent("copilot", "Copilot") : agent("fake", "Fake")),
              ...(copilot && { capabilities: { models: true } }),
              permissionModes: [
                { mode: "ask", enforcedBy: "agent" },
                { mode: "full-access", enforcedBy: "agent" },
              ],
            },
          ],
        }),
        "agents.models": () => ({
          models: [
            {
              id: "alpha",
              name: "Alpha",
              description: null,
              default: true,
              thinkingLevels: [],
              contextTiers: [
                { id: "small", tokens: 200000, extraCost: false },
                { id: "large", tokens: 1000000, extraCost: false },
              ],
              defaultContextTier: "small",
            },
          ],
        }),
        "worktrees.bases": () => ({
          current: { branch: "main", commit: "abcdef0" },
          local: [],
          remote: [{ remote: "origin", branch: "main" }],
          default: { kind: "remote", remote: "origin", branch: "main" },
          truncated: false,
          omitted: 0,
          defaults: { worktreeByDefault: false, defaultBase: null, copyIgnored: [] },
        }),
        "sessions.start": () => {
          one.emit({
            name: "directory.changed",
            data: { epoch: "e", previous: 1, seq: 2, entities: [sessionEntity("new", 2)] },
          } as never);
          return { session: sessionEntity("new", 2) };
        },
        "computerLinks.choose": () => choose(),
      });
    }
  });
  const [kiln, lamp] = computers as [Computer, Computer];
  await act(async () => {
    writeSavedSetting("hub.computer", kiln.id);
    await flush();
    kiln.tellLinks({ uses: true, shares });
    await flush();
  });
  workspace.tools.get(kiln.connection)!.dictation = dictation;
  act(() => chooseTarget(kiln.connection));
  const connection = await screen.findByRole("combobox", { name: "Connection" });
  const send = async (text: string) => {
    await user.type(screen.getByRole("textbox", { name: "Message" }), text);
    await user.click(screen.getByRole("button", { name: "Send" }));
  };
  const answers = (next: typeof choose) => {
    choose = next;
  };
  workspace.tools.get(lamp.connection)!.dictation = dictation;
  return { user, kiln, lamp, connection, send, answers };
}

test("a new session begins with Automatic and starts on the chosen computer", async () => {
  const h = await start();
  await waitFor(() => expect(h.connection.textContent).toContain("Automatic"));
  h.answers(() => ({ state: "chosen", computer: h.lamp.id }));
  await h.send("Build it");
  await waitFor(() => expect(h.lamp.of("sessions.start")).toHaveLength(1));
  expect(h.lamp.of("sessions.start")[0]).toMatchObject({ project: "p2", agent: "fake" });
  expect(h.kiln.of("sessions.start")).toEqual([]);
  expect(h.kiln.of("computerLinks.choose")).toEqual([
    expect.objectContaining({ project: "p1", agent: "fake", among: [h.kiln.id, h.lamp.id] }),
  ]);
});

test("Automatic can choose an older computer when Copilot suggests a window", async () => {
  const h = await start(true, undefined, true);
  await screen.findByRole("button", { name: /Context window 1M/ });
  expect(h.connection.textContent).toContain("Automatic");
  h.answers(() => ({ state: "chosen", computer: h.lamp.id }));
  await h.send("Build it");
  expect(h.kiln.of("computerLinks.choose")).toHaveLength(1);
  await waitFor(() => expect(h.lamp.of("sessions.start")).toHaveLength(1));
  const request = h.lamp.of("sessions.start")[0];
  expect(request).toMatchObject({ project: "p2", agent: "copilot" });
  expect(request).not.toHaveProperty("contextTier");
  expect(request).not.toHaveProperty("model");
});

test("Automatic uses the suggested Copilot window when it chooses this computer", async () => {
  const h = await start(true, undefined, true);
  await screen.findByRole("button", { name: /Context window 1M/ });
  h.answers(() => ({ state: "chosen", computer: h.kiln.id }));
  await h.send("Build it");
  expect(h.kiln.of("computerLinks.choose")).toHaveLength(1);
  expect(h.kiln.of("sessions.start")[0]).toMatchObject({ model: "alpha", contextTier: "large" });
});

test("choosing a Copilot window explicitly keeps the session on this computer", async () => {
  const h = await start(true, undefined, true);
  await h.user.click(await screen.findByRole("button", { name: /Context window 1M/ }));
  await h.user.click(await screen.findByRole("button", { name: /^Context window/ }));
  await h.user.click(await screen.findByRole("button", { name: /200K tokens/ }));
  await h.send("Build here");
  expect(h.kiln.of("computerLinks.choose")).toHaveLength(0);
  expect(h.kiln.of("sessions.start")[0]).toMatchObject({ model: "alpha", contextTier: "small" });
});

test("Automatic leaves out a computer that does not allow the agent in this folder", async () => {
  const h = await start();
  await waitFor(() => expect(h.connection.textContent).toContain("Automatic"));
  await act(async () => {
    h.lamp.emit({
      name: "directory.changed",
      data: {
        epoch: "e",
        previous: 1,
        seq: 2,
        entities: [atlas("p2", 2, false, { fake: false })],
      },
    });
    await flush();
  });
  h.answers(() => ({ state: "chosen", computer: h.kiln.id }));
  await h.send("Start locally");
  expect(h.kiln.of("computerLinks.choose")).toEqual([
    expect.objectContaining({ project: "p1", among: [h.kiln.id] }),
  ]);
});

test("Automatic leaves out the archived copy of a shared folder", async () => {
  const h = await start();
  await waitFor(() => expect(h.connection.textContent).toContain("Automatic"));
  await setArchived(h.lamp, "p2", true);
  h.answers(() => ({ state: "chosen", computer: h.kiln.id }));
  await h.send("Build here");
  expect(h.kiln.of("computerLinks.choose")).toEqual([
    expect.objectContaining({ project: "p1", among: [h.kiln.id] }),
  ]);
  expect(h.kiln.of("sessions.start")[0]).toMatchObject({ project: "p1" });
  expect(h.lamp.of("sessions.start")).toEqual([]);
});

const chord = "{Control>}{Shift>}{Enter}{/Shift}{/Control}";
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

test.each(["Kiln", "Lamp"])(
  "the draft stays put when %s archives the folder while Automatic chooses a computer",
  async (name) => {
    const h = await start();
    const choice = deferred<Choice>();
    h.answers(() => choice.promise);
    await h.send("Build it");
    expect(h.kiln.of("computerLinks.choose")).toHaveLength(1);
    if (name === "Kiln") await setArchived(h.kiln, "p1", true);
    else await setArchived(h.lamp, "p2", true);
    await act(async () => {
      choice.resolve({ state: "chosen", computer: h.lamp.id });
      await flush();
    });
    expect(h.lamp.of("sessions.start")).toEqual([]);
    expect(h.kiln.of("sessions.start")).toEqual([]);
    expect(box().value).toBe("Build it");
    expect(await screen.findByText(/Choose another folder or bring this one back/)).toBeTruthy();
  },
);

test("a message sent in the background stays in the box until its computer is found", async () => {
  const h = await start();
  const choice = deferred<Choice>();
  const answers: Choice[] = [{ state: "waiting", place: 1 }];
  h.answers(() => answers.shift() ?? choice.promise);
  h.lamp.answers["sessions.send"] = () => ({});
  await h.user.type(box(), "First" + chord);
  await screen.findByText(/All computers are full/);
  expect(box().value).toBe("First");
  expect(screen.queryByRole("list", { name: "Sent from here" })).toBeNull();
  await act(async () => choice.resolve({ state: "chosen", computer: h.lamp.id }));
  await waitFor(() => expect(h.lamp.of("sessions.start")).toHaveLength(1));
  expect(h.lamp.of("sessions.start")[0]).toMatchObject({ project: "p2" });
  await waitFor(() => expect(box().value).toBe(""));
  await waitFor(() =>
    expect(screen.getByRole("list", { name: "Sent from here" }).textContent).toBe(
      "Started on LampFirstOpen",
    ),
  );
  expect(h.connection.textContent).toContain("Automatic");
  h.answers(() => ({ state: "chosen", computer: h.kiln.id }));
  await h.user.type(box(), "Second" + chord);
  await waitFor(() => expect(h.kiln.of("sessions.start")).toHaveLength(1));
  await waitFor(() => expect(box().value).toBe(""));
});

test("Remove on a row does not end the wait for a computer", async () => {
  const h = await start();
  const request = h.lamp.server.request.bind(h.lamp.server);
  h.lamp.server.request = async (method, params) => {
    if (method !== "sessions.start") return request(method, params);
    return { outcome: "error", code: "internal", message: "Later" };
  };
  h.answers(() => ({ state: "chosen", computer: h.lamp.id }));
  await h.user.type(box(), "First" + chord);
  const remove = await screen.findByRole("button", { name: "Remove" });
  h.lamp.server.request = request;
  const choice = deferred<Choice>();
  const answers: Choice[] = [{ state: "waiting", place: 1 }];
  h.answers(() => answers.shift() ?? choice.promise);
  await h.send("Second");
  await screen.findByText(/All computers are full/);
  await h.user.click(remove);
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(screen.getByText(/All computers are full/)).toBeTruthy();
  await act(async () => choice.resolve({ state: "chosen", computer: h.lamp.id }));
  await waitFor(() => expect(h.lamp.of("sessions.start")).toHaveLength(1));
});

test("Stop waiting keeps a message that was to go out in the background", async () => {
  const h = await start();
  const choice = deferred<Choice>();
  const answers: Choice[] = [{ state: "waiting", place: 1 }];
  h.answers(() => answers.shift() ?? choice.promise);
  await h.user.type(box(), "First" + chord);
  await h.user.click(await screen.findByRole("button", { name: "Stop waiting" }));
  await act(async () => {
    choice.resolve({ state: "chosen", computer: h.lamp.id });
    await flush();
  });
  expect(h.lamp.of("sessions.start")).toEqual([]);
  expect(box().value).toBe("First");
});

test("without a connection the key and the menu do no more than Send", async () => {
  const h = await start(false);
  await h.user.type(box(), "First");
  expect(screen.getByRole("button", { name: "Send options" })).toBeTruthy();
  await act(async () => h.kiln.disconnect());
  act(() => box().focus());
  await h.user.keyboard(chord);
  expect(screen.queryByRole("button", { name: "Send options" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-disabled")).toBe("true");
  expect(h.kiln.of("sessions.start")).toEqual([]);
  expect(box().value).toBe("First");
});

async function failedAutomaticFetch() {
  const h = await start();
  h.answers(() => ({ state: "chosen", computer: h.lamp.id }));
  const request = h.lamp.server.request.bind(h.lamp.server);
  const attempts = vi.fn();
  h.lamp.server.request = async (method, params) => {
    if (method !== "sessions.start") return request(method, params);
    attempts(params);
    return { outcome: "error", code: "fetch_failed", message: "Fetch failed" };
  };
  await h.user.click(screen.getByRole("combobox", { name: "Folder or worktree" }));
  await h.user.click(await screen.findByRole("option", { name: "In a new worktree" }));
  await h.send("Build it");
  await screen.findByText("Start without fetching");
  return { ...h, attempts };
}

test("a fetch retry follows the folder on the computer Automatic actually chose", async () => {
  const h = await failedAutomaticFetch();
  await setArchived(h.lamp, "p2", true);
  await waitFor(() => expect(screen.queryByText("Start without fetching")).toBeNull());
  expect(box().value).toBe("Build it");
  expect(h.attempts).toHaveBeenCalledOnce();
  await setArchived(h.lamp, "p2", false);
  await h.user.click(await screen.findByText("Start without fetching"));
  expect(h.attempts.mock.calls[1]?.[0]).toMatchObject({
    project: "p2",
    worktree: { base: { fetch: false } },
  });
  expect(box().value).toBe("Build it");
});

test("choosing the original computer drops the fetch retry for the automatic choice", async () => {
  const h = await failedAutomaticFetch();
  await h.user.click(h.connection);
  await h.user.click(await screen.findByRole("option", { name: "Kiln" }));
  expect(screen.queryByText("Start without fetching")).toBeNull();
  await h.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(h.kiln.of("sessions.start")).toHaveLength(1));
  expect(h.attempts).toHaveBeenCalledOnce();
});

test("a folder can be named once a computer is chosen", async () => {
  const h = await start();
  await waitFor(() => expect(h.connection.textContent).toContain("Automatic"));
  const entry = async () => {
    await h.user.click(screen.getByRole("button", { name: "Add to the message" }));
    return screen.findByRole("menuitem", { name: /^A folder on the computer/ });
  };
  const grey = await entry();
  expect(grey.getAttribute("aria-disabled")).toBe("true");
  expect(grey.textContent).toContain("Choose a computer first");
  await h.user.keyboard("{Escape}");
  await h.user.click(h.connection);
  await h.user.click(await screen.findByRole("option", { name: "Kiln" }));
  expect((await entry()).getAttribute("aria-disabled")).toBeNull();
});

test("it says that it waits in line, goes on by itself, and can be stopped", async () => {
  const h = await start();
  let isChosen: ((choice: Choice) => void) | undefined;
  const answers: Choice[] = [{ state: "waiting", place: 2 }];
  const next = () => answers.shift() ?? new Promise<Choice>((resolve) => (isChosen = resolve));
  h.answers(next);
  await h.send("Build it");
  expect(await screen.findByText(/All computers are full\..*Place in line: 2/)).toBeTruthy();
  await h.user.click(screen.getByRole("button", { name: "Stop waiting" }));
  expect(screen.queryByText(/All computers are full/)).toBeNull();
  await act(async () => isChosen!({ state: "chosen", computer: h.lamp.id }));
  expect(h.lamp.of("sessions.start")).toEqual([]);
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(box.value).toBe("Build it");

  h.answers(() => ({ state: "chosen", computer: h.lamp.id }));
  await h.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(h.lamp.of("sessions.start")).toHaveLength(1));
  const tickets = h.kiln
    .of("computerLinks.choose")
    .map((one) => (one as { ticket: string }).ticket);
  expect(tickets[0]).toBe(tickets[1]);
  expect(tickets[2]).not.toBe(tickets[0]);
});

test("changing permissions cancels Automatic until the person sends again", async () => {
  const h = await start();
  const choice = deferred<Choice>();
  h.answers(() => choice.promise);
  await chooseMode(h.user, "Full access");
  await closePicker(h.user);
  await h.send("Build it");
  expect(h.kiln.of("computerLinks.choose")).toHaveLength(1);
  await chooseMode(h.user, "Ask for everything");
  expect(shownMode()).toBe("Ask for everything");
  await closePicker(h.user);
  await act(async () => {
    choice.resolve({ state: "chosen", computer: h.lamp.id });
    await flush();
  });
  expect(h.lamp.of("sessions.start")).toEqual([]);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
    "Build it",
  );
  await h.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(h.lamp.of("sessions.start")).toEqual([expect.objectContaining({ mode: "ask" })]),
  );
});

test("waiting for a computer blocks dictation and cancels the start if the draft changes", async () => {
  const h = await start();
  const choice = deferred<Choice>();
  const answers: Choice[] = [{ state: "waiting", place: 1 }];
  h.answers(() => answers.shift() ?? choice.promise);
  await h.send("Fix the build");
  await screen.findByText(/All computers are full/);
  const dictate = screen.getByRole<HTMLButtonElement>("button", { name: "Dictate" });
  expect(dictate.disabled).toBe(true);
  await h.user.keyboard("{Control>}{Shift>}D{/Shift}{/Control}");
  const draft = draftFor(newSessionKey, h.kiln.connection);
  expect(draft.read().dictation).toBeUndefined();
  const text = "Fix the build. Keep the existing API";
  act(() => draft.update({ text }));
  expect(screen.queryByText(/All computers are full/)).toBeNull();
  expect(dictate.disabled).toBe(false);
  await act(async () => {
    choice.resolve({ state: "chosen", computer: h.lamp.id });
    await flush();
  });
  expect(h.lamp.of("sessions.start")).toEqual([]);
  expect(draft.read().text).toBe(text);
});

async function queuedConversation(fromLamp = false) {
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => [{ voiceURI: "v1", name: "Voice", lang: "en", localService: true }],
    addEventListener() {},
    removeEventListener() {},
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  writeSavedSetting("readAloud.from", deviceVoice);
  const ticks = new Set<() => void>();
  const stop = vi.fn(async () => {});
  const pieces = ["Fix the build"];
  const open = vi.fn<Microphone["start"]>(async () => stop);
  const h = await start(
    true,
    createMockDictationSource({
      pieces,
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
      microphone: { start: open, inputs: async () => [], watchInputs: () => () => {} },
    }),
  );
  if (fromLamp) act(() => chooseTarget(h.lamp.connection));
  const choice = deferred<Choice>();
  const answers: Choice[] = [{ state: "waiting", place: 1 }];
  h.answers(() => answers.shift() ?? choice.promise);
  const talk = { name: "Voice conversation" };
  await h.user.click(await screen.findByRole("button", talk));
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  const record = () =>
    act(async () => {
      for (const piece of chunks(joined(hush(600), voice(1200), hush(1200))))
        open.mock.calls.at(-1)![1](piece);
    });
  const tick = () =>
    act(async () => {
      for (const run of ticks) run();
    });
  const speak = async () => {
    await record();
    await tick();
    await screen.findByText(/All computers are full/);
  };
  await speak();
  return { h, open, stop, choice, answers, speak, talk, record, tick, pieces };
}

test.each(["Mute", "Pause"])(
  "a queued voice request keeps %s when the session opens",
  async (name) => {
    const { h, open, choice } = await queuedConversation();
    await h.user.click(screen.getByRole("button", { name }));
    h.kiln.answers["sessions.send"] = () => ({});
    await act(async () => choice.resolve({ state: "chosen", computer: h.kiln.id }));
    await waitFor(() => expect(h.kiln.of("sessions.send")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("What should your agent do?")).toBeNull());
    const panel = within(await screen.findByRole("region", { name: "Voice conversation" }));
    expect(open).toHaveBeenCalledOnce();
    await h.user.click(panel.getByRole("button", { name: name === "Mute" ? "Mute" : "Resume" }));
    expect(open).toHaveBeenCalledTimes(2);
  },
);

async function creatingConversation() {
  const queued = await queuedConversation();
  const { h, open, choice } = queued;
  h.kiln.answers["sessions.send"] = () => ({});
  const create = deferred<void>();
  const startSession = h.kiln.answers["sessions.start"]!;
  h.kiln.answers["sessions.start"] = async (params) => {
    await create.promise;
    return startSession(params);
  };
  await act(async () => choice.resolve({ state: "chosen", computer: h.kiln.id }));
  await screen.findByText("Starting the session");
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  await queued.record();
  return { ...queued, create };
}

test("speech during session creation follows the first message on the same microphone", async () => {
  const { h, open, stop, create, pieces, tick } = await creatingConversation();
  await act(async () => create.resolve());
  await waitFor(() => expect(screen.queryByText("What should your agent do?")).toBeNull());
  pieces[0] = "Then test it";
  await tick();
  expect(h.kiln.of("sessions.send")).toMatchObject([
    { text: "Fix the build" },
    { text: "Then test it" },
  ]);
  expect(open).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledOnce();
});

test.each(["Mute", "Pause"])(
  "%s during a pending follow-up stays chosen in the new session",
  async (name) => {
    const { h, open, create, tick } = await creatingConversation();
    await h.user.click(screen.getByRole("button", { name }));
    await act(async () => create.resolve());
    await waitFor(() => expect(screen.queryByText("What should your agent do?")).toBeNull());
    await tick();
    expect(h.kiln.of("sessions.send")).toHaveLength(1);
    expect(open).toHaveBeenCalledTimes(2);
    await h.user.click(screen.getByRole("button", { name: name === "Mute" ? "Mute" : "Resume" }));
    expect(open).toHaveBeenCalledTimes(3);
  },
);

test("losing the original computer keeps speech while another computer chooses", async () => {
  const { h } = await queuedConversation(true);
  expect(h.kiln.of("computerLinks.choose").length).toBeGreaterThan(0);
  await act(async () => h.lamp.disconnect());
  expect(screen.queryByText(/All computers are full/)).toBeNull();
  expect(draftFor(newSessionKey, h.lamp.connection).read().text).toBe("Fix the build");
});

test("disconnecting during automatic selection keeps the spoken request", async () => {
  const { h } = await queuedConversation();
  await act(async () => h.kiln.disconnect());
  expect(screen.queryByText(/All computers are full/)).toBeNull();
  expect(draftFor(newSessionKey, h.kiln.connection).read().text).toBe("Fix the build");
});

test("a voice conversation stops listening while Automatic waits and resumes when stopped", async () => {
  const { h, open, stop, choice, answers, speak, talk } = await queuedConversation();
  expect(stop).toHaveBeenCalledOnce();
  await h.user.click(screen.getByRole("button", { name: "Stop waiting" }));
  expect(open).toHaveBeenCalledTimes(2);
  answers.push({ state: "waiting", place: 1 });
  await speak();
  await h.user.click(screen.getByRole("button", { name: "End" }));
  expect(screen.queryByRole("button", talk)).toBeNull();
  await h.user.click(screen.getByRole("button", { name: "Stop waiting" }));
  await act(async () => choice.resolve({ state: "chosen", computer: h.lamp.id }));
  expect(h.lamp.of("sessions.start")).toEqual([]);
});

test("changing folders stops the wait and keeps the replacement message", async () => {
  const h = await start();
  act(() => chooseTarget(h.lamp.connection));
  const choice = deferred<Choice>();
  let waiting = true;
  h.answers(() => {
    if (!waiting) return choice.promise;
    waiting = false;
    return { state: "waiting", place: 1 };
  });
  await h.send("Build it");
  await screen.findByText(/All computers are full/);
  await h.user.click(screen.getByRole("combobox", { name: "Folder" }));
  await h.user.click(await screen.findByRole("option", { name: "local" }));
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await h.user.clear(box);
  await h.user.type(box, "New message");
  await act(async () => {
    choice.resolve({ state: "chosen", computer: h.kiln.id });
    await flush();
  });
  expect(h.kiln.of("sessions.start")).toEqual([]);
  expect(h.lamp.of("sessions.start")).toEqual([]);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
    "New message",
  );
});

test("it says why no computer can take the session, and keeps the text", async () => {
  const h = await start();
  h.answers(() => ({ state: "none", message: "Lamp is never chosen by itself" }));
  await h.send("Build it");
  expect(await screen.findByText("Lamp is never chosen by itself")).toBeTruthy();
  expect(h.kiln.of("sessions.start")).toEqual([]);
});

test("a computer that the person picks is used without asking", async () => {
  const h = await start();
  await h.user.click(h.connection);
  const list = within(await screen.findByRole("listbox"));
  await h.user.click(list.getByRole("option", { name: "Kiln" }));
  await h.send("Build it");
  await waitFor(() => expect(h.kiln.of("sessions.start")).toHaveLength(1));
  expect(h.kiln.of("computerLinks.choose")).toEqual([]);
});

test("there is no Automatic while no computer shares its work", async () => {
  const { connection } = await start(false);
  expect(connection.textContent).toContain("Kiln");
});
