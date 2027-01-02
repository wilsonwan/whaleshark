import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test } from "vite-plus/test";
import { createMachinesStore } from "../machines";
import { renderApp, showView } from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { missionId } from "../test/missions";
import { focused, idOf, listPlace, menuOpened, row, sourceOf, view } from "../test/project-threads";
import { mergedSource } from "./merged-source";

beforeEach(useFastClock);

// In parts: all of it in one test took more than five seconds on a busy machine.
test.each([
  [forgeId, "names", "menu"],
  [forgeId, "names", "name"],
  ["local", "invite", "menu"],
  ["local", "invite", "name"],
] as const)(
  "with two computers, each action on %s goes to the project of its own (%s, %s)",
  async (machine, name, part) => {
    const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge")]);
    const store = createMachinesStore(machines.part);
    const here = sourceOf();
    const there = sourceOf();
    const source = mergedSource(store, (one) => (one.id === forgeId ? there : here));
    const stop = store.start();
    onTestFinished(() => {
      stop();
      source.close();
    });
    const { user } = renderApp({ source: source.root });
    await machinesConnected(source.root, 2);
    const stateOf = async (own: typeof here, name: string) => {
      const { threads } = await own.missions!.call("missions.threads", { id: missionId });
      return threads.find(({ id }) => id === idOf(name))!;
    };
    const [own, other] = machine === forgeId ? [there, here] : [here, there];
    {
      act(() => showView({ ...listPlace, machine }));
      await waitFor(() => expect(row(name)).toBeTruthy());
      const press = async (key: string) => {
        act(() => row(name).focus());
        fireEvent.contextMenu(row(name));
        await menuOpened();
        await user.keyboard(key);
      };
      if (part === "menu") {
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
        return;
      }
      act(() => row(name).focus());
      await user.keyboard("{F2}");
      const field = await screen.findByRole("textbox", { name: "Name of the thread" });
      await user.clear(field);
      await user.type(field, `Name on ${machine}{Enter}`);
      await waitFor(async () =>
        expect((await stateOf(own, name)).title).toBe(`Name on ${machine}`),
      );
      expect((await stateOf(other, name)).title).not.toContain("Name on");
      await press("o");
      await waitFor(() =>
        expect(view()).toMatchObject({ kind: "session", id: `${machine}/${name}` }),
      );
    }
  },
);
