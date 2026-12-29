import {
  accessRandom,
  computerSettingName,
  otherComputersFeature,
  type ListedComputer,
} from "@whaleshark/protocol";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { JoinResult } from "../machines";
import { ownKept, readSavedSetting, writeSavedSetting } from "../saved-settings";
import { createWorkspace, openSettings, renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import {
  anvilId,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
} from "../test/machines";
import { connectedState, fakeServer, machine, type FakeServer } from "../test/server";
import { restoreRealTimers } from "../test/timers";
import { AccessCards } from "./AccessCards";
import type { AccessCard } from "./answering";
import { OtherComputersProvider } from "./context";
import type { OtherComputers } from "./source";
import { listed } from "./test-links";

const kiln = listed(2, "Kiln");
const press = listed(3, "Press");
const closed: ListedComputer = {
  ...listed(4, "Bench"),
  addresses: [],
  hostKeys: [],
  closed: "Bench has no SSH server running. Install and start OpenSSH there.",
};

beforeEach(() => localStorage.clear());

const button = (name: string) => screen.getByRole("button", { name });

/** The app with a connection whose server carries requests, and computers on the list. */
async function openConnections(computers: ListedComputer[], results: JoinResult[] = []) {
  for (const computer of computers)
    ownKept.write(computerSettingName(computer.id), computer, { at: 1, count: 0, by: "test" });
  const machines = fakeMachines([
    localSummary(connectedState(1, "1.0.0", [otherComputersFeature])),
    sshSummary(forgeId, "Forge"),
  ]);
  const join = vi.fn(
    async (_: ListedComputer, _way: string): Promise<JoinResult> =>
      results.shift() ?? { state: "no-access" },
  );
  const cancelJoin = vi.fn();
  const device = async () => ({ name: "Bellows", key: accessRandom() });
  const workspace = createWorkspace({
    server: fakeServer(connectedState(1)).server,
    machines: { ...machines.part, join, cancelJoin, device },
  });
  const { user } = renderApp({ workspace, desktop: { machines: machines.part } });
  await act(async () => openSettings("connections"));
  await screen.findByRole("region", { name: "Computers" });
  return { user, machines, join, cancelJoin, workspace, local: machines.fake("local") };
}

const group = () => screen.findByRole("region", { name: "Your other computers" });

test("lists the computers this device does not have, and why one cannot be reached", async () => {
  await openConnections([kiln, closed]);
  const rows = within(await group());
  expect(rows.getAllByRole("group").map((row) => row.getAttribute("aria-label"))).toEqual([
    "Bench",
    "Kiln",
  ]);
  const bench = within(rows.getByRole("group", { name: "Bench" }));
  expect(bench.getByText(closed.closed!)).toBeTruthy();
  expect(bench.queryByRole("button", { name: "Connect" })).toBeNull();
  expect(rows.getByRole("button", { name: "Connect" })).toBeTruthy();
  expect(rows.queryByRole("button", { name: "Connect all" })).toBeNull();
});

test("the voice summaries name a chosen computer that this device has no connection to", async () => {
  await openConnections([kiln]);
  writeSavedSetting("dictation.with", "model");
  writeSavedSetting("dictation.modelComputer", kiln.id);
  writeSavedSetting("readAloud.with", "model");
  writeSavedSetting("readAloud.modelComputer", kiln.id);
  act(() => openSettings("speech"));
  const page = within(await screen.findByRole("group", { name: "Dictation and voice" }));
  expect(page.getAllByText("Model on Kiln")).toHaveLength(2);
});

test("shows no group when there is nothing to add", async () => {
  await openConnections([]);
  expect(screen.queryByRole("region", { name: "Your other computers" })).toBeNull();
});

test("Hide takes it away here, and Forget everywhere asks first", async () => {
  const { user } = await openConnections([kiln, press]);
  await group();
  await user.click(button("Actions for Kiln"));
  await user.click(await screen.findByRole("menuitem", { name: "Hide" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Kiln" })).toBeNull());
  expect(readSavedSetting("computers.hidden")).toEqual([kiln.id]);
  expect(ownKept.get(computerSettingName(kiln.id))?.value).toEqual(kiln);

  await user.click(button("Actions for Press"));
  await user.click(await screen.findByRole("menuitem", { name: "Forget everywhere…" }));
  const dialog = await screen.findByRole("dialog", { name: "Forget Press everywhere?" });
  expect(dialog.textContent).toContain("takes nobody’s access away");
  expect(ownKept.get(computerSettingName(press.id))?.value).toEqual(press);
  await user.click(within(dialog).getByRole("button", { name: "Forget" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "Press" })).toBeNull());
  expect(ownKept.get(computerSettingName(press.id))?.value).toBeNull();
});

test("Cancel stops the pending check for the chosen computer", async () => {
  const { user, join, cancelJoin } = await openConnections([kiln]);
  let finish!: (result: JoinResult) => void;
  join.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  await user.click(within(await group()).getByRole("button", { name: "Connect" }));
  const dialog = await screen.findByRole("dialog", { name: "Connect to Kiln" });
  await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await act(async () => finish({ state: "joined", id: "00000000000a" }));
  expect(cancelJoin).toHaveBeenCalledExactlyOnceWith(kiln.id, expect.any(String));
  expect(join).toHaveBeenCalledExactlyOnceWith(kiln, "try", cancelJoin.mock.calls[0]![1]);
});

test("Connect with access asks nothing", async () => {
  const { user, join } = await openConnections([kiln], [{ state: "joined", id: "00000000000a" }]);
  await user.click(within(await group()).getByRole("button", { name: "Connect" }));
  await waitFor(() =>
    expect(join).toHaveBeenCalledExactlyOnceWith(kiln, "try", expect.any(String)),
  );
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Connect to Kiln" })).toBeNull());
});

test("Pair again asks for access on the chosen one of two connections to the same server", async () => {
  useFastClock();
  const { user, machines, join, local } = await openConnections(
    [kiln],
    [{ state: "joined", id: forgeId }],
  );
  const ended = sshState(forgeId, {
    state: "needs-person",
    reason: "auth",
    pairingEnded: true,
    message: "Pair again to restore access.",
  });
  await act(async () =>
    machines.set([
      localSummary(connectedState(1, "1.0.0", [otherComputersFeature])),
      sshSummary(anvilId, "Other way", undefined, { serverId: kiln.id, active: false }),
      sshSummary(forgeId, "Kiln", ended, { serverId: kiln.id }),
    ]),
  );
  await user.click(await screen.findByRole("button", { name: "Pair again" }));
  const dialog = await screen.findByRole("dialog", { name: "Connect to Kiln" });
  await waitFor(() => expect(local.waiting()).toContain("access.ask"));
  await approveKiln(local, dialog);
  expect(join).not.toHaveBeenCalled();
  expect(machines.mocks.retry).not.toHaveBeenCalled();
  const yes = await within(dialog).findByRole<HTMLButtonElement>("button", {
    name: "Yes, connect",
  });
  await waitFor(() => expect(yes.disabled).toBe(false), { timeout: 2000 });
  await user.click(yes);
  await waitFor(() => expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forgeId));
  expect(join).toHaveBeenCalledExactlyOnceWith(kiln, "let-in", expect.any(String), forgeId);
  expect(machines.mocks.remove).not.toHaveBeenCalled();
});

test("a computer that is connected this way shows its page when it is ready", async () => {
  const id = "00000000000a";
  const { user, machines, join } = await openConnections([kiln], [{ state: "joined", id }]);
  await user.click(within(await group()).getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(join).toHaveBeenCalled());
  await act(async () =>
    machines.set([
      localSummary(connectedState(1, "1.0.0", [otherComputersFeature])),
      sshSummary(id, "Kiln", undefined, { state: connectedState(1, "1.0.0", [], id) }),
    ]),
  );
  const directory = { epoch: "e", seq: 1, reset: true, entities: [machine("Kiln", 1)] };
  await waitFor(() => expect(machines.fake(id).waiting()).toContain("directory.subscribe"));
  await act(async () => machines.fake(id).subscribed(1, directory));
  expect(await screen.findByRole("dialog", { name: "Kiln is ready" })).toBeTruthy();
});

test("a row shows its first address, and opens to all of them", async () => {
  const addresses = [
    { address: "192.0.2.2", port: 22 },
    { address: "kiln.example", port: 2222 },
  ];
  const { user } = await openConnections([{ ...kiln, addresses }]);
  const row = within(await screen.findByRole("group", { name: "Kiln" }));
  const name = row.getByRole("button", { name: /^Kiln ?ada@192\.0\.2\.2, over SSH$/ });
  expect(name.getAttribute("aria-expanded")).toBe("false");
  expect(row.queryByText("kiln.example, port 2222")).toBeNull();
  await user.click(name);
  expect(name.getAttribute("aria-expanded")).toBe("true");
  expect(row.getByText("kiln.example, port 2222")).toBeTruthy();
});

/** Asks for Kiln, until the server says that this device was let in. */
async function letIn() {
  const { user, local, join } = await openConnections(
    [kiln],
    [{ state: "no-access" }, { state: "joined", id: "00000000000a" }],
  );
  await user.click(within(await group()).getByRole("button", { name: "Connect" }));
  const dialog = await screen.findByRole("dialog", { name: "Connect to Kiln" });
  await approveKiln(local, dialog);
  return { user, join, dialog };
}

async function approveKiln(local: FakeServer, dialog: HTMLElement) {
  await within(dialog).findByText("Open Whaleshark on a device that is connected to Kiln.");
  const request = "a".repeat(32);
  await waitFor(() =>
    local.replyTo("access.ask", {
      outcome: "result",
      connection: 1,
      result: { request, expiresInMs: 300_000 },
    }),
  );
  await act(async () =>
    local.emit({
      kind: "event",
      connection: 1,
      name: "access.offered",
      data: { request, value: accessRandom() },
    }),
  );
  const number = await within(dialog).findByRole("img", { name: /^Number( \d){6}$/ });
  expect(number.textContent).toMatch(/^\d{3} \d{3}$/);
  await act(async () =>
    local.emit({
      kind: "event",
      connection: 1,
      name: "access.ended",
      data: { request, letIn: true, done: [kiln.id], problems: [] },
    }),
  );
}

test("No, stop connects to nothing and says what to undo", async () => {
  const { user, join, dialog } = await letIn();
  await user.click(await within(dialog).findByRole("button", { name: "No, stop" }));
  await within(dialog).findByText(/remove this device from Kiln, under Phones/);
  expect(join).toHaveBeenCalledTimes(1);
});

test("without access it says where to go, then shows the number, asks for it, and connects", async () => {
  useFastClock();
  const { user, join, dialog } = await letIn();
  await within(dialog).findByText(/^Does the other device show \d{3} \d{3} too\?$/);
  const yes = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Yes, connect" });
  expect(yes.disabled).toBe(true);
  expect(document.activeElement?.closest("button")).toBeNull();
  await user.keyboard("{Enter}");
  expect(join).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(yes.disabled).toBe(false), { timeout: 2000 });
  await user.keyboard("{Enter}");
  expect(join).toHaveBeenCalledTimes(1);
  let finish!: (result: JoinResult) => void;
  join.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  await user.click(yes);
  expect(
    (await within(dialog).findByRole("button", { name: "Cancel" })).classList.contains("mr-auto"),
  ).toBe(true);
  await act(async () => finish({ state: "joined", id: "00000000000a" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Connect to Kiln" })).toBeNull());
  expect(join).toHaveBeenLastCalledWith(kiln, "let-in", expect.any(String));
});

async function connect(user: ReturnType<typeof userEvent.setup>, name: string) {
  const row = within(await group()).getByRole("group", { name });
  await user.click(within(row).getByRole("button", { name: "Connect" }));
  return screen.findByRole("dialog", { name: `Connect to ${name}` });
}

test("the password goes the way of a connection made by hand, with the keys to expect", async () => {
  const { user, join, machines } = await openConnections([kiln]);
  const save = vi.spyOn(machines.part, "save");
  await connect(user, "Kiln");
  await user.click(await screen.findByRole("button", { name: "Use the password instead" }));
  const form = within(await screen.findByRole("dialog", { name: "Connect to Kiln by hand" }));
  const [{ address, port }] = kiln.addresses as [{ address: string; port: number }];
  expect(form.getByRole<HTMLInputElement>("textbox", { name: "Host" }).value).toBe(address);
  expect(form.getByRole<HTMLInputElement>("textbox", { name: "User" }).value).toBe(kiln.user);
  expect(form.getByText(/shows the fingerprint of the computer that answers/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(save).toHaveBeenCalledExactlyOnceWith({
    host: address,
    port,
    user: kiln.user,
    connectAtStart: true,
    expected: { name: "Kiln", hostKeys: kiln.hostKeys },
  });
  expect(join.mock.calls.map(([, way]) => way)).toEqual(["try"]);
});

test("another host key is said, and offers no password", async () => {
  const { user, join } = await openConnections(
    [press],
    [{ state: "other-key" }, { state: "other-key" }],
  );
  const dialog = await connect(user, "Press");
  await within(dialog).findByText(/Another computer than Press answered/);
  expect(within(dialog).queryByRole("button", { name: "Use the password instead" })).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(join).toHaveBeenCalledTimes(2));
});

test("Connect all asks for every one that can be reached", async () => {
  const { user, local } = await openConnections([kiln, press, closed]);
  await user.click(within(await group()).getByRole("button", { name: "Connect all" }));
  await screen.findByText("Open Whaleshark on a device that is connected to Kiln and Press.");
  await waitFor(() =>
    expect(
      local.requests.filter(({ method }) => method === "access.ask").map(({ params }) => params),
    ).toMatchObject([{ computers: [kiln.id, press.id] }]),
  );
});

test("Connect all stays open for the ones that were left out, and names them", async () => {
  const { user } = await openConnections(
    [kiln, press],
    [{ state: "joined", id: "00000000000a" }, { state: "other-key" }],
  );
  await user.click(within(await group()).getByRole("button", { name: "Connect all" }));
  const dialog = await screen.findByRole("dialog", { name: "Connect to your other computers" });
  expect(await within(dialog).findByText("Kiln is connected.")).toBeTruthy();
  expect(within(dialog).getByRole("alert").textContent).toMatch(/Another computer than Press/);
  expect(within(dialog).queryByRole("button", { name: "Done" })).toBeNull();
});

test("Try again retries only the failed computer when both have the same name", async () => {
  const first = listed(2, "Work");
  const second = listed(3, "Work");
  const { user, join } = await openConnections(
    [first, second],
    [
      { state: "joined", id: "00000000000a" },
      { state: "unreachable" },
      { state: "joined", id: "00000000000b" },
    ],
  );
  await user.click(within(await group()).getByRole("button", { name: "Connect all" }));
  await screen.findByText("Work is connected.");
  await user.click(button("Try again"));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /Connect to/ })).toBeNull());
  expect(join.mock.calls.map(([computer]) => computer.id)).toEqual([
    first.id,
    second.id,
    second.id,
  ]);
});

function showCards(cards: AccessCard[]) {
  const answer = vi.fn(async () => {});
  const dismiss = vi.fn();
  const others = {
    answering: { cards: () => cards, subscribe: () => () => {}, answer, dismiss },
  } as unknown as OtherComputers;
  render(
    <OtherComputersProvider value={others}>
      <AccessCards />
    </OtherComputersProvider>,
  );
  return { answer, dismiss };
}

const card: AccessCard = {
  id: "c1",
  name: "Pixel 6",
  number: "048213",
  computers: ["Kiln", "Press"],
  step: "asked",
  problems: [],
};

test("a card names the device and the computers, and takes no press in its first second", async () => {
  vi.useFakeTimers();
  try {
    const { answer } = showCards([card]);
    const shown = within(
      screen.getByRole("alert", { name: "Pixel 6 wants to use Kiln and Press" }),
    );
    expect(shown.getByRole("img", { name: "Number 0 4 8 2 1 3" }).textContent).toBe("048 213");
    expect(shown.getByText(/everything on Kiln and Press that you can/)).toBeTruthy();
    const letIn = shown.getByRole<HTMLButtonElement>("button", { name: "Let in" });
    letIn.click();
    expect(answer).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    act(() => letIn.click());
    expect(answer).toHaveBeenCalledExactlyOnceWith("c1", true);
    act(() => shown.getByRole<HTMLButtonElement>("button", { name: "Don’t let in" }).click());
    expect(answer).toHaveBeenLastCalledWith("c1", false);
  } finally {
    restoreRealTimers();
  }
});

test("a card says what did not work, and closes", async () => {
  const problems = [{ name: "Press", message: "It already lets in 32 devices." }];
  const { dismiss } = showCards([{ ...card, step: "failed", problems }]);
  expect(
    screen.getByText("Pixel 6 was not let in at Press. It already lets in 32 devices."),
  ).toBeTruthy();
  await userEvent.click(button("Close"));
  expect(dismiss).toHaveBeenCalledExactlyOnceWith("c1");
});
