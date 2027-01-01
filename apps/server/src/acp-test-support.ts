import { plainText } from "./clean-text.ts";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";
import type { AgentAdapter, AdapterEvent, AdapterSession, AdapterTools } from "./adapter.ts";
import { acpAdapter, type AcpProgram } from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { formatVersion, type Version } from "./agent-versions.ts";
import type { Programs } from "./program.ts";
import { TestClock } from "./test-sessions.ts";
import { acpStandIn, acpVersions } from "./test-setups.ts";

export let root: string;
export let onPath: string;
export let home: string;
export let native: string;
export let project: string;

const sessions: AdapterSession[] = [];

/** Also gives each test of the file 30 seconds, as each starts a program. */
export function useAcpFolders(): void {
  vi.setConfig({ testTimeout: 30_000 });
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ws-acp-"));
    onPath = join(root, "bin");
    home = join(root, "home");
    native = join(home, ".local", "bin");
    project = join(root, "project");
    mkdirSync(onPath);
    mkdirSync(native, { recursive: true });
    mkdirSync(project);
  });

  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.close()));
    rmSync(root, { recursive: true, force: true });
  });
}

export function install(folder: string, file: string, body = "#!/bin/sh\n"): string {
  const path = join(folder, file);
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
}

export const minimumOf = (hooks: AcpHooks) =>
  formatVersion(
    (acpVersions as Readonly<Record<string, Version>>)[hooks.minimumVersion] as Version,
  );

export const env = () => ({ PATH: `${onPath}:${process.env.PATH ?? ""}`, HOME: home });

export interface Opened {
  session: AdapterSession;
  events: AdapterEvent[];
  logs: string[];
  drops: string[];
  raw: string[];
  clock: TestClock;
  folder: string;
}

export interface OpenOptions {
  system?: Programs;
  modelDefaultsFile?: string;
  mode?: "auto" | "accept-edits";
  model?: string;
  contextTier?: string;
  thinkingLevel?: string;
  tools?: AdapterTools;
  reference?: string;
  trusted?: boolean;
  program?: AcpProgram | undefined;
  clock?: TestClock;
  startScript?: string;
  hooks?: AcpHooks;
  folder?: string;
  onLog?: (line: string) => void;
}

export async function openWith(
  hooks: AcpHooks,
  options: OpenOptions = {},
): Promise<Opened & { adapter: AgentAdapter }> {
  const clock = options.clock ?? new TestClock();
  const program = "program" in options ? options.program : acpStandIn();
  const adapter = acpAdapter(hooks, {
    locate: () => program,
    clock,
    versions: acpVersions,
    system: options.system,
  });
  const folder = options.folder ?? join(project, `s${sessions.length}`);
  mkdirSync(folder, { recursive: true });
  if (options.startScript !== undefined) {
    writeFileSync(join(folder, "stand-in-script"), options.startScript);
  }
  const events: AdapterEvent[] = [];
  const logs: string[] = [];
  const drops: string[] = [];
  const raw: string[] = [];
  const session = await adapter.open({
    clean: plainText,
    sessionId: `s${sessions.length}`,
    folder,
    mode: options.mode ?? (hooks.opening ? "auto" : hooks.permissionOption ? "ask" : "full-access"),
    model: options.model ?? null,
    contextTier: options.contextTier,
    thinkingLevel: options.thinkingLevel ?? null,
    trusted: options.trusted ?? true,
    tools: options.tools,
    reference: options.reference,
    modelDefaultsFile: options.modelDefaultsFile,
    report: (event) => events.push(event),
    drop: (reason) => drops.push(reason),
    rawLog: (text) => raw.push(text),
    log: (line) => {
      logs.push(line);
      options.onLog?.(line);
    },
    env: options.system?.windows
      ? { SystemRoot: "C:\\Windows" }
      : { PATH: process.env.PATH ?? "", HOME: home },
    processes: { add: () => {}, remove: () => {} },
  });
  sessions.push(session);
  return { adapter, session, events, logs, drops, raw, clock, folder };
}

export const wait = { timeout: 20_000, interval: 2 };

export function turnEnd(run: Opened, since = 0) {
  return vi.waitFor(() => {
    const found = run.events.slice(since).find((event) => event.type === "turn-ended");
    expect(found).toBeDefined();
    return found as AdapterEvent;
  }, wait);
}

export const agentTexts = (run: Opened) =>
  run.events.flatMap((event) =>
    event.type === "item-added" && event.content.kind === "agent"
      ? [String(event.content.text)]
      : [],
  );

export function failure(run: Opened, text: string) {
  return Promise.resolve(run.session.startTurn(text, [])).then(
    () => undefined,
    (error: unknown) => (error as Error).message,
  );
}

export const sent = (run: Opened, method: string) =>
  run.raw.filter(
    (entry) => entry.startsWith("to the agent: ") && entry.includes(`"method":"${method}"`),
  );

export const turnEnds = (run: Opened) => run.events.filter((event) => event.type === "turn-ended");

export const exits = (run: Opened) => run.events.filter((event) => event.type === "exited");

export const itemsOf = (run: Opened, kind: string) =>
  run.events.flatMap((event) =>
    event.type === "item-added" && event.content.kind === kind ? [event.content] : [],
  );
