import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { commands, shortcutGroups } from "../commands";
import { currentView, getHistory } from "../history";
import { appFailures } from "../sessions";
import { writeSavedSetting } from "../saved-settings";
import {
  agentWith,
  allCapabilities,
  deferred,
  done,
  failure,
  openSession,
  startApp,
} from "../test/agents";
import { needing, session, T0 } from "../test/sessions";
import { sessionDraft } from "./drafts";

const view = () => currentView(getHistory());
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const answer = session("answer", { state: "done", unread: true });
const chord = "{Control>}{Shift>}{Enter}{/Shift}{/Control}";

test("the send menu and shortcut list show the same keys, and requests take priority over a pinned unread answer", async () => {
  const { user, source } = startApp({
    sessions: [
      session("a"),
      { ...answer, pinnedAt: T0 },
      needing("later", "approval", T0 + 1, { lastActivity: T0 }),
      needing("first", "approval", T0, { lastActivity: T0 + 1 }),
    ],
  });
  act(() => writeSavedSetting("sidebar.needsYouFirst", false));
  await openSession();
  await user.type(message(), "Continue");
  await user.click(screen.getByRole("button", { name: "Send options" }));
  const item = screen.getByRole("menuitem", { name: /Send and go to next/ });
  expect(item.textContent).toContain("Ctrl+Shift+Enter");
  expect(shortcutGroups(commands, "Send and go to next")[0]?.shortcuts[0]?.keys).toBe(
    "Ctrl+Shift+Enter",
  );
  await user.click(item);
  expect(source.send).toHaveBeenCalledWith("a", "Continue", "start");
  await waitFor(() => expect(view()).toEqual({ kind: "session", id: "first" }));
});

test("an accepted send opens the pinned unread answer and preserves its draft and Undo", async () => {
  const { user, source } = startApp({
    sessions: [
      session("a"),
      answer,
      session("pin", { state: "done", unread: true, pinnedAt: T0, wentBack: { files: false } }),
      session("read", { state: "done", pinnedAt: T0 + 5 }),
      session("other", { state: "working", unread: true, pinnedAt: T0 + 4 }),
    ],
  });
  sessionDraft(source, "pin").update({ text: "Draft" });
  await openSession();
  const gate = deferred<ReturnType<typeof done>>();
  source.send.mockReturnValueOnce(gate.promise);
  await user.type(message(), "Continue");
  fireEvent.keyDown(message(), { key: "Enter", ctrlKey: true, shiftKey: true, repeat: true });
  fireEvent.keyDown(message(), { key: "Enter", ctrlKey: true, shiftKey: true, isComposing: true });
  expect(source.send).not.toHaveBeenCalled();
  await user.keyboard(chord);
  expect(source.send).toHaveBeenCalledTimes(1);
  expect(view()).toEqual({ kind: "session", id: "a" });
  await act(async () => gate.resolve(done()));
  expect(view()).toEqual({ kind: "session", id: "pin" });
  expect(message().value).toBe("Draft");
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
});

test("a refusal restores the text and an offline send stays here even after reconnect", async () => {
  const { source, user } = startApp({ sessions: [session("a"), answer] });
  await openSession();
  source.send.mockResolvedValueOnce(failure("Try later"));
  await user.type(message(), "Continue");
  await user.keyboard(chord);
  await screen.findByText("Try later");
  expect(message().value).toBe("Continue");
  expect(view()).toEqual({ kind: "session", id: "a" });
  act(() => source.disconnect());
  await user.keyboard(chord);
  expect(message().value).toBe("");
  act(() => source.reconnect());
  await waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(view()).toEqual({ kind: "session", id: "a" });
});

test("with nothing waiting it sends normally and skips snoozed and archived answers", async () => {
  const { source, user } = startApp({
    sessions: [
      session("a"),
      session("later", { state: "done", unread: true, snoozedUntil: Date.now() + 60000 }),
      session("old", { state: "done", unread: true, archivedAt: T0 }),
    ],
  });
  await openSession();
  await user.type(message(), "Continue");
  await user.keyboard(chord);
  expect(source.send).toHaveBeenCalledTimes(1);
  expect(view()).toEqual({ kind: "session", id: "a" });
});

test("the sidebar's chosen sort orders unread answers and the normal send stays put", async () => {
  const { source, user } = startApp({
    sessions: [
      session("a"),
      session("newer", { state: "done", unread: true, title: "Zulu", lastActivity: T0 + 1 }),
      session("older", { state: "done", unread: true, title: "Alpha", lastActivity: T0 }),
    ],
  });
  act(() => writeSavedSetting("sidebar.sort", "name"));
  await openSession();
  await user.type(message(), "First{Enter}");
  expect(view()).toEqual({ kind: "session", id: "a" });
  await user.type(message(), "Next");
  await user.keyboard(chord);
  await waitFor(() => expect(view()).toEqual({ kind: "session", id: "older" }));
  expect(source.send).toHaveBeenCalledTimes(2);
});

test("a late reply leaves a session the person opened alone", async () => {
  const { source, user } = startApp({ sessions: [session("a"), session("b"), answer] });
  const gate = deferred<ReturnType<typeof done>>();
  source.send.mockReturnValueOnce(gate.promise);
  await openSession();
  await user.type(message(), "Go");
  await user.keyboard(chord);
  await openSession("b");
  await user.type(message(), "New draft");
  await act(async () => gate.resolve(done()));
  expect(view()).toEqual({ kind: "session", id: "b" });
  expect(message().value).toBe("New draft");
});

test("losing the connection during the send cancels the jump on retry", async () => {
  const { source, user } = startApp({ sessions: [session("a"), answer] });
  source.send.mockResolvedValueOnce(failure(appFailures.not_connected));
  await openSession();
  await user.type(message(), "Go");
  await user.keyboard(chord);
  expect(source.send).toHaveBeenCalledTimes(1);
  act(() => source.reconnect());
  await waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(view()).toEqual({ kind: "session", id: "a" });
});

test("a server queue accepts the usual delivery while the agent is working", async () => {
  const { source, user } = startApp({
    sessions: [session("a", { state: "working" }), answer],
    agents: [agentWith("sample-ready", { ...allCapabilities, steer: false })],
    features: [],
  });
  await openSession();
  await user.type(message(), "Later");
  await user.keyboard(chord);
  expect(source.send).toHaveBeenCalledWith("a", "Later", "queue");
  await waitFor(() => expect(view()).toEqual({ kind: "session", id: "answer" }));
});
