import { act, fireEvent, screen, within } from "@testing-library/react";
import {
  maxMessageLength,
  maxMessageAttachments,
  maxMessageAttachmentBytes,
  maxFileBytes,
  pendingAttachmentKeepMs,
  type Attachment,
  attachmentSchema,
} from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { createMachinesStore } from "../machines";
import { ok, type Outcome } from "../sessions";
import { agentWith, allCapabilities, deferred, openSession, startApp } from "../test/agents";
import { fakeMachines, forgeId, sshSummary } from "../test/machines";
import { session } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { readUnsent, writeUnsent, fullText } from "./unsent-store";
import { withExcerpts } from "./excerpts";
import {
  excerptsOf,
  mostSavedCharacters,
  mostSavedDrafts,
  savedPlaces,
  uncheckedGrowth,
} from "./draft-store";
import {
  archivedText,
  Draft,
  unsentReporters,
  draftFor,
  dropMissingDrafts,
  followDrafts,
  goneAttachmentText,
  hiddenKeyText,
  keepEdit,
  newSessionKey,
  resetDrafts,
  moveDraft,
} from "./drafts";
import { blockedBy } from "./attachments";
import { editSent, putBack, stopEditingSent } from "./put-back";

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

test("an untouched message survives restart once storage accepts writes again", () => {
  vi.useFakeTimers();
  onTestFinished(restoreRealTimers);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  a().update({ text: "Unsent" });
  vi.advanceTimersByTime(2500);
  expect(a().savingFailed).toBe(true);
  write.mockRestore();
  vi.advanceTimersByTime(5000);
  expect(a().savingFailed).toBe(false);
  reload();
  expect(a().read().text).toBe("Unsent");
});

test("discarding a message stops its pending save", () => {
  vi.useFakeTimers();
  onTestFinished(restoreRealTimers);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Full");
  });
  a().update({ text: "Unsent" });
  write.mockRestore();
  a().update({ text: "" });
  expect(a().savingFailed).toBe(false);
  vi.advanceTimersByTime(5000);
  expect(localStorage.getItem(storageKey())).toBeNull();
});

test.each(["count", "characters"])(
  "a retry waits for room under the draft limit for %s",
  (limit) => {
    vi.useFakeTimers();
    onTestFinished(restoreRealTimers);
    const count = limit === "count" ? mostSavedDrafts : 2;
    for (let i = 0; i < count; i++) {
      const text =
        limit === "characters" && i === 1 ? "x".repeat(mostSavedCharacters - 100) : "old";
      localStorage.setItem(storageKey(String(i)), JSON.stringify({ at: i, text }));
    }
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new Error("Full");
    });
    const text = "y".repeat(200);
    a().update({ text });
    write.mockRestore();
    vi.advanceTimersByTime(5000);
    expect(localStorage.getItem(storageKey("0"))).not.toBeNull();
    expect(localStorage.getItem(storageKey())).toBeNull();
    localStorage.removeItem(storageKey("1"));
    vi.advanceTimersByTime(5000);
    reload();
    expect(a().read().text).toBe(text);
  },
);

test.each(["uploading", "failed"] as const)(
  "a file still blocks sending after restart when its upload state was %s",
  (state) => {
    const pdf = { name: "report.pdf", kind: "file", size: 42 } as const;
    a().update({
      text: "Review this report",
      chips: [
        state === "uploading"
          ? { state, file: pdf, controller: new AbortController() }
          : { state, file: pdf, message: "Full" },
      ],
    });
    reload();
    const { text, chips } = a().read();
    expect(text).toBe("Review this report");
    expect(chips).toMatchObject([{ state: "failed", file: pdf }]);
    expect(blockedBy(chips)).toBe("Remove the attachments that failed");
    a().remove(chips[0]!);
    reload();
    expect(a().read().chips).toEqual([]);
  },
);

test.each(["Review today", ""])(
  "an older window changing text to %j keeps a live upload until removal",
  (text) => {
    const chip = {
      state: "uploading",
      file: { name: "report.pdf", kind: file.kind, size: file.size },
      controller: new AbortController(),
    } as const;
    a().update({ text: "Review", chips: [chip] });
    if (text) localStorage.setItem(storageKey(), JSON.stringify({ at: Date.now(), text }));
    else localStorage.removeItem(storageKey());
    a().follow();
    expect(a().read().text).toBe(text);
    expect(chip.controller.signal.aborted).toBe(false);
    expect(a().read().chips[0]).toBe(chip);
    expect(blockedBy(a().read().chips)).toBe("Waiting for uploads");
    const other = new Draft({ machine, session: "a" });
    expect(other.read().chips).toMatchObject([{ state: "failed", file: chip.file }]);
    other.remove(other.read().chips[0]!);
    a().follow();
    expect(chip.controller.signal.aborted).toBe(true);
    expect(a().read().chips).toEqual([]);
    if (!text) expect(savedPlaces()).toEqual([]);
  },
);

test("removing an interrupted file survives a concurrent text edit", () => {
  a().update({ text: "Review", chips: [{ state: "failed", file, message: "Full" }] });
  const other = new Draft({ machine, session: "a" });
  a().update({ text: "Review today" });
  other.remove(other.read().chips[0]!);
  expect(other.read().chips).toEqual([]);
  reload();
  expect(a().read()).toMatchObject({ text: "Review today", chips: [] });
});

test("a second window follows an upload through completion", () => {
  const chip = {
    state: "uploading",
    file: { name: file.name, kind: file.kind, size: file.size },
    controller: new AbortController(),
  } as const;
  a().update({ chips: [chip] });
  const other = new Draft({ machine, session: "a" });
  expect(other.read().chips).toMatchObject([{ state: "failed" }]);
  other.update({ text: "Review" });
  a().finish(chip, { state: "ready", file });
  other.follow();
  expect(other.read().chips).toMatchObject([{ state: "ready", file }]);
  expect(other.read().text).toBe("Review");
});

describe("paste recovery", () => {
  const paste = (text: string) => ({ id: "paste", text, lines: 1, start: 0, end: 0, into: "" });
  const quote = { kind: "quote", source: "You", text: "a quote" } as const;
  test.each(["follow", "merge", "finish", "masked"])(
    "a removed pending paste stays removed with %s",
    (action) => {
      vi.useFakeTimers();
      onTestFinished(restoreRealTimers);
      const chip = {
        state: "uploading",
        file: { name: file.name, kind: file.kind, size: 5001 },
        controller: new AbortController(),
        paste: paste("a".repeat(5001)),
      } as const;
      const local = { state: "uploading", file, controller: new AbortController() } as const;
      a().update({
        text: action === "masked" ? "ghp_" + "a1B2".repeat(9) : "",
        chips: [chip, local],
      });
      const other = new Draft({ machine, session: "a" });
      other.remove(other.read().chips[0]!);
      if (action === "follow") a().follow();
      if (action === "merge") a().update({ text: "Keep" });
      a().finish(chip, { state: "ready", file });
      other.follow();
      expect(other.read().chips).toMatchObject([{ state: "failed", file: { name: file.name } }]);
      expect(chip.controller.signal.aborted).toBe(true);
      expect(a().read().chips).toEqual([local]);
    },
  );

  test("after storage cleanup and a second window edit only the removed paste stops", () => {
    const upload = (id: string, size: number) =>
      ({
        state: "uploading",
        file: { name: file.name, kind: file.kind, size },
        controller: new AbortController(),
        paste: { ...paste("x".repeat(size)), id },
      }) as const;
    const removed = upload("removed", 5001);
    const kept = upload("kept", mostSavedCharacters - 6000);
    a().update({ text: "Explain", chips: [removed, kept] });
    draftFor("c", machine).update({ text: "y".repeat(2000) });
    const other = new Draft({ machine, session: "a" });
    expect(other.read().chips.map((chip) => chip.paste?.id)).toEqual(["removed"]);
    other.update({ text: "Explain this" });
    other.remove(other.read().chips[0]!);
    a().follow();
    expect(kept.controller.signal.aborted).toBe(false);
    expect(removed.controller.signal.aborted).toBe(true);
    a().finish(kept, { state: "ready", file });
    expect(a().read().chips).toMatchObject([{ state: "ready", paste: { id: "kept" } }]);
  });

  test.each(["uploading", "failed"] as const)(
    "a paste survives restart when its upload state is %s",
    (state) => {
      const text = "x".repeat(150000);
      const chip = { file, paste: paste(text) };
      a().update({
        text: "Explain",
        chips: [
          state === "uploading"
            ? { ...chip, state, controller: new AbortController() }
            : { ...chip, state, message: "Full" },
        ],
      });
      reload();
      const back = a().read().chips[0];
      expect(back?.state).toBe("failed");
      expect(back?.paste?.text).toBe(text);
    },
  );

  test.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    "a completed paste replaces the pending copy with follow=%s and room for text=%s",
    (follow, room) => {
      const other = new Draft({ machine, session: "a" });
      const chip = {
        state: "uploading",
        file: { name: file.name, kind: file.kind, size: 5001 },
        controller: new AbortController(),
        paste: paste("a".repeat(5001)),
      } as const;
      a().update({ chips: [chip] });
      other.follow();
      expect(other.read().chips[0]?.state).toBe("failed");
      const write = vi.spyOn(Storage.prototype, "setItem");
      if (!room)
        write.mockImplementationOnce(() => {
          throw new DOMException("Full", "QuotaExceededError");
        });
      a().finish(chip, { state: "ready", file });
      write.mockRestore();
      expect(a().pasteOmitted).toBe(!room);
      if (follow) other.follow();
      other.update({ text: "Explain" });
      expect(blockedBy(other.read().chips)).toBeUndefined();
      expect(other.read().chips.map((c) => c.state)).toEqual(["ready"]);
      reload();
      expect(
        a()
          .read()
          .chips.map((c) => c.state),
      ).toEqual(["ready"]);
    },
  );

  function omitPaste() {
    vi.useFakeTimers();
    onTestFinished(restoreRealTimers);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new Error("Full");
    });
    a().update({
      text: "Explain",
      chips: [{ state: "ready", file, since: Date.now(), paste: paste("Original") }],
    });
    write.mockRestore();
    expect(a().read().note).toContain("not enough space");
  }

  test.each([true, false])(
    "paste recovery stops after a remote discard with notification %s",
    (notify) => {
      onTestFinished(followDrafts());
      omitPaste();
      const discarded = fromAnotherWindow("a", (other) => other.update({ text: "", chips: [] }));
      if (notify) discarded();
      vi.advanceTimersByTime(5000);
      expect(localStorage.getItem(storageKey())).toBeNull();
      expect(a().occupied).toBe(false);
      expect(a().read().note).toBeUndefined();
    },
  );

  test("when the whole draft fails after an omitted paste the warning covers the words", () => {
    omitPaste();
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    a().update({ text: "New words" });
    write.mockRestore();
    expect(a().savingFailed).toBe(true);
    expect(a().pasteOmitted).toBe(false);
    expect(a().read().note).toBeUndefined();
    vi.advanceTimersByTime(5000);
    reload();
    expect(a().read().text).toBe("New words");
    expect(a().read().chips[0]?.paste?.text).toBe("Original");
  });

  test("an omitted paste returns when space is available without another edit", () => {
    omitPaste();
    vi.advanceTimersByTime(5000);
    const note = a().read().note;
    reload();
    expect(a().read().chips[0]?.paste?.text).toBe("Original");
    expect(note).toBeUndefined();
  });

  test("making room does not restore a paste removed in the open draft", () => {
    a().update({
      text: "Explain",
      chips: [
        {
          state: "ready",
          file,
          since: Date.now(),
          paste: paste("x".repeat(mostSavedCharacters - 1000)),
        },
      ],
    });
    draftFor("c", machine).update({ text: "y".repeat(2000) });
    a().remove(a().read().chips[0]!);
    expect(a().read().chips).toHaveLength(0);
  });

  test("paste safety makes room from pending copies before other drafts", () => {
    draftFor("b", machine).update({ text: "first" });
    a().update({
      text: "Explain",
      chips: [
        {
          state: "failed",
          file,
          message: "Full",
          paste: paste("x".repeat(mostSavedCharacters - 1000)),
        },
      ],
    });
    draftFor("c", machine).update({ text: "y".repeat(2000) });
    reload();
    expect(draftFor("b", machine).read().text).toBe("first");
    expect(a().read().text).toBe("Explain");
    expect(a().read().chips).toHaveLength(0);
  });

  test("a pending paste cannot evict an earlier message", () => {
    draftFor("b", machine).update({ text: "y".repeat(2000) });
    a().update({
      text: "Explain",
      chips: [
        {
          state: "failed",
          file,
          message: "Full",
          paste: paste("x".repeat(mostSavedCharacters - 1000)),
        },
      ],
    });
    reload();
    expect(draftFor("b", machine).read().text.length).toBe(2000);
  });

  test("a failed save restores a paste copy even if its draft was also removed", () => {
    a().update({
      text: "Explain",
      chips: [{ state: "ready", file, since: Date.now(), paste: paste("original") }],
    });
    const original = localStorage.getItem(storageKey());
    const set = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key === storageKey("b")) throw new DOMException("Full", "QuotaExceededError");
      set(key, value);
    });
    onTestFinished(() => write.mockRestore());
    draftFor("b", machine).update({ text: "another" });
    expect(localStorage.getItem(storageKey())).toBe(original);
  });

  test("a later draft makes room by dropping a paste copy first", () => {
    draftFor("b", machine).update({ text: "first" });
    a().update({
      chips: [
        {
          state: "ready",
          file,
          since: Date.now(),
          paste: paste("x".repeat(mostSavedCharacters - 1000)),
        },
      ],
    });
    draftFor("c", machine).update({ text: "y".repeat(2000) });
    reload();
    expect(draftFor("b", machine).read().text).toBe("first");
    expect(a().read().chips[0]?.file).toEqual(file);
    expect(a().read().chips[0]?.paste).toBeUndefined();
  });

  test("dropping a paste copy preserves a page note beside it", () => {
    const image = {
      id: "two",
      kind: "image" as const,
      name: "note-1.jpg",
      size: 3,
      mediaType: "image/jpeg" as const,
      note: "Move up",
    };
    a().update({
      chips: [
        { state: "ready", file: image, since: Date.now() },
        {
          state: "ready",
          file,
          since: Date.now(),
          paste: paste("x".repeat(mostSavedCharacters - 2000)),
        },
      ],
    });
    expect(a().read().note).toBeUndefined();
    draftFor("c", machine).update({ text: "y".repeat(3000) });
    reload();
    expect(a().read().chips[0]?.file).toEqual(image);
    expect(a().read().chips[1]?.paste).toBeUndefined();
  });

  test("making room drops a kept paste copy on disk but leaves it available in the open box", () => {
    draftFor("b", machine).update({ text: "first" });
    const text = "x".repeat(mostSavedCharacters - 1000);
    a().update({
      text: "Explain",
      chips: [{ state: "ready", file, since: Date.now(), paste: paste(text) }],
    });
    a().exchange();
    draftFor("c", machine).update({ text: "y".repeat(2000) });
    const stored = new Draft({ machine, session: "a" }).read().kept[0];
    expect(stored?.files?.[0]?.file).toEqual(file);
    expect(stored?.files?.[0]?.pasted).toBeUndefined();
    expect(new Draft({ machine, session: "b" }).read().text).toBe("first");
    a().exchange(a().read().kept[0]);
    expect(a().read().chips[0]?.paste?.text).toBe(text);
    expect(a().read().note).toContain("not enough space");
  });

  test("inline words from an abandoned edit cannot displace other drafts", () => {
    draftFor("b", machine).update({ text: "first" });
    const edit = new Draft();
    edit.update({ text: "x".repeat(mostSavedCharacters + 1) });
    keepEdit(a(), edit, "", { failure: "gone" });
    reload();
    expect(draftFor("b", machine).read().text).toBe("first");
  });

  test("recovering words respects the destination quote", () => {
    a().update({ excerpts: [quote] });
    const edit = new Draft();
    edit.update({ chips: [{ state: "ready", file, paste: paste("x".repeat(maxMessageLength)) }] });
    keepEdit(a(), edit, "", { failure: "gone" });
    expect(a().read().chips).toHaveLength(1);
  });

  test("putting a paste back leaves room for a quote", async () => {
    const { user } = startApp({ sessions: [session("a")] });
    await openSession();
    act(() =>
      a().update({
        excerpts: [quote],
        chips: [{ state: "ready", file, paste: paste("x".repeat(maxMessageLength)) }],
      }),
    );
    await user.click(screen.getByRole("button", { name: "Pasted text" }));
    await user.click(screen.getByRole("button", { name: "Put in the message" }));
    expect(a().read().chips).toHaveLength(1);
  });
});

describe("after the app starts again", () => {
  test("recovering a waiting edit keeps a paste that cannot fit attached", () => {
    const text = "x".repeat(mostSavedCharacters + 1);
    const paste = { id: "paste", text, lines: 1, start: 0, end: 0, into: "" };
    const edit = new Draft();
    edit.update({ chips: [{ state: "ready", file, since: Date.now(), paste }] });
    draftFor("b", machine).update({ text: "another" });
    keepEdit(a(), edit, "", { failure: "Gone" });
    reload();
    expect(draftFor("b", machine).read().text).toBe("another");
    expect(a().read().chips[0]?.file).toEqual(file);
  });

  test("a saved paste keeps its text before and after the upload expires", () => {
    const text = "x".repeat(5001) + "\r\nend";
    const paste = { id: "paste", text, lines: 2, start: 0, end: 0, into: "" };
    a().update({ text: "Explain", chips: [{ state: "ready", file, since: Date.now(), paste }] });
    reload();
    expect(a().read().chips[0]?.paste?.text).toBe(text);
    expect(a().read().chips[0]?.state).toBe("ready");
    vi.useFakeTimers({ now: Date.now() + pendingAttachmentKeepMs, toFake: ["Date"] });
    onTestFinished(restoreRealTimers);
    reload();
    expect(a().read().chips[0]?.paste).toMatchObject({ text, lines: 2 });
    expect(a().read().chips[0]?.state).toBe("gone");
  });

  test("a saved paste masks keys without saving the selection context", () => {
    const key = "ghp_" + "a1B2".repeat(9);
    const paste = { id: "paste", text: key, lines: 1, start: 0, end: 0, into: "private" };
    a().update({ chips: [{ state: "ready", file, since: Date.now(), paste }] });
    expect(localStorage.getItem(storageKey())).not.toContain(key);
    expect(localStorage.getItem(storageKey())).not.toContain("private");
    reload();
    expect(a().read().failure).toBe(hiddenKeyText);
    expect(a().read().chips[0]?.paste?.text).toBe("ghp_••••••••a1B2");
  });

  test("a message has its text, excerpts and files, and a new session its issue and base", () => {
    a().update({
      text: "Look at @src/a.ts",
      excerpts: [
        { kind: "quote", source: "Agent", text: "Said before", place: { item: "a2", seq: 2 } },
        { kind: "cited", source: "notes.md:4", text: "Earlier", comment: "Still true?" },
      ],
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
      excerpts: [
        { kind: "quote", source: "Agent", text: "Said before", place: { item: "a2", seq: 2 } },
        { kind: "cited", source: "notes.md:4", text: "Earlier", comment: "Still true?" },
      ],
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

  test("stopping a sent edit keeps the recovered draft's queue warning", () => {
    a().update({ text: "Follow", uncertainRemoval: true });
    editSent(a(), "item", { text: "Earlier" });
    expect(a().read().text).toBe("Earlier\nFollow");
    stopEditingSent(a());
    reload();
    expect(a().read()).toMatchObject({ text: "Follow", uncertainRemoval: true });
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

  test("stopping an edit after restarting removes it below the returned message", () => {
    a().update({ text: "Draft" });
    editSent(a(), "one", { text: "Continue", attachments: [file] });
    putBack(a(), { text: "Continue\nOnly run tests" }, "two", { previous: "one" });
    reload();
    stopEditingSent(a());
    expect(a().read()).toMatchObject({
      text: "Continue\nOnly run tests\nDraft",
      restored: { item: "two" },
      chips: [],
    });
  });

  test("stopping an edit after restarting keeps a retyped first line", () => {
    editSent(a(), "first", { text: "Continue" });
    a().update({ text: "" });
    a().update({ text: "Continue\nOnly run tests" });
    reload();
    stopEditingSent(a());
    expect(a().read().text).toBe("Continue\nOnly run tests");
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

  test("removing a different file keeps the reused attachment after a restart", () => {
    const message = { text: "First", attachments: [file] };
    editSent(a(), "first", message);
    a().update({ text: "Changed" });
    stopEditingSent(a());
    editSent(a(), "second", { ...message, attachments: [file, { ...file, id: "two" }] });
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

  test("a label saved without a comment reads as before, and only quoted words can have one", () => {
    const quote = { kind: "quote", source: "You", text: "Before" };
    const lines = { kind: "terminal", source: "Terminal 1", text: "$ ls" };
    localStorage.setItem(
      storageKey(),
      JSON.stringify({
        at: 1,
        text: "",
        excerpts: [quote, { ...quote, text: "After", comment: 5 }, { ...lines, comment: "Why?" }],
      }),
    );
    expect(a().read().excerpts).toEqual([quote, { ...quote, text: "After" }, lines]);
  });

  test("a key in a comment is masked in what is stored, and the person is told", () => {
    const key = "ghp_" + "a1B2".repeat(9);
    a().update({
      excerpts: [{ kind: "quote", source: "You", text: "Which key?", comment: `Use ${key}` }],
    });
    expect(JSON.stringify(localStorage)).not.toContain(key);
    reload();
    expect(a().read()).toMatchObject({
      excerpts: [{ text: "Which key?", comment: "Use ghp_••••••••a1B2" }],
      failure: hiddenKeyText,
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

  test("a page note stays with the saved image and masks keys like the message", () => {
    const key = "ghp_" + "a1B2".repeat(9);
    const image = {
      ...file,
      kind: "image" as const,
      name: "note-1.jpg",
      mediaType: "image/jpeg" as const,
      note: "Move " + key,
    };
    a().update({ chips: [{ state: "ready", file: image, since: Date.now() }] });
    expect(JSON.stringify(localStorage)).not.toContain(key);
    reload();
    expect(a().read()).toMatchObject({
      chips: [{ file: { note: "Move ghp_••••••••a1B2" } }],
      failure: hiddenKeyText,
    });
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

  test("a rejected paste copy leaves the question and other drafts stored", () => {
    draftFor("b", machine).update({ text: "another" });
    const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new Error("Full");
    });
    onTestFinished(() => quota.mockRestore());
    const paste = { id: "paste", text: "x".repeat(5001), lines: 1, start: 0, end: 0, into: "" };
    a().update({ text: "Explain", chips: [{ state: "ready", file, since: Date.now(), paste }] });
    expect(a().read().note).toContain("not enough space");
    expect(a().read().chips[0]?.paste).toBe(paste);
    reload();
    expect(a().read().text).toBe("Explain");
    expect(draftFor("b", machine).read().text).toBe("another");
  });

  test("a write that fits on retry only replaces the oldest ordinary draft", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
    onTestFinished(restoreRealTimers);
    draftFor("old", machine).update({ text: "old" });
    vi.setSystemTime(2000);
    draftFor("new", machine).update({ text: "new" });
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    onTestFinished(() => write.mockRestore());
    a().update({ text: "fits" });
    reload();
    expect(a().read().text).toBe("fits");
    expect(draftFor("old", machine).read().text).toBe("");
    expect(draftFor("new", machine).read().text).toBe("new");
  });

  test("a draft that still cannot fit leaves the other drafts intact after restart", () => {
    const others = ["one", "two", "three"];
    for (const id of others) draftFor(id, machine).update({ text: id });
    a().update({ text: "kept" });
    a().exchange();
    const set = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (value.length > 1000) throw new DOMException("Full", "QuotaExceededError");
      set(key, value);
    });
    onTestFinished(() => write.mockRestore());
    a().update({ text: "x".repeat(2000) });
    reload();
    expect(a().read()).toMatchObject({ text: "", kept: [{ text: "kept" }] });
    expect(others.map((id) => draftFor(id, machine).read().text)).toEqual(others);
  });

  test("a single draft over the character budget cannot displace other drafts", () => {
    draftFor("other", machine).update({ text: "other" });
    a().update({ text: "x".repeat(mostSavedCharacters) });
    reload();
    expect(draftFor("other", machine).read().text).toBe("other");
    expect(a().read().text).toBe("");
  });

  test("reopening an oversized kept message from an older version leaves other drafts alone", () => {
    draftFor("other", machine).update({ text: "other" });
    const text = "x".repeat(2_100_000);
    const kept = [{ at: Date.now(), text, files: [], excerpts: [] }];
    localStorage.setItem(storageKey(), JSON.stringify({ at: Date.now(), text: "", kept }));
    a().exchange(a().read().kept[0]);
    reload();
    expect(a().read().text.length).toBe(text.length);
    expect(a().read().kept).toEqual([]);
    expect(draftFor("other", machine).read().text).toBe("other");
  });

  test.each([false, true])(
    "an oversized kept message swaps with a draft (another kept message: %s)",
    (another) => {
      draftFor("other", machine).update({ text: "other" });
      const at = Date.now();
      const text = "x".repeat(2_100_000);
      const kept = [{ at, text, excerpts: [] }];
      if (another) kept.push({ at: at - 1, text: "older", excerpts: [] });
      localStorage.setItem(
        storageKey(),
        JSON.stringify({ at, text: "unfinished", excerpts: [], kept }),
      );
      a().exchange(a().read().kept[0]);
      reload();
      expect(a().read().text.length).toBe(text.length);
      expect(
        a()
          .read()
          .kept.map((row) => row.text),
      ).toEqual(another ? ["unfinished", "older"] : ["unfinished"]);
      expect(draftFor("other", machine).read().text).toBe("other");
    },
  );

  test("undo restores the original oversized kept message without displacing drafts", () => {
    draftFor("other", machine).update({ text: "other" });
    const at = Date.now();
    const kept = [{ at, text: "x".repeat(2_100_000), excerpts: [] }];
    const original = JSON.stringify({ at, text: "", kept });
    localStorage.setItem(storageKey(), original);
    const row = a().read().kept[0]!;
    expect(a().removeKept(row)).toBe(true);
    expect(localStorage.getItem(storageKey())).toBeNull();
    expect(a().restoreKept(row)).toBe(true);
    expect(localStorage.getItem(storageKey()) === original).toBe(true);
    reload();
    expect(a().read().kept[0]?.text.length).toBe(row.text.length);
    expect(draftFor("other", machine).read().text).toBe("other");
  });

  test("undo cannot replace a newer draft with an oversized kept message", () => {
    const at = Date.now();
    const kept = [{ at, text: "x".repeat(2_100_000), excerpts: [] }];
    localStorage.setItem(storageKey(), JSON.stringify({ at, text: "", kept }));
    const row = a().read().kept[0]!;
    expect(a().removeKept(row)).toBe(true);
    a().update({ text: "newer" });
    expect(a().restoreKept(row)).toBe(false);
    reload();
    expect(a().read().text).toBe("newer");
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

  test("a pending retry keeps both windows’ words", () => {
    vi.useFakeTimers();
    onTestFinished(restoreRealTimers);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    a().update({ text: "Here" });
    write.mockRestore();
    fromAnotherWindow("a", (other) => other.update({ text: "There" }))();
    vi.advanceTimersByTime(5000);
    reload();
    expect(a().read().text).toContain("Here");
    expect(a().read().text).toContain("There");
  });

  test("one shows what the other wrote and cleared", () => {
    a().update({ text: "Hello" });
    fromAnotherWindow("a", (other) => other.update({ text: "Hello there" }))();
    expect(a().read().text).toBe("Hello there");
    fromAnotherWindow("a", (other) => other.update({ text: "" }))();
    expect(a().read().text).toBe("");
  });

  test.each(["follow", "merge"])(
    "a reused file stays separate from a new one when windows %s",
    (action) => {
      const message = { text: "First", attachments: [file] };
      editSent(a(), "first", message);
      a().update({ text: "Changed" });
      stopEditingSent(a());
      const earlier = a().read().chips[0]!;
      const notify = fromAnotherWindow("a", (other) =>
        editSent(other, "second", { ...message, attachments: [file, { ...file, id: "two" }] }),
      );
      if (action === "follow") notify();
      else a().update({ text: "Change" });
      const copies = a().read().chips;
      expect(copies).toHaveLength(2);
      const restored = copies.find((chip) => chip !== earlier);
      expect(restored).toMatchObject({ file: { id: "two" } });
      a().remove(restored!);
      stopEditingSent(a());
      expect(a().read().chips).toEqual([earlier]);
    },
  );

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

  test("a background window keeps a failed file removed after sending", async () => {
    a().update({ text: "Review", chips: [{ state: "failed", file, message: "Full" }] });
    const background = new Draft({ machine, session: "a" });
    const { source, user } = start();
    await openSession();
    await user.click(screen.getByRole("button", { name: "Remove a.txt" }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(source.send).toHaveBeenCalledOnce();
    background.follow();
    expect(background.read()).toMatchObject({ text: "", chips: [] });
    expect(savedPlaces()).toEqual([]);
  });

  test("a reopened paste can be previewed and put in the message", async () => {
    const text = "x".repeat(5001);
    const paste = { id: "paste", text, lines: 1, start: 0, end: 0, into: "" };
    a().update({ chips: [{ state: "ready", file, since: Date.now(), paste }] });
    reload();
    const { user } = start();
    await openSession();
    await user.click(screen.getByRole("button", { name: "Pasted text" }));
    expect(screen.getByRole("dialog").textContent).toContain(text);
    await user.click(screen.getByRole("button", { name: "Put in the message" }));
    expect(field().value).toBe(text);
  });

  test("an expired saved paste can be uploaded again before sending the question", async () => {
    const text = "x".repeat(5001);
    const paste = { id: "paste", text, lines: 1, start: 0, end: 0, into: "" };
    a().update({ text: "Explain", chips: [{ state: "ready", file, since: 0, paste }] });
    reload();
    const { source, user } = start();
    const reply = deferred<Outcome<Attachment>>();
    const upload = vi.spyOn(source, "upload").mockReturnValue(reply.promise);
    await openSession();
    await user.click(field());
    await user.keyboard("{Enter}");
    expect(source.send).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(new Draft({ machine, session: "a" }).read().chips[0]?.paste?.text).toBe(text);
    await act(async () => reply.resolve(ok({ ...file, id: "new" })));
    await screen.findByRole("group", { name: /Pasted text.*ready/ });
    expect(new TextDecoder().decode(upload.mock.calls[0]![1] as Uint8Array)).toBe(text);
    await user.click(field());
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Explain", "start", ["new"]);
  });

  test("a file the server let go of blocks sending until removed", async () => {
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
    expect(source.send).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Remove a.txt" }));
    await user.keyboard("{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Read them", "start", ["two"]);
  });

  test("nothing goes when only a lost file is left", async () => {
    a().update({ chips: [{ state: "ready", file, since: 0 }] });
    reload();
    const { source, user } = start();
    await openSession();
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.getAttribute("aria-description")).toBe("Reattach or remove the missing files.");
    await user.click(field());
    await user.keyboard("{Enter}");
    expect(source.send).not.toHaveBeenCalled();
  });
});

test("the plus menu keeps, swaps, removes and brings back a message without sending", async () => {
  const { user, source } = startApp({
    sessions: [session("a")],
    agents: [agentWith("sample-ready", allCapabilities)],
  });
  await openSession();
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  const plus = () => user.click(screen.getByRole("button", { name: "Add to the message" }));
  const pick = async (name: string) => {
    await plus();
    await user.click(await screen.findByRole("menuitem", { name }));
  };
  await plus();
  await screen.findByRole("menuitem", { name: "Saved prompts" });
  expect(screen.queryByText(/Keep for later|Kept messages/u)).toBeNull();
  await user.keyboard("{Escape}");
  fireEvent.change(field, { target: { value: "First\nline two" } });
  await pick("Keep for later");
  expect(field.value).toBe("");
  fireEvent.change(field, { target: { value: "Second" } });
  await pick("Kept messages (1)");
  const list = within(await screen.findByRole("list", { name: "Kept messages" }));
  expect(list.queryByText(/line two/u)).toBeNull();
  await user.click(list.getByRole("button", { name: "Remove First" }));
  await user.click(list.getByRole("button", { name: "Undo" }));
  await user.click(list.getByRole("button", { name: /^First/u }));
  expect(field.value).toBe("First\nline two");
  expect(a().read().kept).toMatchObject([{ text: "Second" }]);
  expect(source.send).not.toHaveBeenCalled();
});

test("kept files and excerpts stay on their computer, survive restart and go with their project", () => {
  const remote = () => draftFor("a", "office");
  remote().belongsTo("p1");
  remote().update({ chips: [{ state: "ready", file, since: Date.now() }] });
  remote().exchange();
  expect(remote().occupied).toBe(false);
  const key = "ghp_" + "a1B2".repeat(9);
  remote().update({ text: key, excerpts: [{ kind: "quote", source: "You", text: key }] });
  remote().exchange();
  reload();
  expect(a().read().kept).toEqual([]);
  const rows = remote().read().kept;
  expect(rows).toHaveLength(2);
  expect(JSON.stringify(rows)).not.toContain(key);
  remote().exchange(rows[0]);
  expect(remote().read().failure).toBe(hiddenKeyText);
  expect(remote().read().excerpts).toHaveLength(1);
  remote().exchange(rows[1]);
  expect(remote().read().chips).toMatchObject([{ state: "ready", file }]);
  remote().exchange();
  reload();
  dropMissingDrafts("office", new Set(), new Set(["p1"]));
  expect(remote().read().kept).toHaveLength(2);
  dropMissingDrafts("office", new Set(), new Set());
  reload();
  expect(remote().read().kept).toEqual([]);
});

test("a full list refuses an extra message and can still exchange the oldest", () => {
  for (let i = 0; i < 20; i++) {
    a().update({ text: String(i) });
    a().exchange();
  }
  a().update({ text: "extra" });
  a().exchange();
  expect(a().read()).toMatchObject({ text: "extra", failure: expect.stringContaining("20") });
  expect(
    a()
      .read()
      .kept.map((row) => row.text),
  ).toEqual(Array.from({ length: 20 }, (_, i) => String(19 - i)));
  a().exchange(a().read().kept.at(-1));
  expect(a().read().text).toBe("0");
  expect(a().read().kept[0]?.text).toBe("extra");
  expect(a().read().kept).toHaveLength(20);
});

test("a kept message is settled by its time, also next to what another window wrote", () => {
  const here = a();
  here.update({ text: "first" });
  const at = here.nextKeptAt;
  expect(here.exchange(undefined, { at, uncertain: true })).toBe(true);
  expect(here.read().kept).toMatchObject([{ at, text: "first", uncertainRemoval: true }]);
  here.update({ text: "writing" });
  const { revision } = here;
  expect(here.settleKept(at, { uncertainRemoval: undefined })).toBe(true);
  expect(here.read().kept[0]).not.toHaveProperty("uncertainRemoval", true);
  expect(here.revision).toBe(revision);
  expect(here.settleKept(at, null)).toBe(true);
  expect(here.settleKept(at, null)).toBe(true);
  expect(here.settleKept(at, { uncertainRemoval: true })).toBe(false);
  reload();
  expect(a().read()).toMatchObject({ text: "writing", kept: [] });
});

test("removing and restoring a kept message leaves the revision of the box alone, also when it fails", () => {
  const here = a();
  here.update({ text: "first" });
  here.exchange();
  here.update({ text: "writing" });
  const { revision } = here;
  const row = here.read().kept[0]!;
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  expect(here.removeKept(row)).toBe(false);
  write.mockRestore();
  expect(here.read()).toMatchObject({ text: "writing", kept: [row], failure: expect.any(String) });
  expect(here.revision).toBe(revision);
  expect(here.removeKept(row)).toBe(true);
  expect(here.read().kept).toEqual([]);
  expect(here.revision).toBe(revision);
  expect(here.restoreKept(row)).toBe(true);
  expect(here.revision).toBe(revision);
  reload();
  expect(a().read()).toMatchObject({ text: "writing", kept: [{ text: "first" }] });
});

test("a message that is settled where nothing can be saved stays as it was", () => {
  a().update({ text: "first" });
  a().exchange();
  const { kept } = a().read();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  expect(a().settleKept(kept[0]!.at, { uncertainRemoval: true })).toBe(false);
  write.mockRestore();
  expect(a().read().kept).toEqual(kept);
});

test("unfinished uploads and storage failures leave the box intact", () => {
  a().update({
    text: "draft",
    chips: [{ state: "uploading", file, controller: new AbortController() }],
  });
  a().exchange();
  expect(a().read()).toMatchObject({
    text: "draft",
    kept: [],
    failure: expect.stringContaining("uploads"),
  });
  a().update({ chips: [] });
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  a().exchange();
  write.mockRestore();
  expect(a().read()).toMatchObject({
    text: "draft",
    kept: [],
    failure: expect.stringContaining("save"),
  });
});

test("on a server with no announced features a kept file returns to the ordinary send path", async () => {
  a().update({ chips: [{ state: "ready", file, since: Date.now() }] });
  const { user, source } = startApp({ sessions: [session("a")], features: [] });
  await openSession();
  const plus = () => user.click(screen.getByRole("button", { name: "Add to the message" }));
  await plus();
  await user.click(await screen.findByRole("menuitem", { name: "Keep for later" }));
  await plus();
  expect(screen.queryByText("Keep for later")).toBeNull();
  await user.click(await screen.findByRole("menuitem", { name: "Kept messages (1)" }));
  const row = await screen.findByRole("button", { name: /^a.txt.*1 file/u });
  expect(row.textContent).toContain(
    new Date(a().read().kept[0]!.at).toLocaleString(undefined, {
      dateStyle: "short",
      timeStyle: "short",
    }),
  );
  await user.click(row);
  expect(a().read().kept).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", ["one"]);
});

test("kept messages follow changes in another window and removal survives restart", () => {
  const stop = followDrafts();
  onTestFinished(stop);
  a().update({ text: "First" });
  fromAnotherWindow("a", (draft) => draft.exchange())();
  expect(a().read().text).toBe("");
  const row = a().read().kept[0]!;
  expect(row.text).toBe("First");
  a().removeKept(row);
  reload();
  expect(a().read().kept).toEqual([]);
});

test("a file that expired while kept comes back with the same warning as a draft", () => {
  a().update({ chips: [{ state: "ready", file, since: Date.now() - pendingAttachmentKeepMs }] });
  a().exchange();
  a().exchange(a().read().kept[0]);
  expect(a().read().chips).toMatchObject([{ state: "gone", message: goneAttachmentText }]);
});

test("a failed upload leaves both messages in place when picking a kept message", () => {
  a().update({ text: "first" });
  a().exchange();
  const kept = a().read().kept;
  const chip = { state: "failed", file, message: "Upload failed" } as const;
  a().update({ text: "second", chips: [chip] });
  a().exchange(kept[0]);
  expect(a().read()).toMatchObject({
    text: "second",
    chips: [chip],
    failure: expect.stringContaining("failed files"),
  });
  expect(a().read().kept).toEqual(kept);
});

test("retrying Keep after another window wrote preserves the local key and the other message", () => {
  const key = "ghp_" + "a1B2".repeat(9);
  a().update({ text: key });
  fromAnotherWindow("a", (other) => {
    other.update({ text: "aside" });
    other.exchange();
    other.update({ text: "elsewhere" });
  });
  a().exchange();
  expect(a().read().failure).toContain("another window");
  a().exchange();
  expect(a().read().text).toBe("");
  expect(
    a()
      .read()
      .kept.map((row) => row.text),
  ).toEqual([key + "\nelsewhere", "aside"]);
  expect(localStorage.getItem(storageKey())).not.toContain(key);
});

test.each(["edit", "recording"] as const)(
  "neither kept action is offered during %s",
  async (mode) => {
    const { user } = startApp({ sessions: [session("a")] });
    await openSession();
    act(() => {
      a().update({ text: "aside" });
      a().exchange();
      if (mode === "edit") editSent(a(), "m", { text: "editing" });
      else
        a().update({
          text: "speaking",
          dictation: { kind: "recording", since: Date.now(), stop: vi.fn(), cancel: vi.fn() },
        });
    });
    expect(a().read().kept).toHaveLength(1);
    expect(a().read().text).not.toBe("");
    await user.click(screen.getByRole("button", { name: "Add to the message" }));
    await screen.findByRole("menuitem", { name: "Saved prompts" });
    expect(screen.queryByText(/Keep for later|Kept messages/u)).toBeNull();
  },
);

test("earlier readers get the note as comments in drafts and pending messages", () => {
  const image = {
    ...file,
    kind: "image" as const,
    mediaType: "image/jpeg" as const,
    name: "note-1.jpg",
    note: "Move up\n\nFrom the page: Buy",
  };
  const place = { machine, session: "a" };
  a().update({ chips: [{ state: "ready", file: image, since: Date.now() }] });
  const pending = {
    key: "one",
    at: 1,
    state: "waiting" as const,
    delivery: "start" as const,
    text: "",
    files: [image],
    excerpts: [],
  };
  const { raw } = writeUnsent(place, [pending]);
  const draft = JSON.parse(localStorage.getItem(storageKey())!);
  const [waiting] = JSON.parse(raw!);
  for (const [message, attachment] of [
    [draft, draft.files[0].file],
    [waiting, waiting.files[0]],
  ]) {
    expect(attachmentSchema.parse(attachment).name).toBe(image.name);
    expect(withExcerpts(excerptsOf(message), message.text)).toBe("note-1.jpg · " + image.note);
  }
  reload();
  expect(a().read()).toMatchObject({ excerpts: [], chips: [{ file: image }] });
  const [restored] = readUnsent(place).messages;
  expect(restored).toMatchObject({ excerpts: [], files: [image] });
  expect(fullText(restored!)).toBe(fullText(pending));
});

test.each(["reconnect", "delete", "replace"])(
  "a pending save across disconnect and %s",
  (action) => {
    vi.useFakeTimers();
    onTestFinished(restoreRealTimers);
    const summary = (serverId: string, route: number) => ({
      ...sshSummary(forgeId, "Forge", undefined, { serverId }),
      route,
    });
    const connected = summary("11111111-1111-4111-8111-111111111111", 1);
    const machines = fakeMachines([connected]);
    createMachinesStore(machines.part).start();
    machines.set([connected]);
    const reconnect = { ...connected, route: 2 };
    const draft = () => draftFor("a", forgeId);
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    draft().update({ text: "Unsent" });
    machines.set([{ ...reconnect, active: false }]);
    if (action === "delete") machines.set([]);
    if (action === "replace")
      machines.set([{ ...reconnect, serverId: "22222222-2222-4222-8222-222222222222" }]);
    write.mockRestore();
    vi.advanceTimersByTime(5000);
    if (action === "reconnect") machines.set([reconnect]);
    resetDrafts();
    expect(draft().read().text).toBe(action === "reconnect" ? "Unsent" : "");
  },
);

test("a failed review comment save still merges the other window on retry", () => {
  vi.useFakeTimers();
  onTestFinished(restoreRealTimers);
  const other = new Draft({ machine, session: "a" });
  const write = localStorage.setItem.bind(localStorage);
  const limit = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
    if (value.length > 500) throw new DOMException("Full", "QuotaExceededError");
    write(key, value);
  });
  const words = "abc".repeat(200);
  a().update({ text: words });
  other.update({ text: "short" });
  expect(a().saveExcerpt({ kind: "comments", source: "review", text: "change" })).toBe(false);
  limit.mockRestore();
  vi.advanceTimersByTime(2000);
  reload();
  expect(a().read()).toMatchObject({ text: words + "\nshort", excerpts: [] });
});

test.each(["count", "size"])(
  "editing a sent message checks the combined attachment %s",
  (limit) => {
    const sizes =
      limit === "count"
        ? Array<number>(maxMessageAttachments).fill(1)
        : [maxFileBytes, maxFileBytes, maxMessageAttachmentBytes - 2 * maxFileBytes];
    const extra = { state: "ready", file } as const;
    a().update({ chips: [extra] });
    editSent(a(), "sent", {
      text: "Before",
      attachments: sizes.map((size, i) => ({ ...file, size, id: String(i) })),
    });
    expect(blockedBy(a().read().chips)).toMatch(limit === "count" ? /at most 100/ : /100 MiB/);
    a().remove(extra);
    expect(blockedBy(a().read().chips)).toBeUndefined();
  },
);

test("comments alone tell the server the draft has unsent work", () => {
  const report = vi.fn();
  unsentReporters.add(report);
  onTestFinished(() => {
    unsentReporters.delete(report);
  });
  expect(a().saveExcerpt({ kind: "comments", source: "review", text: "Keep this" })).toBe(true);
  expect(report).toHaveBeenCalledExactlyOnceWith(machine);
});

test("an archive return leaves the destination error visible even after dismissal", async () => {
  const { user } = startApp({ sessions: [session("a")] });
  await openSession();
  const error = "Empty the field first to edit this message.";
  const from = draftFor("original", "b");
  from.update({ text: "Follow up", returnedOnArchive: true, failure: archivedText });
  act(() => {
    a().update({ failure: error });
    moveDraft(from, a(), "p1");
  });
  expect(screen.getByText(archivedText)).toBeTruthy();
  expect(screen.getByText(error)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Dismiss archive notice" }));
  expect(screen.queryByText(archivedText)).toBeNull();
  expect(screen.getByText(error)).toBeTruthy();
  const saved = new Draft({ machine, session: "a" });
  expect(saved.read().text).toBe("Follow up");
  expect(saved.read().returnedOnArchive).toBeUndefined();
});

test.each(["Follow up", ""])(
  "an archive return with caption '%s' survives restart and reaches another window",
  async (text) => {
    const other = new Draft({ machine, session: "a" });
    const from = draftFor("original", "b");
    from.update({
      text,
      chips: [{ state: "ready", file }],
      returnedOnArchive: true,
      failure: archivedText,
    });
    moveDraft(from, a(), "p1");
    reload();
    const { user } = startApp({ sessions: [session("a")] });
    await openSession();
    expect(screen.getByText(archivedText)).toBeTruthy();
    other.follow();
    expect(other.read()).toMatchObject({ text, returnedOnArchive: true });
    await user.type(screen.getByRole("textbox", { name: "Message" }), "!");
    expect(screen.queryByText(archivedText)).toBeNull();
    other.follow();
    expect(other.read().returnedOnArchive).toBeUndefined();
  },
);

test("an ordinary draft move leaves each composer's errors in place", () => {
  const from = draftFor("original", "a");
  const to = draftFor("destination", "b");
  const error = "Empty the field first to edit this message.";
  from.update({ text: "Follow up", failure: error });
  to.update({ failure: "Finish uploads or remove failed files first." });
  moveDraft(from, to, "p");
  expect(to.read()).toMatchObject({
    text: "Follow up",
    failure: "Finish uploads or remove failed files first.",
  });
  expect(from.read()).toMatchObject({ text: "", failure: error });
});

test("a move cannot evict its own source when storage is full", () => {
  const from = draftFor("original", "a");
  from.update({ text: "Follow up" });
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  try {
    moveDraft(from, draftFor("destination", "b"), "p");
  } finally {
    write.mockRestore();
  }
  resetDrafts();
  expect(draftFor("original", "a").read().text).toBe("Follow up");
});

test("a retried move does not append the same draft again after restart", () => {
  vi.useFakeTimers();
  onTestFinished(restoreRealTimers);
  const from = () => draftFor("original", "a");
  const to = () => draftFor("destination", "b");
  from().update({ text: "Follow up" });
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("Full");
  });
  moveDraft(from(), to(), "p");
  write.mockRestore();
  expect(to().savingFailed).toBe(true);
  vi.advanceTimersByTime(2500);
  expect(to().savingFailed).toBe(false);
  resetDrafts();
  moveDraft(from(), to(), "p");
  expect(to().read().text).toBe("Follow up");
});
