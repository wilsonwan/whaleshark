import { sideChatDraft } from "./side-chat";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  archiveAfterMergeFeature,
  errorCode,
  maxMessageLength,
  messageKeysFeature,
  savedSettingsFeature,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import {
  expiredAttachmentText,
  appFailures,
  failed,
  type Outcome,
  type Session,
} from "../sessions";
import {
  agentWith,
  createAgentSource,
  allCapabilities,
  deferred,
  done,
  openSession,
  queueEntry,
  startApp,
} from "../test/agents";
import { idOf } from "../test/hub";
import { needing, session } from "../test/sessions";
import { writeSavedSetting } from "../saved-settings";
import { renderApp } from "../test/app";
import {
  archivedText,
  changeLeftText,
  Draft,
  draftFor,
  hiddenKeyText,
  machineOf,
  newSessionKey,
  resetDrafts,
  sessionDraft,
  uploaded,
  unsavedText,
  unsentMessageCount,
} from "./drafts";
import { readDraft } from "./draft-store";
import { editSent } from "./put-back";
import { removedText, resetUnsent } from "./unsent";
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

test("Send now releases the field when an older server message cannot be recorded", async () => {
  const { user, source } = start(undefined, []);
  source.setQueue("a", [queueEntry("first", "follow-up", "Once")]);
  await openSession();
  const queue = await screen.findByRole("list", { name: "Queued messages" });
  const writeItem = localStorage.setItem.bind(localStorage);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key.startsWith("whaleshark.unsent.") && value.includes('"tried"'))
      throw new DOMException("Full", "QuotaExceededError");
    writeItem(key, value);
  });
  await user.click(within(queue).getByRole("button", { name: "Send now" }));
  act(() => source.setQueue("a", []));
  expect(source.unqueue).toHaveBeenCalledWith("a", "first", 0);
  expect(source.send).not.toHaveBeenCalled();
  expect(rows()[0]?.textContent).toContain("Once");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
  expect(field().readOnly).toBe(false);
});

test("Send now releases the field when a lost reply leaves the message uncertain", async () => {
  const { user, source } = start(undefined, []);
  source.setQueue("a", [queueEntry("first", "follow-up", "Once")]);
  await openSession();
  const queue = await screen.findByRole("list", { name: "Queued messages" });
  vi.spyOn(source, "timelinePosition").mockReturnValue(undefined);
  source.send.mockImplementationOnce(async (id, text) => {
    source.write(id, { id: "accepted", kind: "user", text, time: Date.now() });
    return noAnswer;
  });
  await user.click(within(queue).getByRole("button", { name: "Send now" }));
  act(() => source.setQueue("a", []));
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(rows()[0]?.textContent).toContain("May not have arrived");
  expect(field().readOnly).toBe(false);
});

test("a schedule in the queue cannot confirm an unkeyed send", async () => {
  const { user, source } = start([session("a", { state: "working" })], []);
  await openSession();
  source.send.mockImplementationOnce(async (id, text) => {
    source.setQueue(id, [{ ...queueEntry("scheduled", "follow-up", text), at: Date.now() }]);
    return noAnswer;
  });
  await user.type(field(), "Continue{Alt>}{Enter}{/Alt}");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(rows()[0]?.textContent).toBe("ContinueMay not have arrivedSend again");
});

test("an acknowledged message appears once when the timeline catches up after reconnect", async () => {
  const { user, source } = start(undefined, []);
  await openSession();
  act(() => source.disconnect());
  await write(user, "Once");
  await act(() => vi.advanceTimersByTimeAsync(500));
  vi.spyOn(source, "timelinePosition").mockReturnValue(undefined);
  source.send.mockImplementationOnce(async (id, text) => {
    source.write(id, { id: "accepted", kind: "user", text, time: Date.now() });
    return done();
  });
  await act(async () => source.reconnect());
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(source.send).toHaveBeenCalledOnce();
  expect(screen.getAllByText("Once")).toHaveLength(1);
});

test("when recording an attempt fails an unkeyed message stays pending", async () => {
  const { user, source } = start(undefined, []);
  await openSession();
  act(() => source.disconnect());
  await write(user, "Once");
  source.send.mockReturnValueOnce(deferred<Outcome<void>>().promise);
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  expect(screen.getByText(/could not be saved/)).toBeTruthy();
  expect(rows()[0]?.textContent).toContain("Once");
  cleanup();
  resetDrafts();
  resetUnsent();
  const next = start(undefined, []);
  await openSession();
  expect(next.source.send).toHaveBeenCalledExactlyOnceWith("a", "Once", "start");
});

test.each(["queue", "session", "automation", "news"])(
  "another origin in %s cannot confirm a lost message",
  async (where) => {
    const { user, source } = start(undefined, []);
    await openSession();
    const from = { session: "b" };
    source.send.mockImplementationOnce(async (id, text) => {
      if (where === "queue")
        source.setQueue(id, [{ ...queueEntry("other", "follow-up", text), from, at: Date.now() }]);
      else
        source.write(id, {
          kind: "user",
          id: "other",
          text,
          time: Date.now(),
          ...(where === "session"
            ? { from }
            : where === "automation"
              ? { automatic: "Daily" }
              : { news: { reported: 1, merged: 0, decided: 0 } }),
        });
      return noAnswer;
    });
    await write(user, "Continue");
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(rows()[0]?.textContent).toBe("ContinueMay not have arrivedSend again");
  },
);

test.each(["timeline", "queue"])(
  "an earlier Continue in the %s cannot confirm another one",
  async (where) => {
    const { user, source } = start(undefined, []);
    await openSession();
    const text = "Continue";
    act(() => {
      if (where === "timeline")
        source.write("a", { id: "first", kind: "user", text, time: Date.now() });
      else source.setQueue("a", [{ ...queueEntry("first", "follow-up", text), at: Date.now() }]);
    });
    source.send.mockImplementationOnce(async () => {
      if (where === "queue") {
        source.setQueue("a", []);
        source.write("a", { id: "first", kind: "user", text, time: Date.now() });
      }
      return noAnswer;
    });
    await write(user, text);
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(rows()[0]?.textContent).toBe("ContinueMay not have arrivedSend again");
  },
);

test.each(["Check this", ""])(
  "a different attachment cannot confirm a lost send with caption '%s'",
  async (text) => {
    const { user, source } = start(undefined, []);
    await openSession();
    const first = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "plan.txt",
      size: 4,
      kind: "file",
      mediaType: null,
    } as const;
    const second = { ...first, id: "00000000-0000-4000-8000-000000000002" };
    act(() => sessionDraft(source, "a").update({ chips: uploaded([second]) }));
    source.send.mockImplementationOnce(async () => {
      source.write("a", {
        id: "first",
        kind: "user",
        text,
        time: Date.now(),
        attachments: [first],
      });
      return noAnswer;
    });
    await write(user, text);
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(source.send.mock.calls[0]?.[3]).toEqual([second.id]);
    expect(rows()[0]?.textContent).toContain("May not have arrivedSend again");
  },
);

test("a server upgrade cannot resend a message accepted without a key before restart", async () => {
  const { user, source } = start(undefined, []);
  await openSession();
  const item = { id: "first", kind: "user", text: "Once", time: Date.now() } as const;
  source.send.mockImplementationOnce(async () => {
    source.write("a", item);
    source.disconnect();
    return failed(appFailures.connection_lost);
  });
  await write(user, item.text);
  expect(source.send).toHaveBeenCalledTimes(1);
  cleanup();
  resetDrafts();
  resetUnsent();
  const next = startApp({
    sessions: [session("a")],
    agents: [steers],
    features: [messageKeysFeature],
    timelines: { a: [item] },
  });
  await openSession();
  expect(next.source.send).not.toHaveBeenCalled();
  expect(waiting()).toBeNull();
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

async function offlinePaste(quoted = false) {
  const { source, user } = start([session("a"), session("b")]);
  await openSession();
  if (quoted)
    act(() =>
      sessionDraft(source, "a").update({
        excerpts: [{ kind: "quote", source: "You", text: "a quote" }],
      }),
    );
  await user.click(field());
  await user.paste("x".repeat(quoted ? maxMessageLength - 7 : 5001));
  await screen.findByRole("group", { name: /Pasted text.*ready/ });
  act(() => source.disconnect());
  await user.type(field(), "Explain");
  return { source, user };
}

test.each([true, false])(
  "paste safety when the outbox can store metadata: %s",
  async (metadata) => {
    const { user } = await offlinePaste();
    const writeItem = localStorage.setItem.bind(localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key.startsWith("whaleshark.unsent.") && (!metadata || value.length > 5000))
        throw new DOMException("Full", "QuotaExceededError");
      writeItem(key, value);
    });
    await user.keyboard("{Enter}");
    if (metadata) {
      const saved = readUnsent({ machine: "local", session: "a" }).messages[0];
      expect(saved?.text).toBe("Explain");
      expect(saved?.files[0]?.id).toBeTruthy();
      expect(saved?.files[0]?.pasted).toBeUndefined();
    } else {
      expect(field().value).toBe("Explain");
      expect(rows()).toHaveLength(0);
      expect(screen.getByText(/could not be saved/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Pasted text" })).toBeTruthy();
    }
  },
);

test("paste safety leaves original attachments in an unchanged waiting message", async () => {
  const { user, source } = await offlinePaste();
  await user.keyboard("{Enter}");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await openSession("b");
  expect(sessionDraft(source, "a").read().text.length).toBe(0);
});

test("paste safety counts the quote in the waiting editor", async () => {
  const { user } = await offlinePaste(true);
  await user.keyboard("{Enter}");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Pasted text" }));
  await user.click(screen.getByRole("button", { name: "Put in the message" }));
  expect(editField().value.length).toBe(7);
  expect(screen.getByRole("button", { name: "Pasted text" })).toBeTruthy();
});

test("paste safety keeps the storage warning after upload failure", async () => {
  const { source } = start();
  await openSession();
  vi.spyOn(source, "upload").mockResolvedValue(failed("Full"));
  fireEvent.paste(field(), { clipboardData: { files: [], getData: () => "x".repeat(2100000) } });
  await screen.findByRole("group", { name: /Pasted text.*failed/ });
  expect(sessionDraft(source, "a").read().note).toContain("not enough space");
});

test("paste recovery masks keys in offline uploads", async () => {
  const { source, user } = start();
  await openSession();
  const key = "ghp_" + "a1B2".repeat(9);
  await user.click(field());
  await user.paste("x".repeat(5001) + " " + key);
  await screen.findByRole("group", { name: /Pasted text.*ready/ });
  act(() => source.disconnect());
  await write(user, "Explain");
  expect(JSON.stringify(localStorage)).not.toContain(key);
  const saved = readUnsent({ machine: "local", session: "a" }).messages[0];
  expect(saved?.hidden).toBe(true);
  expect(saved?.files[0]?.pasted).toContain("ghp_••••••••a1B2");
});

test("paste recovery bounds the waiting editor offline", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  expect(editField().maxLength).toBe(field().maxLength);
});

test("paste recovery returns an expired offline upload after restart", async () => {
  const first = start();
  await openSession();
  const text = "x".repeat(5001);
  await first.user.click(field());
  await first.user.paste(text);
  await screen.findByRole("group", { name: /Pasted text.*ready/ });
  act(() => first.source.disconnect());
  await write(first.user, "Explain");
  cleanup();
  resetDrafts();
  resetUnsent();
  const source = createAgentSource({
    sessions: [session("a")],
    agents: [steers],
    features: [messageKeysFeature],
  });
  source.send.mockResolvedValueOnce(failed(expiredAttachmentText, "not_found"));
  renderApp({ source });
  await openSession();
  await waitFor(() => expect(field().value).toBe("Explain"));
  const chip = sessionDraft(source, "a").read().chips[0];
  expect(chip?.state).toBe("gone");
  expect(chip?.paste?.text).toBe(text);
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(source.send).toHaveBeenCalledOnce();
});

test("an offline message stays in the draft across restart when the outbox write fails", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await user.type(field(), "Keep this");
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await user.keyboard("{Enter}");
  expect(writes.mock.calls[0]?.[0]).toMatch(/^whaleshark\.unsent\./);
  writes.mockRestore();
  expect.soft(field().value).toBe("Keep this");
  expect.soft(waiting()).toBeNull();
  expect.soft(screen.queryByText(/could not be saved/)).toBeTruthy();
  cleanup();
  resetDrafts();
  resetUnsent();
  const next = start();
  await openSession();
  expect(field().value).toBe("Keep this");
  expect(next.source.send).not.toHaveBeenCalled();
});

test("a held message pastes inline offline and can take a pasted file after reconnecting", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  const text = "x".repeat(5001);
  await user.paste(text);
  expect((editField() as HTMLTextAreaElement).value).toBe("One" + text);
  await act(async () => source.reconnect());
  await user.paste(text);
  await screen.findByRole("group", { name: /Pasted text.*ready/ });
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(source.send).toHaveBeenCalledOnce());
  expect(source.send.mock.calls[0]![3]).toHaveLength(1);
});

test("a failed undo can be retried after the usual undo time", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await user.click(screen.getByRole("button", { name: "Remove" }));
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.queryByText(/could not be restored/)).toBeTruthy();
  await user.click(field());
  await act(() => vi.advanceTimersByTimeAsync(10000));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.queryByText(/could not be restored/)).toBeNull();
  expect(readUnsent({ machine: "local", session: "a" }).messages.map((row) => row.text)).toEqual([
    "One",
  ]);
});

test("a failed removal warning does not return with a new waiting message", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
  expect(screen.queryByText(/could not be removed/)).toBeTruthy();
  await act(async () => source.reconnect());
  await waitFor(() => expect(rows()).toHaveLength(0));
  act(() => source.disconnect());
  await write(user, "Three");
  expect(rows().map((row) => row.textContent)).toEqual(["Three"]);
  expect(screen.queryByText(/could not be removed/)).toBeNull();
});

test("a failed removal leaves the message available to remove again", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
  expect(rows().map((row) => row.textContent)).toEqual(["One", "Two"]);
  expect(screen.queryByText(/could not be removed/)).toBeTruthy();
  await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
  expect(screen.queryByText(/could not be removed/)).toBeNull();
  cleanup();
  resetDrafts();
  resetUnsent();
  const next = start();
  await openSession();
  await waitFor(() => expect(next.source.send.mock.calls.map((call) => call[1])).toEqual(["Two"]));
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
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One more", "Two"]),
  );
});

test.each(["expiry", "leaving"])(
  "reconnecting sends only earlier messages until Undo ends by %s",
  async (end) => {
    const { user, source } = start([session("a"), session("b")]);
    await openSession();
    act(() => source.disconnect());
    await write(user, "One");
    await write(user, "Two");
    await user.click(within(rows()[1]!).getByRole("button", { name: "Remove" }));
    await write(user, "Three");
    await act(async () => source.reconnect());
    expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One"]);
    if (end === "leaving") await openSession("b");
    else await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One", "Three"]);
  },
);

test("leaving with an edit and a removal sends the remaining message", async () => {
  const { user, source } = start([session("a"), session("b")]);
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.click(within(rows()[1]!).getByRole("button", { name: "Remove" }));
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  await openSession("b");
  expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One"]);
});

const editField = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit the waiting message" });

test("undo keeps a waiting message ahead of an edited one", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.type(editField(), " more");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect.soft(rows().map((row) => row.textContent)).toEqual(["Removed·Undo", "Two more"]);
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect.soft(rows().map((row) => row.textContent)).toEqual(["One", "Two more"]);
  await act(async () => source.reconnect());
  await waitFor(() => expect(source.send).toHaveBeenCalledTimes(2));
  expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One", "Two more"]);
});

test.each([{ before: [] }, { before: ["First"] }])(
  "undo keeps a waiting message ahead of a new one with $before before it",
  async ({ before }) => {
    const { user, source } = start();
    await openSession();
    act(() => source.disconnect());
    for (const text of before) await write(user, text);
    await write(user, "One");
    await user.click(within(rows()[before.length]!).getByRole("button", { name: "Remove" }));
    await write(user, "Two");
    expect.soft(rows().map((row) => row.textContent)).toEqual([...before, "Removed·Undo", "Two"]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    const expected = [...before, "One", "Two"];
    expect.soft(rows().map((row) => row.textContent)).toEqual(expected);
    await act(async () => source.reconnect());
    await waitFor(() => expect(source.send).toHaveBeenCalledTimes(expected.length));
    expect(source.send.mock.calls.map((call) => call[1])).toEqual(expected);
  },
);

test("undo keeps a waiting message behind one still sending in the conversation", async () => {
  const { user, source } = start();
  await openSession();
  source.send.mockImplementationOnce(async () => {
    source.disconnect();
    return failed(appFailures.connection_lost);
  });
  await write(user, "One");
  await write(user, "Two");
  expect(rows().map((row) => row.textContent)).toEqual(["Two"]);
  await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await act(async () => source.reconnect());
  await waitFor(() => expect(source.send).toHaveBeenCalledTimes(3));
  expect(source.send.mock.calls.slice(1).map((call) => call[1])).toEqual(["One", "Two"]);
});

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

test("a length warning on Save holds the original when leaving the session", async () => {
  const { user, source } = start([session("a"), session("b")]);
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.paste("x".repeat(maxMessageLength));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByText(/This message is too long/)).toBeTruthy();
  expect(editField()).toBeTruthy();
  await openSession("b");
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  await openSession("a");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " more");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One more"]);
});

test("an edit that cannot be saved stays open and the original stays back across restart", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " more");
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect.soft(screen.queryByDisplayValue("One more")).toBeTruthy();
  expect.soft(screen.queryByText(/could not be saved/)).toBeTruthy();
  cleanup();
  resetDrafts();
  resetUnsent();
  const next = start();
  await openSession();
  expect(next.source.send).not.toHaveBeenCalled();
});

test("when storage keeps refusing writes the editor warns about restarting and can retry", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " more");
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await user.click(screen.getByRole("button", { name: "Save" }));
  writes.mockRestore();
  await act(async () => source.reconnect());
  expect.soft(source.send).not.toHaveBeenCalled();
  expect.soft(screen.queryByText(/original may still be sent/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(source.send.mock.calls.map((call) => call[1])).toEqual(["One more", "Two"]),
  );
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

test("archiving returns offline messages and attachments in order before the unfinished draft", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  const draft = sessionDraft(source, "a");
  const files = [1, 2, 3].map((index) => ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    name: `file-${index}.txt`,
    size: 4,
    kind: "file" as const,
    mediaType: null,
  }));
  act(() => draft.update({ chips: uploaded([files[0]!]) }));
  await write(user, "First");
  act(() => draft.update({ chips: uploaded([files[1]!]) }));
  await write(user, "Second");
  act(() => draft.update({ chips: uploaded([files[2]!]) }));
  await user.type(field(), "Third");
  act(() => source.put({ sessions: [session("a", { archivedAt: Date.now() })] }));
  await act(async () => source.reconnect());
  expect(await screen.findByText(archivedText)).toBeTruthy();
  expect(field().value).toBe("First\nSecond\nThird");
  expect(draft.read().chips).toMatchObject(files.map((file) => ({ file })));
  expect(waiting()).toBeNull();
  expect(source.send).not.toHaveBeenCalled();
});

test("archiving keeps the missing key warning when an earlier message has no key", async () => {
  const first = start();
  await openSession();
  act(() => first.source.disconnect());
  await write(first.user, "First");
  await write(first.user, "Use ghp_" + "a1B2".repeat(9));
  cleanup();
  resetDrafts();
  resetUnsent();
  const { source } = start([session("a", { archivedAt: Date.now() })]);
  const place = { machine: machineOf(source.getConnection()), session: "a" };
  await waitFor(() => expect(readUnsent(place).messages).toEqual([]));
  expect(sessionDraft(source, "a").read()).toMatchObject({
    text: "First\nUse ghp_••••••••a1B2",
    failure: hiddenKeyText,
  });
  expect(readDraft(place).saved?.hidden).toBe(true);
  expect(source.send).not.toHaveBeenCalled();
});

test("an undelivered masked message returns before later offline messages after archiving", async () => {
  const first = start();
  await openSession();
  first.source.send.mockReturnValueOnce(deferred<Outcome<void>>().promise);
  await write(first.user, "Use ghp_" + "a1B2".repeat(9));
  act(() => first.source.disconnect());
  await write(first.user, "Second");
  cleanup();
  resetDrafts();
  resetUnsent();
  const { source } = start([session("a", { archivedAt: Date.now() })]);
  const place = { machine: machineOf(source.getConnection()), session: "a" };
  await waitFor(() => expect(readUnsent(place).messages).toEqual([]));
  expect(sessionDraft(source, "a").read()).toMatchObject({
    text: "Use ghp_••••••••a1B2\nSecond",
    failure: hiddenKeyText,
  });
  expect(readDraft(place).saved?.hidden).toBe(true);
  expect(source.send).not.toHaveBeenCalled();
});

test("archiving waits for an edit to end before returning messages in order", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "First");
  await write(user, "Second");
  await user.click(within(rows()[1]!).getByRole("button", { name: "Edit" }));
  act(() => source.put({ sessions: [session("a", { archivedAt: Date.now() })] }));
  await act(async () => source.reconnect());
  expect(rows()).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(field().value).toBe("First\nSecond");
  expect(waiting()).toBeNull();
  expect(source.send).not.toHaveBeenCalled();
});

test.each([
  [true, "Still open?", false],
  [false, "Still open?", false],
  [true, "", false],
  [true, "Still open?", true],
  [true, "", true],
] as const)(
  "an offline message returned after a move appears once in the destination (original listed: %s, text: %s, restart: %s)",
  async (listed, text, restart) => {
    const source = createAgentSource({ sessions: [session("a")], features: [messageKeysFeature] });
    const report = deferred<Outcome<void>>();
    Object.assign(source, { reportUnsent: () => report.promise });
    const move = { step: "done", computer: idOf(1), name: "Desk", session: "b" } as const;
    const read = source.getState;
    const destination = {
      id: "local",
      serverId: move.computer,
      name: move.name,
      kind: "local" as const,
      active: true,
      connection: { source: "sample" as const },
      settings: null,
      archivedCount: null,
    };
    const machines = restart ? [] : [destination];
    vi.spyOn(source, "getState").mockImplementation(() => Object.assign(read()!, { machines }));
    const { user } = renderApp({ source });
    await openSession();
    act(() => source.disconnect());
    const file = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "plan.txt",
      size: 4,
      kind: "file",
      mediaType: null,
    } as const;
    act(() => sessionDraft(source, "a").update({ chips: uploaded([file]) }));
    await write(user, text);
    const original = session("a", { archivedAt: Date.now(), move });
    act(() => {
      source.put({ sessions: [original, session("local/b")] });
      source.reconnect([messageKeysFeature, archiveAfterMergeFeature]);
    });
    if (!restart) {
      await openSession("local/b");
      expect(field().value).toBe("");
    }
    if (!listed) {
      act(() => source.remove({ sessions: ["a"] }));
      vi.spyOn(source, "showReference").mockImplementation((id) => {
        if (id === "a") source.put({ sessions: [original] });
        return () => {};
      });
    }
    await act(async () => report.resolve(done()));
    if (restart) {
      expect(readUnsent({ machine: "local", session: "a" }).messages).toEqual([]);
      cleanup();
      resetDrafts();
      resetUnsent();
      renderApp({ source });
      await openSession("local/b");
      expect(field().value).toBe("");
      machines.push(destination);
      act(() => source.put({}));
    }
    expect(field().value).toBe(text);
    act(() => source.put({}));
    expect(field().value).toBe(text);
    expect(screen.getByText(archivedText)).toBeTruthy();
    expect(screen.getByText(/plan.txt stayed in the draft/)).toBeTruthy();
    expect(sessionDraft(source, "a").read()).toMatchObject({ text: "", chips: [{ file }] });
    expect(sessionDraft(source, "local/b").read().chips).toEqual([]);
    expect(readDraft({ machine: "local", session: "a" }).saved?.returnedOnArchive).toBeUndefined();
    expect(readUnsent({ machine: "local", session: "a" }).messages).toEqual([]);
    expect(source.send).not.toHaveBeenCalled();
  },
);

test("permanent deletion leaves the offline message in New session even with its project", async () => {
  const { user, source } = start();
  const machine = machineOf(source.getConnection());
  await openSession();
  act(() => source.disconnect());
  await write(user, "First");
  await write(user, "Second");
  source.queue.mockResolvedValue(failed("No such session", errorCode.notFound));
  act(() => source.remove({ sessions: ["a"] }));
  await act(async () => source.reconnect());
  expect(draftFor(newSessionKey, machine).read()).toMatchObject({
    text: "First\nSecond",
    failure: removedText,
  });
  expect(source.send).not.toHaveBeenCalled();
});

test("a failed check keeps an unlisted session's message until the archive is reachable", async () => {
  const { user, source } = start();
  const place = { machine: machineOf(source.getConnection()), session: "a" };
  await openSession();
  act(() => source.disconnect());
  await write(user, "First");
  await write(user, "Second");
  act(() => source.remove({ sessions: ["a"] }));
  source.queue.mockResolvedValueOnce(failed("Try later"));
  await act(async () => source.reconnect());
  expect(readUnsent(place).messages).toMatchObject([{ text: "First" }, { text: "Second" }]);
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(draftFor("a", place.machine).read()).toMatchObject({
    text: "First\nSecond",
    failure: archivedText,
  });
  expect(source.send).not.toHaveBeenCalled();
});

test("full storage cannot cause two attempts across restart", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "Keep me");
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  source.send.mockResolvedValueOnce(failed("Refused"));
  await act(async () => source.reconnect());
  cleanup();
  resetDrafts();
  resetUnsent();
  writes.mockRestore();
  const next = start();
  await openSession();
  expect(source.send.mock.calls.length + next.source.send.mock.calls.length).toBe(1);
  expect(next.source.send).toHaveBeenCalledOnce();
});

test("a deleted session keeps the missing key warning in New session after restart", async () => {
  const first = start();
  const machine = machineOf(first.source.getConnection());
  await openSession();
  act(() => first.source.disconnect());
  await write(first.user, "First");
  await write(first.user, "Use ghp_" + "a1B2".repeat(9));
  cleanup();
  resetDrafts();
  resetUnsent();
  const source = createAgentSource({ sessions: [session("b")] });
  source.queue.mockResolvedValue(failed("No such session", errorCode.notFound));
  renderApp({ source });
  await waitFor(() => expect(readUnsent({ machine, session: "a" }).messages).toEqual([]));
  expect(draftFor(newSessionKey, machine).read()).toMatchObject({
    text: "First\nUse ghp_••••••••a1B2",
    failure: hiddenKeyText,
  });
  expect(readDraft({ machine, session: newSessionKey }).saved?.hidden).toBe(true);
  expect(source.send).not.toHaveBeenCalled();
});

test("restart resumes a deleted session's return to New session", async () => {
  const { user, source } = start();
  const machine = machineOf(source.getConnection());
  await openSession();
  act(() => source.disconnect());
  await write(user, "First");
  await write(user, "Use ghp_" + "a1B2".repeat(9));
  source.queue.mockResolvedValue(failed("No such session", errorCode.notFound));
  act(() => source.remove({ sessions: ["a"] }));
  const writeItem = localStorage.setItem.bind(localStorage);
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key.startsWith("whaleshark.draft.")) throw new DOMException("Full", "QuotaExceededError");
    writeItem(key, value);
  });
  await act(async () => source.reconnect());
  expect(draftFor(newSessionKey, machine).read().text).toBe("First\nUse ghp_" + "a1B2".repeat(9));
  cleanup();
  resetDrafts();
  resetUnsent();
  writes.mockRestore();
  const next = start([session("b")]);
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(draftFor(newSessionKey, machine).read()).toMatchObject({
    text: "First\nUse ghp_••••••••a1B2",
    failure: hiddenKeyText,
  });
  expect(readDraft({ machine, session: newSessionKey }).saved?.hidden).toBe(true);
  expect(readUnsent({ machine, session: "a" }).messages).toEqual([]);
  expect(next.source.send).not.toHaveBeenCalled();
});

test("a refused offline message stays saved until the draft fits", async () => {
  const { user, source } = start();
  const place = { machine: machineOf(source.getConnection()), session: "a" };
  await openSession();
  act(() => source.disconnect());
  await write(user, "Keep me");
  const writeItem = localStorage.setItem.bind(localStorage);
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (key.startsWith("whaleshark.draft.")) throw new DOMException("Full", "QuotaExceededError");
    writeItem(key, value);
  });
  source.send.mockResolvedValueOnce(failed("Refused"));
  await act(async () => source.reconnect());
  expect(field().value).toBe("Keep me");
  expect(readUnsent(place).messages).toMatchObject([{ text: "Keep me", state: "unsure" }]);
  writes.mockRestore();
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(readUnsent(place).messages).toEqual([]);
  expect(source.send).toHaveBeenCalledTimes(1);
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
  await write(first.user, `Keep ${key}`);
  expect(JSON.stringify(localStorage)).not.toContain(key);
  cleanup();
  resetDrafts();
  resetUnsent();
  const { source } = start();
  await openSession();
  expect(await screen.findByText(hiddenKeyText)).toBeTruthy();
  expect(field().value).toBe("Use ghp_••••••••a1B2\nKeep ghp_••••••••a1B2");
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

type Taking = "steers" | "refuses to be steered" | "takes nothing";

/** A server whose turn begins with the first message, which the app only hears when told. */
function turnUnheard(source: ReturnType<typeof start>["source"], taking: Taking = "steers") {
  const taken: { key?: string; text: string; delivery: string }[] = [];
  source.send.mockImplementation(async (_, text, delivery, _files, _again, key) => {
    if (key && taken.some((message) => message.key === key)) return done();
    if (taken.length && (delivery === "start" || taking === "takes nothing"))
      return failed(`Busy, not taken as ${delivery}`, errorCode.sessionBusy);
    if (taken.length && delivery === "steer" && taking !== "steers")
      return failed("Not offered", errorCode.unsupported);
    taken.push({ key, text, delivery });
    return done();
  });
  return {
    taken,
    tries: () => source.send.mock.calls.map(([, text, delivery]) => [text, delivery]),
  };
}

const steered = [
  ["First", "start"],
  ["Second", "start"],
  ["Second", "steer"],
];
const queued = [...steered.slice(0, 2), ["Second", "queue"]];

test("a second message right after the first goes into the turn that it began", async () => {
  const { user, source, keys } = start();
  const { tries } = turnUnheard(source);
  await openSession();
  await write(user, "First");
  await write(user, "Second");
  expect(tries()).toEqual(steered);
  expect(keys()[1]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys()[2]).toBe(keys()[1]);
  expect(field().value).toBe("");
  expect(document.activeElement).toBe(field());
  expect(screen.queryByText(/Busy/)).toBeNull();
  expect(readUnsent({ machine: "local", session: "a" }).messages).toEqual([]);
});

test("a second message right after the first is queued when messages wait for the end", async () => {
  writeSavedSetting("sessions.waitForEnd", true);
  const { user, source, keys } = start(undefined, [messageKeysFeature, savedSettingsFeature]);
  const { tries } = turnUnheard(source);
  await openSession();
  await write(user, "First");
  await write(user, "Second");
  expect(tries()).toEqual(queued);
  expect(keys()[2]).toBe(keys()[1]);
  expect(field().value).toBe("");
  expect(screen.queryByText(/Busy/)).toBeNull();
});

test("a server without the setting gets the second message in the turn", async () => {
  writeSavedSetting("sessions.waitForEnd", true);
  const { user, source } = start();
  const { tries } = turnUnheard(source);
  await openSession();
  await write(user, "First");
  await write(user, "Second");
  expect(tries()).toEqual(steered);
});

test.each([true, false])(
  "a second message for an agent that takes none in a turn is queued (known before: %s)",
  async (known) => {
    const agents = [
      known ? agentWith("sample-ready", { ...allCapabilities, steer: false }) : steers,
    ];
    const { user, source } = startApp({
      sessions: [session("a")],
      agents,
      features: [messageKeysFeature],
    });
    const { tries } = turnUnheard(source, "refuses to be steered");
    await openSession();
    await write(user, "First");
    await write(user, "Second");
    expect(tries()).toEqual(known ? queued : [...steered, ["Second", "queue"]]);
    expect(field().value).toBe("");
    expect(screen.queryByText("Not offered")).toBeNull();
  },
);

test("messages sent while the first is on its way go into its turn, one after the other", async () => {
  const { user, source, keys } = start();
  await openSession();
  const replies = [deferred<Outcome<void>>(), deferred<Outcome<void>>()];
  const { tries, taken } = turnUnheard(source);
  source.send.mockReturnValueOnce(replies[0]!.promise);
  await write(user, "First");
  await write(user, "Second");
  await write(user, "Third");
  expect(tries()).toEqual([["First", "start"]]);
  source.send
    .mockResolvedValueOnce(failed("Busy", errorCode.sessionBusy))
    .mockReturnValueOnce(replies[1]!.promise);
  await act(async () => replies[0]!.resolve(done()));
  expect(tries()).toEqual(steered);
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  await act(async () => replies[1]!.resolve(done()));
  expect(tries()).toEqual([...steered, ["Third", "steer"]]);
  expect(taken.map(({ text }) => text)).toEqual(["Third"]);
  expect(new Set(keys()).size).toBe(3);
  expect(field().value).toBe("");
});

test("a message behind one that may not have arrived is queued", async () => {
  const { user, source } = start();
  await openSession();
  const { tries } = turnUnheard(source);
  const reply = deferred<Outcome<void>>();
  source.send.mockReturnValueOnce(reply.promise);
  await write(user, "First");
  await write(user, "Second");
  await act(async () => reply.resolve(failed(appFailures.connection_lost)));
  expect(tries()).toEqual([
    ["First", "start"],
    ["First", "start"],
    ["Second", "start"],
    ["Second", "queue"],
  ]);
});

test("a message refused in every way is back in the box once, with the last reason", async () => {
  const { user, source } = start();
  const { tries } = turnUnheard(source, "takes nothing");
  await openSession();
  await write(user, "First");
  await write(user, "Second");
  expect(tries()).toEqual([...steered, ["Second", "queue"]]);
  expect(field().value).toBe("Second");
  expect(screen.getByText("Busy, not taken as queue")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(tries()).toHaveLength(4);
  expect(field().value).toBe("Second");
});

test.each([errorCode.internal, errorCode.unsupported])(
  "a message refused as %s at first is not sent in another way",
  async (code) => {
    const { user, source } = start();
    await openSession();
    source.send.mockResolvedValueOnce(failed("Not this one", code));
    await write(user, "Only");
    expect(source.send).toHaveBeenCalledTimes(1);
    expect(field().value).toBe("Only");
    expect(screen.getByText("Not this one")).toBeTruthy();
  },
);

test("a message in the place of another is not sent in another way when the session is busy", async () => {
  const { user, source } = start();
  await openSession();
  act(() => editSent(sessionDraft(source, "a"), "m1", { text: "Old" }));
  source.send.mockResolvedValueOnce(failed("Busy", errorCode.sessionBusy));
  await write(user, " and new");
  expect(source.send).toHaveBeenCalledTimes(1);
  expect(field().value).toBe("Old and new");
  expect(screen.getByText("Busy")).toBeTruthy();
  expect(sessionDraft(source, "a").read().replaces?.item).toBe("m1");
});

test.each(["before it leaves", "before its reply"])(
  "a second try goes once when the connection breaks %s",
  async (when) => {
    const { user, source, keys } = start();
    await openSession();
    const { taken, tries } = turnUnheard(source);
    await write(user, "First");
    source.send
      .mockResolvedValueOnce(failed("Busy", errorCode.sessionBusy))
      .mockImplementationOnce(async (_, text, delivery, _files, _again, key) => {
        source.disconnect();
        if (when === "before it leaves") return failed(appFailures.not_connected);
        taken.push({ key, text, delivery });
        return failed(appFailures.connection_lost);
      });
    await write(user, "Second");
    expect(tries()).toEqual(steered);
    expect(rows()).toHaveLength(when === "before it leaves" ? 1 : 0);
    expect(field().value).toBe("");
    await act(async () => source.reconnect());
    expect(tries().slice(3)).toEqual(
      when === "before it leaves" ? queued.slice(1) : [["Second", "start"]],
    );
    expect(taken.map(({ text }) => text)).toEqual(["First", "Second"]);
    expect(new Set(keys()).size).toBe(2);
    expect(field().value).toBe("");
    expect(readUnsent({ machine: "local", session: "a" }).messages).toEqual([]);
  },
);

test("a second message is taken by a server without keys", async () => {
  const { user, source, keys } = start(undefined, []);
  const { tries } = turnUnheard(source);
  await openSession();
  await write(user, "First");
  await write(user, "Second");
  expect(tries()).toEqual(steered);
  expect(keys()).toEqual([undefined, undefined, undefined]);
  expect(field().value).toBe("");
});

test("a delivered row leaves the queue while its refresh is pending", async () => {
  const { source } = start([session("a", { state: "working" })]);
  const second = queueEntry("two", "follow-up", "Later");
  source.setQueue("a", [queueEntry("one", "follow-up", "First"), second]);
  await openSession();
  const queue = await screen.findByRole("list", { name: "Queued messages" });
  expect(queue.textContent).toContain("First");
  const refresh = deferred<Awaited<ReturnType<typeof source.queue>>>();
  source.queue.mockReturnValueOnce(refresh.promise);
  act(() => source.setQueue("a", [second]));
  act(() => void source.write("a", { id: "one", kind: "user", text: "First", time: Date.now() }));
  await screen.findByRole("article", { name: "You" });
  expect(queue.textContent).not.toContain("First");
  expect(queue.textContent).toContain("Later");
  await act(async () => refresh.resolve({ ok: true, value: [second] }));
});

test("an older server can deliver while the queue refresh and send reply are pending", async () => {
  const { user, source } = start([session("a", { state: "working" })], []);
  await openSession();
  const refresh = deferred<Awaited<ReturnType<typeof source.queue>>>();
  source.queue.mockReturnValueOnce(refresh.promise);
  const entry = queueEntry("one", "follow-up", "First");
  act(() => source.setQueue("a", [entry]));
  const reply = deferred<Outcome<void>>();
  source.send.mockReturnValueOnce(reply.promise);
  await user.type(field(), "Later{Alt>}{Enter}{/Alt}");
  expect(rows()).toHaveLength(1);
  act(
    () => void source.write("a", { id: "server", kind: "user", text: "Later", time: Date.now() }),
  );
  await screen.findByRole("article", { name: "You" });
  expect(waiting()).toBeNull();
  await act(async () => refresh.resolve({ ok: true, value: [entry] }));
  await act(async () => reply.resolve(noAnswer));
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(rows()[0]?.textContent).toContain("May not have arrived");
  expect(source.send).toHaveBeenCalledTimes(1);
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
  act(() => {
    source.setQueue("a", []);
    void source.write("a", { id: key, kind: "user", text: "Later", time: Date.now() });
  });
  await waitFor(() => expect(screen.queryByRole("list", { name: "Queued messages" })).toBeNull());
  expect(waiting()).toBeNull();
});

test.each([true, false])(
  "a queued message reaches the conversation without a queue update (reply held: %s)",
  async (holdReply) => {
    const { user, source } = start([session("a", { state: "working" })]);
    await openSession();
    const reply = deferred<Outcome<void>>();
    source.send.mockReturnValueOnce(reply.promise);
    if (!holdReply) reply.resolve(done());
    await user.type(field(), "Later{Alt>}{Enter}{/Alt}");
    const key = source.send.mock.calls[0]![5]!;
    expect(rows()).toHaveLength(1);
    act(() => void source.write("a", { id: key, kind: "user", text: "Later", time: Date.now() }));
    await screen.findByRole("article", { name: "You" });
    expect(waiting()).toBeNull();
    if (holdReply) await act(async () => reply.resolve(done()));
    expect(waiting()).toBeNull();
    expect(source.send).toHaveBeenCalledTimes(1);
  },
);

test("a message longer than the server takes stays in the box, with plain words", async () => {
  const { user, source } = start();
  await openSession();
  await user.click(field());
  fireEvent.keyDown(field(), { key: "V", ctrlKey: true, shiftKey: true });
  await user.paste("x".repeat(maxMessageLength + 1));
  fireEvent.keyUp(field(), { key: "V" });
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

test("a newer turn keeps an offline edit in the box until Send again", async () => {
  const { user, source } = start();
  await openSession();
  act(() => void source.write("a", { id: "m1", kind: "user", text: "Fix", time: 1 }));
  act(() => editSent(sessionDraft(source, "a"), "m1", { text: "Fix" }));
  act(() => source.disconnect());
  await write(user, " that");
  act(() => {
    void source.write("a", { id: "m2", kind: "user", text: "More", time: 2 });
    void source.write("a", {
      id: "m3",
      kind: "agent",
      text: "Done",
      time: 3,
      author: "Agent",
      model: null,
      streaming: false,
    });
  });
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  expect(field().value).toBe("Fix that");
  expect(screen.getByText(/Send again/)).toBeTruthy();
  await user.type(field(), "{Enter}");
  expect(source.send.mock.calls[0]?.[6]).toBe("m1");
});

test("a replacement carries the last seen position over a restart", async () => {
  const { user, source } = start();
  await openSession();
  act(() => void source.write("a", { id: "m1", kind: "user", text: "Fix", time: 1 }));
  const position = source.timelinePosition("a");
  expect(position).toBeGreaterThan(0);
  act(() => editSent(sessionDraft(source, "a"), "m1", { text: "Fix" }));
  act(() => source.disconnect());
  await write(user, " that");
  cleanup();
  resetDrafts();
  resetUnsent();
  const next = start(undefined, [messageKeysFeature, "guarded-edits"]);
  await waitFor(() => expect(next.source.send.mock.calls[0]?.[8]).toBe(position));
});

test("an interrupted timeline check keeps the edit pending across a restart", async () => {
  const { user, source } = start(undefined, []);
  await openSession();
  act(() => editSent(sessionDraft(source, "a"), "m1", { text: "Fix" }));
  act(() => source.disconnect());
  await write(user, " that");
  const place = { session: "a", machine: machineOf(source.getConnection()) };
  const pending = readUnsent(place).messages;
  vi.spyOn(source, "fetchTimeline").mockImplementationOnce(async () => {
    source.disconnect();
    throw new Error(appFailures.connection_lost);
  });
  await act(async () => source.reconnect());
  expect(source.send).not.toHaveBeenCalled();
  expect(readUnsent(place).messages).toEqual(pending);
  expect(screen.queryByText(/newer messages/)).toBeNull();
  cleanup();
  resetDrafts();
  resetUnsent();
  const next = start(undefined, []);
  await waitFor(() => expect(next.source.send.mock.calls[0]?.[6]).toBe("m1"));
});

test.each([false, true])(
  "an older server checks past a page of tools for a new turn (%s)",
  async (newTurn) => {
    const { user, source } = start();
    await openSession();
    act(() => void source.write("a", { id: "m1", kind: "user", text: "Fix", time: 1 }));
    act(() => editSent(sessionDraft(source, "a"), "m1", { text: "Fix" }));
    act(() => source.disconnect());
    await write(user, " that");
    const fetch = vi
      .spyOn(source, "fetchTimeline")
      .mockResolvedValueOnce({
        items: [
          {
            id: "tool",
            kind: "tool",
            seq: 3,
            rev: 3,
            time: 3,
            tool: { kind: "command", command: "pwd", output: null, exitCode: null },
            status: "running",
            duration: null,
          },
        ],
        hasOlder: true,
      })
      .mockResolvedValueOnce({
        items: [
          { id: "m1", kind: "user", text: "Fix", seq: 1, rev: 1, time: 1 },
          ...(newTurn
            ? [
                {
                  id: "n",
                  kind: "notice" as const,
                  text: "Started",
                  startsTurn: true as const,
                  seq: 2,
                  rev: 2,
                  time: 2,
                },
              ]
            : []),
        ],
        hasOlder: false,
      });
    await act(async () => source.reconnect());
    expect(source.send).toHaveBeenCalledTimes(newTurn ? 0 : 1);
    expect(fetch).toHaveBeenCalledWith("a", 3);
    if (newTurn) expect(screen.getByText(/Send again/)).toBeTruthy();
  },
);

test("only a server that can archive gets the sessions with unsent messages", async () => {
  const { user, source } = start();
  const report = vi.fn(async () => done());
  Object.assign(source, { reportUnsent: report });
  await openSession();
  act(() => source.reconnect());
  expect(report).not.toHaveBeenCalled();
  act(() => source.reconnect([messageKeysFeature, archiveAfterMergeFeature]));
  const reply = deferred<Outcome<void>>();
  source.send.mockReturnValueOnce(reply.promise);
  await write(user, "Please check");
  expect(report).toHaveBeenLastCalledWith(expect.any(String), ["a"]);
  await act(async () => reply.resolve(done()));
  await waitFor(() => expect(report).toHaveBeenLastCalledWith(expect.any(String), []));
});

test("a draft protects the session until cleared or sent", async () => {
  const { source, user } = start();
  const report = vi.fn(async () => done());
  Object.assign(source, { reportUnsent: report });
  await openSession();
  act(() => source.reconnect([messageKeysFeature, archiveAfterMergeFeature]));
  await user.type(field(), "another reply");
  expect(report).toHaveBeenLastCalledWith(expect.any(String), ["a"]);
  await user.clear(field());
  expect(report).toHaveBeenLastCalledWith(expect.any(String), []);
  await user.type(field(), "go");
  expect(report).toHaveBeenLastCalledWith(expect.any(String), ["a"]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(report).toHaveBeenLastCalledWith(expect.any(String), []));
});

test("a side chat draft reports the owning session", async () => {
  const { source } = start();
  const report = vi.fn(async () => done());
  Object.assign(source, { reportUnsent: report });
  await openSession();
  act(() => source.reconnect([messageKeysFeature, archiveAfterMergeFeature]));
  const draft = sideChatDraft(source, session("a"));
  act(() => draft.update({ text: "Why?" }));
  expect(report).toHaveBeenLastCalledWith(expect.any(String), ["a"]);
  act(() => draft.update({ text: "" }));
  expect(report).toHaveBeenLastCalledWith(expect.any(String), []);
});

test("keeping a message protects the session until the last kept message is removed", async () => {
  const { source } = start();
  const report = vi.fn(async () => done());
  Object.assign(source, { reportUnsent: report });
  await openSession();
  act(() => source.reconnect([messageKeysFeature, archiveAfterMergeFeature]));
  const draft = sessionDraft(source, "a");
  act(() => {
    draft.update({ text: "Send later" });
    draft.exchange();
  });
  expect(report).toHaveBeenLastCalledWith(expect.any(String), ["a"]);
  act(() => {
    draft.removeKept(draft.read().kept[0]!);
  });
  expect(report).toHaveBeenLastCalledWith(expect.any(String), []);
});

test.each(["remove", "archive"])(
  "an interrupted Send now releases the field after %s",
  async (action) => {
    const { user, source } = start(undefined, []);
    source.setQueue("a", [queueEntry("first", "follow-up", "Once")]);
    await openSession();
    const queue = await screen.findByRole("list", { name: "Queued messages" });
    source.send.mockImplementationOnce(async () => {
      source.disconnect();
      return failed(appFailures.not_connected);
    });
    await user.click(within(queue).getByRole("button", { name: "Send now" }));
    act(() => source.setQueue("a", []));
    expect(rows()[0]?.textContent).toContain("Once");
    if (action === "remove")
      await user.click(within(rows()[0]!).getByRole("button", { name: "Remove" }));
    else {
      act(() => {
        source.put({ sessions: [session("a", { archivedAt: 1 })] });
        source.reconnect();
      });
      await waitFor(() => expect(field().value).toBe("Once"));
    }
    expect(waiting()?.textContent ?? "").not.toContain("Once");
    expect(field().readOnly).toBe(false);
  },
);

test("a message for another agent returns to the draft after restart", async () => {
  const first = start();
  await openSession();
  act(() => first.source.disconnect());
  await write(first.user, "Keep this");
  cleanup();
  resetDrafts();
  resetUnsent();
  const { source } = start([session("a", { agent: "sample-careful" })]);
  await openSession();
  expect(source.send).not.toHaveBeenCalled();
  expect(field().value).toBe("Keep this");
});

async function offlineRecording() {
  const { user, source } = startApp({
    sessions: [session("a")],
    agents: [agentWith("sample-ready", { ...allCapabilities, audio: true })],
  });
  await openSession();
  const clip = { id: "one", wav: new Uint8Array(2), durationMs: 1, levels: [1] };
  const draft = sessionDraft(source, "a");
  act(() =>
    draft.update({
      chips: [
        {
          state: "ready",
          clip,
          file: {
            id: "one",
            kind: "audio",
            name: "Recording.wav",
            size: 2,
            mediaType: "audio/wav",
          },
        },
      ],
    }),
  );
  act(() => source.disconnect());
  await write(user, "Keep this");
  expect(field().value).toBe("");
  return { user, source, draft, clip };
}

test("an edited offline recording can be retried after expiry", async () => {
  const { user, source, draft, clip } = await offlineRecording();
  await user.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
  await user.type(editField(), " too");
  await user.click(screen.getByRole("button", { name: "Save" }));
  source.send.mockResolvedValueOnce(failed(expiredAttachmentText, "not_found"));
  await act(async () => source.reconnect());
  expect(field().value).toBe("Keep this too");
  expect(draft.read().chips[0]).toMatchObject({ state: "failed", clip });
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("a switch while offline returns the local recording with the message", async () => {
  const { source, draft, clip } = await offlineRecording();
  act(() => source.put({ sessions: [session("a", { agent: "sample-careful" })] }));
  await act(async () => source.reconnect());
  expect(field().value).toBe("Keep this");
  expect(draft.read().chips[0]?.clip).toBe(clip);
  expect(source.send).not.toHaveBeenCalled();
});

test("a changed agent does not return a delivered message after a lost reply", async () => {
  const { source, user } = start();
  await openSession();
  source.send.mockReturnValueOnce(deferred<Outcome<void>>().promise);
  await write(user, "Only once");
  const key = source.send.mock.calls[0]![5]!;
  cleanup();
  resetDrafts();
  resetUnsent();
  const later = createAgentSource({
    sessions: [session("a", { agent: "sample-careful" })],
    agents: [steers],
    features: [messageKeysFeature],
    timelines: {
      a: [{ id: key, kind: "user", time: Date.now(), text: "Only once" }],
    },
  });
  renderApp({ source: later });
  await openSession();
  expect(field().value).toBe("");
  expect(later.send).not.toHaveBeenCalled();
  expect(waiting()).toBeNull();
  expect(readUnsent({ machine: "local", session: "a" }).messages).toEqual([]);
});

test("a changed agent returns offline instructions in their original order", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "First");
  await write(user, "Second");
  await user.type(field(), "Third");
  act(() => source.put({ sessions: [session("a", { agent: "sample-careful" })] }));
  await act(async () => source.reconnect());
  expect(field().value).toBe("First\nSecond\nThird");
  expect(source.send).not.toHaveBeenCalled();
});

test.each(["changing the agent", "archiving"])(
  "undoing the last removal after %s returns both messages to the draft in order",
  async (change) => {
    const { user, source } = start();
    await openSession();
    act(() => source.disconnect());
    await write(user, "One");
    await write(user, "Two");
    await user.click(within(rows()[1]!).getByRole("button", { name: "Remove" }));
    const update =
      change === "archiving" ? { archivedAt: Date.now() } : { agent: "sample-careful" };
    act(() => source.put({ sessions: [session("a", update)] }));
    await act(async () => source.reconnect());
    expect.soft(field().value).toBe("");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(field().value).toBe("One\nTwo");
    expect(source.send).not.toHaveBeenCalled();
  },
);

test("a changed agent returns messages in order when Undo expires after reconnecting", async () => {
  const { user, source } = start();
  await openSession();
  act(() => source.disconnect());
  await write(user, "One");
  await write(user, "Two");
  await write(user, "Three");
  await user.click(within(rows()[1]!).getByRole("button", { name: "Remove" }));
  act(() => source.put({ sessions: [session("a", { agent: "sample-careful" })] }));
  await act(async () => source.reconnect());
  expect.soft(field().value).toBe("");
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(field().value).toBe("One\nThree");
  expect(source.send).not.toHaveBeenCalled();
});

test("an approval leaves uncertain delivery and manual resend visible on an older server", async () => {
  const { source, user } = start(undefined, []);
  await openSession();
  source.send.mockResolvedValueOnce(noAnswer);
  await write(user, "Lost");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  act(() => source.put({ sessions: [needing("a")] }));
  expect(screen.queryByText(/waiting for the connection/i)).toBeNull();
  expect(rows()[0]?.textContent).toContain("May not have arrived");
  await user.click(within(rows()[0]!).getByRole("button", { name: "Send again" }));
  expect(source.send).toHaveBeenCalledTimes(2);
});

test("reconnecting checks an accepted question with the side chat closed", async () => {
  const { source } = start();
  const report = vi.fn(async () => done());
  Object.assign(source, { reportUnsent: report });
  await openSession();
  const features = ["side-chat-keys", archiveAfterMergeFeature];
  act(() => source.reconnect(features));
  const draft = sideChatDraft(source, session("a"));
  const chat = await source.openSideChat("a");
  if (!chat.ok) throw new Error(chat.failure.message);
  const open = vi.spyOn(source, "openSideChat");
  const key = crypto.randomUUID();
  await act(async () => {
    draft.update({ question: { text: "Why?", excerpts: [], key } });
    await source.askSideChat(chat.value.id, "Why?", undefined, key);
    source.disconnect();
  });
  expect(report).toHaveBeenLastCalledWith(expect.any(String), ["a"]);
  await act(async () => source.reconnect(features));
  expect(open).not.toHaveBeenCalled();
  expect(draft.read().question).toBeUndefined();
  expect(report).toHaveBeenLastCalledWith(expect.any(String), []);
});

test.each([true, false])(
  "a window keeps only additions to the shared question (send first: %s)",
  async (sendFirst) => {
    const { source } = start();
    await openSession();
    const draft = sideChatDraft(source, session("a"));
    const quote = { kind: "quote", source: "answer", text: "First" } as const;
    const next = { ...quote, text: "Second" };
    draft.update({ text: "Why?", excerpts: [quote] });
    const other = new Draft({ machine: machineOf(source.getConnection()), session: "side-chat:a" });
    const question = { text: "Why?", excerpts: [quote], key: crypto.randomUUID() };
    const send = () => draft.update({ text: "", excerpts: [], question });
    if (sendFirst) send();
    other.update({ text: "Why? More", excerpts: [quote, next] });
    if (!sendFirst) send();
    draft.finishQuestion(true);
    other.follow();
    expect(other.read().text).toBe(" More");
    expect(other.read().excerpts).toEqual([next]);
  },
);

test("computer removal counts a pending side question separately after restart", () => {
  const place = { machine: "office", session: "side-chat:a" };
  const draft = new Draft(place);
  draft.update({ question: { text: "Why?", excerpts: [], key: crypto.randomUUID() } });
  expect(unsentMessageCount(place.machine)).toBe(1);
  draft.update({ text: "Next?" });
  expect(unsentMessageCount(place.machine)).toBe(2);
});
