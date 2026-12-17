import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi, afterEach } from "vite-plus/test";
import { draftFor, newSessionKey } from "../composer/drafts";
import { currentView, getHistory, showView } from "../history/history";
import { createMachinesStore } from "../machines/store";
import { getMemory } from "../new-session/memory";
import { mergedSource } from "../sessions/merged-source";
import { createMockSource } from "../sessions/mock";
import { failed, type Outcome } from "../sessions/project-actions";
import type { ConnectionStatus } from "../sessions/data";
import { renderApp, newSessionView } from "../test/app";
import { deferred } from "../test/agents";
import { connectedState, fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { project, session } from "../test/sessions";
import { openForge } from "./navigation";
import { createMockForgeSource } from "./mock-source";
import type { Reply } from "./source";
import { showEverythingInForge, workOnThis } from "../test/forge";

beforeEach(showEverythingInForge);

const raw = "same/project";
const remote = sshSummary(forgeId, "Build", connectedState(1, "1", [], forgeId), { selection: 1 });
const local = localSummary();
const whole = forgeId + "/" + raw;
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
  vi.useRealTimers();
});
function part(id: string) {
  const source = createMockSource({
    projects: [project(raw)],
    sessions: [session("same/id", { title: "Archived " + id, project: raw, archivedAt: 1 })],
  });
  const forge = createMockForgeSource(raw, "same/id");
  const bind = vi.fn(() => forge);
  source.forge = bind;
  const listeners = new Set<() => void>();
  const connected = (n: number): ConnectionStatus => ({
    source: "server",
    state: connectedState(n, "1", [], id),
    machine: id,
    live: true,
    tooOld: false,
  });
  let connection = connected(1);
  source.getConnection = () => connection;
  source.subscribeConnection = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  function change(n: number) {
    connection = n
      ? connected(n)
      : {
          source: "server",
          state: {
            state: "unavailable",
            machine: id,
            socket: "",
            connectedBefore: true,
            message: "Offline",
          },
          machine: id,
          live: false,
          tooOld: false,
        };
    for (const fn of listeners) fn();
  }
  return { source, forge, bind, change };
}
async function start() {
  vi.useFakeTimers();
  const machines = fakeMachines([local, remote]);
  const store = createMachinesStore(machines.part);
  const here = part("local"),
    there = part(forgeId);
  const merged = mergedSource(store, (row) => (row.id === "local" ? here.source : there.source));
  cleanup.push(store.start(), merged.close);
  await vi.advanceTimersByTimeAsync(1);
  const app = renderApp({ source: merged.root });
  cleanup.unshift(app.unmount);
  await act(() => vi.advanceTimersByTimeAsync(1));
  here.bind.mockClear();
  there.bind.mockClear();
  return { here, there, machines, merged };
}
const tick = () => act(() => vi.advanceTimersByTimeAsync(101));
const region = () => screen.getByRole("region", { name: "Forge" });
const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const issue = () => region().querySelector<HTMLElement>('[data-row="1"]')!;

test("the fixed project survives machine filtering, archived links use their own route and the last chosen project wins", async () => {
  const { here, there, machines } = await start();
  await act(async () =>
    showView({ kind: "forge", project: whole, machine: forgeId, tab: "pullRequests" }),
  );
  expect(there.bind).toHaveBeenCalledWith(raw);
  expect(here.bind).not.toHaveBeenCalled();
  await tick();
  const link = within(region()).getByRole("button", { name: /Archived/ });
  expect(link.textContent).toContain(forgeId);
  await act(async () =>
    machines.set([
      { ...local, selection: 1 },
      { ...remote, selection: undefined },
    ]),
  );
  expect(currentView(getHistory())).toMatchObject({ project: whole });
  await click(link);
  expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same/id" });
  await act(async () => openForge("issues"));
  expect(currentView(getHistory())).toMatchObject({ project: "local/" + raw });
  await act(async () => machines.set([local, { ...remote, selection: undefined }]));
  await act(async () => showView({ kind: "new" }));
  await act(async () => openForge("issues"));
  expect(currentView(getHistory())).toMatchObject({ project: "local/" + raw });
  await act(async () =>
    showView({ kind: "forge", project: whole, machine: forgeId, tab: "issues" }),
  );
  await click(issue());
  await workOnThis();
  expect(getMemory()).toMatchObject({ machine: forgeId, project: whole });
  expect(newSessionView()?.querySelector("textarea")?.value).toContain("~~~forge-quote");
  expect(draftFor(newSessionKey, "local").read().text).toBe("");
  expect(machines.mocks.connect).not.toHaveBeenCalled();
});
test("an outdated connected server asks for an update without reading", async () => {
  const { there } = await start();
  const status = there.source.getConnection();
  if (status.source !== "server") throw Error();
  there.source.getConnection = vi.fn().mockReturnValue({ ...status, tooOld: true, live: false });
  await act(async () => openForge("issues"));
  expect(region().textContent).toContain("Server needs an update");
  expect(there.bind).not.toHaveBeenCalled();
});
test.each(["route", "connection"] as const)(
  "a %s change cannot replay a comment or attach it to the same raw id on another machine",
  async (mode) => {
    const { here, there, machines } = await start();
    const held = deferred<Outcome<Reply<"addComment">>>();
    const send = vi.spyOn(there.forge, "addComment").mockReturnValueOnce(held.promise);
    const localSend = vi.spyOn(here.forge, "addComment");
    const view = {
      kind: "forge",
      project: whole,
      machine: forgeId,
      tab: "issues",
      item: "2",
    } as const;
    await act(async () => showView(view));
    const comment = () => click(within(region()).getByText("Comment"));
    await comment();
    fireEvent.change(within(region()).getByLabelText("Comment"), {
      target: { value: "remote only" },
    });
    await click(within(region()).getByText("Post comment"));
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (mode === "route") machines.set([local, { ...remote, route: 2 }]);
      else there.change(0);
    });
    await tick();
    await act(async () => showView({ ...view, project: "local/" + raw, machine: "local" }));
    await comment();
    expect(within(region()).getByLabelText<HTMLTextAreaElement>("Comment").value).toBe("");
    await act(async () => held.resolve(failed("old result")));
    expect(region().textContent).not.toContain("old result");
    if (mode === "connection") {
      act(() => there.change(2));
      await tick();
    }
    await act(async () => showView({ ...view }));
    await comment();
    expect(within(region()).getByLabelText<HTMLTextAreaElement>("Comment").value).toBe(
      mode === "connection" ? "remote only" : "",
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(localSend).not.toHaveBeenCalled();
  },
);

test("watch uses the raw id on the detail machine even when another machine is selected", async () => {
  const { here, there, machines } = await start();
  const id = "same/id";
  const pullRequest = {
    number: 100,
    state: "open",
    checks: "none",
    pending: 0,
    failed: 0,
    watch: null,
  } as const;
  for (const part of [here, there])
    part.source.put({ sessions: [session(id, { project: raw, title: "Shared", pullRequest })] });
  const localWatch = vi.spyOn(here.source, "watch");
  const reply = deferred<Awaited<ReturnType<typeof there.source.watch>>>();
  const watch = vi.spyOn(there.source, "watch").mockReturnValueOnce(reply.promise);
  const view = {
    kind: "forge",
    project: whole,
    machine: forgeId,
    tab: "pullRequests",
    item: "100",
  } as const;
  await tick();
  await act(async () => showView(view));
  await act(async () =>
    machines.set([
      { ...local, selection: 1 },
      { ...remote, selection: undefined },
    ]),
  );
  await tick();
  const control = () =>
    within(region()).getByRole("switch", { name: "Watch pull request #100 for Shared" });
  await click(control());
  expect(watch).toHaveBeenCalledExactlyOnceWith({
    session: id,
    number: 100,
    repository: { forge: "github", owner: "example", name: "same-project" },
    on: true,
  });
  expect(localWatch).not.toHaveBeenCalled();
  await act(async () => there.change(0));
  await tick();
  await act(async () => there.change(2));
  await tick();
  await act(async () => reply.resolve(failed("Lost on an earlier connection.")));
  expect(control().getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByText(/Lost on an earlier/)).toBeNull();
  expect(watch).toHaveBeenCalledTimes(1);
  there.source.setPullRequest(id, { ...pullRequest, number: 101 });
  await click(control());
  expect(watch).toHaveBeenCalledTimes(1);
  await tick();
  expect(within(region()).queryByRole("switch")).toBeNull();
});

test("a disconnected detail keeps disabled watches for its own machine until reconnect", async () => {
  const { there } = await start();
  const pullRequest = {
    number: 100,
    state: "open",
    checks: "none",
    pending: 0,
    failed: 0,
    watch: null,
  } as const;
  there.source.put({
    sessions: [session("same/id", { project: raw, title: "Remote", pullRequest })],
  });
  const send = vi.spyOn(there.source, "watch");
  await tick();
  await act(async () =>
    showView({ kind: "forge", project: whole, machine: forgeId, tab: "pullRequests", item: "100" }),
  );
  const control = () =>
    within(region()).getByRole("switch", { name: "Watch pull request #100 for Remote" });
  expect(control().getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => there.change(0));
  await tick();
  expect(control().getAttribute("aria-disabled")).toBe("true");
  expect(within(region()).getByText("Not connected to Build.")).toBeTruthy();
  await click(control());
  await act(async () => there.change(2));
  await tick();
  expect(send).not.toHaveBeenCalled();
  expect(control().getAttribute("aria-disabled")).not.toBe("true");
});
