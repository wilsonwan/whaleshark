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
import { pickerName } from "../test/composer-picker";
import { needing, session, T0 } from "../test/sessions";
import { contextLevel, contextPercent, ringShare } from "./context";

type User = ReturnType<typeof startApp>["user"];

const meter = (name: string | RegExp = /^Context: /) => screen.queryByRole("button", { name });
const arc = () => meter()!.querySelector<SVGCircleElement>("[data-arc]");
const withContext = (used: number, limit = 100) => ({ context: { used, limit } });
const popoverOpen = () => screen.queryByRole("dialog", { name: "Context" });
const compactTitle = "Compact the conversation";

function start(
  fields: Partial<Parameters<typeof session>[1]> = {},
  capabilities: Partial<typeof allCapabilities> = {},
) {
  return startApp({
    sessions: [session("a", { state: "done", ...fields })],
    agents: [agentWith("sample-ready", { ...allCapabilities, ...capabilities })],
  });
}

async function openMeter(user: User) {
  await user.click(await screen.findByRole("button", { name: /^Context: / }));
  return screen.findByRole("dialog", { name: "Context" });
}

async function paletteTitles(user: User) {
  await user.keyboard("{Control>}k{/Control}");
  const dialog = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("combobox")));
  const titles = within(dialog)
    .getAllByRole("option")
    .map((option) => option.textContent);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return titles;
}

async function openComposer() {
  await openSession();
  await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(pickerName()).toContain("Large model"));
}

describe("the context meter", () => {
  test("is absent while the agent does not offer it, even if it can compact", async () => {
    start(withContext(40), { contextUsage: false });
    await openComposer();
    expect(meter()).toBeNull();
  });

  test("names and draws the share used as the source reports it, and opens to the figures", async () => {
    const { user, source } = start(withContext(424, 1000));
    await openSession();
    await screen.findByRole("button", { name: "Context: 42% used" });

    const report = (used: number, limit = 100) =>
      act(() =>
        source.put({ sessions: [session("a", { state: "done", ...withContext(used, limit) })] }),
      );
    report(746, 1000);
    expect(meter("Context: 75% used")).not.toBeNull();
    expect(arc()!.getAttribute("class")).toBe("stroke-accent");
    report(75);
    expect(arc()!.getAttribute("class")).toBe("stroke-appr-badge-fg");
    expect(arc()!.getAttribute("stroke-dasharray")).toBe("75 100");
    report(95);
    expect(arc()!.getAttribute("class")).toBe("stroke-error");
    report(208_000, 200_000);
    expect(meter("Context: 104% used")).not.toBeNull();
    expect(arc()!.getAttribute("stroke-dasharray")).toBe("100 100");

    const popover = await openMeter(user);
    expect(within(popover).getByText("104% of the context used")).toBeTruthy();
    expect(within(popover).getByText("208,000 of 200,000 tokens")).toBeTruthy();
    expect(
      within(popover).getByText("Compacting summarises the conversation to free context."),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popoverOpen()).toBeNull());
  });

  test("is named not known yet, with an empty ring, until the first reply", async () => {
    const { user } = start();
    await openSession();
    expect(await screen.findByRole("button", { name: "Context: not known yet" })).toBeTruthy();
    expect(arc()).toBeNull();
    const popover = await openMeter(user);
    expect(within(popover).getByText("Shown after the agent's first reply")).toBeTruthy();
    expect(within(popover).queryByText(/tokens$/)).toBeNull();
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

describe("compacting", () => {
  const compactButton = (popover: HTMLElement) =>
    within(popover).getByRole<HTMLButtonElement>("button", { name: "Compact" });

  test("is offered in neither the popover nor the palette while the agent cannot compact", async () => {
    const { user } = start(withContext(10), { compact: false });
    await openComposer();
    const popover = await openMeter(user);
    expect(within(popover).queryByRole("button", { name: "Compact" })).toBeNull();
    expect(within(popover).queryByText(/summarises/)).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(popoverOpen()).toBeNull());
    expect(await paletteTitles(user)).not.toContain(compactTitle);
  });

  test("Compact in the popover is enabled only while the session can compact", async () => {
    const { user, source } = start(withContext(10));
    await openSession();
    const popover = await openMeter(user);
    const put = (fields: Parameters<typeof session>[1]) =>
      act(() => source.put({ sessions: [session("a", { ...withContext(10), ...fields })] }));

    expect(compactButton(popover).disabled).toBe(false);
    put({ state: "working" });
    expect(compactButton(popover).disabled).toBe(true);
    await user.click(compactButton(popover));
    put({ state: "idle" });
    expect(compactButton(popover).disabled).toBe(true);
    put({ state: "stopped" });
    expect(compactButton(popover).disabled).toBe(false);
    act(() => source.put({ sessions: [needing("a", "approval", T0, withContext(10))] }));
    expect(compactButton(popover).disabled).toBe(true);
    put({ state: "error" });
    expect(compactButton(popover).disabled).toBe(false);
    expect(source.compact).not.toHaveBeenCalled();
  });

  test("Compact shows a failure in the popover until it closes, and is busy until one has started", async () => {
    const { user, source } = start(withContext(10));
    source.compact.mockResolvedValueOnce(failure("The agent cannot compact now."));
    await openSession();
    const popover = await openMeter(user);
    await user.click(compactButton(popover));
    expect(await within(popover).findByText("The agent cannot compact now.")).toBeTruthy();
    expect(popoverOpen()).not.toBeNull();
    expect(compactButton(popover).disabled).toBe(false);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(popoverOpen()).toBeNull());
    expect(screen.queryByText("The agent cannot compact now.")).toBeNull();
    const again = await openMeter(user);
    expect(within(again).queryByText("The agent cannot compact now.")).toBeNull();

    const pending = deferred<ReturnType<typeof done>>();
    source.compact.mockReturnValueOnce(pending.promise);
    const button = compactButton(again);
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(source.compact).toHaveBeenCalledTimes(2);
    expect(source.compact).toHaveBeenLastCalledWith("a");
    expect(button.disabled).toBe(true);
    expect(popoverOpen()).not.toBeNull();
    await act(async () => pending.resolve(done()));
    await waitFor(() => expect(popoverOpen()).toBeNull());
  });

  test("the palette offers the command only for an open session that can compact", async () => {
    const { user, source } = start({ state: "done" });
    expect(await paletteTitles(user)).not.toContain(compactTitle);
    await openComposer();
    expect(await paletteTitles(user)).toContain(compactTitle);
    for (const state of ["working", "idle"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      expect(await paletteTitles(user)).not.toContain(compactTitle);
    }
    act(() => source.put({ sessions: [needing("a")] }));
    expect(await paletteTitles(user)).not.toContain(compactTitle);
    for (const state of ["stopped", "error"] as const) {
      act(() => source.put({ sessions: [session("a", { state })] }));
      expect(await paletteTitles(user)).toContain(compactTitle);
    }
  });

  test("the palette command compacts the open session and shows a failure on the composer's failure line", async () => {
    const { user, source } = start();
    source.compact.mockResolvedValueOnce(failure("The agent cannot compact now."));
    await openComposer();
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(await within(dialog).findByRole("option", { name: compactTitle }));
    expect(await screen.findByText("The agent cannot compact now.")).toBeTruthy();
    expect(source.compact).toHaveBeenCalledExactlyOnceWith("a");
  });
});
