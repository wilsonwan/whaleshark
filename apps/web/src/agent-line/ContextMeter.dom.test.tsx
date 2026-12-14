import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import {
  agentWith,
  allCapabilities,
  deferred,
  done,
  failure,
  openSession,
  startApp,
} from "../test/agents";
import { needing, session, T0 } from "../test/sessions";
import { contextLevel, contextPercent, ringShare } from "./context";

const meter = (name: string | RegExp = /^Context: /) => screen.queryByRole("button", { name });
const arc = () => meter()!.querySelector<SVGCircleElement>("[data-arc]");
const withContext = (used: number, limit = 100) => ({ context: { used, limit } });

function start(
  fields: Partial<Parameters<typeof session>[1]> = {},
  capabilities: Partial<typeof allCapabilities> = {},
) {
  return startApp({
    sessions: [session("a", { state: "done", ...fields })],
    agents: [agentWith("sample-ready", { ...allCapabilities, ...capabilities })],
  });
}

async function openMeter(user: ReturnType<typeof startApp>["user"]) {
  await user.click(await screen.findByRole("button", { name: /^Context: / }));
  return screen.findByRole("dialog", { name: "Context" });
}

describe("the context meter", () => {
  test("is absent while the agent does not offer it, even if it can compact", async () => {
    start(withContext(40), { contextUsage: false });
    await openSession();
    await screen.findByRole("textbox", { name: "Message" });
    await act(async () => {});
    expect(meter()).toBeNull();
  });

  test("is an icon button at the right end of the agent line, after the pickers", async () => {
    start({
      ...withContext(40),
      model: "large",
      mode: "ask",
      worktree: { branch: "feature/footer", state: "ready" },
    });
    await openSession();
    const button = await screen.findByRole("button", { name: /^Context: / });
    const line = button.parentElement!;
    expect(line.lastElementChild).toBe(button);

    expect(button.className).toContain("rounded-full");
    const picker = await within(line).findByRole("button", {
      name: /Agent and model, .*Large model/,
    });
    expect(button.previousElementSibling).toBe(picker);
    const details = picker.previousElementSibling!;
    expect(details.textContent).toContain("This computer");
    expect(details.textContent).toContain("feature/footer");
  });

  test("is named by the whole percentage used", async () => {
    start(withContext(84_000, 200_000));
    await openSession();
    expect(await screen.findByRole("button", { name: "Context: 42% used" })).toBeTruthy();
  });

  test("rounds to a whole percentage", async () => {
    start(withContext(424, 1000));
    await openSession();
    expect(await screen.findByRole("button", { name: "Context: 42% used" })).toBeTruthy();
  });

  test("is named not known yet, with an empty ring, while the session has no figure", async () => {
    start();
    await openSession();
    expect(await screen.findByRole("button", { name: "Context: not known yet" })).toBeTruthy();
    expect(arc()).toBeNull();
  });

  test.each([
    [74, "stroke-accent", "normal"],
    [75, "stroke-appr-badge-fg", "warning"],
    [89, "stroke-appr-badge-fg", "warning"],
    [90, "stroke-error", "danger"],
    [100, "stroke-error", "danger"],
  ])("draws the arc at %i%% in %s", async (used, colour, level) => {
    start(withContext(used));
    await openSession();
    await screen.findByRole("button", { name: `Context: ${used}% used` });
    expect(arc()!.getAttribute("class")).toBe(colour);
    expect(arc()!.getAttribute("data-level")).toBe(level);
    expect(arc()!.getAttribute("stroke-dasharray")).toBe(`${used} 100`);
  });

  test("colours the arc by the share used, not by the rounded percentage it names", async () => {
    start(withContext(746, 1000));
    await openSession();
    await screen.findByRole("button", { name: "Context: 75% used" });
    expect(arc()!.getAttribute("class")).toBe("stroke-accent");
  });

  test("draws a full ring above the limit, and the popover gives the real percentage", async () => {
    const { user } = start(withContext(208_000, 200_000));
    await openSession();
    await screen.findByRole("button", { name: "Context: 104% used" });
    expect(arc()!.getAttribute("stroke-dasharray")).toBe("100 100");
    const popover = await openMeter(user);
    expect(within(popover).getByText("104% of the context used")).toBeTruthy();
    expect(within(popover).getByText("208,000 of 200,000 tokens")).toBeTruthy();
  });

  test("opens to the percentage and the grouped token figures", async () => {
    const { user } = start(withContext(84_000, 200_000));
    await openSession();
    const popover = await openMeter(user);
    expect(within(popover).getByText("42% of the context used")).toBeTruthy();
    expect(within(popover).getByText("84,000 of 200,000 tokens")).toBeTruthy();
    expect(
      within(popover).getByText("Compacting summarises the conversation to free context."),
    ).toBeTruthy();
  });

  test("says the figure comes after the first reply while there is none", async () => {
    const { user } = start();
    await openSession();
    const popover = await openMeter(user);
    expect(within(popover).getByText("Shown after the agent's first reply")).toBeTruthy();
    expect(within(popover).queryByText(/tokens$/)).toBeNull();
  });

  test("closes on Escape", async () => {
    const { user } = start(withContext(10));
    await openSession();
    await openMeter(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Context" })).toBeNull());
  });

  test("updates as the source reports a new figure", async () => {
    const { source } = start(withContext(10));
    await openSession();
    await screen.findByRole("button", { name: "Context: 10% used" });
    act(() => source.put({ sessions: [session("a", { state: "done", ...withContext(95) })] }));
    expect(meter("Context: 95% used")).not.toBeNull();
    expect(arc()!.getAttribute("data-level")).toBe("danger");
  });
});

describe("the figures of the ring", () => {
  test("a missing figure, or a limit of nothing, has no percentage and an empty ring", () => {
    expect(contextPercent(null)).toBeNull();
    expect(contextPercent({ used: 5, limit: 0 })).toBeNull();
    expect(ringShare(null)).toBe(0);
    expect(ringShare({ used: 5, limit: 0 })).toBe(0);
  });

  test("the levels change at 75 and 90, of the share itself and not of the rounded figure", () => {
    const levels = [74, 74.6, 75, 89, 89.6, 90].map((used) => contextLevel({ used, limit: 100 }));
    expect(levels).toEqual(["normal", "normal", "warning", "warning", "warning", "danger"]);
  });
});

describe("Compact in the meter's popover", () => {
  const compactButton = (popover: HTMLElement) =>
    within(popover).getByRole<HTMLButtonElement>("button", { name: "Compact" });

  test("is absent while the agent cannot compact", async () => {
    const { user } = start(withContext(10), { compact: false });
    await openSession();
    const popover = await openMeter(user);
    expect(within(popover).queryByRole("button", { name: "Compact" })).toBeNull();
    expect(within(popover).queryByText(/summarises/)).toBeNull();
  });

  test.each(["done", "stopped", "error"] as const)(
    "is enabled when the state is %s",
    async (state) => {
      const { user } = start({ ...withContext(10), state });
      await openSession();
      expect(compactButton(await openMeter(user)).disabled).toBe(false);
    },
  );

  test.each(["working", "idle"] as const)("is disabled when the state is %s", async (state) => {
    const { user, source } = start({ ...withContext(10), state });
    await openSession();
    const popover = await openMeter(user);
    expect(compactButton(popover).disabled).toBe(true);
    await user.click(compactButton(popover));
    expect(source.compact).not.toHaveBeenCalled();
  });

  test("is disabled while the agent needs the user", async () => {
    const { user, source } = start(withContext(10));
    await openSession();
    const popover = await openMeter(user);
    act(() => source.put({ sessions: [needing("a", "approval", T0, withContext(10))] }));
    expect(compactButton(popover).disabled).toBe(true);
  });

  test("compacts the session and closes the popover", async () => {
    const { user, source } = start(withContext(10));
    await openSession();
    await user.click(compactButton(await openMeter(user)));
    expect(source.compact).toHaveBeenCalledExactlyOnceWith("a");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Context" })).toBeNull());
  });

  test("is busy until the compaction has started, and starts one for a double click", async () => {
    const { user, source } = start(withContext(10));
    const pending = deferred<ReturnType<typeof done>>();
    source.compact.mockReturnValue(pending.promise);
    await openSession();
    const popover = await openMeter(user);
    const button = compactButton(popover);
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(source.compact).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(screen.getByRole("dialog", { name: "Context" })).toBeTruthy();
    await act(async () => pending.resolve(done()));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Context" })).toBeNull());
  });

  test("shows a failure in the popover, which stays open with Compact enabled again", async () => {
    const { user, source } = start(withContext(10));
    source.compact.mockResolvedValueOnce(failure("The agent cannot compact now."));
    await openSession();
    const popover = await openMeter(user);
    await user.click(compactButton(popover));
    expect(await within(popover).findByText("The agent cannot compact now.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Context" })).toBeTruthy();
    expect(compactButton(popover).disabled).toBe(false);
    await user.click(compactButton(popover));
    await waitFor(() => expect(source.compact).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Context" })).toBeNull());
  });

  test("forgets a failure when the popover closes", async () => {
    const { user, source } = start(withContext(10));
    source.compact.mockResolvedValueOnce(failure("The agent cannot compact now."));
    await openSession();
    const popover = await openMeter(user);
    await user.click(compactButton(popover));
    await within(popover).findByText("The agent cannot compact now.");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Context" })).toBeNull());
    expect(screen.queryByText("The agent cannot compact now.")).toBeNull();
    const again = await openMeter(user);
    expect(within(again).queryByText("The agent cannot compact now.")).toBeNull();
  });
});
