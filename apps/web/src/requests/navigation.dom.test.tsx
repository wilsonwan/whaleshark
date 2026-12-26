import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory } from "../history/history";
import { toggleSidebar } from "../layout/layout";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { createAgentSource, openSession, startApp } from "../test/agents";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { approvalRequest, questionRequest, secretRequest } from "../test/requests";
import { needing, openItem, session, T0 } from "../test/sessions";

const next = commandById("session.nextRequest");
const button = () => screen.getByRole("button", { name: next.title });

async function connectedPair() {
  const local = localSummary(undefined, { selection: 1 });
  const remote = sshSummary(forgeId, "Build");
  const store = createMachinesStore(fakeMachines([local, remote]).part);
  const request = approvalRequest();
  const part = () =>
    createAgentSource({
      sessions: [needing("same", "approval", T0, { unread: true }, request)],
      timelines: { same: [openItem(request)] },
    });
  const here = part();
  const there = part();
  const source = mergedSource(store, (row) => (row.id === "local" ? here : there));
  const stop = store.start();
  onTestFinished(() => {
    stop();
    source.close();
  });
  const { user } = renderApp({ source: source.root });
  await machinesConnected(source.root, 2);
  return { user, source, here, there };
}

test("equal waits on different connections count separately, use the full id to break ties, and preserve the filter", async () => {
  const { user, source, here, there } = await connectedPair();
  const markHere = vi.spyOn(here, "markRead");
  const markThere = vi.spyOn(there, "markRead");
  expect(
    screen.getByRole("button", { name: next.title, description: "2 sessions waiting" }),
  ).toBeTruthy();
  await user.click(button());
  expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same" });
  expect(markHere).not.toHaveBeenCalled();
  expect(markThere).toHaveBeenCalledExactlyOnceWith("same");
  expect(source.getState()?.filter).toBe("local");
  act(() => here.disconnect());
  await machinesConnected(source.root, 1);
  expect(screen.queryByRole("button", { name: next.title })).toBeNull();
  expect(next.available()).toBe(false);
  act(() => here.reconnect());
  await machinesConnected(source.root, 2);
  await user.click(button());
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "local/same" });
});

test("after an answer, the next session opens also on another computer", async () => {
  const { user } = await connectedPair();
  await openSession("local/same");
  await user.click(screen.getByRole("button", { name: "Allow" }));
  await user.click(await screen.findByRole("button", { name: "1 more needs you · Next" }));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same" });
});

test("a request answered before the next merged frame is skipped on activation", async () => {
  const { there } = await connectedPair();
  const control = button();
  await act(async () => {
    there.put({ sessions: [session("same")] });
    fireEvent.click(control);
  });
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "local/same" });
  expect(runCommand(next)).toBe(false);
  await waitFor(() => expect(screen.queryByRole("button", { name: next.title })).toBeNull());
});

test("disconnecting keeps the question draft for the reconnect and takes the other session out of navigation", async () => {
  const question = questionRequest();
  const { source, user } = startApp({
    sessions: [needing("a", "question", T0, {}, question), needing("b")],
    timelines: { a: [openItem(question)] },
  });
  await openSession("a");
  const answer = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
  await user.type(answer(), "unsubmitted");
  expect(next.available()).toBe(true);
  act(() => source.disconnect());
  expect(answer().disabled).toBe(true);
  expect(screen.queryByRole("button", { name: next.title })).toBeNull();
  expect(runCommand(next)).toBe(false);
  act(() => source.reconnect());
  expect(answer().value).toBe("unsubmitted");
  expect(answer().disabled).toBe(false);
  expect(next.available()).toBe(true);
});

test("leaving a connection masks and clears an unsent secret, even on reconnect", async () => {
  const secret = secretRequest();
  const { source, user } = startApp({
    sessions: [needing("a", "secret", T0, {}, secret)],
    timelines: { a: [openItem(secret)] },
  });
  await openSession("a");
  const input = () => screen.getByLabelText<HTMLInputElement>(secret.what);
  const original = input();
  await user.type(original, "sample-value");
  await user.click(screen.getByRole("button", { name: "Show" }));
  act(() => source.disconnect());
  expect(original.value).toBe("");
  expect(input().disabled).toBe(true);
  act(() => source.reconnect());
  expect(input().type).toBe("password");
  expect(input().value).toBe("");
});

test("toggling the sidebar keeps keyboard focus on the single Next request control", async () => {
  const { user } = startApp({ sessions: [needing("a")] });
  act(() => button().focus());
  await user.keyboard("{Control>}b{/Control}");
  expect(document.activeElement).toBe(button());
  await user.keyboard("{Control>}b{/Control}");
  expect(document.activeElement).toBe(button());
});

test.each([true, false])(
  "losing the final wait while focused returns focus to a nearby control, sidebar shown %s",
  async (shown) => {
    const { source } = startApp({ sessions: [needing("a")] });
    if (!shown) act(toggleSidebar);
    act(() => button().focus());
    act(() => source.put({ sessions: [session("a")] }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: shown ? /^Session a,/ : "Sidebar" }),
      ),
    );
  },
);

test("send and go to next opens a request on another connected computer even with the same session id", async () => {
  const { user, here } = await connectedPair();
  act(() => here.put({ sessions: [session("same")] }));
  await openSession("local/same");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Continue");
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() =>
    expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same" }),
  );
  expect(here.send).toHaveBeenCalledTimes(1);
});

test("send and go to next skips requests on a disconnected computer", async () => {
  const { user, source, here, there } = await connectedPair();
  act(() => {
    there.disconnect();
    here.put({ sessions: [session("same"), session("ready", { state: "done", unread: true })] });
  });
  await machinesConnected(source.root, 1);
  await openSession("local/same");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Go");
  await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
  await waitFor(() =>
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "local/ready" }),
  );
});
