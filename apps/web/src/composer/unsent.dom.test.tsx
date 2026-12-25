import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { errorCode, maxMessageLength, messageKeysFeature } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { appFailures, failed, type Outcome, type Session } from "../sessions";
import {
  agentWith,
  allCapabilities,
  deferred,
  done,
  openSession,
  queueEntry,
  startApp,
} from "../test/agents";
import { session } from "../test/sessions";
import {
  changeLeftText,
  draftFor,
  hiddenKeyText,
  machineOf,
  newSessionKey,
  resetDrafts,
  sessionDraft,
  unsavedText,
} from "./drafts";
import { editSent } from "./put-back";
import { archivedText, removedText, resetUnsent } from "./unsent";
import { readUnsent, writeUnsent } from "./unsent-store";

beforeEach(useFastClock);

const steers = agentWith("sample-ready", allCapabilities);
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const waiting = () => screen.queryByRole("list", { name: "Messages that are not sent" });
const rows = () => (waiting() ? within(waiting()!).getAllByRole("listitem") : []);
const sending = () =>
  screen.queryAllByRole("article", { name: "You, not sent yet" }).map((row) => row.textContent);
const noAnswer = failed<void>(appFailures.timeout);

afterEach(() => {
  vi.restoreAllMocks();
});

function start(sessions: Session[] = [session("a")], features = [messageKeysFeature]) {
  const app = startApp({ sessions, agents: [steers], features });
  return { ...app, keys: () => app.source.send.mock.calls.map((call) => call[5]) };
}

async function write(user: ReturnType<typeof start>["user"], text: string) {
  await user.type(field(), text + "{Enter}");
}

test("a message stands in the conversation at once, while a slow server has not answered", async () => {
  const { user, source } = start();
  const reply = deferred<Outcome<void>>();
  source.send.mockReturnValueOnce(reply.promise);
  await openSession();
  await write(user, "Name the file");
  expect(field().value).toBe("");
  await waitFor(() => expect(sending()).toEqual(["Name the fileSending…"]));
  const key = source.send.mock.calls[0]![5]!;
  act(() => void source.write("a", { id: key, kind: "user", text: "Name the file", time: 1 }));
  await waitFor(() => expect(sending()).toEqual([]));
  expect(screen.getAllByText("Name the file")).toHaveLength(1);
  await act(async () => reply.resolve(done()));
  expect(screen.getAllByText("Name the file")).toHaveLength(1);
});

test("a message shows as on its way also when the timer comes before its time by the clock", async () => {
  const { user, source } = start();
  source.send.mockReturnValueOnce(deferred<Outcome<void>>().promise);
  await openSession();
  const stopped = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(stopped);
  await write(user, "Name the file");
  await waitFor(() => expect(sending()).toEqual(["Name the fileSending…"]));
});

test("a message without an answer goes again with the same key, and never back into the box", async () => {
  const { user, source, keys } = start();
  await openSession();
  source.send.mockResolvedValueOnce(noAnswer);
  await write(user, "Once");
  expect(field().value).toBe("");
  expect(screen.queryByText(appFailures.timeout)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(source.send).toHaveBeenCalledTimes(2);
  expect(keys()[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys()[1]).toBe(keys()[0]);
  expect(field().value).toBe("");
});

test("a server without keys is asked whether it has the message before anyone sends it again", async () => {
  const { user, source, keys } = start(undefined, []);
  await openSession();
  source.send.mockImplementationOnce(async (id, text) => {
    void source.write(id, { id: "m1", kind: "user", text, time: Date.now() });
    return noAnswer;
  });
  await write(user, "Arrived");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(waiting()).toBeNull();
  expect(source.send).toHaveBeenCalledTimes(1);

  source.send.mockResolvedValueOnce(noAnswer);
  await write(user, "Lost");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(rows().map((row) => row.textContent)).toEqual(["LostMay not have arrivedSend again"]);
  expect(source.send).toHaveBeenCalledTimes(2);
  await user.click(within(rows()[0]!).getByRole("button", { name: "Send again" }));
  expect(source.send).toHaveBeenCalledTimes(3);
  expect(waiting()).toBeNull();
  expect(keys()).toEqual([undefined, undefined, undefined]);
});

test("what is sent without a connection waits in order, also over a restart, and goes once", async () => {
  const first = start();
  await openSession();
  act(() => first.source.disconnect());
  expect(screen.getByText("Waiting for connection")).toBeTruthy();
  await write(first.user, "One");
  await write(first.user, "Two");
  expect(rows().map((row) => row.textContent)).toEqual(["One", "Two"]);
  expect(screen.getAllByText("Not sent yet")).toHaveLength(1);
  expect(first.source.send).not.toHaveBeenCalled();
  cleanup();
  resetDrafts();
  resetUnsent();

  const { source, keys } = start();
  await waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One", "Two"]);
  expect(new Set(keys()).size).toBe(2);
  act(() => source.disconnect());
  await act(async () => source.reconnect());
  expect(source.send).toHaveBeenCalledTimes(2);
});

test("a waiting message is changed in its row, and a removed one comes back to its place", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(screen.getByRole("textbox", { name: "Edit the waiting message" }), " more");
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  act(() => source.disconnect());
  await user.click(screen.getByRole("button", { name: "Save" }));
  await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
  expect(rows().map((row) => row.textContent)).toEqual(["Removed·Undo", "Two"]);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(rows()[0]!.textContent).toBe("One more");
  await act(async () => source.reconnect());
  await waitFor(() =>
    expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One more", "Two"]),
  );
});

const editField = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit the waiting message" });

test("switching rows keeps the unsaved change in the box", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " more");
  await user.click(within(rows()[1]!).getByRole("button", { name: "Edit" }));
  expect(editField().value).toBe("Two");
  expect(field().value).toBe("One more");
  expect(screen.getByText(unsavedText)).toBeTruthy();
});

test("opening another session keeps the change in the box, and the message goes out as it was", async () => {
  const { user, source } = start([session("a"), session("b")]);
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " more");
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  await openSession("b");
  await waitFor(() =>
    expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One", "Two"]),
  );
  expect(field().value).toBe("");
  await openSession("a");
  expect(field().value).toBe("One more");
  expect(screen.getByText(unsavedText)).toBeTruthy();
});

test("a change is in the box after the app was closed, and Cancel drops it", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " less");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  act(() => void window.dispatchEvent(new Event("pagehide")));
  expect(field().value).toBe("");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " more");
  act(() => void window.dispatchEvent(new Event("pagehide")));
  cleanup();
  resetDrafts();
  start();
  await openSession();
  expect(field().value).toBe("One more");
});

test.each(["sent", "tried"] as const)(
  "a change is kept in the box when another window has %s the message",
  async (state) => {
    const { user, source } = start();
    await openSession();
    const place = { machine: machineOf(source.getConnection()), session: "a" };
    act(() => source.disconnect());
    await write(user, "One");
    await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
    await user.type(editField(), " more");
    const { messages } = readUnsent(place);
    writeUnsent(
      place,
      messages.flatMap((message) => (state === "sent" ? [] : [{ ...message, state }])),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(field().value).toBe("One more");
    expect(screen.getByText(changeLeftText).className).toContain("text-muted");
    expect(waiting()).toBeNull();
    expect(source.send).not.toHaveBeenCalled();
  },
);

test("a message for a session that was archived meanwhile is kept in the box, which says why", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "Still open?");
  act(() => source.put({ sessions: [session("a", { archivedAt: Date.now() })] }));
  await act(async () => source.reconnect());
  expect(await screen.findByText(archivedText)).toBeTruthy();
  expect(field().value).toBe("Still open?");
  expect(waiting()).toBeNull();
  expect(source.send).not.toHaveBeenCalled();
});

test("a message whose session is gone with its project is kept in New session, which says why", async () => {
  const { user, source } = start([session("a")], []);
  const machine = machineOf(source.getConnection());
  await openSession();
  source.send.mockResolvedValueOnce(noAnswer);
  source.queue.mockResolvedValue(failed("No such session", errorCode.notFound));
  await write(user, "Keep me");
  const [{ project }] = source.getState()!.sessions as [Session];
  act(() => source.remove({ sessions: ["a"], projects: [project] }));
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(draftFor(newSessionKey, machine).read()).toMatchObject({
    text: "Keep me",
    failure: removedText,
  });
  expect(source.send).toHaveBeenCalledTimes(1);
});

test("a message whose key was masked on this device goes back to the box after a restart", async () => {
  const key = "ghp_" + "a1B2".repeat(9);
  const first = start();
  await openSession();
  act(() => first.source.disconnect());
  await write(first.user, `Use ${key}`);
  expect(JSON.stringify(localStorage)).not.toContain(key);
  cleanup();
  resetDrafts();
  resetUnsent();
  const { source } = start();
  await openSession();
  expect(await screen.findByText(hiddenKeyText)).toBeTruthy();
  expect(field().value).toBe("Use ghp_••••••••a1B2");
  expect(source.send).not.toHaveBeenCalled();
});

test("a message that waited does not fail on a turn that runs by then, but is queued", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "Next");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  await act(async () => source.reconnect());
  expect(source.send).toHaveBeenCalledTimes(1);
  expect(source.send.mock.calls[0]!.slice(0, 3)).toEqual(["a", "Next", "queue"]);
});

test("a message that had to wait is queued even when the connection was away for an instant", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "First");
  await write(user, "Second");
  source.send.mockImplementationOnce(async () => {
    source.put({ sessions: [session("a", { state: "working" })] });
    return done();
  });
  await act(async () => source.reconnect());
  await waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(source.send.mock.calls.map((call) => call.slice(1, 3))).toEqual([
    ["First", "start"],
    ["Second", "queue"],
  ]);
  expect(field().value).toBe("");
});

test("corrections written while the computer was away reach a turn that ended meanwhile in order", async () => {
  const { user, source } = start([session("a", { state: "working" })]);
  await openSession();
  act(() => source.disconnect());
  for (const text of ["First", "Second", "Third"]) await write(user, text);
  act(() => source.put({ sessions: [session("a")] }));
  const taken: unknown[] = [];
  source.send.mockImplementation(async (_, text, delivery) => {
    if (delivery === "start" && taken.length) {
      source.put({ sessions: [session("a", { state: "working" })] });
      return failed("The session is working", errorCode.sessionBusy);
    }
    taken.push([text, delivery]);
    return done();
  });
  await act(async () => source.reconnect());
  await waitFor(() => expect(taken).toHaveLength(3));
  expect(taken).toEqual([
    ["First", "start"],
    ["Second", "steer"],
    ["Third", "steer"],
  ]);
});

test("a queued message stands once, on this device or on the server", async () => {
  const { user, source } = start([session("a", { state: "working" })]);
  await openSession();
  const reply = deferred<Outcome<void>>();
  source.send.mockReturnValueOnce(reply.promise);
  await user.type(field(), "Later{Alt>}{Enter}{/Alt}");
  expect(rows().map((row) => row.textContent)).toEqual(["LaterSending…"]);
  const key = source.send.mock.calls[0]![5]!;
  act(() => source.setQueue("a", [queueEntry(key, "follow-up", "Later")]));
  await screen.findByRole("list", { name: "Queued messages" });
  await waitFor(() => expect(waiting()).toBeNull());
  await act(async () => reply.resolve(done()));
});

test("a message longer than the server takes stays in the box, with plain words", async () => {
  const { user, source } = start();
  await openSession();
  await user.click(field());
  await user.paste("x".repeat(maxMessageLength + 1));
  await user.keyboard("{Enter}");
  expect(
    screen.getByText("This message is too long. Shorten it to 100,000 characters."),
  ).toBeTruthy();
  expect(field().value).toHaveLength(maxMessageLength + 1);
  expect(source.send).not.toHaveBeenCalled();
});

test("a message in the place of an earlier one waits as such, also over a restart", async () => {
  const sheet = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "plan.txt",
    size: 4,
    kind: "file",
    mediaType: null,
  } as const;
  const keep = async () => {
    const { user, source } = start();
    await openSession();
    act(() => source.disconnect());
    act(() => editSent(sessionDraft(source, "a"), "m1", { text: "Fix", attachments: [sheet] }));
    await write(user, " that");
    expect(rows()).toHaveLength(1);
    cleanup();
    resetDrafts();
    resetUnsent();
  };
  await keep();
  const { source, keys } = start([session("a", { state: "working" })]);
  await waitFor(() => expect(source.send).toHaveBeenCalledTimes(1));
  expect(source.send).toHaveBeenCalledWith(
    "a",
    "Fix that",
    "start",
    [sheet.id],
    true,
    keys()[0],
    "m1",
  );
  cleanup();

  await keep();
  const later = start([session("a", { archivedAt: 2 })]);
  await waitFor(() =>
    expect(draftFor("a", machineOf(later.source.getConnection())).read()).toMatchObject({
      text: "Fix that",
      replaces: { item: "m1", text: "Fix" },
      chips: [{ state: "ready", again: true }],
      failure: archivedText,
    }),
  );
});
