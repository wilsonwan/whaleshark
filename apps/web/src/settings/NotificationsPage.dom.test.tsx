import { act, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";

const key = "whaleshark.notifications";
const kinds = ["Approval", "Question", "Finished", "Failed"];
const sound = "Alert with sound";
const away = "Alert when the window is not focused";
const badgeName = "Count sessions that need you on the app's icon";
const testName = "Send a test notification";
const select = (name: string) => screen.getByRole("combobox", { name });
const badge = () => screen.getByRole("switch", { name: badgeName });
const automation = () => screen.getByRole("switch", { name: "Automation failed" });
const send = () => screen.getByRole("button", { name: testName });

afterEach(() => {
  vi.restoreAllMocks();
});

async function page(supported = true, badgeSupported = true) {
  const notifications = {
    supported: async () => supported,
    focused: async () => true,
    onFocusChange: () => () => {},
    onClick: () => () => {},
    show: vi.fn(async () => {}),
    close: vi.fn(),
    setBadge: vi.fn(async (_count: number) => badgeSupported),
  };
  const view = renderApp({ desktop: readDesktop({ notifications }) });
  await act(async () => openSettings("notifications"));
  return { ...view, notifications };
}

test("the four named selectors and badge show defaults and remember each choice on reload", async () => {
  const { user, unmount } = await page();
  expect(kinds.map((kind) => select(kind).textContent)).toEqual([sound, sound, away, sound]);
  expect(badge().getAttribute("aria-checked")).toBe("true");
  expect(localStorage.getItem(key)).toBeNull();
  const changed = ["Alert", away, sound, "Off"];
  for (const [index, kind] of kinds.entries()) {
    await user.click(select(kind));
    const list = await screen.findByRole("listbox");
    expect(
      within(list)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([sound, "Alert", away, "Off"]);
    await user.click(within(list).getByRole("option", { name: changed[index]! }));
  }
  await user.click(badge());
  unmount();
  await page();
  expect(kinds.map((kind) => select(kind).textContent)).toEqual(changed);
  expect(badge().getAttribute("aria-checked")).toBe("false");
});

test("Tab reaches every control and Enter sends one test with focus and all kinds off", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({
      version: 1,
      approval: "off",
      question: "off",
      finished: "off",
      failed: "off",
    }),
  );
  const { user, notifications } = await page();
  const dialog = screen.getByRole("dialog", { name: "Notifications" });
  for (const text of [
    "An agent asks to run something, edit a file, trust a project or be given a secret.",
    "An agent asks a question and waits for the answer.",
    "A turn ended.",
    "A turn ended with an error.",
    "If no notification appears, check that your system allows notifications for Whaleshark.",
    "Whether a sound plays depends on your system's notification settings. Do not disturb is your system's: Whaleshark's notifications follow it. The Android app has its own notification settings, in the system's settings for the app.",
  ])
    expect(within(dialog).getByText(text)).toBeTruthy();
  within(dialog).getByRole("button", { name: "Close" }).focus();
  for (const control of [...kinds.map(select), automation(), badge(), send()]) {
    await user.tab();
    expect(document.activeElement).toBe(control);
  }
  notifications.show.mockRejectedValueOnce(new Error("delivery failed"));
  await user.keyboard("{Enter}");
  expect(notifications.show).toHaveBeenCalledExactlyOnceWith({
    key: "test",
    title: "Whaleshark",
    body: "Notifications are working",
    silent: false,
    urgency: "normal",
  });
  expect(notifications.setBadge.mock.calls).toEqual([[0]]);
  expect(screen.queryByText("Notifications are working")).toBeNull();
  expect(screen.queryByText("delivery failed")).toBeNull();
});

test.each(["missing", "unsupported"] as const)(
  "a %s bridge disables delivery independently of the badge",
  async (state) => {
    if (state === "missing") {
      renderApp();
      await act(async () => openSettings("notifications"));
      expect(screen.queryByRole("switch", { name: badgeName })).toBeNull();
    } else {
      const { user } = await page(false);
      await user.click(badge());
      expect(badge().getAttribute("aria-checked")).toBe("false");
    }
    expect(screen.getByText("Desktop notifications are unavailable.")).toBeTruthy();
    for (const control of [...kinds.map(select), send()])
      expect(control.matches(":disabled")).toBe(true);
    expect(automation().hasAttribute("data-disabled")).toBe(true);
  },
);

test("opening Settings preserves a newer version and hides an unsupported badge", async () => {
  const newer = JSON.stringify({ version: 2, approval: "off" });
  localStorage.setItem(key, newer);
  const save = vi.spyOn(Storage.prototype, "setItem");
  await page(true, false);
  expect(screen.queryByRole("switch", { name: badgeName })).toBeNull();
  expect(select("Approval").textContent).toBe(sound);
  expect(send().matches(":disabled")).toBe(false);
  expect(save.mock.calls.filter(([name]) => name === key)).toEqual([]);
  expect(localStorage.getItem(key)).toBe(newer);
});

test("blocked reads default and failed saves last through reopening Settings until reload", async () => {
  const read = localStorage.getItem.bind(localStorage);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation((name) => {
    if (name === key) throw new Error("blocked");
    return read(name);
  });
  const { user, unmount } = await page();
  expect(select("Failed").textContent).toBe(sound);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  await user.click(select("Failed"));
  await user.click(await screen.findByRole("option", { name: "Off" }));
  await user.click(badge());
  await user.click(screen.getByRole("button", { name: "General" }));
  await user.click(screen.getByRole("button", { name: "Notifications" }));
  expect(select("Failed").textContent).toBe("Off");
  expect(badge().getAttribute("aria-checked")).toBe("false");
  unmount();
  vi.restoreAllMocks();
  await page();
  expect(select("Failed").textContent).toBe(sound);
  expect(badge().getAttribute("aria-checked")).toBe("true");
});

test("the Automation failed switch starts on and is remembered when switched off", async () => {
  const { user } = await page();
  expect(automation().getAttribute("aria-checked")).toBe("true");
  await user.click(automation());
  expect(automation().getAttribute("aria-checked")).toBe("false");
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ automation: "off" });
});
