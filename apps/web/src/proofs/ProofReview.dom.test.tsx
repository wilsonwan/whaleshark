import { writeSavedSetting } from "../saved-settings";
import { markWords } from "../test/selection";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import { agentWith, deferred } from "../test/agents";
import { createMockDictationSource, resetToolTabs } from "../test/app";
import { startApp } from "../test/devices";
import { connectedState, flush, result, sessionEntity } from "../test/server";
import { draftFor, proofDrafts, resetDrafts, unsentMessageCount } from "../composer";
import { Review, resetReviews, reviewOf } from "./reviews";

vi.mock("./marked-picture", () => ({
  markedPicture: vi.fn(
    async ({ x, y }: { x: number; y: number }, number: number) =>
      new File([`${number} at ${x},${y}`], `note-${number}.jpg`, { type: "image/jpeg" }),
  ),
}));

vi.mock("./frame", () => ({ frameOf: () => "data:image/jpeg;base64,AAAA" }));

beforeEach(() => {
  localStorage.clear();
  resetToolTabs();
  resetReviews();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 0, y: 0, width: 200, height: 100 }),
  );
});

const item = {
  id: "i1",
  seq: 1,
  rev: 1,
  time: 1700000000000,
  kind: "proof",
  proof: "proof-1",
  title: "Pairing a phone",
  advice: "Take it: the phone is found by itself.",
  shows: { kind: "picture" },
  state: "ready",
};
const video = {
  ...item,
  shows: {
    kind: "video",
    width: 100,
    height: 200,
    size: 3,
    duration: 18_400,
    sentences: [
      { at: 0, text: "The phone looks for the computer." },
      { at: 11_000, text: "Here are the digits." },
    ],
  },
};
const comparison = { ...item, shows: { kind: "comparison" } };

const card = () => screen.getByRole("button", { name: "Review Pairing a phone" });
const review = () => within(screen.getByRole("dialog", { name: "Pairing a phone" }));
const box = () => review().getByRole("textbox", { name: "What should be different here?" });
const rows = () =>
  within(review().getByRole("list", { name: "Notes" }))
    .queryAllByRole("listitem")
    .map(({ textContent }) => textContent);

async function start(shown: object = item, features = ["proofs", "image-read"]) {
  const at = await startApp(features);
  const app = {
    ...at,
    async pictures() {
      for (const _request of at.requests("images.read"))
        await act(async () => {
          at.fake.replyTo(
            "images.read",
            result({ mediaType: "image/png", version: "1", size: 3, data: "AAAA", next: null }),
          );
          await flush();
        });
    },
    async open() {
      await at.user.click(card());
      await app.pictures();
    },
    async mark(x: number, y: number) {
      const place = await review().findByRole("button", { name: "Mark a place" });
      fireEvent.click(place, { clientX: x, clientY: y, detail: 1 });
    },
  };
  await at.timeline(shown);
  await screen.findByText(/Pairing a phone/);
  await app.pictures();
  return app;
}

const thread = { mission: { id: "m".repeat(22), part: "p".repeat(22) } };

/** The same, with the session as a thread of a project, where work can be taken as it is. */
async function startInProject(shown?: object, features?: string[]) {
  const at = await start(shown, features);
  await act(async () => {
    at.fake.changed(1, "e", 3, 4, [sessionEntity("s1", 4, thread)]);
    await flush();
  });
  return at;
}

test("a saved cart picture opens full size with only proof and image support", async () => {
  const at = await startApp(["proofs", "image-read"]);
  const title = "One item in the cart";
  await at.timeline({ ...item, id: "p1", proof: "cart", title, advice: "Keep this layout." });
  await at.user.click(await screen.findByRole("button", { name: "Review " + title }));
  await waitFor(() =>
    expect(at.requests("images.read")[0]?.params).toMatchObject({
      source: { kind: "proof", item: "p1", picture: "picture" },
    }),
  );
  await act(async () => {
    at.fake.replyTo(
      "images.read",
      result({ mediaType: "image/jpeg", version: "1", size: 4, data: "/9j/2Q==", next: null }),
    );
    await flush();
  });
  const dialog = within(screen.getByRole("dialog", { name: title }));
  expect(await dialog.findByRole("img", { name: title })).toBeDefined();
  expect(at.requests("browser.announce")).toHaveLength(0);
});

test("a reply stays unread behind a proof review", async () => {
  const at = await start();
  await at.open();
  act(() => at.fake.changed(1, "e", 3, 4, [sessionEntity("s1", 4, { unread: true })]));
  await waitFor(() => expect(at.workspace.source.getState()?.sessions[0]?.unread).toBe(true));
  expect(at.requests("sessions.markRead")).toHaveLength(0);
  await at.user.click(review().getByRole("button", { name: "Close" }));
  await waitFor(() => expect(at.requests("sessions.markRead")).toHaveLength(1));
  expect(at.requests("sessions.markRead")[0]!.params).toEqual({ session: "s1", seq: 1 });
});

test("a proof review waits for the end when selected", async () => {
  const at = await startInProject(item, ["proofs", "image-read", "saved-settings"]);
  await at.open();
  await act(async () => {
    writeSavedSetting("sessions.waitForEnd", true);
    at.fake.changed(1, "e", 4, 5, [sessionEntity("s1", 5, { ...thread, state: "working" })]);
    while (at.fake.waiting().includes("agents.list")) {
      at.fake.replyTo("agents.list", result({ agents: [agentWith("fake", { steer: true })] }));
      await flush();
    }
  });
  await at.user.click(review().getByRole("button", { name: "Take it" }));
  expect(at.requests("sessions.send")[0]!.params).toMatchObject({ delivery: "queue" });
});

test("an open proof gets the next reader and skipped previews stop at the current page", async () => {
  const observers = new Map<Element, (near: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly notify;
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        this.notify = notify;
      }
      observe(target: Element) {
        observers.set(target, (near) => this.notify([{ isIntersecting: near }]));
      }
      disconnect() {}
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  const at = await startApp(["proofs", "image-read"]);
  const ids = [1, 2, 3, 4, 5, 6, 7];
  await at.timeline(...ids.map((seq) => ({ ...item, seq, id: "i" + seq, title: "Proof " + seq })));
  const buttons = screen.getAllByRole("button", { name: /^Review Proof/ });
  const near = (seq: number, value: boolean) => {
    const target = [...observers.keys()].find((element) => buttons[seq - 1]!.contains(element));
    act(() => observers.get(target!)!(value));
  };
  for (const seq of ids) near(seq, true);
  const pending = () => at.requests("images.read").map(({ params }) => params);
  const picture = (seq: number) => ({ source: { item: "i" + seq } });
  expect(pending()).toMatchObject([picture(1), picture(2), picture(3)]);
  await at.user.click(buttons[6]!);
  for (const seq of [1, 4, 5, 7]) near(seq, false);
  const page = async (next: number | null) => {
    await act(async () => {
      at.fake.replyTo(
        "images.read",
        result({ mediaType: "image/png", version: "1", size: 6, data: "AAAA", next }),
      );
      await flush();
    });
  };
  await page(3);
  expect(pending()).toMatchObject([picture(2), picture(3), picture(7)]);
  await page(null);
  expect(pending()).toMatchObject([picture(3), picture(7), picture(6)]);
  await page(null);
  expect(pending()).toMatchObject([picture(7), picture(6)]);
});

test("a card says what it is, and one press takes the work in a project", async () => {
  const at = await startInProject();
  expect(card().textContent).toBe("Pairing a phoneTake it: the phone is found by itself.Picture");
  await at.open();
  expect(rows()).toEqual([]);
  await at.user.click(review().getByRole("button", { name: "Take it" }));
  const [sent] = at.requests("sessions.send");
  expect(sent!.params).not.toHaveProperty("key");
  expect(sent!.params).toMatchObject({
    text: "I looked at “Pairing a phone” and take it as it is.",
  });
  await act(async () => {
    at.fake.replyTo("sessions.send", result({ outcome: "started" }));
    await flush();
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("outside a project there is nothing to take, only notes to send", async () => {
  const at = await start();
  await withoutPictures(at);
  await at.open();
  expect(review().queryByRole("button", { name: "Take it" })).toBeNull();
  await at.mark(50, 50);
  await at.user.type(box(), "Bigger digits");
  await at.user.click(review().getByRole("button", { name: "Send my notes" }));
  await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
});

test.each(["Take it", "Send my notes"])("%s delivers once across a lost reply", async (name) => {
  const features = ["proofs", "image-read", "message-keys"];
  const at = await startInProject(item, features);
  await at.open();
  if (name === "Send my notes") {
    await at.mark(50, 50);
    await at.user.type(box(), "Bigger digits");
  }
  const delivered = new Set<string>();
  async function send(connection: number) {
    await at.user.click(review().getByRole("button", { name }));
    await acceptPictures(at, undefined, connection);
    await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
    const { key } = at.requests("sessions.send")[0]!.params as { key?: string };
    delivered.add(key ?? String(delivered.size));
  }
  await send(1);
  await act(async () => {
    at.fake.replyTo("sessions.send", { outcome: "failure", reason: "connection_lost" });
    await flush();
    at.fake.setState(connectedState(2, undefined, features));
    await flush();
    at.fake.subscribed(2, { epoch: "e", seq: 3, reset: false, entities: [] });
    await flush();
  });
  await at.user.click(review().getByRole("button", { name: "Close" }));
  resetReviews();
  await at.open();
  await at.mark(40, 40);
  await at.user.click(
    review().getByRole("button", { name: name === "Take it" ? "Remove note 1" : "Remove note 2" }),
  );
  await send(2);
  await act(async () => {
    at.fake.replyTo("sessions.send", result({}, 2));
    await flush();
  });
  expect(delivered.size).toBe(1);
  if (name === "Send my notes") expect(at.fake.upload).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  resetReviews();
  const cleared = new Review(placeOf(at));
  expect(cleared.notes()).toEqual([]);
  expect(cleared.reply.pending).toBeUndefined();
});

function placeOf(at: Awaited<ReturnType<typeof start>>) {
  return {
    machine: "local",
    session: JSON.stringify([at.workspace.source.getState()!.sessions[0]!.id, item.proof]),
  };
}

test("large captures leave room for ordinary drafts", () => {
  draftFor("older", "local").update({ text: "Keep this".repeat(2000) });
  const first = reviewOf("s1", "first");
  first.mark({ x: 0, y: 0, frame: "x".repeat(2_000_000) })!.words.update({ text: "Here" });
  const second = reviewOf("s1", "second");
  second.mark({ x: 0, y: 0, frame: "y".repeat(2_970_000) })!.words.update({ text: "There" });
  draftFor("newer", "local").update({ text: "Next".repeat(5000) });
  resetDrafts();
  expect(draftFor("older", "local").read().text).toBe("Keep this".repeat(2000));
  expect(draftFor("newer", "local").read().text).toBe("Next".repeat(5000));
  expect(second.failure()).toBeTruthy();
  second.remove(second.notes()[0]!);
  expect(second.failure()).toBeNull();
});

test.each(["Take it", "Send my notes"])("%s works without browser storage", async (name) => {
  const at = await startInProject();
  await withoutPictures(at);
  const read = vi.spyOn(proofDrafts, "read").mockImplementation(() => {
    throw new DOMException("Denied", "SecurityError");
  });
  onTestFinished(() => read.mockRestore());
  await at.open();
  expect(review().getByRole("alert").textContent).toContain("Could not save");
  if (name === "Send my notes") {
    await at.mark(50, 50);
    await at.user.type(box(), "Move this");
  }
  await at.user.click(review().getByRole("button", { name }));
  await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
});

test("removing a connection counts each stored proof once after restart", () => {
  const review = reviewOf("s", "p", "remote");
  for (const x of [0.2, 0.4])
    review.mark({ x, y: 0, frame: "frame" })!.words.update({ text: "Here" });
  resetReviews();
  expect(unsentMessageCount("remote")).toBe(1);
  expect(unsentMessageCount("other")).toBe(0);
});

test("a replacement mark after restart gets a new delivery key even with the same words", async () => {
  const at = await start(item, ["proofs", "image-read", "message-keys"]);
  await acceptPictures(at);
  await at.open();
  const send = async () => {
    await at.user.click(review().getByRole("button", { name: "Send my notes" }));
    await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
    return (at.requests("sessions.send")[0]!.params as { key: string }).key;
  };
  for (const x of [40, 80]) {
    await at.mark(x, 50);
    await at.user.type(box(), "Here");
  }
  const key = await send();
  await act(async () => {
    at.fake.replyTo("sessions.send", { outcome: "failure", reason: "connection_lost" });
    await flush();
  });
  await at.user.click(review().getByRole("button", { name: "Remove note 2" }));
  await at.user.click(review().getByRole("button", { name: "Close" }));
  resetReviews();
  await at.open();
  expect(rows()).toEqual(["Here1"]);
  expect(
    reviewOf(at.workspace.source.getState()!.sessions[0]!.id, item.proof).reply.pending?.key,
  ).toBe(key);
  await at.mark(120, 50);
  await at.user.type(box(), "Here");
  expect(await send()).not.toBe(key);
  await act(async () => {
    at.fake.replyTo("sessions.send", result({}));
    await flush();
  });
});

test("a second window picks up notes while open and when reopened", async () => {
  const at = await start();
  await at.open();
  const place = placeOf(at);
  const other = new Review(place);
  other.mark({ x: 0.4, y: 0.5, frame: "frame" })!.words.update({ text: "Larger" });
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: proofDrafts.keyOf(place) }));
  });
  expect(rows()).toEqual(["Larger1"]);
  await at.user.click(review().getByRole("button", { name: "Close" }));
  other.notes()[0]!.words.update({ text: "Smaller" });
  await at.open();
  expect(rows()).toEqual(["Smaller1"]);
  expect(review().getByRole("button", { name: "Send my notes" })).toBeTruthy();
});

test("a stale window cannot accept a proof over newer notes", async () => {
  const at = await startInProject();
  await at.open();
  const place = placeOf(at);
  const other = new Review(place);
  other.mark({ x: 0.4, y: 0.5, frame: "frame" })!.words.update({ text: "Larger" });
  await at.user.click(review().getByRole("button", { name: "Take it" }));
  expect(at.requests("sessions.send")).toHaveLength(0);
  expect(new Review(place).written()).toEqual(other.written());
});

test("clearing a delivered review preserves newer notes from another window", () => {
  const place = { machine: "local", session: "proof" };
  const stale = new Review(place);
  const other = new Review(place);
  other.mark({ x: 0.4, y: 0.5, frame: "frame" })!.words.update({ text: "Larger" });
  stale.clear();
  expect(new Review(place).written()).toEqual(other.written());
});

test("reopening a proof restores each prototype capture and forgets removed notes", () => {
  const first = reviewOf("s1", "prototype");
  const marks = [
    { x: 0.3, y: 0.4, frame: "data:image/jpeg;base64,AAAA", element: "Connect" },
    { x: 0.6, y: 0.7, frame: "data:image/jpeg;base64,BBBB", element: "Disconnect" },
  ];
  for (const mark of marks) first.mark(mark)!.words.update({ text: "Move " + mark.element });
  resetReviews();
  expect(reviewOf("s1", "prototype", "elsewhere").notes()).toEqual([]);
  const reopened = reviewOf("s1", "prototype");
  expect(reopened.written()).toEqual(first.written());
  for (const note of reopened.notes()) reopened.remove(note);
  resetReviews();
  expect(reviewOf("s1", "prototype").notes()).toEqual([]);
});

test("marks are numbered, changed and removed, and stay while the review is closed", async () => {
  writeSavedSetting("composer.returnKey", "newline");
  const at = await start();
  await at.open();
  await at.mark(50, 50);
  await at.user.type(box(), "Bigger digits{Enter}");
  expect(screen.queryByRole("textbox", { name: "What should be different here?" })).toBeNull();
  await at.mark(100, 20);
  expect(rows()).toEqual(["Bigger digits1", "Nothing written yet2"]);
  await at.mark(150, 80);
  await at.user.type(box(), "Another colour{Enter}");
  expect(rows()).toEqual(["Bigger digits1", "Another colour2"]);
  await at.user.click(review().getByRole("button", { name: "Note 1" }));
  await at.user.type(box(), " please{Enter}");
  await at.user.click(review().getByRole("button", { name: "Close" }));
  resetReviews();
  await at.open();
  expect(rows()).toEqual(["Bigger digits please1", "Another colour2"]);
  await at.user.click(review().getByRole("button", { name: "Remove note 1" }));
  expect(rows()).toEqual(["Another colour1"]);
});

async function acceptPictures(
  at: Awaited<ReturnType<typeof start>>,
  wait?: Promise<void>,
  connection = 1,
) {
  at.fake.upload.mockImplementation(async ({ name }) => {
    await wait;
    const attachment = {
      id: name.replace(".jpg", ""),
      name,
      kind: "image",
      mediaType: "image/jpeg",
      size: 3,
    };
    return result({ attachment }, connection);
  });
  await act(async () => {
    while (at.fake.waiting().includes("agents.list")) {
      at.fake.replyTo(
        "agents.list",
        result({ agents: [agentWith("fake", { images: true })] }, connection),
      );
      await flush();
    }
  });
}

async function withoutPictures(at: Awaited<ReturnType<typeof start>>) {
  await act(async () => {
    while (at.fake.waiting().includes("agents.list")) {
      at.fake.replyTo("agents.list", result({ agents: [agentWith("fake", { images: false })] }));
      await flush();
    }
  });
}

test("marked notes wait for the new connection even after a text-only listing", async () => {
  const at = await start();
  await withoutPictures(at);
  await at.open();
  await at.mark(50, 50);
  await at.user.type(box(), "Bigger digits");
  await act(async () => {
    at.fake.setState(connectedState(2, "0.0.0", ["proofs", "image-read"]));
    await flush();
    at.fake.subscribed(2, { epoch: "e", seq: 3, reset: false, entities: [] });
    await flush();
  });
  await at.user.click(review().getByRole("button", { name: "Send my notes" }));
  expect(at.requests("sessions.send")).toHaveLength(0);
  await acceptPictures(at, undefined, 2);
  await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
  expect(at.requests("sessions.send")[0]!.params).toMatchObject({ attachments: ["note-1"] });
});

test("marked notes wait for picture support and survive a failed lookup", async () => {
  const at = await start();
  await at.open();
  await at.mark(50, 50);
  await at.user.type(box(), "Bigger digits");
  const send = () => at.user.click(review().getByRole("button", { name: "Send my notes" }));
  await send();
  expect(at.requests("sessions.send")).toHaveLength(0);
  await act(async () => {
    while (at.fake.waiting().includes("agents.list")) {
      at.fake.replyTo("agents.list", { outcome: "error", code: "failed", message: "Failed." });
      await flush();
    }
  });
  expect(review().getByRole("alert").textContent).not.toBe("");
  expect(rows()).toEqual(["Bigger digits1"]);
  await send();
  expect(at.requests("sessions.send")).toHaveLength(0);
  await acceptPictures(at);
  await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
  expect(at.requests("sessions.send")[0]!.params).toMatchObject({ attachments: ["note-1"] });
});

async function reopenDuringUpload() {
  const at = await start();
  const upload = deferred<void>();
  await acceptPictures(at, upload.promise);
  const send = () => review().getByRole("button", { name: "Send my notes" });
  await at.open();
  await at.mark(50, 50);
  await at.user.type(box(), "Bigger digits");
  await at.user.click(send());
  await waitFor(() => expect(at.fake.upload).toHaveBeenCalledOnce());
  await at.user.click(review().getByRole("button", { name: "Close" }));
  await at.open();
  return { at, upload, send };
}

test("a reopened review shows a delivery error until retry", async () => {
  const { at, upload, send } = await reopenDuringUpload();
  await act(async () => {
    upload.resolve();
    await flush();
  });
  await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
  await act(async () => {
    at.fake.replyTo("sessions.send", { outcome: "error", code: "failed", message: "No." });
    await flush();
  });
  expect(review().getByRole("alert").textContent).not.toBe("");
  expect(rows()).toEqual(["Bigger digits1"]);
  await at.user.click(send());
  expect(review().getByRole("alert").textContent).toBe("");
});

test.each([false, true])(
  "a note takes edits while Send waits for dictation and stays protected from removal (another window changed it: %s)",
  async (changed) => {
    const ticks = new Set<() => void>();
    const dictation = createMockDictationSource({
      pieces: ["Bigger digits"],
      ticker: (tick) => {
        ticks.add(tick);
        return () => ticks.delete(tick);
      },
    });
    const at = await start();
    await withoutPictures(at);
    at.workspace.tools.get("local")!.dictation = dictation;
    await at.open();
    await at.mark(50, 50);
    await at.user.click(review().getByRole("button", { name: "Dictate" }));
    await at.user.click(review().getByRole("button", { name: "Send my notes" }));
    const note = review().getByRole<HTMLTextAreaElement>("textbox", {
      name: "What should be different here?",
    });
    await at.user.type(note, "Please");
    expect(note.value).toBe("Please");
    await at.user.click(review().getByRole("button", { name: "Remove note 1" }));
    if (changed) {
      const place = placeOf(at);
      const other = new Review(place);
      other.mark({ x: 0.4, y: 0.5, frame: "frame" })!.words.update({ text: "Other window" });
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key: proofDrafts.keyOf(place) }));
      });
    }
    await act(async () => {
      for (const tick of ticks) tick();
      await flush();
    });
    if (changed) {
      expect(rows()).toEqual(["Please1", "Other window2"]);
      expect(at.requests("sessions.send")).toHaveLength(0);
      expect(review().getByRole("alert").textContent).toContain("another window");
      return;
    }
    await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
    expect(at.requests("sessions.send")[0]!.params).toMatchObject({
      text: expect.stringContaining("Please Bigger digits"),
    });
  },
);

test("reopening during upload keeps the notes locked until delivery", async () => {
  const { at, upload, send } = await reopenDuringUpload();
  expect(send().getAttribute("aria-disabled")).toBe("true");
  await at.user.click(send());
  await at.mark(100, 20);
  await at.user.click(review().getByRole("button", { name: "Remove note 1" }));
  await at.user.click(review().getByRole("button", { name: "Note 1" }));
  expect(review().queryByRole("textbox")).toBeNull();
  expect(rows()).toEqual(["Bigger digits1"]);
  await act(async () => {
    upload.resolve();
    await flush();
  });
  await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
  expect(send().getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    at.fake.replyTo("sessions.send", result({ outcome: "started" }));
    await flush();
  });
  await at.open();
  await at.mark(100, 20);
  await at.user.type(box(), "Next");
  expect(rows()).toEqual(["Next1"]);
});

test("all notes go out as one message, each with its picture, and stay when that fails", async () => {
  const at = await start(comparison, ["proofs", "image-read", "message-keys"]);
  await acceptPictures(at);
  await at.open();
  await at.mark(50, 50);
  await at.user.type(box(), "Bigger digits{Enter}");
  await at.user.click(review().getByRole("button", { name: "Before" }));
  await at.pictures();
  await at.mark(100, 20);
  await at.user.type(box(), "This was better");
  expect(rows()).toEqual([
    "Bigger digits1 · in the picture after",
    "This was better2 · in the picture before",
  ]);
  const send = async () => {
    await at.user.click(review().getByRole("button", { name: "Send my notes" }));
    await waitFor(() => expect(at.requests("sessions.send")).toHaveLength(1));
    return at.requests("sessions.send")[0]!.params as { text: string; key: string };
  };
  const { text, key } = await send();
  expect(at.requests("sessions.send")[0]!.params).toMatchObject({
    attachments: ["note-1", "note-2"],
  });
  expect(text).toContain("Notes on “Pairing a phone”");
  expect(text).toContain(
    "1. (in the picture after, 25% from the left and 50% from the top)\nBigger",
  );
  expect(text).toContain(
    "2. (in the picture before, 50% from the left and 20% from the top)\nThis",
  );
  await act(async () => {
    at.fake.replyTo("sessions.send", { outcome: "error", code: "failed", message: "No." });
    await flush();
  });
  expect((await review().findByRole("alert")).textContent).not.toBe("");
  expect(rows()).toHaveLength(2);
  await at.user.click(review().getByRole("button", { name: "Note 2" }));
  await at.user.type(box(), " before{Enter}");
  const changed = await send();
  expect(changed.key).toBeTruthy();
  expect(changed.key).not.toBe(key);
  await act(async () => {
    at.fake.replyTo("sessions.send", result({ outcome: "started" }));
    await flush();
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await at.open();
  expect(rows()).toEqual([]);
});

test("a mark on a video stops it, and its note goes back to that moment", async () => {
  URL.createObjectURL = () => "blob:video";
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
  const at = await start(video);
  expect(card().textContent).toContain("Video · 0:18");
  await at.open();
  async function download() {
    const [asked] = at.requests("proofs.video");
    const { transfer } = asked!.params as { transfer: number };
    await act(async () => {
      at.fake.frame({
        machine: "local",
        connection: 1,
        kind: "data",
        transfer,
        bytes: new Uint8Array(3),
      });
      at.fake.replyTo("proofs.video", result({}));
      await flush();
    });
  }
  await download();
  const time = await review().findByRole("slider", { name: "Time" });
  expect(review().getByText("The phone looks for the computer.")).toBeTruthy();
  fireEvent.change(time, { target: { value: "11000" } });
  expect(review().getByText("Here are the digits.")).toBeTruthy();
  await at.user.click(review().getByRole("button", { name: "Play" }));
  await at.mark(50, 50);
  expect(review().getByRole("button", { name: "Play" })).toBeTruthy();
  await at.user.type(box(), "Bigger digits{Enter}");
  expect(rows()).toEqual(["Bigger digits1 · at 0:11"]);
  fireEvent.change(time, { target: { value: "2000" } });
  expect(review().queryByRole("button", { name: "Note 1" })).toBeNull();
  await at.user.click(review().getByRole("button", { name: "Go to note 1, at 0:11" }));
  const markedAt = Number((time as HTMLInputElement).value) / 1000;
  expect(Math.floor(markedAt)).toBe(11);
  expect((box() as HTMLTextAreaElement).value).toBe("Bigger digits");
  await at.user.click(review().getByRole("button", { name: "Close" }));
  await at.open();
  expect(review().getByLabelText("Loading video")).toBeTruthy();
  await download();
  const reopened = review().getByLabelText("Pairing a phone") as HTMLVideoElement;
  expect(reopened.currentTime).toBe(markedAt);
  reopened.currentTime = 0;
  fireEvent.loadedMetadata(reopened);
  expect(reopened.currentTime).toBe(markedAt);
});

test("a proof that is not kept any more says so and opens nothing", async () => {
  await start({ ...item, state: "gone" });
  expect(screen.getByText(/Not kept any more/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Review/ })).toBeNull();
});

test("a message of notes shows in short", async () => {
  await start({
    ...item,
    kind: "user",
    text: "Notes on “Pairing a phone”\n\n1. (at 0:11, 25% from the left and 50% from the top)\nBigger digits",
  });
  const message = screen.getByRole("article", { name: "You" });
  expect(message.textContent).toContain("1 note on Pairing a phone");
  expect(message.textContent).toContain("Bigger digitsat 0:11");
  expect(message.textContent).not.toContain("25%");
});

test("a marked note can go into the draft without sending the review", async () => {
  const at = await start();
  await at.open();
  await at.mark(50, 50);
  await at.user.type(box(), "Bigger digits{Enter}");
  markWords(review().getByText("Bigger digits"));
  await at.user.click(review().getByRole("button", { name: "Ask about this" }));
  expect(
    await screen.findByRole("group", { name: "Words from note 1 on “Pairing a phone”" }),
  ).toBeTruthy();
  expect(at.requests("sessions.send")).toHaveLength(0);
  await at.open();
  expect(rows()[0]).toContain("Bigger digits");
});

test("a sent proof note goes back to the connected session with its source", async () => {
  const at = await start({
    ...item,
    kind: "user",
    text: "Notes on “Map”\n\n1. (25% from the left and 50% from the top)\nPairing a phone",
  });
  await acceptPictures(at);
  markWords(screen.getByText("Pairing a phone"));
  expect(screen.queryByRole("button", { name: "Ask in side chat" })).toBeNull();
  await at.user.click(screen.getByRole("button", { name: "Ask about this" }));
  await at.user.type(screen.getByLabelText("Message"), "When?{Enter}");
  await waitFor(() =>
    expect(at.requests("sessions.send")[0]?.params).toMatchObject({
      session: "s1",
      text: "From note 1 on “Map”:\n\n> Pairing a phone\n\nWhen?",
    }),
  );
});

test("a selection across sent notes still quotes the message", async () => {
  const at = await start({
    ...item,
    kind: "user",
    text: "Notes on “Pairing a phone”\n\n1. (25% from the left and 50% from the top)\nBigger digits\n\n2. (50% from the left and 50% from the top)\nMore space",
  });
  markWords(screen.getByText("Bigger digits"), screen.getByText("More space"));
  await at.user.click(screen.getByRole("button", { name: "Ask about this" }));
  const quote = screen.getByRole("group", { name: "Words from You" });
  expect(quote.textContent).toContain("Bigger digits");
  expect(quote.textContent).toContain("More space");
});
