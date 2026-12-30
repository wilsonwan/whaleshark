import { screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { renderApp } from "../test/app";
import { openConnections } from "../test/connection-notice";
import { fakeMachines, forgeId, localSummary, sshState, sshSummary } from "../test/machines";
import { connectedState, fakeServer, sourceOf } from "../test/server";

const keysOnly = sshState(forgeId, {
  state: "needs-person",
  reason: "auth",
  message: "ada@forge: Permission denied (publickey).",
  keysOnly: true,
});

async function renderRow(command?: string | null, state = keysOnly) {
  const machines = fakeMachines([
    localSummary(connectedState(1)),
    sshSummary(forgeId, "Forge", state),
  ]);
  const keyCommand = vi.fn(async () => command);
  const fake = fakeServer(connectedState(1));
  const { user } = renderApp({
    source: sourceOf(fake),
    desktop: {
      server: fake.server,
      machines: { ...machines.part, ...(command !== undefined && { keyCommand }) },
    },
  });
  openConnections();
  const row = within(await screen.findByRole("group", { name: "Forge" }));
  return { row, user, machines, keyCommand };
}

test("a computer that takes keys only has the line to run there and Try again", async () => {
  const { row, user, machines, keyCommand } = await renderRow("add the key");
  expect(await row.findByText("add the key")).toBeTruthy();
  expect(keyCommand).toHaveBeenCalledWith(forgeId);
  expect(row.getByText("Does not know this computer yet")).toBeTruthy();
  expect(row.getByText("Run this in a terminal on Forge, then try again.")).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Copy" }));
  expect(await navigator.clipboard.readText()).toBe("add the key");
  await user.click(row.getByRole("button", { name: "Try again" }));
  expect(machines.mocks.retry).toHaveBeenCalledExactlyOnceWith(forgeId);
});

test("without a key here, the line makes one", async () => {
  const { row } = await renderRow(null);
  expect(await row.findByText("ssh-keygen -t ed25519")).toBeTruthy();
  expect(row.getByText(/^This computer has no key yet\./)).toBeTruthy();
});

test("confirmed loss of access keeps the saved computer and explains how to connect again", async () => {
  const { row, user, machines } = await renderRow(
    "add the key",
    sshState(forgeId, {
      state: "needs-person",
      reason: "auth",
      pairingEnded: true,
      message: "Pair again to restore access.",
    }),
  );
  expect(row.getByText("Pairing ended")).toBeTruthy();
  expect(row.getByText(/Pair again to restore access/)).toBeTruthy();
  expect(await row.findByText(/To add access by hand/)).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Try again" }));
  expect(machines.mocks.retry).toHaveBeenCalledWith(forgeId);
  expect(machines.mocks.remove).not.toHaveBeenCalled();
});

test("an older desktop app has only the words and the button", async () => {
  const { row } = await renderRow();
  expect(row.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(row.queryByRole("button", { name: "Copy" })).toBeNull();
});
