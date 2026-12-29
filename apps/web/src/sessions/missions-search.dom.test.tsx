import { act, screen, waitFor, within } from "@testing-library/react";
import {
  conversationSearchFeature,
  type Entity,
  missionConversationSearchFeature,
  missionsFeature,
} from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { createMachinesStore } from "../machines";
import { currentView, getHistory, renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { useFastClock } from "../test/fast-clock";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { friends, missionId } from "../test/missions";
import { connectedState, liveSource, onLocal, result, sessionEntity } from "../test/server";
import { createMockSource, project } from "../test/sessions";
import { mergedSource } from "./merged-source";

beforeEach(useFastClock);

const missionData = {
  title: "The new shop",
  icon: "",
  state: "working",
  session: null,
  done: 0,
  total: 1,
  needsYou: 0,
  newDecisions: 0,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
};

const field = () => screen.getByRole<HTMLInputElement>("combobox", { name: /^Search/ });
const row = (name: string | RegExp) => screen.getByRole("option", { name });
const rows = (group: string) => {
  const found = screen.queryByRole("group", { name: group });
  if (!found) return [];
  const options = within(found).getAllByRole("option");
  return options.map((option) => option.querySelector(".truncate")?.textContent);
};

async function openPalette(user: ReturnType<typeof renderApp>["user"], words: string) {
  await user.keyboard("{Control>}k{/Control}");
  await waitFor(() => expect(document.activeElement).toBe(field()));
  await user.paste(words);
}

test("a project found says its computer, and a search in it asks only that one", async () => {
  const serverId = "22222222-0000-4000-8000-000000000000";
  const list = [localSummary(), sshSummary(forgeId, "Forge", undefined, { serverId })];
  const store = createMachinesStore(fakeMachines(list).part);
  const here = createMockSource({ projects: [project("p1")], sessions: [] });
  const { sample, mission } = friends();
  const there = createMockSource(sample, { missions: [{ ...mission, named: {} }] });
  const source = mergedSource(store, (one) => (one.id === forgeId ? there : here));
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 2);
  const asksHere = vi.spyOn(here, "searchInside");
  const asksThere = vi.spyOn(there, "searchInside");

  await openPalette(user, "first release");
  expect(row(/^First release for friends.*Forge/)).toBeTruthy();
  await waitFor(() => expect(asksHere).toHaveBeenCalled());
  asksHere.mockClear();
  asksThere.mockClear();
  await user.click(row("Search in “First release for friends”"));
  await waitFor(() => expect(rows("Threads")).toContain("Windows installer"));
  await user.paste("hub");
  await waitFor(() => expect(asksThere).toHaveBeenCalled());
  expect(asksThere.mock.calls[0]![2]).toEqual({ machine: forgeId, mission: missionId });
  expect(asksHere).not.toHaveBeenCalled();
  await waitFor(() => expect(rows("In conversations")).toEqual(["First release for friends"]));
  await user.keyboard("{Escape}");
  await user.clear(field());
  await user.paste("windows installer");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const opened = { kind: "mission", machine: forgeId, id: missionId };
  expect(currentView(getHistory())).toMatchObject({ ...opened, thread: "windows".padEnd(22, "_") });
});

describe("a search in one project on a server", () => {
  const mission = "new".padEnd(22, "_");
  const part = "window".padEnd(22, "_");
  const entities = [
    { kind: "project", id: "p1", seq: 1, data: { name: "website", path: "/code/website" } },
    { kind: "mission", id: mission, seq: 1, data: missionData },
    {
      kind: "mission-thread",
      id: part,
      seq: 1,
      data: {
        mission,
        title: "Fix the shop window",
        state: "idle",
        since: 1,
        session: "window",
        about: "",
        origin: "coordinator",
        resolvedAt: null,
        resolvedBy: null,
        createdAt: 1,
      },
    },
    sessionEntity("window", 1, { mission: { id: mission, part: part } }),
  ] as Entity[];

  async function onServer(features: string[]) {
    const { fake, source } = await liveSource({ entities });
    const all = [missionsFeature, conversationSearchFeature, ...features];
    act(() => fake.setState(connectedState(1, "0.0.0", all)));
    const machines = createMachinesStore(fakeMachines([localSummary()]).part);
    const merged = mergedSource(machines, () => source);
    const stop = machines.start();
    onTestFinished(() => {
      stop();
      merged.close();
    });
    const { user } = renderApp({ source: merged.root });
    await openPalette(user, "new shop");
    await user.click(await screen.findByRole("option", { name: "Search in “The new shop”" }));
    expect(rows("Threads")).toEqual(["Fix the shop window"]);
    return { fake, user };
  }

  test.each([
    [[missionConversationSearchFeature], { query: "pane", mission }],
    [[], { query: "pane" }],
  ])("that announces %j is asked with %j", async (features, params) => {
    const { fake, user } = await onServer(features);
    fake.requests.length = 0;
    await user.paste("pane");
    await waitFor(() => expect(fake.waiting()).toContain("sessions.search"));
    expect(fake.requests.map((one) => [one.method, one.params])).toEqual([
      ["sessions.search", params],
    ]);
  });

  test("that is too old to know the project says that older messages may be missing", async () => {
    const { fake, user } = await onServer([]);
    await user.paste("pane");
    await waitFor(() => expect(fake.waiting()).toContain("sessions.search"));
    const line = [{ text: "pane", found: true }];
    const ids = Array.from({ length: 50 }, (_, at) => (at === 0 ? "window" : `other${at}`));
    await act(async () =>
      fake.replyTo(
        "sessions.search",
        result({
          epoch: "e1",
          complete: true,
          sessions: [entities.at(-1), ...ids.slice(1).map((id) => sessionEntity(id, 1))],
          places: ids.map((session) => ({ session, item: "i1", seq: 1, time: 1, line })),
        }),
      ),
    );
    expect(
      await screen.findByText(/^Older messages may be missing until the server .*is updated$/),
    ).toBeTruthy();
    expect(rows("In conversations")).toEqual(["Fix the shop window"]);
  });

  test("that is away shows what is known, and says that it was not searched", async () => {
    const { fake, user } = await onServer([]);
    await user.keyboard("{Escape}");
    act(() => fake.setState({ ...onLocal, state: "not-running", connectedBefore: true }));
    expect(
      await screen.findByRole("option", { name: /^The new shop.*This computer, / }),
    ).toBeTruthy();
    await user.click(row("Search in “The new shop”"));
    expect(rows("Threads")).toEqual(["Fix the shop window"]);
    expect(screen.getByText(/^Not searched: .* \(not connected\)$/)).toBeTruthy();
    await user.paste("xyz");
    expect(await screen.findByText(/^No matches for/)).toBeTruthy();
  });
});
