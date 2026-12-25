import { act, screen, within } from "@testing-library/react";
import { pendingAttachmentKeepMs, type Attachment } from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { ok, type Outcome } from "../sessions";
import { agentWith, allCapabilities, deferred, openSession, startApp } from "../test/agents";
import { session } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { mostSavedCharacters, mostSavedDrafts, savedPlaces, uncheckedGrowth } from "./draft-store";
import {
  Draft,
  draftFor,
  dropMissingDrafts,
  followDrafts,
  goneAttachmentText,
  hiddenKeyText,
  newSessionKey,
  resetDrafts,
} from "./drafts";
import { editSent, stopEditingSent } from "./put-back";

const machine = "local";
const a = () => draftFor("a", machine);
const reload = resetDrafts;
const file: Attachment = { id: "one", kind: "file", name: "a.txt", size: 3, mediaType: null };
const storageKey = (id = "a") => "whaleshark.draft." + JSON.stringify([machine, id]);

function fromAnotherWindow(id: string, change: (draft: Draft) => void) {
  const mine = localStorage.getItem(storageKey(id));
  change(new Draft({ machine, session: id }));
  const newValue = localStorage.getItem(storageKey(id));
  return () =>
    window.dispatchEvent(
      new StorageEvent("storage", { key: storageKey(id), oldValue: mine, newValue }),
    );
}

describe("after the app starts again", () => {
  test("a message has its text, excerpts and files, and a new session its issue and base", () => {
    a().update({
      text: "Look at @src/a.ts",
      excerpts: [{ kind: "quote", source: "You", text: "Said before" }],
      chips: [{ state: "ready", file, since: Date.now() }],
    });
    draftFor("a", "other").update({ text: "elsewhere" });
    const from = { project: "p1", kind: "issue", number: 7 } as const;
    const base = { kind: "remote", remote: "origin", branch: "main" } as const;
    const issue = { project: "p1", number: 7 };
    draftFor(newSessionKey, machine).update({ text: "Fix it", from, base, issue });
    reload();
    expect(a().read()).toMatchObject({
      text: "Look at @src/a.ts",
      excerpts: [{ kind: "quote", source: "You", text: "Said before" }],
      chips: [{ state: "ready", file }],
      failure: null,
    });
    expect(draftFor("a", "other").read().text).toBe("elsewhere");
    expect(draftFor(newSessionKey, machine).read()).toMatchObject({
      text: "Fix it",
      from,
      base,
      issue,
    });
  });

  test("a message that takes the place of a sent one still does, with the files of that one", () => {
    const sent = { ...file, id: "sent" };
    editSent(a(), "item", { text: "Said before", attachments: [sent] });
    a().update({ text: "Said better" });
    vi.useFakeTimers({ now: Date.now() + 2 * pendingAttachmentKeepMs, toFake: ["Date"] });
    onTestFinished(restoreRealTimers);
    reload();
    expect(a().read()).toMatchObject({
      text: "Said better",
      replaces: { item: "item", text: "Said before" },
      chips: [{ state: "ready", file: sent, again: true }],
      failure: null,
    });
    stopEditingSent(a());
    expect(a().read()).toMatchObject({ text: "Said better", chips: [{ file: sent }] });
    reload();
    expect(a().read().replaces).toBeUndefined();
  });

  test("stopping a second edit keeps an earlier attachment after a restart", () => {
    editSent(a(), "first", { text: "First", attachments: [file] });
    a().update({ text: "Changed" });
    stopEditingSent(a());
    editSent(a(), "second", { text: "", attachments: [{ ...file, id: "two" }] });
    reload();
    expect(a().read().chips).toHaveLength(2);
    stopEditingSent(a());
    expect(a().read()).toMatchObject({ text: "Changed", chips: [{ file }] });
  });

  test("a manually removed copy leaves the earlier file alone after a restart", () => {
    const message = { text: "First", attachments: [file] };
    editSent(a(), "first", message);
    a().update({ text: "Changed" });
    stopEditingSent(a());
    editSent(a(), "first", message);
    expect(a().read().chips).toHaveLength(2);
    a().remove(a().read().chips[0]!);
    reload();
    stopEditingSent(a());
    expect(a().read()).toMatchObject({ text: "Changed", chips: [{ file }] });
  });

  test("an older captionless edit leaves the files with the existing draft", () => {
    localStorage.setItem(
      storageKey(),
      JSON.stringify({
        at: 1,
        text: "Changed",
        replaces: { item: "second", text: "" },
        files: [file, { ...file, id: "two" }].map((file) => ({ file, since: 0, again: true })),
      }),
    );
    expect(a().read().chips).toHaveLength(2);
    stopEditingSent(a());
    expect(a().read().text).toBe("Changed");
    expect(a().read().chips).toHaveLength(2);
    expect(a().read().replaces).toBeUndefined();
  });

  test("a quote saved by an older version of the app comes back as an excerpt", () => {
    localStorage.setItem(
      storageKey(),
      JSON.stringify({ at: 1, text: "And now?", quote: "Before" }),
    );
    expect(a().read()).toMatchObject({
      text: "And now?",
      excerpts: [{ kind: "quote", text: "Before" }],
    });
  });

  test("a cleared message is gone, and a damaged one is empty", () => {
    a().update({ text: "x" });
    a().update({ text: "" });
    expect(savedPlaces()).toEqual([]);
    localStorage.setItem(storageKey(), '{"text":');
    reload();
    expect(a().read().text).toBe("");
    a().update({ text: "new" });
    reload();
    expect(a().read().text).toBe("new");
  });

  test("a key is masked in what is stored, and the person is told", () => {
    const key = "ghp_" + "a1B2".repeat(9);
    a().update({
      text: `Use ${key} here`,
      excerpts: [{ kind: "quote", source: "You", text: key }],
    });
    expect(a().read().text).toContain(key);
    expect(JSON.stringify(localStorage)).not.toContain(key);
    reload();
    expect(a().read()).toMatchObject({
      text: "Use ghp_••••••••a1B2 here",
      excerpts: [{ text: "ghp_••••••••a1B2" }],
      failure: hiddenKeyText,
    });
  });
});

describe("what is let go", () => {
  test("drafts go with the project of their session, and stay for an archived one", () => {
    for (const id of ["archived", "listed", "deleted"]) {
      const draft = draftFor(id, machine);
      draft.belongsTo(id === "deleted" ? "gone" : "p1");
      draft.update({ text: id });
    }
    draftFor(newSessionKey, machine).belongsTo("gone");
    draftFor(newSessionKey, machine).update({ text: "new" });
    reload();
    dropMissingDrafts(machine, new Set(["listed"]), new Set(["p1"]));
    expect(savedPlaces().map(({ session }) => session)).toEqual(
      expect.arrayContaining(["archived", "listed", newSessionKey]),
    );
    expect(savedPlaces()).toHaveLength(3);
    expect(draftFor("deleted", machine).read().text).toBe("");
  });

  test("the drafts changed longest ago make room", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
    onTestFinished(restoreRealTimers);
    for (let i = 0; i <= mostSavedDrafts; i++) {
      vi.setSystemTime(1000 + i);
      draftFor(`s${i}`, machine).update({ text: `draft ${i}` });
    }
    expect(savedPlaces()).toHaveLength(mostSavedDrafts);
    expect(savedPlaces()).not.toContainEqual({ machine, session: "s0" });
    vi.setSystemTime(5000);
    draftFor("long", machine).update({ text: "x".repeat(mostSavedCharacters - 500) });
    expect(savedPlaces().length).toBeLessThan(mostSavedDrafts);
    expect(savedPlaces()).toContainEqual({ machine, session: "long" });
  });

  test("a letter reads no other draft, and a draft that grew a lot checks the limits again", () => {
    for (let i = 0; i < 20; i++) draftFor(`s${i}`, machine).update({ text: `draft ${i}` });
    a().update({ text: "H" });
    const read = vi.spyOn(Storage.prototype, "getItem");
    onTestFinished(() => read.mockRestore());
    const othersRead = () => read.mock.calls.filter(([key]) => key !== storageKey()).length;
    a().update({ text: "He" });
    a().update({ text: "Hel" });
    expect(othersRead()).toBe(0);
    a().update({ text: "x".repeat(uncheckedGrowth + 100) });
    expect(othersRead()).toBe(20);
  });
});

describe("two windows", () => {
  let stop: () => void;
  beforeEach(() => {
    stop = followDrafts();
    return () => stop();
  });

  test("one shows what the other wrote and cleared", () => {
    a().update({ text: "Hello" });
    fromAnotherWindow("a", (other) => other.update({ text: "Hello there" }))();
    expect(a().read().text).toBe("Hello there");
    fromAnotherWindow("a", (other) => other.update({ text: "" }))();
    expect(a().read().text).toBe("");
  });

  test.each(["follow", "merge"])("restored copies stay separate when windows %s", (action) => {
    const message = { text: "First", attachments: [file] };
    editSent(a(), "first", message);
    a().update({ text: "Changed" });
    stopEditingSent(a());
    const earlier = a().read().chips[0]!;
    const notify = fromAnotherWindow("a", (other) => editSent(other, "first", message));
    if (action === "follow") notify();
    else a().update({ text: "Change" });
    const copies = a().read().chips;
    expect(copies).toHaveLength(2);
    const restored = copies.find((chip) => chip !== earlier);
    expect(restored).toBeDefined();
    a().remove(restored!);
    stopEditingSent(a());
    expect(a().read().chips).toEqual([earlier]);
  });

  test("neither loses the other's text when both write at once", () => {
    a().update({ text: "Hello" });
    fromAnotherWindow("a", (other) => other.update({ text: "Hello from there" }));
    a().update({ text: "Hello from here" });
    expect(a().read().text).toBe("Hello from here\nHello from there");
    reload();
    expect(a().read().text).toBe("Hello from here\nHello from there");
    fromAnotherWindow("a", (other) => other.update({ text: "Fresh" }));
    a().update({ text: "" });
    expect(a().read().text).toBe("Fresh");
  });

  test("a key stays where it was typed", () => {
    const key = "ghp_" + "a1B2".repeat(9);
    a().update({ text: key });
    fromAnotherWindow("a", (other) => other.update({ text: "ghp_••••••••a1B2 more" }))();
    expect(a().read().text).toBe(key);
    a().update({ text: key + "!" });
    expect(a().read().text).toContain(key);
  });
});

describe("in the conversation", () => {
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const start = () =>
    startApp({ sessions: [session("a")], agents: [agentWith("sample-ready", allCapabilities)] });

  test("a message on its way stays stored until the server has it", async () => {
    const { source, user } = start();
    const reply = deferred<Outcome<void>>();
    source.send.mockReturnValueOnce(reply.promise);
    await openSession();
    await user.type(field(), "First{Enter}Second");
    expect(field().value).toBe("Second");
    expect(JSON.parse(localStorage.getItem(storageKey())!)).toMatchObject({ text: "Second" });
    const sending = () => localStorage.getItem(storageKey().replace(".draft.", ".unsent."));
    expect(JSON.parse(sending()!)).toMatchObject([{ text: "First", project: "p1" }]);
    await act(async () => reply.resolve(ok(undefined)));
    expect(sending()).toBeNull();
    await user.keyboard("{Enter}");
    expect(localStorage.getItem(storageKey())).toBeNull();
  });

  test("a file the server let go of says so, and the message goes without it", async () => {
    const kept = { ...file, id: "two", name: "b.txt" };
    a().update({
      text: "Read them",
      chips: [
        { state: "ready", file, since: Date.now() - pendingAttachmentKeepMs },
        { state: "ready", file: kept, since: Date.now() },
      ],
    });
    reload();
    const { source, user } = start();
    await openSession();
    const lost = screen.getByRole("group", {
      name: "a.txt, 3 bytes, file, no longer on the server",
    });
    expect(within(lost).getByText(goneAttachmentText)).toBeTruthy();
    await user.click(field());
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Read them", "start", ["two"]);
  });

  test("nothing goes when only a lost file is left", async () => {
    a().update({ chips: [{ state: "ready", file, since: 0 }] });
    reload();
    const { source, user } = start();
    await openSession();
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.getAttribute("aria-description")).toBe("Write a message");
    await user.click(field());
    await user.keyboard("{Enter}");
    expect(source.send).not.toHaveBeenCalled();
  });
});
