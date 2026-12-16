import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { readState, type MachineState } from "../desktop/server";
import type { MachineSummary } from "../machines/interface";
import { createServerSource } from "../sessions/server-source";
import { renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer } from "../test/server";

const app = { version: "2.0.1" };
const local = "This server is newer than this app, so some things may be missing. Update this app.";

function dropped(connection: number, version = "2.1.0"): MachineState {
  return { ...connectedState(connection, version), dropped: true } as MachineState;
}

function start(list: MachineSummary[]) {
  const machines = fakeMachines(list);
  const fake = fakeServer(list[0]!.state);
  const { user } = renderApp({
    desktop: { app, server: fake.server, machines: machines.part },
    source: createServerSource(fake.server),
  });
  return { user, machines };
}

const notices = () => screen.queryAllByRole("region", { name: "Newer server" });

test("a connection that dropped what it cannot read shows one notice naming both versions", async () => {
  const { machines } = start([localSummary(connectedState(1, "2.1.0"))]);
  await act(async () => machines.set([localSummary(connectedState(1, "2.1.0"))]));
  expect(notices()).toEqual([]);
  await act(async () => machines.set([localSummary(dropped(1))]));
  await act(async () => machines.set([localSummary(dropped(1))]));
  expect(notices()).toHaveLength(1);
  const notice = within(notices()[0]!);
  expect(notice.getByText(local)).toBeTruthy();
  expect(notice.getByText("Server 2.1.0, app 2.0.1.")).toBeTruthy();
});

test("a dismissed notice stays away for that connection and comes back on the next one that drops something", async () => {
  const { user, machines } = start([localSummary(dropped(1))]);
  await act(async () => machines.set([localSummary(dropped(1))]));
  await user.click(within(notices()[0]!).getByRole("button", { name: "Dismiss" }));
  expect(notices()).toEqual([]);
  await act(async () => machines.set([localSummary(dropped(1))]));
  expect(notices()).toEqual([]);
  await act(async () => machines.set([localSummary(connectedState(2, "2.1.0"))]));
  expect(notices()).toEqual([]);
  await act(async () => machines.set([localSummary(dropped(2))]));
  expect(notices()).toHaveLength(1);
  expect(screen.getByText(local)).toBeTruthy();
});

test("a server on another connection is named in the notice", async () => {
  const list = [localSummary(), sshSummary(forgeId, "Forge", sshState(forgeId, dropped(4)))];
  const { machines } = start(list);
  await act(async () => machines.set(list));
  expect(notices()).toHaveLength(1);
  expect(
    screen.getByText(
      "The server on Forge is newer than this app, so some things may be missing. Update this app.",
    ),
  ).toBeTruthy();
});

test("a state from the bridge keeps the flag only when it is true", () => {
  expect(readState(dropped(1))).toMatchObject({ state: "connected", dropped: true });
  expect(readState(connectedState(1))).not.toHaveProperty("dropped");
  expect(readState({ ...connectedState(1), dropped: "yes" })).not.toHaveProperty("dropped");
});
