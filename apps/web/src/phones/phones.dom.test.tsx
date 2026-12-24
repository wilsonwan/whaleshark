import { act, screen, within } from "@testing-library/react";
import type { PairedPhone, PairingChange, PhoneList } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ownKept } from "../saved-settings";
import type { ServerState } from "../desktop/server";
import { guideLink } from "../help";
import { createServerSource } from "../sessions/server-source";
import { openSettings, resetOverlays } from "../shell/overlays";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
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
  await screen.findByRole("dialog", { name: "Connections" });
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
  expect(rowTexts()).toEqual(["Pixel 11Connected to this computer"]);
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

const phoneRow = (name: string) =>
  within(within(screen.getByRole("list", { name: "Phones" })).getByRole("group", { name }));
const unfold = (name: string) => phoneRow(name).getByRole("button", { expanded: false }).click();
const rowTexts = () =>
  within(screen.getByRole("list", { name: "Phones" }))
    .getAllByRole("group")
    .map((row) => row.textContent);

test("the phones are listed, follow the server, and Remove asks once", async () => {
  const { user, asked, fake, list, changed } = await connections();
  await list(phones);
  expect(rowTexts()).toEqual([
    "Pixel 11Connected to this computer",
    "Old tabletLast connected 3d ago",
  ]);
  act(() => unfold("Pixel 11"));
  expect(phoneRow("Pixel 11").getByText(/^Added .* · Connected now$/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Remove Pixel 11 from this computer" }));
  const question = dialog("Remove Pixel 11?");
  expect(question.getByText(/takes its key away .* ends its open connections/)).toBeTruthy();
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
    screen.getByRole("group", { name }).querySelector(".lucide-monitor");
  await list([phones[0]!]);
  expect(screen.getByRole("list", { name: "Phones" })).toBeTruthy();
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
  expect(screen.queryByRole("list", { name: "Phones" })).toBeNull();
  await changed({ phones: [], byHand: [{ id: 1, name: "Pixel 11" }] });
  expect(rowTexts()).toEqual(["Pixel 11Connected to this computer · Added by hand"]);
  act(() => unfold("Pixel 11"));
  expect(phoneRow("Pixel 11").getByRole("listitem").textContent).toBe(
    "This computerIts key was added by hand. To take it away, delete its line from ~/.ssh/authorized_keys on this computer.",
  );
  expect(phoneRow("Pixel 11").queryByRole("button", { name: /Remove/ })).toBeNull();
  await changed({ phones: [], byHand: [] });
  expect(screen.queryByRole("list", { name: "Phones" })).toBeNull();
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
  await screen.findByRole("dialog", { name: "Connections" });
  await flush();
  const there = { ...phones[0]!, id: "4".repeat(32) };
  await act(async () => {
    machines.fake("local").replyTo("phones.subscribe", result({ phones: [phones[0]!] }));
    machines.fake(forgeId).replyTo("phones.subscribe", result({ phones: [there] }));
  });
  expect(rowTexts()).toEqual(["Pixel 11Connected to this computer and Forge"]);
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
  expect(dialog("Old tablet was removed").getByText(/Remove that line too/)).toBeTruthy();
});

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
  await screen.findByRole("dialog", { name: "Connections" });
  await flush();
  await user.click(add());
  await user.click(await screen.findByRole("menuitem", { name: "To Forge" }));
  await flush();
  expect(machines.mocks.reached).toHaveBeenCalledWith(forgeId);
  const request = machines.fake(forgeId).requests.find((one) => one.method === "phones.pair");
  expect(request?.params).toEqual({ reached: at });
});
