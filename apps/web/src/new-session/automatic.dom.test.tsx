import type { Entity, Result } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { deferred } from "../test/agents";
import { chooseMode, closePicker, shownMode } from "../test/composer-picker";
import type { Computer } from "../test/hub";
import { openApp } from "../test/hub-app";
import { agent, flush, machine, sessionEntity } from "../test/server";
import { resetNewSession } from "./memory";
import { chooseTarget } from "./start";

beforeEach(() => {
  localStorage.clear();
  resetNewSession();
});

type Choice = Result<"computerLinks.choose">;

const atlas = (id: string): Entity => ({
  kind: "project",
  id,
  seq: 1,
  data: { name: "atlas", path: "/work/atlas", trust: "ask", sharedKey: "github.com/acme/atlas" },
});

/** Kiln shares its work. Lamp has the same project under another id. */
async function start(shares = true) {
  let choose = (): Choice | Promise<Choice> => ({ state: "none", message: "Not set" });
  const { user, computers } = openApp(["Kiln", "Lamp"], (all) => {
    for (const [index, one] of all.entries()) {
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
        "agents.list": () => ({
          agents: [
            {
              ...agent("fake", "Fake"),
              permissionModes: [
                { mode: "ask", enforcedBy: "agent" },
                { mode: "full-access", enforcedBy: "agent" },
              ],
            },
          ],
        }),
        "worktrees.bases": () => ({
          current: { branch: "main", commit: null },
          local: [],
          remote: [],
          default: { kind: "current" },
          truncated: false,
          omitted: 0,
          defaults: { worktreeByDefault: false, defaultBase: null, copyIgnored: [] },
        }),
        "sessions.start": () => {
          one.emit({
            name: "directory.changed",
            data: { epoch: "e", after: 1, seq: 2, entities: [sessionEntity("new", 2)] },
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
  act(() => chooseTarget(kiln.connection));
  const connection = await screen.findByRole("combobox", { name: "Connection" });
  const send = async (text: string) => {
    await user.type(screen.getByRole("textbox", { name: "Message" }), text);
    await user.click(screen.getByRole("button", { name: "Send" }));
  };
  const answers = (next: typeof choose) => {
    choose = next;
  };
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
