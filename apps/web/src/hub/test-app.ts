import { act, screen, within } from "@testing-library/react";
import { onTestFinished } from "vite-plus/test";
import { ownKept } from "../saved-settings";
import type { SessionSource } from "../sessions";
import type { SettingsPage } from "../shell";
import { createWorkspace, openSettings, renderApp } from "../test/app";
import { fakeMachines } from "../test/machines";
import { flush } from "../test/server";
import { testComputer, wayTo, type Computer } from "./test-hub";

/** The app with its connections, on a page of the settings. */
export async function openPage(
  id: SettingsPage,
  title: string,
  names: readonly string[],
  prepare: (computers: Computer[]) => void = () => {},
) {
  const app = openApp(names, prepare);
  await act(async () => openSettings(id));
  const page = within(await screen.findByRole("dialog", { name: title }));
  await act(flush);
  return { ...app, page };
}

/** The app with its connections to these computers, and with its own sessions unless some are given. */
export function openApp(
  names: readonly string[],
  prepare: (computers: Computer[]) => void = () => {},
  source?: SessionSource,
) {
  const computers = names.map((name, index) => testComputer(index + 1, name));
  prepare(computers);
  const machines = fakeMachines(computers.map((one) => one.summary()));
  const list = () => machines.set(computers.map((one) => one.summary()));
  const part = {
    ...machines.part,
    server: (id: string) => computers.find(({ connection }) => connection === id)!.server,
    trustedWay: async (id: string) =>
      wayTo(computers.findIndex(({ connection }) => connection === id) + 1),
  };
  onTestFinished(
    ownKept.onChange(() => {
      const hub = (ownKept.get("hub.computer")?.value ?? null) as string | null;
      for (const one of computers) one.hears(hub);
    }),
  );
  const workspace = createWorkspace({
    server: part.server(computers[0]!.connection),
    machines: part,
  });
  const { user } = renderApp({
    workspace,
    desktop: { machines: part },
    ...(source && { source }),
  });
  return { user, computers, list, workspace };
}
