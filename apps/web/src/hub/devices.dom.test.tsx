import { accessRandom, hubDevicesFeature, type Result, type Params } from "@whaleshark/protocol";
import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { JoinResult } from "../machines";
import { InStepText } from "../settings";
import { closeSettings } from "../shell";
import { ownKept, writeSavedSetting } from "../saved-settings";
import { openSettings, setWindowSize } from "../test/app";
import { deferred } from "../test/agents";
import { useFastClock } from "../test/fast-clock";
import { hubFeatures, idOf, wayTo } from "../test/hub";
import { openApp } from "../test/hub-app";
import { flush } from "../test/server";

const key = accessRandom();
const phone = accessRandom();
const here = { key, name: "Desk", device: "computer" as const, by: "123456abcdef", at: 1 };
const features = [...hubFeatures, hubDevicesFeature, "phones"];
const barge = idOf(2);
const hub = idOf(1);
const target = { id: idOf(5), name: "Lathe", user: "ada", ...wayTo(5) };
const button = (name: string) => screen.getByRole("button", { name });
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(3100);
  });

beforeEach(() => {
  localStorage.clear();
  useFastClock();
});

async function setup(
  result: JoinResult = { state: "joined", id: "000000000005" },
  approved = true,
) {
  const list: NonNullable<Result<"hub.devices">["list"]> = {
    hub,
    seq: 1,
    devices: approved ? [here] : [],
    removed: [],
  };
  const report: Result<"hub.devices">["computers"][number] = {
    computer: barge,
    applied: 0,
    on: true,
    elsewhere: [],
  };
  const local: Result<"hub.devices"> = { enabledFor: null, affected: [], computers: [] };
  const join = vi.fn(async () => result);
  const cancelJoin = vi.fn();
  const app = openApp(
    ["Shelf", "Barge", "Old"],
    (computers) => {
      const shelf = computers[0]!;
      shelf.connect(features);
      shelf.answers["phones.subscribe"] = () => ({
        phones: [
          {
            id: "a".repeat(32),
            key: phone,
            name: "Pixel",
            addedAt: 1,
            lastConnectedAt: null,
            connected: false,
          },
          {
            id: "b".repeat(32),
            key,
            name: "Desk",
            addedAt: 1,
            lastConnectedAt: 1,
            connected: true,
          },
        ],
      });
      shelf.answers["hub.devices"] = () => ({
        list: structuredClone(list),
        enabledFor: null,
        affected: [],
        computers: [
          structuredClone(report),
          { computer: idOf(3), on: null, applied: 0, elsewhere: [] },
        ],
      });
      shelf.answers["hub.deviceComputers"] = () => ({
        computers: [target, { ...target, id: idOf(6), name: "Mill", hostKeys: [] }],
      });
      shelf.answers["hub.approveDevice"] = (device: Params<"hub.approveDevice">) => {
        list.devices.push({ ...device, at: 2 });
        return { seq: ++list.seq };
      };
      shelf.answers["hub.removeDevice"] = ({ key: removed }: Params<"hub.removeDevice">) => {
        list.devices = list.devices.filter((d) => d.key !== removed);
        list.removed.push({ key: removed, seq: ++list.seq });
        return { seq: list.seq, keyElsewhere: true };
      };
      shelf.answers["hub.switchDevices"] = () => ({ done: true, affected: [] });
      const member = computers[1]!;
      member.connect(features);
      member.answers["hub.devices"] = () => structuredClone(local);
      member.answers["hub.switchDevices"] = ({ on, keep }: Params<"hub.switchDevices">) => {
        const done = on || !local.affected.length || !!keep;
        if (done) local.enabledFor = on ? hub : null;
        return { done, affected: local.affected };
      };
    },
    undefined,
    { device: async () => ({ name: here.name, key }), join, cancelJoin },
  );
  await act(async () => openSettings("hub"));
  await app.user.click(await screen.findByRole("button", { name: "Choose Shelf" }));
  expect(screen.queryByText("Devices of the hub")).toBeNull();
  await act(async () => openSettings("hub-computers"));
  await screen.findByText("Devices of the hub");
  await act(flush);
  return {
    ...app,
    refreshMachines: app.list,
    join,
    cancelJoin,
    report,
    local,
    list,
    shelf: app.computers[0]!,
    member: app.computers[1]!,
  };
}

test("approves only after a keyboard confirmation naming the device, hub and opted-in computers", async () => {
  const { user, shelf } = await setup();
  act(() => setWindowSize(360, 640));
  await act(async () => openSettings("connections"));
  const group = within(await screen.findByRole("region", { name: "Devices of the hub" }));
  expect(group.getByText(/This app/)).toBeTruthy();
  const approve = group.getByRole("button", { name: "Let in on all computers" });
  approve.focus();
  await user.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "Let in on all computers?" });
  expect(dialog.textContent).toContain("Pixel do everything you can on Shelf and Barge");
  expect(dialog.textContent).not.toContain("Old");
  expect(shelf.of("hub.approveDevice")).toEqual([]);
  await user.keyboard("{Escape}");
  expect(shelf.of("hub.approveDevice")).toEqual([]);
  await user.click(approve);
  await user.click(button("Let in"));
  expect(shelf.of("hub.approveDevice")).toEqual([
    { key: phone, name: "Pixel", device: "phone", by: ownKept.app() },
  ]);
  expect(group.getAllByRole("button", { name: "Remove everywhere" })).toHaveLength(2);
});

test("warns before removing this app and follows receipts even after a computer goes offline", async () => {
  const { user, member, shelf, report, list } = await setup();
  await act(async () => member.disconnect());
  await user.click(button("Remove everywhere"));
  expect(screen.getByText(/This app will lose its connections/)).toBeTruthy();
  expect(shelf.of("hub.removeDevice")).toEqual([]);
  await user.click(button("Remove"));
  expect(shelf.of("hub.removeDevice")).toEqual([{ key }]);
  expect(screen.getByText("Still to do on Barge, which is offline")).toBeTruthy();
  expect(screen.queryByText(/Still to do on Old/)).toBeNull();
  expect(screen.getByText(/handwritten key on the hub/)).toBeTruthy();
  report.applied = list.seq;
  report.elsewhere = [key];
  await tick();
  expect(screen.queryByText(/Still to do on/)).toBeNull();
  expect(screen.getByText(/handwritten key on Barge/)).toBeTruthy();
});

test("switches only the joined computer, previews affected keys and keeps only those checked", async () => {
  const { user, local, member, computers } = await setup();
  const control = screen.getByRole("switch", { name: "Let in the devices of the hub on Barge" });
  expect(control.getAttribute("aria-checked")).toBe("false");
  expect(computers[2]!.of("hub.devices")).toEqual([]);
  expect(screen.queryByRole("switch", { name: /devices.*Old/ })).toBeNull();
  await user.click(control);
  expect(member.of("hub.switchDevices")).toEqual([{ hub, on: true }]);
  expect(control.getAttribute("aria-checked")).toBe("true");
  local.affected = [
    { key, name: "Desk", connected: true },
    { key: phone, name: "Pixel", connected: false },
  ];
  await user.click(control);
  expect(screen.getByText(/This app will lose its connection/)).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: /Desk.*this app/ }));
  await user.click(button("Switch off"));
  expect(member.of("hub.switchDevices").slice(1)).toEqual([
    { hub, on: false },
    { hub, on: false, keep: [key] },
  ]);
  expect(control.getAttribute("aria-checked")).toBe("false");
});

test("a hub without the feature hides the controls and stops discovery", async () => {
  const { shelf, member } = await setup();
  const reads = member.of("hub.devices").length;
  await act(async () => shelf.connect(hubFeatures));
  await tick();
  expect(screen.queryByText("Devices of the hub")).toBeNull();
  expect(member.of("hub.devices")).toHaveLength(reads);
  expect(screen.getByRole("button", { name: "Manage Barge" })).toBeTruthy();
});

test("approval on another device discovers computers in the background and retries only while approved", async () => {
  const { shelf, member, list, join, workspace } = await setup({ state: "no-access" }, false);
  act(() => closeSettings());
  await act(flush);
  expect(screen.queryByRole("heading", { name: "Devices of the hub" })).toBeNull();
  const reads = member.of("hub.devices").length;
  const polls = shelf.of("hub.devices").length;
  await tick();
  expect(shelf.of("hub.devices")).toHaveLength(polls + 1);
  expect(member.of("hub.devices")).toHaveLength(reads);
  expect(shelf.of("hub.deviceComputers")).toEqual([]);
  expect(join).not.toHaveBeenCalled();
  list.devices.push(here);
  list.seq++;
  await tick();
  expect(join).toHaveBeenCalledExactlyOnceWith(target, "hub", expect.any(String));
  expect(workspace.others?.others().map((one) => one.name)).toEqual(["Lathe", "Mill"]);
  await tick();
  expect(join).toHaveBeenCalledTimes(2);
  list.devices = [];
  list.seq++;
  await tick();
  expect(workspace.others?.others()).toEqual([]);
  expect(join).toHaveBeenCalledTimes(2);
  expect(member.of("hub.devices")).toHaveLength(reads);
});

test.each([
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
])(
  "shows the hub in Connections at %i × %i and pauses member checks when hidden",
  async (width, height) => {
    const { member } = await setup();
    act(() => setWindowSize(width, height));
    const group = () => screen.queryByRole("region", { name: "Devices of the hub" });
    expect(group()).toBeTruthy();
    await act(async () => openSettings("connections"));
    expect(within(group()!).getByText("Shelf")).toBeTruthy();
    await tick();
    const reads = member.of("hub.devices").length;
    act(() => closeSettings());
    await tick();
    expect(group()).toBeNull();
    expect(member.of("hub.devices")).toHaveLength(reads);
    await act(async () => openSettings("connections"));
    await tick();
    expect(member.of("hub.devices").length).toBeGreaterThan(reads);
  },
);

test("a changed host key asks first and cancellation prevents another automatic try", async () => {
  const { user, join } = await setup({ state: "other-key" });
  expect(await screen.findByRole("dialog", { name: "The host key has changed" })).toBeTruthy();
  await tick();
  await user.click(button("Cancel"));
  await tick();
  expect(join).toHaveBeenCalledOnce();
  expect(screen.queryByText("The host key has changed")).toBeNull();
});

test("the changed-key question starts number comparison without a second SSH attempt", async () => {
  const { user, join, shelf } = await setup({ state: "other-key" });
  shelf.answers["access.ask"] = () => ({ request: "a".repeat(32), expiresInMs: 1000 });
  await tick();
  await user.click(button("Check with another device"));
  expect(await screen.findByRole("dialog", { name: "Connect to Lathe" })).toBeTruthy();
  await vi.waitFor(() => expect(shelf.of("access.ask")).toHaveLength(1));
  expect(join).toHaveBeenCalledOnce();
  expect(screen.queryByText("Use the password instead")).toBeNull();
});

test("leaving the hub asks the member first and the hub itself last", async () => {
  const { user, local, shelf, member } = await setup();
  local.affected = [{ key: phone, name: "Pixel", connected: false }];
  await user.click(button("Turn off the hub"));
  await user.click(button("Turn off"));
  expect(screen.getByText(/keep their access on Barge/)).toBeTruthy();
  expect(shelf.of("hub.switchDevices")).toEqual([]);
  expect(shelf.hub().hub).toBe(hub);
  await user.click(button("Switch off"));
  expect(member.of("hub.switchDevices")).toEqual([
    { hub, on: false },
    { hub, on: false, keep: [] },
  ]);
  expect(shelf.of("hub.switchDevices")).toEqual([{ hub, on: false }]);
  expect(shelf.hub().hub).toBeNull();
});

test.each(["hub-computers", "hub-notices"] as const)(
  "a computer stays a member if the device choice is cancelled from %s",
  async (page) => {
    const { user, local, shelf, member } = await setup();
    local.affected = [{ key: phone, name: "Pixel", connected: false }];
    if (page === "hub-notices") {
      await user.click(button("Back to Hub"));
      await user.click(button("Notices"));
      expect(screen.queryByText("Devices of the hub")).toBeNull();
    }
    await user.click(button("Manage Barge"));
    await user.click(button("Remove"));
    const preview = within(
      await screen.findByRole("dialog", { name: "Which devices should stay?" }),
    );
    await user.click(preview.getByRole("button", { name: "Cancel" }));
    expect(member.of("hub.switchDevices")).toEqual([{ hub, on: false }]);
    expect(shelf.of("hub.remove")).toEqual([]);
  },
);

test("an earlier list cannot undo a removal and a hidden computer is not joined again", async () => {
  const { list, workspace, join } = await setup({ state: "no-access" });
  expect(join).toHaveBeenCalledOnce();
  act(() => workspace.others?.hide(target.id));
  await tick();
  expect(join).toHaveBeenCalledOnce();
  list.devices = [];
  list.seq = 3;
  await tick();
  list.devices = [here];
  list.seq = 2;
  await tick();
  expect(workspace.others?.others()).toEqual([]);
});

test("a refused change from another app is offered again only after choosing which keys to keep", async () => {
  const { user, member, local } = await setup();
  local.affected = [{ key, name: here.name, connected: true }];
  const old = member.hub();
  member.answers["savedSettings.put"] = ({ settings }: Params<"savedSettings.put">) => ({
    refused:
      settings.some((s) => s.name === "hub.computer") && member.of("hub.switchDevices").length === 0
        ? [{ name: "hub.computer", reason: "Changing the hub would disconnect this device." }]
        : [],
  });
  await act(async () => {
    ownKept.change("hub.computer", null);
    member.tell(old);
  });
  await tick();
  const changes = () =>
    member
      .of("savedSettings.put")
      .filter((params) =>
        (params as Params<"savedSettings.put">).settings.some(
          (s) => s.name === "hub.computer" && s.value === null,
        ),
      );
  expect(changes()).toHaveLength(1);
  render(<InStepText computer={member.connection} />);
  expect(screen.getByText(/Choose which devices to keep in Connections/)).toBeTruthy();
  await user.click(button("Choose devices to keep"));
  expect(changes()).toHaveLength(1);
  await user.click(screen.getByRole("checkbox", { name: /Desk.*this app/ }));
  await user.click(button("Switch off"));
  expect(member.of("hub.switchDevices")).toEqual([
    { hub, on: false },
    { hub, on: false, keep: [key] },
  ]);
  expect(changes()).toHaveLength(2);
  expect(screen.queryByText("Choose devices to keep")).toBeNull();
});

test("losing approval cancels a pending connection and ignores its late answer", async () => {
  const { list, join, cancelJoin } = await setup({ state: "no-access" }, false);
  const pending = deferred<JoinResult>();
  join.mockImplementationOnce(() => pending.promise);
  list.devices.push(here);
  list.seq++;
  await tick();
  expect(join).toHaveBeenCalledOnce();
  list.devices = [];
  list.seq++;
  await tick();
  expect(cancelJoin).toHaveBeenCalledExactlyOnceWith(target.id, expect.any(String));
  await act(async () => pending.resolve({ state: "other-key" }));
  expect(screen.queryByText("The host key has changed")).toBeNull();
});

test("a refused approval stays waiting and tells the person why", async () => {
  const { user, shelf } = await setup();
  delete shelf.answers["hub.approveDevice"];
  await user.click(button("Let in on all computers"));
  await user.click(button("Let in"));
  expect(screen.getByText("No hub.approveDevice")).toBeTruthy();
  expect(button("Let in on all computers")).toBeTruthy();
});

const savedBarge = { id: barge, name: "Barge", user: "ada", ...wayTo(7) };

test("checks the hub key for a disconnected saved computer before connecting", async () => {
  const { member, shelf, join, list, refreshMachines } = await setup({ state: "other-key" }, false);
  shelf.answers["hub.deviceComputers"] = () => ({ computers: [savedBarge] });
  act(() => {
    member.disconnect();
    refreshMachines();
  });
  list.devices.push(here);
  list.seq++;
  await tick();
  expect(join).toHaveBeenCalledExactlyOnceWith(savedBarge, "hub", expect.any(String));
  expect(screen.getByRole("dialog", { name: "The host key has changed" })).toBeTruthy();
});

test("discovery stops retrying a computer removed before this start", async () => {
  const { join } = await setup({ state: "removed" });
  await tick();
  await tick();
  expect(join).toHaveBeenCalledOnce();
});

test("deleting a saved connection keeps it out of automatic joins", async () => {
  const { computers, shelf, join, list, refreshMachines, workspace } = await setup(
    undefined,
    false,
  );
  shelf.answers["hub.deviceComputers"] = () => ({ computers: [savedBarge] });
  list.devices.push(here);
  list.seq++;
  await tick();
  expect(join).not.toHaveBeenCalled();
  act(() => {
    computers.splice(1, 1);
    refreshMachines();
  });
  await tick();
  expect(join).not.toHaveBeenCalled();
  expect(workspace.others?.others()).toContainEqual(savedBarge);
});

test("cancelling the last device choice leaves earlier switches on", async () => {
  const { user, member, shelf, local } = await setup();
  local.enabledFor = hub;
  const affected = [{ key, name: "Desk", connected: true }];
  const read = shelf.answers["hub.devices"]!;
  shelf.answers["hub.devices"] = (params) => ({ ...read(params), affected });
  shelf.answers["hub.switchDevices"] = () => ({ done: false, affected });
  await user.click(button("Turn off the hub"));
  await user.click(button("Turn off"));
  expect(screen.getByText(/keep their access on Shelf/)).toBeTruthy();
  await user.click(button("Cancel"));
  expect(shelf.hub().hub).toBe(hub);
  expect(local.enabledFor).toBe(hub);
  expect(member.of("hub.switchDevices")).toEqual([]);
});

test("a working hub route keeps a pending computer online after a direct disconnect", async () => {
  const { user, shelf, member } = await setup();
  act(() => {
    member.disconnect();
    shelf.tell({ reach: { on: true, computers: [barge] } });
  });
  await user.click(button("Remove everywhere"));
  await user.click(button("Remove"));
  expect(screen.getByText("Still to do on Barge")).toBeTruthy();
});

test("turning off the hub with sharing off still asks which devices to keep", async () => {
  const { user, local, shelf } = await setup();
  local.affected = [{ key: phone, name: "Pixel", connected: false }];
  await act(async () => writeSavedSetting("sameEverywhere", false));
  await user.click(button("Turn off the hub"));
  await user.click(button("Turn off"));
  const preview = within(await screen.findByRole("dialog", { name: "Which devices should stay?" }));
  await user.click(preview.getByRole("button", { name: "Cancel" }));
  expect(shelf.hub().hub).toBe(hub);
});
