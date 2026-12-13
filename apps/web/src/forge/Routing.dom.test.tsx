import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi, afterEach } from "vite-plus/test";
import { draftFor, newSessionKey } from "../composer/drafts";
import { currentView, getHistory, goBack, showView } from "../history/history";
import { createMachinesStore } from "../machines/store";
import { getMemory } from "../new-session/memory";
import { mergedSource } from "../sessions/merged-source";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import type { ConnectionStatus } from "../sessions/data";
import { renderApp, newSessionView } from "../test/app";
import { deferred } from "../test/agents";
import { connectedState, fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { project, session } from "../test/sessions";
import { openForge } from "./navigation";
import { createMockForgeSource } from "./mock-source";
import type { Reply } from "./source";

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
  return { here, there, machines };
}
const tick = () => act(() => vi.advanceTimersByTimeAsync(101));
const region = () => screen.getByRole("region", { name: "Forge" });
const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const issue = () => region().querySelector<HTMLElement>('[data-row="1"]')!;
const startButton = () => within(region()).getByText("Start session");
test("the fixed project survives machine filtering, archived links use their own route and session preference wins", async () => {
  const { here, there, machines } = await start();
  await act(async () => openForge());
  expect(there.bind).toHaveBeenCalledWith(raw);
  expect(here.bind).not.toHaveBeenCalled();
  await tick();
  const link = within(region()).getByRole("button", { name: /Linked to a session.*Archived/ });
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
  expect(currentView(getHistory())).toMatchObject({ project: whole });
  await click(issue());
  await click(startButton());
  expect(getMemory()).toMatchObject({ machine: forgeId, project: whole });
  expect(newSessionView()?.querySelector("textarea")?.value).toContain("~~~forge-quote");
  expect(draftFor(newSessionKey, "local").read().text).toBe("");
  expect(machines.mocks.connect).not.toHaveBeenCalled();
});
test("disconnect, return, route replacement and removal drop pending reads, drafts and confirmations", async () => {
  const { here, there, machines } = await start();
  const pending = deferred<Outcome<Reply<"startText">>>();
  vi.spyOn(there.forge, "startText").mockReturnValueOnce(pending.promise);
  await act(async () => openForge("issues"));
  await click(issue());
  await click(startButton());
  there.change(0);
  await tick();
  expect(region().textContent).toContain("Reconnecting");
  expect(region().querySelector("article")).toBeNull();
  there.change(2);
  await tick();
  await act(async () => pending.resolve(ok({ text: "late" })));
  expect(currentView(getHistory())).toMatchObject({ kind: "forge", project: whole, item: "1" });
  const draft = draftFor(newSessionKey, forgeId);
  expect(draft.read().text).toBe("");
  draft.update({ text: "keep" });
  await click(startButton());
  expect(screen.getByRole("dialog")).toBeTruthy();
  await act(async () => machines.set([local, { ...remote, route: 2 }]));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(getHistory().views.some((v) => v.kind === "forge")).toBe(false);
  await act(async () => openForge("issues"));
  const held = deferred<Outcome<Reply<"issue">>>();
  vi.spyOn(there.forge, "issue").mockReturnValueOnce(held.promise);
  await click(issue());
  await act(async () => machines.set([local]));
  await act(async () => machines.set([local, remote]));
  await act(async () => held.resolve(failed("#1 is a pull request.", "not_found")));
  expect(currentView(getHistory()).kind).toBe("new");
  expect(here.bind).not.toHaveBeenCalled();
});
test("a late item reply after Back cannot move focus or navigate", async () => {
  const { there } = await start();
  const held = deferred<Outcome<Reply<"issue">>>();
  vi.spyOn(there.forge, "issue").mockReturnValueOnce(held.promise);
  await act(async () => openForge("issues"));
  await click(issue());
  await act(async () => goBack());
  const field = within(region()).getByLabelText("Search");
  field.focus();
  await act(async () => held.resolve(failed("#1 is a pull request.", "not_found")));
  expect(document.activeElement).toBe(field);
  expect(issue()).toBeTruthy();
});
