import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { KnownItem } from "@whaleshark/protocol";
import { antigravity } from "./antigravity.ts";
import { copilot } from "./copilot.ts";
import { acpTest } from "./test-acp-hooks.ts";
import { dataDir, folder, home, isRunning, start, sleep } from "./test-session-server.ts";
import type { ServerProcess } from "./test-support.ts";

export const hookSets = [antigravity, acpTest, copilot] as const;

export function begin(setup = "acp", env: Record<string, string> = {}): Promise<ServerProcess> {
  return start(setup, { WHALESHARK_TERMINAL_HOST: "detached", ...env });
}

export function chooseStartScript(name: string): void {
  writeFileSync(join(folder, "stand-in-script"), name);
}

export function releaseStartScript(): void {
  writeFileSync(join(folder, "release"), "");
}

export function standInSessions(): string[] {
  try {
    return readdirSync(join(home, ".acp-stand-in")).sort();
  } catch {
    return [];
  }
}

export function rawEntries(session: string): string[] {
  const text = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  const entries: string[] = [];
  for (const line of text.split("\n")) {
    const prefix = / (\S+) /.exec(line);
    if (prefix?.[1] === session)
      entries.push(line.slice(line.indexOf(session) + session.length + 1));
  }
  return entries;
}

export function sentMethods(session: string): string[] {
  return rawEntries(session).flatMap((entry) => {
    const prefix = "to the agent: ";
    if (!entry.startsWith(prefix)) return [];
    const message = JSON.parse(entry.slice(prefix.length)) as { method?: string };
    return message.method === undefined ? [] : [message.method];
  });
}

export function storedReference(session: string): string | null {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    const row = db
      .prepare("SELECT agent_reference AS reference FROM sessions WHERE id = ?")
      .get(session);
    if (row === undefined) throw new Error(`No session ${session}`);
    return row.reference === null ? null : String(row.reference);
  } finally {
    db.close();
  }
}

export function agentText(item: KnownItem | undefined): string {
  if (item?.kind !== "agent") throw new Error("expected a message of the agent");
  return item.text;
}

export function lastAgentText(items: KnownItem[]): string {
  return agentText(items.filter((item) => item.kind === "agent").at(-1));
}

export async function waitForExit(server: ServerProcess, session: string): Promise<void> {
  await server.waitForLog(
    new RegExp(`^The agent process \\d+ of session ${session} ended with`, "m"),
  );
}

export function groupRunning(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return isRunning(pid);
  }
}

export async function waitUntilGroupGone(pid: number, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (groupRunning(pid)) {
    if (Date.now() - start > timeoutMs)
      throw new Error(`The process group ${pid} is still running`);
    await sleep(20);
  }
}
