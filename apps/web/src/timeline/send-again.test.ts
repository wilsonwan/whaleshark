import { expect, test, vi } from "vite-plus/test";
import { failed, type SessionSource } from "../sessions";
import type { TimelineItem } from "./model";
import { goOnText, sendAgain } from "./send-again";

const session = { id: "s", archivedAt: null, project: "p1", state: "error" } as const;
const picture = { id: "p", kind: "image", name: "a.png", size: 4 } as const;
const base = { seq: 1, rev: 1, time: 1 };
const message = { ...base, id: "u", kind: "user", text: "Look", attachments: [picture] };
const end = { ...base, id: "e", kind: "turn-end", outcome: "failed", error: "Sign in." };
const signedOut = { ...end, signedOut: { words: null } };
const items = (...list: object[]) => list as unknown as TimelineItem[];

test("the last message goes again with its text and attachments", async () => {
  const send = vi.fn<SessionSource["send"]>(async () => ({ ok: true, value: undefined }));
  const again = sendAgain({ send, goOn: vi.fn() }, session, items(message, signedOut), false);
  expect(again?.end).toBe("e");
  expect(await again?.send()).toBeNull();
  expect(send.mock.calls).toEqual([["s", "Look", "start", ["p"], true]]);
  send.mockResolvedValue(failed("Not ready", "agent_unavailable"));
  expect(await again?.send()).toBe("Not ready");
});

test.each(["before", "after"])(
  "an approval opened %s a sign-in failure blocks retry until cancelled",
  async (when) => {
    const send = vi.fn<SessionSource["send"]>(async () => ({ ok: true, value: undefined }));
    const source = { send, goOn: vi.fn() };
    const request = {
      ...base,
      id: "r",
      kind: "request",
      request: "r",
      details: { kind: "approval" },
      outcome: "open",
    };
    const timeline = (approval: typeof request) =>
      when === "before" ? items(message, approval, signedOut) : items(message, signedOut, approval);
    expect(sendAgain(source, session, timeline(request), false)).toBeNull();
    const cancelled = { ...request, outcome: "cancelled" };
    const again = sendAgain(source, session, timeline(cancelled), false);
    expect(again?.end).toBe("e");
    await again?.send();
    expect(send.mock.calls).toEqual([["s", "Look", "start", ["p"], true]]);
  },
);

test("a line about a thread after the failure leaves the message to send again", () => {
  const line = { ...base, id: "l", kind: "threads", act: "sent", threads: [] };
  const source = { send: vi.fn(), goOn: vi.fn() };
  expect(sendAgain(source, session, items(message, signedOut, line), false)?.end).toBe("e");
});

test.each([
  ["a stopped turn", session, items(message, { ...end, outcome: "stopped", error: undefined })],
  ["a message after it", session, items(message, signedOut, message)],
  ["an archived session", { ...session, archivedAt: 5 }, items(message, signedOut)],
  [
    "a request outside the loaded history",
    { ...session, state: "needs-you" as const },
    items(message, signedOut),
  ],
  ["no message in what is shown", session, items(signedOut)],
  [
    "a turn that the agent began itself",
    session,
    items(
      message,
      { ...base, id: "n", kind: "notice", text: "Ended", startsTurn: true },
      signedOut,
    ),
  ],
  ["nothing", session, []],
])("nothing goes again with %s", (_, of, list) => {
  expect(sendAgain({ send: vi.fn(), goOn: vi.fn() }, of, list, true)).toBeNull();
});

const done = { ok: true, value: undefined } as const;
const reply = { ...base, id: "a", kind: "agent", text: "I start" };
const notice = { ...base, id: "n", kind: "notice", text: "The limit is reached." };

test("a turn in which the agent worked is told to continue, also with a notice after its end", async () => {
  const send = vi.fn<SessionSource["send"]>(async () => done);
  const source = { send, goOn: vi.fn() };
  const again = sendAgain(source, session, items(message, reply, end, notice), false);
  expect(again).toMatchObject({ end: "e", scheduled: false });
  expect(again).not.toHaveProperty("goOn");
  await again?.send();
  await sendAgain(source, session, items(message, end), false)?.send();
  await sendAgain(source, session, items(message, reply, end, message, end), false)?.send();
  await sendAgain(source, session, items(reply, end), false)?.send();
  const whole = ["s", "Look", "start", ["p"], true];
  const further = ["s", goOnText, "start"];
  expect(send.mock.calls).toEqual([further, whole, whole, further]);
});

const woken = { ...notice, id: "w", startsTurn: true as const };

test("a turn that the agent began itself is told to continue, not given an older message", async () => {
  const send = vi.fn<SessionSource["send"]>(async () => done);
  const source = { send, goOn: vi.fn() };
  await sendAgain(source, session, items(message, reply, woken, end), false)?.send();
  expect(send).toHaveBeenCalledExactlyOnceWith("s", goOnText, "start");
  expect(sendAgain(source, session, items(message, end, woken), false)).toBeNull();
});

test("going on after the limit is asked for and taken back", async () => {
  const goOn = vi.fn<SessionSource["goOn"]>(async () => done);
  const waiting = { ...session, limitWait: { resetsAt: 5, action: "continue" as const } };
  const again = sendAgain({ send: vi.fn(), goOn }, waiting, items(message, end), true);
  expect(again?.scheduled).toBe(true);
  expect(await again?.goOn?.(true)).toBeNull();
  goOn.mockResolvedValue(failed("It moved on", "conflict"));
  expect(await again?.goOn?.(false)).toBe("It moved on");
  expect(goOn.mock.calls).toEqual([
    ["s", true],
    ["s", false],
  ]);
});

test("Try again keeps the link to the quoted answer", async () => {
  const send = vi.fn<SessionSource["send"]>(async () => done);
  const quotes = [{ item: "answer", seq: 1, start: 0, end: 6 }];
  const quoted = { ...message, text: "> Same\n\nWhy?", seq: 2, quotes };
  await sendAgain({ send, goOn: vi.fn() }, session, items(quoted, end), false)?.send();
  expect(send.mock.calls[0]?.[7]).toEqual(quotes);
});
