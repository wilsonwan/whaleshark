import { act, screen, within } from "@testing-library/react";
import {
  phoneSignOutFeature,
  type PairedPhone,
  type PairingChange,
  type PhoneList,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ownKept } from "../saved-settings";
import type { ServerState } from "../desktop/server";
import { guideLink } from "../help";
import { createServerSource } from "../sessions/server-source";
import { openSettings, resetOverlays } from "../shell/overlays";
import { renderApp } from "../test/app";
import {
  anvilId,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
} from "../test/machines";
import { connectedState, fakeServer, result } from "../test/server";
import { restoreRealTimers } from "../test/timers";
import { sampleCode, samplePhones } from "./mock-source";
import { readPairingQr } from "./read-pairing-qr";

const features = ["phones"];
const phones = samplePhones();

beforeEach(() => {
  resetOverlays();
});

afterEach(() => {
  restoreRealTimers();
});

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function connections(state: ServerState = connectedState(1, "0.7.0", features)) {
  const fake = fakeServer(state);
  const rendered = renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server },
  });
  act(() => openSettings("connections"));
  await screen.findByRole("group", { name: "Connections" });
  await flush();
  const asked = (method: string) => fake.requests.filter((one) => one.method === method);
  return {
    ...rendered,
    fake,
    asked,
    change: (change: PairingChange, pairing = 1, connection = 1) =>
      act(async () =>
        fake.emit({
          kind: "event",
          connection,
          name: "phones.pairing",
          data: { pairing, change },
        }),
      ),
    changed: (data: PhoneList) =>
      act(async () => fake.emit({ kind: "event", connection: 1, name: "phones.changed", data })),
    list: (list: PairedPhone[]) =>
      act(async () => fake.replyTo("phones.subscribe", result({ phones: list }))),
  };
}

const dialog = (name: string) => within(screen.getByRole("dialog", { name }));
const add = () => screen.getByRole("button", { name: "Add a phone" });

async function withCode() {
  const page = await connections();
  await page.list([]);
  await page.user.click(add());
  await flush();
  expect(dialog("Add a phone").getByRole("status").textContent).toBe("Making a code…");
  expect(page.asked("phones.pair")[0]).toMatchObject({
    params: {},
    options: { timeoutMs: 60_000 },
  });
  const code = sampleCode();
  await act(async () => page.fake.replyTo("phones.pair", result(code)));
  return { ...page, code };
}

test("a code is shown, the phone asks, and Let in connects it", async () => {
  const { user, fake, asked, change, changed, code } = await withCode();
  const first = dialog("Add a phone");
  expect(
    first.getByText("Open Whaleshark on the phone, choose Add a connection and scan this code."),
  ).toBeTruthy();
  expect(readPairingQr(first.getByRole("img"))?.data).toBe(code.text);
  expect(first.getByRole("link", { name: "How to connect your phone" }).getAttribute("href")).toBe(
    guideLink("docs/connect-your-phone.md"),
  );

  await change({ state: "asked", name: "Pixel 11", number: "042917" });
  const question = dialog("Let this phone in?");
  expect(question.queryByRole("img")).toBeNull();
  expect(question.getByText("Pixel 11")).toBeTruthy();
  expect(question.getByText("042 917")).toBeTruthy();
  expect(question.getByText(/do everything on .* that this app can/)).toBeTruthy();
  await user.click(question.getByRole("button", { name: "Let in" }));
  expect(asked("phones.answer")[0]?.params).toEqual({ pairing: 1, letIn: true, by: ownKept.app() });
  expect(question.getByRole("button", { name: "Refuse" }).hasAttribute("data-disabled")).toBe(true);
  await change({ state: "let-in", name: "Pixel 11" });
  await act(async () => fake.replyTo("phones.answer", result({})));
  expect(dialog("Add a phone").getByRole("status").textContent).toMatch(/Pixel 11 is let in/);
  await change({ state: "connected", name: "Pixel 11" });
  expect(screen.queryByRole("dialog", { name: "Add a phone" })).toBeNull();
  expect(asked("phones.cancel")).toEqual([]);
  await changed({ phones: [phones[0]!] });
  expect(rowTexts()).toEqual(["Pixel 11Now"]);
});

test("Refuse tells the server, and a new code can be made", async () => {
  const { user, fake, asked, change } = await withCode();
  await change({ state: "asked", name: "Pixel 11", number: "042917" });
  await user.click(screen.getByRole("button", { name: "Refuse" }));
  expect(asked("phones.answer")[0]?.params).toEqual({
    pairing: 1,
    letIn: false,
    by: ownKept.app(),
  });
  await act(async () => fake.replyTo("phones.answer", result({})));
  expect(dialog("Add a phone").getByRole("status").textContent).toBe("Pixel 11 was not let in.");
  await user.click(screen.getByRole("button", { name: "New code" }));
  await flush();
  expect(asked("phones.pair")).toHaveLength(1);
  expect(asked("phones.cancel")).toEqual([]);
});

test("closing the dialog ends the code, also while it is made", async () => {
  const { user, fake, asked } = await withCode();
  await user.click(dialog("Add a phone").getByRole("button", { name: "Close" }));
  expect(asked("phones.cancel")[0]?.params).toEqual({ pairing: 1 });
  await act(async () => fake.replyTo("phones.cancel", result({})));
  await user.click(add());
  await flush();
  await user.click(dialog("Add a phone").getByRole("button", { name: "Close" }));
  expect(asked("phones.cancel")).toEqual([]);
  await act(async () => fake.replyTo("phones.pair", result({ ...sampleCode(), pairing: 2 })));
  expect(asked("phones.cancel")[0]?.params).toEqual({ pairing: 2 });
});

test("closing the window ends the code", async () => {
  const { asked } = await withCode();
  act(() => void window.dispatchEvent(new Event("pagehide")));
  expect(asked("phones.cancel")[0]?.params).toEqual({ pairing: 1 });
});

test.each<[PairingChange, RegExp, string]>([
  [{ state: "expired" }, /The code ran out/, "New code"],
  [{ state: "left" }, /stopped waiting/, "New code"],
  [{ state: "failed", message: "The file is read-only." }, /The file is read-only/, "Try again"],
])("says what happened: $state", async (change, text, button) => {
  const page = await withCode();
  await page.change(change);
  const shown = dialog("Add a phone");
  expect(shown.getByText(text)).toBeTruthy();
  expect(shown.queryByRole("img")).toBeNull();
  expect(shown.getByRole("button", { name: button })).toBeTruthy();
});

test("the window closes for a phone that could already get in, also over the steps by hand", async () => {
  const { user, asked, change } = await withCode();
  await user.click(screen.getByRole("button", { name: "Add by hand" }));
  await change({ state: "already" });
  expect(screen.queryByRole("dialog", { name: "Add by hand" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Add a phone" })).toBeNull();
  expect(asked("phones.cancel")).toEqual([]);
});

test("a phone that is let in and does not connect says what to check, until it is in", async () => {
  const { change } = await withCode();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await change({ state: "let-in", name: "Pixel 11" });
  const text = () => dialog("Add a phone").getByRole("status").textContent;
  await act(async () => vi.advanceTimersByTime(19_999));
  expect(text()).toBe("Pixel 11 is let in. It connects in a moment.");
  await act(async () => vi.advanceTimersByTime(1));
  expect(text()).toMatch(/not connected yet. Check that Whaleshark is open .* same network/);
  await change({ state: "connected", name: "Pixel 11" });
  expect(screen.queryByRole("dialog", { name: "Add a phone" })).toBeNull();
});

test("changes of another code or connection do nothing", async () => {
  const { change } = await withCode();
  await change({ state: "expired" }, 2);
  await change({ state: "expired" }, 1, 9);
  expect(dialog("Add a phone").getByRole("img")).toBeTruthy();
});

test("the code goes away after its time, when the server says nothing", async () => {
  const { asked } = await (async () => {
    const page = await connections();
    await page.list([]);
    await page.user.click(add());
    await flush();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => page.fake.replyTo("phones.pair", result(sampleCode())));
    return page;
  })();
  await act(async () => vi.advanceTimersByTime(5 * 60_000 - 1));
  expect(dialog("Add a phone").getByRole("img")).toBeTruthy();
  await act(async () => vi.advanceTimersByTime(1));
  expect(dialog("Add a phone").queryByRole("img")).toBeNull();
  expect(dialog("Add a phone").getByText(/The code ran out/)).toBeTruthy();
  expect(asked("phones.cancel")).toHaveLength(1);
});

test("a lost connection ends the code and keeps the dialog", async () => {
  const { fake } = await withCode();
  await act(async () => fake.setState(connectedState(2, "0.7.0", features)));
  expect(dialog("Add a phone").getByText(/was lost, so the code no longer works/)).toBeTruthy();
});

test("a computer that cannot let a phone in says what to do, with a command to copy", async () => {
  const { user, fake, asked } = await connections();
  await user.click(add());
  await flush();
  const command = "sudo systemctl enable --now ssh";
  const refusal = { state: "unavailable", reason: "no-ssh", message: "No SSH server.", command };
  await act(async () => fake.replyTo("phones.pair", result(refusal)));
  const shown = dialog("Add a phone");
  expect(shown.getByRole("alert").textContent).toBe("No SSH server.");
  await user.click(shown.getByRole("button", { name: "Copy command" }));
  expect(await navigator.clipboard.readText()).toBe(command);
  const port = shown.getByRole("textbox", { name: "SSH runs on another port" });
  await user.type(port, "99999");
  const use = () => shown.getByRole("button", { name: "Use this port" });
  expect(use().hasAttribute("data-disabled")).toBe(true);
  await user.clear(port);
  await user.type(port, "2222");
  await user.click(use());
  await flush();
  expect(asked("phones.pair").at(-1)?.params).toEqual({ port: 2222 });
});

test("the details hold the addresses and the text, which says how long it works", async () => {
  const { user, code } = await withCode();
  const shown = dialog("Add a phone");
  await user.click(shown.getByText("Details"));
  expect(shown.getByRole("list", { name: "Addresses" }).textContent).toContain(
    code.addresses[0]!.fingerprint,
  );
  expect(shown.getByText(/Left out.*10\.0\.0\.5/)).toBeTruthy();
  expect(shown.getByText(/works for a few minutes and lets one phone ask/)).toBeTruthy();
  await user.click(shown.getByRole("button", { name: "Copy as text" }));
  expect(await navigator.clipboard.readText()).toBe(code.text);
});

test("Add by hand explains it, and a phone that asks meanwhile still gets the question", async () => {
  const { user, change } = await withCode();
  await user.click(screen.getByRole("button", { name: "Add by hand" }));
  const steps = dialog("Add by hand");
  expect(steps.getByText(/Open Phone key on the phone/)).toBeTruthy();
  await user.click(steps.getByRole("button", { name: "Back" }));
  expect(dialog("Add a phone").getByRole("img")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Add by hand" }));
  await change({ state: "asked", name: "Pixel 11", number: "042917" });
  expect(dialog("Let this phone in?").getByText("042 917")).toBeTruthy();
});

test("an older server says that it is too old", async () => {
  const { user, asked } = await connections(connectedState(1, "0.6.0"));
  await user.click(add());
  expect(dialog("Add a phone").getByText(/too old to let a phone in/)).toBeTruthy();
  expect(asked("phones.pair")).toEqual([]);
  expect(asked("phones.subscribe")).toEqual([]);
});

test("without a connection there is nothing to add a phone to", async () => {
  await connections({ state: "connecting", socket: "s", machine: "local" });
  expect(screen.queryByRole("button", { name: "Add a phone" })).toBeNull();
});

const table = () => within(screen.getByRole("table", { name: /^Phones/ }));
const phoneRow = (name: string) => within(table().getByRole("rowgroup", { name }));
const unfold = (name: string) => phoneRow(name).getByRole("button", { expanded: false }).click();
const rowTexts = () =>
  table()
    .getAllByRole("rowgroup", { name: /.+/ })
    .map((row) => row.textContent);

test("the phones are listed, follow the server, and Remove asks once", async () => {
  const { user, asked, fake, list, changed } = await connections();
  await list(phones);
  expect(rowTexts()).toEqual(["Pixel 11Now", "Old tablet3d ago"]);
  act(() => unfold("Pixel 11"));
  expect(phoneRow("Pixel 11").getByText(/^Added .* · Connected now$/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Remove Pixel 11 from this computer" }));
  const question = dialog("Remove Pixel 11?");
  expect(
    question.getByText(/removes the pairing on this computer and ends connections using it/),
  ).toBeTruthy();
  await user.click(question.getByRole("button", { name: "Remove" }));
  expect(asked("phones.remove")[0]?.params).toEqual({ id: phones[0]!.id });
  await act(async () => fake.replyTo("phones.remove", result({ keyElsewhere: false })));
  expect(screen.queryByRole("dialog", { name: "Remove Pixel 11?" })).toBeNull();
  await changed({ phones: [phones[1]!] });
  expect(rowTexts()).toHaveLength(1);
});

test("another computer that was let in has its own icon, and the title counts it in", async () => {
  const { list, changed } = await connections();
  const icon = (name: string) =>
    table().getByRole("rowgroup", { name }).querySelector(".lucide-monitor");
  await list([phones[0]!]);
  expect(screen.getByRole("table", { name: "Phones" })).toBeTruthy();
  expect(icon("Pixel 11")).toBeNull();
  const laptop = { ...phones[1]!, name: "Laptop", device: "computer" as const };
  await changed({ phones: [phones[0]!, laptop] });
  expect(screen.getByRole("heading", { name: "Phones and other devices" })).toBeTruthy();
  expect(icon("Laptop")).toBeTruthy();
  expect(icon("Pixel 11")).toBeNull();
});

test("the row of the computer names the phones connected there now", async () => {
  const { list, changed } = await connections();
  const icon = () => screen.queryByRole("img", { name: "Phones connected now" });
  await list([{ ...phones[1]!, connected: false }]);
  expect(icon()).toBeNull();
  const laptop = { ...phones[0]!, id: "3".repeat(32), name: "Laptop", device: "computer" as const };
  await changed({
    phones: [phones[0]!, { ...laptop, key: undefined }],
    byHand: [{ id: 1, name: "Fold 9" }],
  });
  expect(icon()?.parentElement?.textContent).toBe("Pixel 11, Fold 9");
  await changed({ phones: [phones[1]!], byHand: [] });
  expect(icon()).toBeNull();
});

test("a phone added by hand shows while it is connected, and has no Remove", async () => {
  const { list, changed } = await connections();
  await list([]);
  expect(table().getByRole("cell", { name: "No pairings" })).toBeTruthy();
  await changed({ phones: [], byHand: [{ id: 1, name: "Pixel 11" }] });
  expect(rowTexts()).toEqual(["Pixel 11Added by handNow"]);
  act(() => unfold("Pixel 11"));
  expect(phoneRow("Pixel 11").getByRole("listitem").textContent).toBe(
    "This computer · Pixel 11Added by hand. Manage this access separately in ~/.ssh/authorized_keys on this computer.",
  );
  expect(phoneRow("Pixel 11").queryByRole("button", { name: /Remove/ })).toBeNull();
  await changed({ phones: [], byHand: [] });
  expect(table().getByRole("cell", { name: "No pairings" })).toBeTruthy();
});

test("a phone on two computers has one row, and Remove goes to the right one", async () => {
  const state = sshState(forgeId, {
    state: "connected",
    connection: 1,
    server: { name: "whaleshark-server", version: "0.7.0" },
    protocol: 1,
    features,
  });
  const here = connectedState(1, "0.7.0", features);
  const machines = fakeMachines([localSummary(here), sshSummary(forgeId, "Forge", state)]);
  const fake = fakeServer(here);
  const { user } = renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server, machines: machines.part },
  });
  act(() => openSettings("connections"));
  await screen.findByRole("group", { name: "Connections" });
  await flush();
  const there = { ...phones[0]!, id: "4".repeat(32) };
  await act(async () => {
    machines.fake("local").replyTo("phones.subscribe", result({ phones: [phones[0]!] }));
    machines.fake(forgeId).replyTo("phones.subscribe", result({ phones: [there] }));
  });
  expect(
    table()
      .getAllByRole("columnheader")
      .map((item) => item.textContent),
  ).toEqual(["Device", "This computer", "Forge"]);
  expect(rowTexts()).toEqual(["Pixel 11NowNow"]);
  act(() => unfold("Pixel 11"));
  await user.click(screen.getByRole("button", { name: "Remove Pixel 11 from Forge" }));
  await user.click(dialog("Remove Pixel 11?").getByRole("button", { name: "Remove" }));
  const removed = (id: string) =>
    machines.fake(id).requests.filter(({ method }) => method === "phones.remove");
  expect(removed(forgeId).map(({ params }) => params)).toEqual([{ id: there.id }]);
  expect(removed("local")).toEqual([]);
});

test("Remove says when it failed, and when the key is on another line", async () => {
  const { user, fake, list } = await connections();
  await list(phones);
  act(() => unfold("Old tablet"));
  await user.click(screen.getByRole("button", { name: "Remove Old tablet from this computer" }));
  const remove = () => user.click(screen.getByRole("button", { name: "Remove" }));
  await remove();
  await act(async () =>
    fake.replyTo("phones.remove", {
      outcome: "error",
      code: "not_allowed",
      message: "The file is read-only.",
    }),
  );
  expect(screen.getByRole("alert").textContent).toBe("The file is read-only.");
  await remove();
  await act(async () => fake.replyTo("phones.remove", result({ keyElsewhere: true })));
  expect(
    dialog("Removed the pairing for Old tablet").getByText(/Remove that line too/),
  ).toBeTruthy();
});

const canSignOut = [...features, phoneSignOutFeature];
const signOut = "Sign out other devices";
const signedOut = { removed: 2, keyElsewhere: false, keptByHub: 0 };
const signOutButton = () => screen.getByRole("button", { name: signOut });
const signOutDialog = () => dialog(signOut + "?");
const results = () => within(screen.getByRole("list", { name: "Sign-out results" }));
const confirm = () => signOutDialog().getByRole("button", { name: signOut });

test("a computer with a different clock reports the time since its pairing and last connection", async () => {
  const hour = 60 * 60_000;
  const state = { ...connectedState(1, "0.8.0", canSignOut), clockAhead: 3 * hour };
  const { list } = await connections(state);
  const serverNow = Date.now() + 3 * hour;
  await list([
    {
      ...phones[1]!,
      addedAt: serverNow - 5 * hour - 60_000,
      lastConnectedAt: serverNow - 2 * hour - 60_000,
    },
  ]);
  expect(rowTexts()).toEqual(["Old tablet2h ago"]);
  act(() => unfold("Old tablet"));
  expect(phoneRow("Old tablet").getByText("Added 5h ago · Last connected 2h ago")).toBeTruthy();
});

test("the table marks only the current pairing, follows changes and keeps same-name devices separate", async () => {
  const { list, changed, user, asked } = await connections(connectedState(1, "0.8.0", canSignOut));
  await list([]);
  const first = phones[0]!;
  const second = { ...phones[1]!, name: first.name, lastConnectedAt: null };
  const third = { ...second, id: "a".repeat(32), key: undefined };
  await changed({ currentId: first.id, phones: [first, second, third] });
  expect(rowTexts()).toEqual([
    "Pixel 11This deviceNow",
    "Pixel 11Never connected",
    "Pixel 11Never connected",
  ]);
  const rows = table().getAllByRole("rowgroup", { name: first.name });
  await user.click(within(rows[0]!).getByRole("button"));
  expect(within(rows[0]!).queryByRole("button", { name: /Remove/ })).toBeNull();
  await user.click(within(rows[1]!).getByRole("button"));
  expect(within(rows[1]!).getByText(/Added .*Never connected/)).toBeTruthy();
  await user.click(within(rows[1]!).getByRole("button", { name: /Remove/ }));
  await changed({ currentId: second.id, phones: [first, second, third] });
  await user.click(dialog("Remove Pixel 11?").getByRole("button", { name: "Remove" }));
  expect(asked("phones.remove")).toEqual([]);
  expect(screen.getByRole("alert").textContent).toMatch(/current pairing/);
});

test("the hub and hand-added keys have separate controls from a directly paired device", async () => {
  const { user, list, changed, fake } = await connections(connectedState(1, "0.8.0", canSignOut));
  await list([]);
  await changed({
    currentId: null,
    phones: [{ ...phones[0]!, byHub: true }, phones[1]!],
    byHand: [{ id: 1, name: "Tablet", key: phones[1]!.key }],
  });
  act(() => unfold("Pixel 11"));
  expect(phoneRow("Pixel 11").getByText(/Remove everywhere/)).toBeTruthy();
  expect(phoneRow("Pixel 11").queryByRole("button", { name: /Remove/ })).toBeNull();
  act(() => unfold("Old tablet"));
  expect(phoneRow("Old tablet").getByText(/Manage this access separately/)).toBeTruthy();
  await user.click(phoneRow("Old tablet").getByRole("button", { name: /Remove/ }));
  const question = dialog("Remove Old tablet?");
  expect(question.getByText(/managed separately/)).toBeTruthy();
  await user.click(question.getByRole("button", { name: "Remove" }));
  await act(async () => fake.replyTo("phones.remove", result({ keyElsewhere: false })));
  expect(dialog("Removed the pairing for Old tablet").getByText(/may remain/)).toBeTruthy();
});

test("cancel leaves devices alone, confirmation is single-use and reports the access that remains", async () => {
  const { user, changed, list, fake, asked } = await connections(
    connectedState(1, "0.8.0", canSignOut),
  );
  await list([]);
  const here = phones[0]!;
  const away = { ...phones[1]!, connected: true };
  const laptop = {
    ...away,
    name: "Laptop",
    id: "3".repeat(32),
    device: "computer" as const,
    key: undefined,
    byHub: true,
  };
  await changed({ currentId: here.id, phones: [here, away, laptop] });
  const before = rowTexts();
  expect(before).toHaveLength(3);
  expect(table().getAllByText("Now")).toHaveLength(3);
  await user.click(signOutButton());
  const asking = signOutDialog();
  expect(asking.getByText(/applies to this computer/)).toBeTruthy();
  expect(asking.getByText(/stays open.*pair again.*codes will stop working/)).toBeTruthy();
  expect(asking.getByText(/by hand.*hub may remain/)).toBeTruthy();
  await user.click(asking.getByRole("button", { name: "Cancel" }));
  expect(asked("phones.signOutOthers")).toEqual([]);
  expect(asked("phones.remove")).toEqual([]);
  expect(asked("phones.cancel")).toEqual([]);
  expect(rowTexts()).toEqual(before);
  await user.click(signOutButton());
  await user.click(confirm());
  expect(signOutButton().hasAttribute("data-disabled")).toBe(true);
  expect(asked("phones.signOutOthers")).toMatchObject([{ params: {}, options: { connection: 1 } }]);
  expect(results().getByText("Signing out…", { exact: false })).toBeTruthy();
  await act(async () =>
    fake.replyTo("phones.signOutOthers", result({ removed: 1, keyElsewhere: true, keptByHub: 1 })),
  );
  expect(asked("phones.subscribe")).toHaveLength(1);
  await act(async () =>
    fake.replyTo("phones.subscribe", result({ phones: [here, laptop], currentId: here.id })),
  );
  expect(rowTexts()).toEqual(["Pixel 11This deviceNow", "LaptopNow"]);
  const report = results().getByRole("listitem").textContent;
  expect(report).toMatch(/This computer.*Removed 1 pairing/);
  expect(report).toMatch(/key also has access by hand.*authorized_keys/);
  expect(report).toMatch(/hub still grants access to 1 device.*Remove everywhere/);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("an older server still lists devices and needs an update for sign out", async () => {
  const { user, list, asked } = await connections();
  await list(phones);
  expect(table().queryByText("This device")).toBeNull();
  expect(
    screen.getByText("Update the server on this computer to sign out other devices."),
  ).toBeTruthy();
  await user.click(signOutButton());
  await user.click(confirm());
  expect(results().getByRole("listitem").textContent).toMatch(/This computer.*Update the server/);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(asked("phones.signOutOthers")).toEqual([]);
  expect(asked("phones.remove")).toEqual([]);
});

test("an older server's matching app key hides Remove without claiming to identify the connection", async () => {
  const here = connectedState(1, "0.7.0", features);
  const away = connectedState(2, "0.7.0", features, forgeId);
  const machines = fakeMachines([localSummary(here), sshSummary(forgeId, "Forge", away)]);
  const own = { ...phones[0]!, device: "computer" as const, name: "Desk" };
  const unknown = { ...own, id: "4".repeat(32), key: undefined, name: "Unidentified" };
  const device = async () => ({ name: "Different name", key: own.key! });
  const fake = fakeServer(here);
  renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server, machines: { ...machines.part, device } },
  });
  act(() => openSettings("connections"));
  await screen.findByRole("group", { name: "Connections" });
  await flush();
  await act(async () => {
    machines.fake("local").replyTo("phones.subscribe", result({ phones: [] }));
    machines
      .fake(forgeId)
      .replyTo("phones.subscribe", result({ phones: [own, unknown, phones[1]!] }, 2));
  });
  expect(table().queryByText("This device")).toBeNull();
  act(() => unfold("Desk"));
  expect(phoneRow("Desk").queryByRole("button", { name: /Remove/ })).toBeNull();
  act(() => unfold("Unidentified"));
  expect(phoneRow("Unidentified").queryByRole("button", { name: /Remove/ })).toBeNull();
  act(() => unfold("Old tablet"));
  expect(phoneRow("Old tablet").getByRole("button", { name: /Remove .*from Forge/ })).toBeTruthy();
});

test("a failed key update needs an explicit retry and does not claim success", async () => {
  const { user, list, fake, asked } = await connections(connectedState(1, "0.8.0", canSignOut));
  await list(phones);
  await user.click(signOutButton());
  await user.click(confirm());
  await act(async () =>
    fake.replyTo("phones.signOutOthers", {
      outcome: "error",
      code: "not_allowed",
      message: "The file is read-only.",
    }),
  );
  expect(results().getByRole("listitem").textContent).toMatch(/Access may remain.*read-only/);
  expect(rowTexts()).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(asked("phones.signOutOthers")).toHaveLength(1);
  await act(async () => fake.replyTo("phones.signOutOthers", result(signedOut)));
  expect(results().getByRole("listitem").textContent).toMatch(/Removed 2 pairings/);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a reconnect during sign-out cannot replay it or make a late reply count as success", async () => {
  const { user, list, fake, asked } = await connections(connectedState(1, "0.8.0", canSignOut));
  await list(phones);
  await user.click(signOutButton());
  await user.click(confirm());
  expect(asked("phones.signOutOthers")).toHaveLength(1);
  await act(async () => fake.setState(connectedState(2, "0.8.0", canSignOut)));
  await act(async () => {
    fake.replyTo("phones.subscribe", result({ phones, currentId: phones[0]!.id }, 2));
    fake.replyTo("phones.signOutOthers", result(signedOut, 1));
  });
  expect(asked("phones.signOutOthers")).toHaveLength(0);
  expect(results().getByRole("listitem").textContent).toMatch(/This computer.*Access may remain/);
  expect(table().getByText("This device")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(asked("phones.signOutOthers")).toMatchObject([{ options: { connection: 2 } }]);
  await act(async () => fake.replyTo("phones.signOutOthers", result(signedOut, 2)));
  expect(results().getByRole("listitem").textContent).toMatch(/Removed 2 pairings/);
});

test("all saved computers are named, independent and retried only on request where offline", async () => {
  const here = connectedState(1, "0.8.0", canSignOut);
  const forge = sshSummary(forgeId, "Forge", connectedState(1, "0.8.0", canSignOut, forgeId));
  const away = sshSummary(anvilId, "Anvil", undefined, { route: 3, destinationVersion: 3 });
  const machines = fakeMachines([localSummary(here), forge, away]);
  const fake = fakeServer(here);
  const { user } = renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server, machines: machines.part },
  });
  act(() => openSettings("connections"));
  await screen.findByRole("group", { name: "Connections" });
  await flush();
  const local = machines.fake("local");
  const remote = machines.fake(forgeId);
  const missing = { ...phones[1]!, key: undefined };
  const alias = {
    ...phones[0]!,
    name: "Other name",
    id: "4".repeat(32),
    connected: false,
    lastConnectedAt: null,
  };
  await act(async () => {
    local.replyTo(
      "phones.subscribe",
      result({ phones: [phones[0]!, missing], currentId: phones[0]!.id }),
    );
    remote.replyTo("phones.subscribe", result({ phones: [alias, missing] }));
  });
  expect(rowTexts()).toEqual([
    "Pixel 11This deviceNowNever connectedOffline",
    "Old tablet3d agoNo pairingOffline",
    "Old tabletNo pairing3d agoOffline",
  ]);
  act(() => unfold("Pixel 11"));
  expect(phoneRow("Pixel 11").getByText("Forge · Other name")).toBeTruthy();
  expect(
    phoneRow("Pixel 11").queryByRole("button", { name: /Remove .*from this computer/ }),
  ).toBeNull();
  expect(phoneRow("Pixel 11").getByRole("button", { name: /Remove .*from Forge/ })).toBeTruthy();
  await user.click(signOutButton());
  expect(signOutDialog().getByText(/this computer, Forge, and Anvil/)).toBeTruthy();
  await user.click(confirm());
  expect(local.waiting()).toContain("phones.signOutOthers");
  expect(remote.waiting()).toContain("phones.signOutOthers");
  await act(async () => remote.replyTo("phones.signOutOthers", result(signedOut)));
  expect(remote.waiting()).toContain("phones.subscribe");
  expect(
    results()
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    expect.stringMatching(/This computer.*Signing out/),
    expect.stringMatching(/Forge.*Removed 2/),
    expect.stringMatching(/Anvil.*Offline/),
  ]);
  await act(async () => local.replyTo("phones.signOutOthers", result(signedOut)));
  const disconnected = { ...away, active: false, route: 4 };
  await act(async () => machines.set([localSummary(here), forge, disconnected]));
  const back = {
    ...disconnected,
    active: true,
    state: connectedState(2, "0.8.0", canSignOut, anvilId),
  };
  await act(async () => machines.set([localSummary(here), forge, back]));
  await flush();
  const anvil = machines.fake(anvilId);
  await act(async () => anvil.replyTo("phones.subscribe", result({ phones: [] }, 2)));
  expect(anvil.waiting()).not.toContain("phones.signOutOthers");
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(local.waiting()).not.toContain("phones.signOutOthers");
  expect(remote.waiting()).not.toContain("phones.signOutOthers");
  expect(anvil.requests.find((r) => r.method === "phones.signOutOthers")?.options?.connection).toBe(
    2,
  );
  await act(async () => anvil.replyTo("phones.signOutOthers", result(signedOut, 2)));
  expect(results().getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test.each([
  ["address", { host: "elsewhere.example" }],
  ["route", { route: 2 }],
  ["destination", { destinationVersion: 2 }],
  ["server", { serverId: "22222222-2222-4222-8222-222222222222" }],
] as const)(
  "retry requires fresh confirmation after a saved computer changes its %s",
  async (change, edit) => {
    const here = connectedState(1, "0.8.0", canSignOut);
    const away = sshSummary(anvilId, "Anvil", undefined, {
      active: false,
      route: 1,
      ...(change === "destination" && { destinationVersion: 1 }),
      ...(change === "server" && { serverId: "11111111-1111-4111-8111-111111111111" }),
    });
    const machines = fakeMachines([localSummary(here), away]);
    const fake = fakeServer(here);
    const { user } = renderApp({
      source: createServerSource(fake.server),
      desktop: { server: fake.server, machines: machines.part },
    });
    act(() => openSettings("connections"));
    await screen.findByRole("group", { name: "Connections" });
    await flush();
    await user.click(signOutButton());
    await user.click(confirm());
    const local = machines.fake("local");
    await act(async () => local.replyTo("phones.signOutOthers", result(signedOut)));
    expect(results().getByText(/Offline/)).toBeTruthy();

    const back = {
      ...away,
      ...edit,
      active: true,
      state: connectedState(2, "0.8.0", canSignOut, anvilId),
    };
    await act(async () => machines.set([localSummary(here), back]));
    await flush();
    const remote = machines.fake(anvilId);
    await act(async () => remote.replyTo("phones.subscribe", result({ phones: [] }, 2)));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(remote.waiting()).not.toContain("phones.signOutOthers");
    expect(local.waiting()).not.toContain("phones.signOutOthers");
    expect(results().getByText(/connection changed/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(signOutButton());
    expect(signOutDialog().getByText(/this computer and Anvil/)).toBeTruthy();
    expect(remote.waiting()).not.toContain("phones.signOutOthers");
    await user.click(confirm());
    expect(remote.waiting()).toContain("phones.signOutOthers");
  },
);

test("a phone is added over SSH with the address the app reached the computer at", async () => {
  const state = sshState(forgeId, {
    state: "connected",
    connection: 1,
    server: { name: "whaleshark-server", version: "0.7.0" },
    protocol: 1,
    features,
  });
  const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Forge", state)]);
  const at = { host: "forge.example.com", port: 22, keys: [] };
  machines.mocks.reached.mockResolvedValue(at);
  const fake = fakeServer(connectedState(1));
  const { user } = renderApp({
    source: createServerSource(fake.server),
    desktop: { server: fake.server, machines: machines.part },
  });
  act(() => openSettings("connections"));
  await screen.findByRole("group", { name: "Connections" });
  await flush();
  await user.click(add());
  await user.click(await screen.findByRole("menuitem", { name: "To Forge" }));
  await flush();
  expect(machines.mocks.reached).toHaveBeenCalledWith(forgeId);
  const request = machines.fake(forgeId).requests.find((one) => one.method === "phones.pair");
  expect(request?.params).toEqual({ reached: at });
});
