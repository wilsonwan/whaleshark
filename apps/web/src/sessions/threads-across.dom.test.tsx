import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test } from "vite-plus/test";
import { createMachinesStore } from "../machines";
import { renderApp, showView } from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { missionId } from "../test/missions";
import {
  focused,
  idOf,
  listPlace,
  menuOpened,
  row,
  sourceOf,
  threadPlace,
  view,
} from "../test/project-threads";
import { mergedSource } from "./merged-source";

beforeEach(useFastClock);

/** Two computers that have a project each, with the threads in every state. */
async function twoComputers(change?: Parameters<typeof sourceOf>[0]) {
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge")]);
  const store = createMachinesStore(machines.part);
  const here = sourceOf();
  const there = sourceOf(change);
  const source = mergedSource(store, (one) => (one.id === forgeId ? there : here));
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 2);
  return { user, here, there };
}

test("with two computers, each action goes to the project of its own", async () => {
  const { user, here, there } = await twoComputers();
  const stateOf = async (own: typeof here, name: string) => {
    const { threads } = await own.missions!.call("missions.threads", { id: missionId });
    return threads.find(({ id }) => id === idOf(name))!;
  };
  for (const [machine, own, other, name] of [
    [forgeId, there, here, "names"],
    ["local", here, there, "invite"],
  ] as const) {
    act(() => showView({ ...listPlace, machine }));
    await waitFor(() => expect(row(name)).toBeTruthy());
    const press = async (key: string) => {
      act(() => row(name).focus());
      fireEvent.contextMenu(row(name));
      await menuOpened();
      await user.keyboard(key);
    };
    await press("p");
    const pinned = (one: typeof here) =>
      one.getState()!.sessions.find(({ id }) => id === name)!.pinnedAt !== null;
    await waitFor(() => expect(pinned(own)).toBe(true));
    expect(pinned(other)).toBe(false);
    await press("a");
    await waitFor(async () => expect((await stateOf(own, name)).state).toBe("resolved"));
    expect((await stateOf(other, name)).state).toBe("idle");
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(async () => expect((await stateOf(own, name)).state).toBe("idle"));
    await waitFor(() => expect(focused()).toBe(row(name)));
    await user.keyboard("{F2}");
    const field = await screen.findByRole("textbox", { name: "Name of the thread" });
    await user.clear(field);
    await user.type(field, `Name on ${machine}{Enter}`);
    await waitFor(async () => expect((await stateOf(own, name)).title).toBe(`Name on ${machine}`));
    expect((await stateOf(other, name)).title).not.toContain("Name on");
    await press("o");
    await waitFor(() =>
      expect(view()).toMatchObject({ kind: "session", id: `${machine}/${name}` }),
    );
  }
});

test("a link in the chat leads to the project of its own computer", async () => {
  const time = Date.now();
  const says = {
    kind: "agent",
    author: "Sample agent",
    model: null,
    streaming: false,
    time,
  } as const;
  const { user } = await twoComputers(({ sample }) => {
    sample.timelines.chat = [
      { ...says, id: "a1", text: `See [the laptop](thread:${idOf("laptop")}).` },
    ];
    Object.assign(sample.timelines, {
      laptop: [{ ...says, id: "a2", text: "The laptop is repaired." }],
    });
  });
  act(() => showView({ ...listPlace, machine: forgeId }));
  await user.click(await screen.findByRole("button", { name: "the laptop" }));
  expect(view()).toEqual({ ...threadPlace("laptop"), machine: forgeId });
  expect(await screen.findByText("The laptop is repaired.")).toBeTruthy();
});
