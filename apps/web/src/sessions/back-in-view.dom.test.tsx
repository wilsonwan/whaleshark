import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { startApp } from "../test/devices";
import { flush, result, sessionEntity } from "../test/server";

const message = { id: "m1", seq: 1, rev: 1, time: 1, kind: "agent", text: "Hello", state: "done" };

afterEach(() => {
  vi.restoreAllMocks();
});

async function start() {
  const at = await startApp();
  await at.timeline(message);
  await screen.findByText("Hello");
  const come = async (
    seq: number,
    data: { unread: boolean; snoozedUntil?: number; wokeAt?: number },
  ) => {
    act(() =>
      at.fake.changed(1, "e", seq - 1, seq, [
        sessionEntity("s1", seq, { lastActivity: 1, ...data }),
      ]),
    );
    await waitFor(() => expect(at.workspace.source.getState()?.sessions[0]).toMatchObject(data));
  };
  const waitingReads = () => at.requests("sessions.markRead").map(({ params }) => params);
  return { fake: at.fake, come, waitingReads };
}

test("a session in view counts as seen when its snooze ends, though its timeline did not move", async () => {
  const { fake, come, waitingReads } = await start();
  await come(4, { unread: true });
  await waitFor(() => expect(waitingReads()).toEqual([{ session: "s1", seq: 1 }]));
  await act(async () => {
    fake.replyTo("sessions.markRead", result({}));
    await flush();
  });
  await come(5, { unread: false, snoozedUntil: 10 });
  expect(waitingReads()).toEqual([]);
  await come(6, { unread: true, wokeAt: 10 });
  await waitFor(() => expect(waitingReads()).toEqual([{ session: "s1", seq: 1 }]));
});

test("one in a window without the focus stays marked until the window has it", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const { come, waitingReads } = await start();
  await come(4, { unread: true, wokeAt: 10 });
  expect(waitingReads()).toEqual([]);
  focus.mockReturnValue(true);
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(waitingReads()).toEqual([{ session: "s1", seq: 1 }]);
});

test("one read before counts as seen also while the person reads further up", async () => {
  const { come, waitingReads } = await start();
  await come(4, { unread: false, snoozedUntil: 10 });
  const region = screen.getByRole("region", { name: "Conversation" });
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, value: 2000 },
    clientHeight: { configurable: true, value: 500 },
    scrollTop: { configurable: true, writable: true, value: 1500 },
  });
  fireEvent.scroll(region);
  fireEvent.wheel(region, { deltaY: -100 });
  region.scrollTop = 300;
  fireEvent.scroll(region);
  expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  await come(5, { unread: true, wokeAt: 10 });
  await waitFor(() => expect(waitingReads()).toEqual([{ session: "s1", seq: 1 }]));
});
