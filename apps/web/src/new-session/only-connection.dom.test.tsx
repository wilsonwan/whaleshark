import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { showView } from "../history";
import type { MachineSummary } from "../machines";
import { createWorkspace, renderApp } from "../test/app";
import { fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { connectedState, fakeServer, onLocal } from "../test/server";

beforeEach(() => localStorage.clear());

const office = () => sshSummary(forgeId, "office");
const laptop = () => sshSummary("laptop", "laptop");

function open(first: MachineSummary[], localServer = false) {
  const fake = fakeMachines(first);
  fake.part.server = (id) =>
    fakeServer(first.find((machine) => machine.id === id)?.state ?? connectedState(1)).server;
  const desktop = {
    machines: fake.part,
    server: fakeServer(connectedState(1)).server,
    localServer,
  };
  renderApp({ workspace: createWorkspace(desktop), desktop });
  act(() => showView({ kind: "new" }));
  return (...machines: MachineSummary[]) => act(async () => fake.set(machines));
}

const chosen = (text: string) =>
  waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Connection" }).textContent).toContain(text),
  );

test("the only connection is chosen for a new session, however it came, and stays when more come", async () => {
  const now = open([]);
  await now(office());
  await chosen("office");
  await now(office(), laptop());
  await chosen("office");
  await now(laptop());
  await chosen("laptop");
});

test("of two connections the person chooses", async () => {
  const now = open([]);
  await now(office(), laptop());
  await chosen("Choose a connection");
});

test("a computer without Linux is no connection to choose", async () => {
  const here = localSummary({
    state: "not-installed",
    reason: "no-linux",
    ...onLocal,
  });
  const now = open([here], true);
  await now(here, office());
  await chosen("office");
});
