import { join } from "node:path";
import type { Terminal } from "@whaleshark/protocol";
import { afterEach, beforeEach } from "vite-plus/test";
import { root, socketPath, start, useSessionServers } from "../test-session-server.ts";
import type { ServerProcess } from "../test-support.ts";
import { TerminalClient } from "./test-terminal-client.ts";
import { writeTestShell } from "./test-shell.ts";
import { killProcessesWith, processesWith, until } from "./test-terminals.ts";

export let shell: string;

const clients: TerminalClient[] = [];

function prepareShell() {
  shell = writeTestShell(join(root, "bin"));
}

/**
 * Registers the hooks of a file that starts servers with terminals: the session servers' folders,
 * the test shell, and after each test every process whose environment or command line holds the
 * test's folder ended, the terminal host and its shells included.
 */
export function useTerminalServers(): void {
  useSessionServers();
  beforeEach(prepareShell);
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    killProcessesWith(root);
    await until(() => processesWith(root).length === 0, "every process of the test to end");
  });
}

/** Starts a server through the test entry, with the test shell as its `SHELL`. */
export function startTerminalServer(env: Record<string, string> = {}): Promise<ServerProcess> {
  return start("sessions", { SHELL: shell, ...env });
}

export async function terminalClient(): Promise<TerminalClient> {
  const client = await TerminalClient.connect(socketPath);
  clients.push(client);
  return client;
}

export type Target = Terminal["target"];

export async function createTerminal(
  client: TerminalClient,
  target: Target,
  size = { cols: 80, rows: 24 },
): Promise<Terminal> {
  return (await client.client.call("terminals.create", { target, ...size })).terminal;
}

/** Attaches a transfer and waits for the shell's prompt on it. */
export async function attach(
  client: TerminalClient,
  terminal: string,
  transfer: number,
  text = "ws$ ",
): Promise<void> {
  await client.client.call("terminals.attach", { terminal, transfer });
  await client.waitForText(transfer, text);
}

export function input(client: TerminalClient, terminal: string, data: string): Promise<unknown> {
  return client.client.call("terminals.input", { terminal, data });
}

export async function addProject(client: TerminalClient, path: string): Promise<string> {
  const { id } = (await client.client.call("projects.add", { path })).project;
  await client.client.call("projects.setTrust", { project: id, trust: "trusted" });
  return id;
}
