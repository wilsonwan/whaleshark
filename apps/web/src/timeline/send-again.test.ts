import { expect, test, vi } from "vite-plus/test";
import { failed, type SessionSource } from "../sessions";
import type { TimelineItem } from "./model";
import { sendAgain } from "./send-again";

const session = { id: "s", archivedAt: null, project: "p1" };
const picture = { id: "p", kind: "image", name: "a.png", size: 4 } as const;
const base = { seq: 1, rev: 1, time: 1 };
const message = { ...base, id: "u", kind: "user", text: "Look", attachments: [picture] };
const end = { ...base, id: "e", kind: "turn-end", outcome: "failed", error: "Sign in." };
const signedOut = { ...end, signedOut: { words: null } };
const items = (...list: object[]) => list as unknown as TimelineItem[];

test("the last message goes again with its text and attachments", async () => {
  const send = vi.fn<SessionSource["send"]>(async () => ({ ok: true, value: undefined }));
  const again = sendAgain({ send }, session, items(message, signedOut));
  expect(again?.end).toBe("e");
  expect(await again?.send()).toBeNull();
  expect(send.mock.calls).toEqual([["s", "Look", "start", ["p"], true]]);
  send.mockResolvedValue(failed("Not ready", "agent_unavailable"));
  expect(await again?.send()).toBe("Not ready");
});

test.each([
  ["another failure", session, items(message, end)],
  ["a message after it", session, items(message, signedOut, message)],
  ["an archived session", { id: "s", archivedAt: 5, project: "p1" }, items(message, signedOut)],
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
  expect(sendAgain({ send: vi.fn() }, of, list)).toBeNull();
});
