import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { restoreRealTimers } from "../test/timers";
import { SourceProvider } from "../sessions";
import { createMockSource } from "../test/sessions";
import { userItem } from "../test/timeline";
import { FailedEnd, LimitEnd } from "./FailedEnd";
import { sendAgain, SendAgainProvider, type SendAgain } from "./send-again";

const why = "The agent stopped: its service is too busy right now.";
const raw = "529 overloaded_error";
const now = new Date(2026, 2, 18, 12, 0).getTime();
const hour = 3_600_000;
const buttons = () => screen.queryAllByRole("button").map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => {
  restoreRealTimers();
});

function show(end: React.ReactNode, again: Partial<SendAgain> = {}, missing = false) {
  const send = vi.fn<SendAgain["send"]>(async () => null);
  const source = createMockSource({ projects: [], sessions: [] });
  vi.spyOn(source, "projectMissing").mockResolvedValue({ ok: true, value: missing });
  render(
    <SourceProvider source={source}>
      <SendAgainProvider value={{ end: "e", project: "p", send, ...again }}>
        {end}
      </SendAgainProvider>
    </SourceProvider>,
  );
  return { send, user: userEvent.setup() };
}

test("a failed turn says why, carries on with one button and keeps the raw error closed", async () => {
  const { send, user } = show(<FailedEnd id="e" error={raw} why={why} />);
  expect(screen.getByText(why)).toBeTruthy();
  expect(screen.queryByText(raw)).toBeNull();
  expect(buttons()).toEqual(["Details", "Try again"]);
  await user.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByText(raw)).toBeTruthy();
  send.mockResolvedValueOnce("The session is busy");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByRole("alert").textContent).toBe("The session is busy");
});

test("a failure that nothing explains still reads as a sentence", () => {
  show(<FailedEnd id="e" error={raw} />);
  expect(screen.getByText("The agent stopped because of an error.")).toBeTruthy();
});

test("a reason that is all the agent said has no details", () => {
  show(<FailedEnd id="e" error={why.slice(0, -1)} why={why} />);
  expect(buttons()).toEqual(["Try again"]);
});

test("an end that the conversation went on from only says why", () => {
  show(<FailedEnd id="earlier" error={raw} why={why} />);
  expect(buttons()).toEqual(["Details"]);
});

test("a usage limit says when it ends and offers to go on then", async () => {
  const goOn = vi.fn(async () => null);
  const { user } = show(<LimitEnd id="e" error={raw} resetsAt={now + hour} />, { goOn });
  expect(screen.getByText("The usage limit is reached. It ends at 13:00, in 1h.")).toBeTruthy();
  expect(buttons()).toEqual(["Details", "Try again", "Go on then"]);
  await user.click(screen.getByRole("button", { name: "Go on then" }));
  expect(goOn).toHaveBeenCalledWith(true);
});

test("a subagent can retry but cannot go on when the limit ends", () => {
  const child = {
    id: "child",
    parent: "top",
    project: "p",
    archivedAt: null,
    state: "error" as const,
  };
  const limit = { resetsAt: now + hour };
  const again = sendAgain(
    { send: vi.fn(), goOn: vi.fn() },
    child,
    [
      userItem(1),
      {
        id: "e",
        kind: "turn-end",
        seq: 2,
        rev: 2,
        time: now,
        outcome: "failed",
        error: raw,
        limit,
      },
    ],
    true,
  );
  expect(again).toBeTruthy();
  show(<LimitEnd id="e" error={raw} resetsAt={limit.resetsAt} />, again ?? {});
  expect(buttons()).toEqual(["Details", "Try again"]);
});

test("going on after the limit can be taken back", async () => {
  const goOn = vi.fn(async () => null);
  const end = <LimitEnd id="e" error={raw} resetsAt={now + hour} />;
  const { user } = show(end, { goOn, scheduled: true });
  expect(screen.getByText(/in 1h. This session goes on by itself then.$/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(goOn).toHaveBeenCalledWith(false);
});

test("Undo stays available after reset while the session is still scheduled", async () => {
  const goOn = vi.fn(async () => null);
  const end = <LimitEnd id="e" error={raw} resetsAt={now - 20_000} />;
  const { user } = show(end, { goOn, scheduled: true });
  expect(screen.getByText(/has ended. This session will go on by itself.$/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(goOn).toHaveBeenCalledWith(false);
});

test.each([
  ["a server that cannot go on by itself", now + hour, {}, /It ends at 13:00/],
  ["an unknown end", null, { goOn: vi.fn() }, /did not say when it ends/],
  ["a limit that has ended", now, { goOn: vi.fn() }, /has ended/],
])("%s leaves only Try again", (_, resetsAt, again, words) => {
  show(<LimitEnd id="e" error={raw} resetsAt={resetsAt} />, again);
  expect(screen.getByText(words)).toBeTruthy();
  expect(buttons()).toEqual(["Details", "Try again"]);
});

test("a failed session offers a new place only when its computer reports the folder gone", async () => {
  show(<FailedEnd id="e" error={raw} />, {}, true);
  expect(await screen.findByRole("button", { name: "Choose another place" })).toBeTruthy();
});
