import { placeNative } from "../shell/place-native";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands/registry";
import { agentWith, openSession, queueEntry, startApp } from "../test/agents";
import { renderApp } from "../test/app";
import { secretRequest } from "../test/requests";
import { connectedState, liveSource, result, sessionEntity } from "../test/server";
import { day, minute, needing, openItem, session, T0, useFakeClock } from "../test/sessions";
import { failed } from "./project-actions";
import { setAsksFirst } from "../settings/confirmations";

const hold = { reason: "Build\u202e here", until: T0 + minute };
const working = (id = "a") => session(id, { state: "working", hold });
const stop = () => screen.getByRole("button", { name: "Stop" });
const title = "Stop the background work?";
const confirm = () => screen.findByRole("dialog", { name: title });
const closed = () =>
  waitFor(() => expect(screen.queryByRole("dialog", { name: title })).toBeNull());

afterEach(() => {
  vi.useRealTimers();
});

test("the held session shows the reason and local end, including while asking for a secret", async () => {
  useFakeClock();
  const { source } = startApp({ sessions: [working()] });
  await openSession();
  const row = screen.getByRole("button", {
    name: /Working, working in the background: Build\u202e here/,
  });
  const conversation = screen.getByRole("region", { name: "Conversation" });
  expect(conversation.textContent).toContain("In the background: " + hold.reason + " until 12:01");
  expect(conversation.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(2 * minute);
  });
  expect(row.getAttribute("aria-label")).toContain(hold.reason);
  const request = secretRequest();
  const next = { reason: "Next step", until: T0 + 5 * minute };
  await act(async () => {
    source.write("a", openItem(request));
    source.put({ sessions: [needing("a", "secret", T0, { hold: next }, request)] });
  });
  const waiting = screen.getByRole("button", {
    name: /Needs you: Secret, working in the background: Next step/,
  });
  expect(within(waiting).getByTitle("Needs you: Secret")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Secret requested" })).toBeTruthy();
  expect(
    document.querySelector('[data-view="session"] > [aria-live="polite"]')?.textContent,
  ).toContain("Secret requested");
  expect(conversation.textContent).toContain("In the background: Next step until 12:05");
  expect(conversation.textContent).not.toContain(hold.reason);
  expect(stop()).toBeTruthy();
  act(() => source.put({ sessions: [session("a", { state: "done" })] }));
  expect(document.body.textContent).not.toContain("In the background:");
  expect(screen.getByRole("button", { name: /Session a, .*Done/ })).toBeTruthy();
});

test("a held worktree keeps both the background name and branch description", async () => {
  const worktree = { state: "ready", branch: "check-login" } as const;
  startApp({ sessions: [{ ...working(), worktree }] });
  await openSession();
  expect(
    screen.getByRole("button", {
      name: /working in the background: Build/,
      description: "Worktree · check-login",
    }),
  ).toBeTruthy();
  expect(stop()).toBeTruthy();
});

test("a new hold uses the local day at render time after a clock jump", async () => {
  useFakeClock();
  const { source } = startApp({ sessions: [session("a")] });
  await openSession();
  vi.setSystemTime(T0 + day);
  act(() =>
    source.put({ sessions: [{ ...working(), hold: { ...hold, until: hold.until + day } }] }),
  );
  expect(screen.getByRole("region", { name: "Conversation" }).textContent).toContain("until 12:01");
});

test("Stop checks the hold expiry again before the dialog redraws", async () => {
  const { source, user } = startApp({ sessions: [working()] });
  const action = vi.spyOn(source, "stop");
  await openSession();
  await user.click(stop());
  const button = within(await confirm()).getByRole("button", { name: "Stop" });
  act(() => {
    source.put({ sessions: [{ ...working(), hold: { ...hold, until: hold.until + minute } }] });
    button.click();
  });
  await closed();
  expect(action).not.toHaveBeenCalled();
});

test.each([true, false])(
  "Enter respects steering capability during a hold, steer = %s",
  async (steer) => {
    const { source, user } = startApp({
      sessions: [working()],
      agents: [agentWith("sample-ready", { steer, compact: true })],
    });
    source.setQueue("a", [queueEntry("q1")]);
    await openSession();
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
    expect(commandById("session.compact").available()).toBe(false);
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Next{Enter}");
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Next", steer ? "steer" : "queue");
  },
);

test.each([
  ["composer", "working"],
  ["palette", "working"],
  ["composer", "needs-you"],
  ["palette", "needs-you"],
])(
  "%s asks first while %s and sends one sessions.stop only on confirmation",
  async (from, state) => {
    const request = state === "needs-you" ? { kind: "secret", seq: 1, at: T0, id: "r1" } : null;
    const { fake, source } = await liveSource({
      entities: [sessionEntity("a", 1, { state, request, hold })],
    });
    const { user } = renderApp({ source });
    await openSession();
    if (from === "palette") {
      await user.keyboard("{Control>}k{/Control}");
      const palette = await screen.findByRole("dialog", { name: "Command palette" });
      await user.click(within(palette).getByRole("option", { name: "Stop the agent" }));
    } else await user.click(stop());
    const dialog = await confirm();
    expect(dialog.textContent).toContain("interrupts any running turn");
    expect(dialog.textContent).toContain("closes the agent’s process");
    expect(fake.waiting()).not.toContain("sessions.stop");
    await user.click(within(dialog).getByRole("button", { name: "Stop" }));
    expect(fake.requests.filter((r) => r.method === "sessions.stop")).toMatchObject([
      { params: { session: "a" } },
    ]);
    await act(async () => fake.replyTo("sessions.stop", result({})));
    await closed();
  },
);

test.each(["Cancel", "Escape", "session", "machine", "reason", "until", "release"])(
  "%s dismisses Stop without sending",
  async (change) => {
    const { source, user } = startApp({ sessions: [working(), working("b")] });
    const action = vi.spyOn(source, "stop");
    await openSession();
    await user.click(stop());
    const dialog = await confirm();
    if (change === "Cancel")
      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    else if (change === "Escape") await user.keyboard("{Escape}");
    else if (change === "session") await openSession("b");
    else if (change === "machine") {
      vi.spyOn(source, "getConnection").mockReturnValue({
        source: "server",
        state: connectedState(2, "1", [], "remote"),
        machine: "Remote",
        live: true,
        tooOld: false,
      });
      act(() => source.reconnect());
    } else {
      const next =
        change === "release"
          ? null
          : change === "reason"
            ? { ...hold, reason: "Other" }
            : { ...hold, until: T0 };
      act(() => source.put({ sessions: [session("a", { state: "working", hold: next })] }));
    }
    await closed();
    expect(action).not.toHaveBeenCalled();
  },
);

test("Stop during a request confirms again after failure and is immediate after release", async () => {
  const request = secretRequest();
  const { source, user } = startApp({
    sessions: [needing("a", "secret", T0, { hold }, request)],
    timelines: { a: [openItem(request)] },
  });
  const action = vi.spyOn(source, "stop").mockResolvedValue(failed("Could not stop"));
  await openSession();
  await user.click(stop());
  await user.click(within(await confirm()).getByRole("button", { name: "Stop" }));
  expect(await screen.findByText("Could not stop")).toBeTruthy();
  await closed();
  await user.click(stop());
  await confirm();
  expect(action).toHaveBeenCalledExactlyOnceWith("a");
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  await closed();
  await user.click(stop());
  expect(action).toHaveBeenCalledTimes(2);
});

test("the Stop confirmation hides native contents until cancellation", async () => {
  const { user } = startApp({ sessions: [working()] });
  await openSession();
  const place = vi.fn();
  const off = placeNative(document.body, place);
  try {
    expect(place.mock.calls.at(-1)?.[0]).toBeTruthy();
    await user.click(stop());
    const dialog = await confirm();
    await waitFor(() => expect(place).toHaveBeenLastCalledWith(null));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await closed();
    await waitFor(() => expect(place.mock.calls.at(-1)?.[0]).toBeTruthy());
  } finally {
    off();
  }
});

test("Stop stops held work at once when asking first is turned off", async () => {
  setAsksFirst("stopAgent", false);
  const { source, user } = startApp({ sessions: [working()] });
  const action = vi.spyOn(source, "stop");
  await openSession();
  await user.click(stop());
  expect(action).toHaveBeenCalledExactlyOnceWith("a");
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
});
