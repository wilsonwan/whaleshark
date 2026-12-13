import { usageOf } from "./usage";
import type { AgentLimits } from "@whaleshark/protocol";
import { fakeMachines, localSummary, sshSummary } from "../test/machines";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { createAgentSource, deferred } from "../test/agents";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { currentView, getHistory } from "../history/history";
import { createWorkspace } from "../machines/workspace";
import { failed, type Outcome } from "../sessions/project-actions";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";

const build = "000000000001";
const offline = "000000000002";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const region = (name: string) => within(screen.getByRole("region", { name }));

async function setup() {
  const workspace = createWorkspace({});
  const app = renderApp({ workspace });
  await screen.findByRole("button", { name: "Machines: all, 2 connected of 3" });
  const machine = workspace.source.forMachine!;
  const choose = (id: string | null) =>
    act(async () => {
      workspace.store.desktop.choose(id);
    });
  return {
    ...app,
    workspace,
    local: machine("local"),
    remote: machine(build),
    down: machine(offline),
    choose,
  };
}

test("All machines isolates old and unreachable servers and routes refresh, spend and session opening by machine", async () => {
  const { local, remote, down, user } = await setup();
  const here = vi
    .spyOn(local, "usageLimits")
    .mockResolvedValueOnce(failed("Old", "unknown_method"));
  const there = vi.spyOn(remote, "usageLimits");
  const unavailable = vi.spyOn(down, "usageLimits");
  const localSpend = vi.spyOn(local, "spendReset");
  const remoteSpend = vi.spyOn(remote, "spendReset");
  await act(async () => openSettings("usage"));
  expect(
    region("This computer").getByText("This machine's server is too old for plan limits"),
  ).toBeTruthy();
  expect(region("vps-eu").getByText("Reconnecting")).toBeTruthy();
  expect(
    region("build-linux").getByRole("progressbar", { name: /build-linux, Sample agent, Session/ }),
  ).toBeTruthy();
  expect(screen.getByText("Choose a machine to change these settings.")).toBeTruthy();
  expect(screen.queryAllByRole("switch")).toHaveLength(0);
  expect(region("Stopped sessions").getByText("Sample agent · build-linux")).toBeTruthy();
  expect(region("Stopped sessions").getByText(/Reset time not known/)).toBeTruthy();
  await user.click(button("Refresh usage"));
  expect(here.mock.calls).toEqual([[{}], [{ refresh: true }]]);
  expect(there.mock.calls).toEqual(here.mock.calls);
  expect(unavailable).not.toHaveBeenCalled();
  await user.click(
    region("Stopped sessions").getByRole("button", { name: /Use banked reset.*build-linux/ }),
  );
  expect(
    screen.getByText(
      "Spend one banked reset of Sample agent on build-linux? This cannot be undone.",
    ),
  ).toBeTruthy();
  await user.click(button("Spend"));
  expect(remoteSpend).toHaveBeenCalledExactlyOnceWith({ agent: "sample-ready" });
  expect(localSpend).not.toHaveBeenCalled();
  expect(
    region("This computer").getByRole("button", { name: /Use banked reset \(2\)/ }),
  ).toBeTruthy();
  await user.click(button("Profile the sidebar render"));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: build + "/s17" });
  expect(screen.queryByRole("dialog", { name: "Usage" })).toBeNull();
});

test("a filter change retires the confirmation, routes only the chosen settings and leaves offline controls disabled", async () => {
  const { local, remote, down, user, choose } = await setup();
  const localSpend = vi.spyOn(local, "spendReset");
  const localWrite = vi.spyOn(local, "updateSettings");
  const remoteWrite = vi.spyOn(remote, "updateSettings");
  const offlineRead = vi.spyOn(down, "usageLimits");
  await act(async () => openSettings("usage"));
  await user.click(region("This computer").getByRole("button", { name: /Use banked reset/ }));
  expect(button("Spend")).toBeTruthy();
  await choose(build);
  expect(screen.queryByRole("button", { name: "Spend" })).toBeNull();
  expect(localSpend).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "This computer" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Benchmark Postgres pooler" })).toBeNull();
  const control = () => screen.getByRole("switch", { name: /Snooze/ });
  await user.click(control());
  expect(remoteWrite.mock.calls).toEqual([[{ snoozeUntilLimit: true }]]);
  await waitFor(() => expect(control().getAttribute("aria-checked")).toBe("true"));
  await choose(offline);
  for (const item of screen.getAllByRole("switch"))
    expect(item.hasAttribute("data-disabled")).toBe(true);
  expect(screen.queryByRole("region", { name: "Stopped sessions" })).toBeNull();
  expect(offlineRead).not.toHaveBeenCalled();
  expect(localWrite).not.toHaveBeenCalled();
});

test("a reconnect before the merged directory publishes cannot send a stale confirmation", async () => {
  const computer = localSummary();
  const machines = fakeMachines([computer]);
  const store = createMachinesStore(machines.part);
  const part = createAgentSource({ sessions: [] });
  const spend = vi.spyOn(part, "spendReset");
  const merged = mergedSource(store, () => part);
  const stop = store.start();
  try {
    await Promise.resolve();
    const source = merged.forMachine("local");
    part.reconnect();
    expect((await source.spendReset({ agent: "sample-ready" })).ok).toBe(false);
    expect(spend).not.toHaveBeenCalled();
  } finally {
    stop();
    merged.close();
  }
});

test("the current machine filter blocks a confirmation before the page rerenders", async () => {
  const { local, user, workspace } = await setup();
  const spend = vi.spyOn(local, "spendReset");
  await act(async () => openSettings("usage"));
  await user.click(region("This computer").getByRole("button", { name: /Use banked reset/ }));
  const confirm = button("Spend");
  await act(async () => {
    workspace.store.desktop.choose(build);
    expect(local.getState()?.filter).toBe(build);
    fireEvent.click(confirm);
  });
  expect(spend).not.toHaveBeenCalled();
});

test.each(["pending", "uncertain"])(
  "reactivating a machine preserves its %s spend and leaves other machines independent",
  async (state) => {
    const computer = localSummary();
    const machines = fakeMachines([computer]);
    const store = createMachinesStore(machines.part);
    const pending = deferred<Outcome<AgentLimits>>();
    const spend = vi.fn(() => pending.promise);
    const merged = mergedSource(store, () => ({
      ...createAgentSource({ sessions: [] }),
      spendReset: spend,
    }));
    const stop = store.start();
    try {
      await Promise.resolve();
      const { user, unmount } = renderApp({ source: merged.root });
      await act(async () => openSettings("usage"));
      await user.click(button(/Use banked reset/));
      await user.click(button("Spend"));
      expect(spend).toHaveBeenCalledTimes(1);
      if (state === "uncertain") await act(async () => pending.resolve(failed("Lost")));
      const first = merged.forMachine("local");
      await act(async () => machines.set([{ ...computer, active: false }]));
      await act(async () => machines.set([computer, sshSummary(build, "builder")]));
      expect(merged.forMachine("local")).not.toBe(first);
      expect(
        region("builder").getByRole<HTMLButtonElement>("button", { name: /Use banked reset/ })
          .disabled,
      ).toBe(false);
      expect(
        region("This computer").queryByRole("button", { name: /Use banked reset/ }),
      ).toBeNull();
      if (state === "pending") {
        expect(screen.getByText(/Spending a banked reset/)).toBeTruthy();
        await act(async () => pending.resolve(failed("Lost")));
      }
      expect(screen.getByText(/not known whether the reset was spent/)).toBeTruthy();
      expect(
        region("This computer").queryByRole("button", { name: /Use banked reset/ }),
      ).toBeNull();
      expect(spend).toHaveBeenCalledTimes(1);
      unmount();
    } finally {
      stop();
      merged.close();
    }
  },
);

test("a reconnect caught before dispatch leaves no uncertain spend", async () => {
  const machines = fakeMachines([localSummary()]);
  const store = createMachinesStore(machines.part);
  const part = createAgentSource({ sessions: [] });
  const spend = vi.spyOn(part, "spendReset");
  const merged = mergedSource(store, () => part);
  const stop = store.start();
  try {
    await Promise.resolve();
    const { user, unmount } = renderApp({ source: merged.root });
    await act(async () => openSettings("usage"));
    await user.click(button(/Use banked reset/));
    const confirm = button("Spend");
    await act(async () => {
      part.reconnect();
      fireEvent.click(confirm);
    });
    expect(spend).not.toHaveBeenCalled();
    expect(usageOf(merged.forMachine("local")).spends.size).toBe(0);
    expect(screen.queryByText(/not known whether the reset was spent/)).toBeNull();
    unmount();
  } finally {
    stop();
    merged.close();
  }
});
