import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { friendsSource, missionId } from "../test/missions";
import { connectedState } from "../test/server";
import { useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

const header = () => within(screen.getByRole("main").querySelector("[data-page-title]")!);
const popover = () => within(screen.getByRole("dialog", { name: "Icon and colour" }));

async function open(source = friendsSource()) {
  const app = renderApp({ source });
  await app.user.click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "First release for friends",
    }),
  );
  await app.user.click(header().getByRole("button", { name: "Icon and colour" }));
  const read = async () => (await source.missions!.call("missions.get", { id: missionId })).mission;
  return { ...app, source, read };
}

test("a colour is saved at once, stays chosen and fills the person's messages", async () => {
  const { user, read } = await open();
  expect(popover().getByRole("button", { name: "None" }).ariaPressed).toBe("true");
  expect(document.querySelector("[style*='--user-msg-bg']")).toBeNull();
  await user.click(popover().getByRole("button", { name: "Teal" }));
  expect(popover().getByRole("button", { name: "Teal" }).ariaPressed).toBe("true");
  expect((await read()).color).toBe("teal");
  const chat = document.querySelector<HTMLElement>("[style*='--user-msg-bg']")!;
  expect(chat.style.getPropertyValue("--user-msg-bg")).toBe("var(--look-teal-soft)");
  expect(within(chat).getByText("How far is the hub?")).toBeTruthy();
  await user.click(popover().getByRole("button", { name: "Reset" }));
  expect(await read()).toMatchObject({ icon: "", color: "" });
  expect(document.querySelector("[style*='--user-msg-bg']")).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(header().getByText("First release for friends")).toBeTruthy();
});

test("choices are saved one after another, and a failure takes them back", async () => {
  const { user, source } = await open();
  const call = vi.spyOn(source.missions!, "call");
  let fail: (problem: Error) => void = () => {};
  call.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  await user.click(popover().getByRole("button", { name: "Red" }));
  await user.click(popover().getByRole("button", { name: "Pink" }));
  expect(popover().getByRole("button", { name: "Pink" }).ariaPressed).toBe("true");
  expect(call).toHaveBeenCalledOnce();
  await act(async () => fail(new Error("The disk is full.")));
  expect(popover().getByRole("alert").textContent).toBe("The disk is full.");
  expect(popover().getByRole("button", { name: "None" }).ariaPressed).toBe("true");
  expect(call).toHaveBeenCalledOnce();
});

test("an unknown colour counts as none", async () => {
  const source = friendsSource();
  await source.missions!.call("missions.update", { id: missionId, color: "light-green" });
  await open(source);
  expect(popover().getByRole("button", { name: "None" }).ariaPressed).toBe("true");
  expect(document.querySelector("[style*='--user-msg-bg']")).toBeNull();
});

test("a server without looks gets only an icon", async () => {
  const source = friendsSource();
  act(() =>
    source.missions!.sync({
      source: "server",
      live: true,
      machine: null,
      tooOld: false,
      state: connectedState(0, "0.0.0", ["missions", "mission-edits"]),
    }),
  );
  const call = vi.spyOn(source.missions!, "call");
  const { user, read } = await open(source);
  expect(popover().queryByRole("group", { name: "Colour" })).toBeNull();
  await user.click(popover().getByRole("button", { name: "Reset" }));
  expect(call).toHaveBeenCalledWith("missions.update", { id: missionId, icon: "" });
  await waitFor(async () => expect((await read()).icon).toBe(""));
  await user.type(popover().getByRole("textbox", { name: "Search icons" }), "🚀");
  await user.click(popover().getByRole("button", { name: "🚀, your own emoji" }));
  await waitFor(async () => expect((await read()).icon).toBe("🚀"));
});
