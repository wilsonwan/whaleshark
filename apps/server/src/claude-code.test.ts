import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import type { AdapterOpenOptions } from "./adapter.ts";
import {
  claudeCodeAdapter,
  installedClaudeCode,
  readSignedIn,
  StreamBatch,
  untrustedText,
} from "./claude-code.ts";
import { entryText, maxEntryTextBytes } from "./raw-log.ts";

let root: string;
let onPath: string;
let home: string;
let native: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-claude-"));
  onPath = join(root, "bin");
  home = join(root, "home");
  native = join(home, ".local", "bin");
  mkdirSync(onPath);
  mkdirSync(native, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(folder: string): string {
  const path = join(folder, "claude");
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
}

describe("installedClaudeCode", () => {
  test("a program on the PATH is found", () => {
    const path = install(onPath);
    expect(installedClaudeCode({ PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program only in ~/.local/bin is found, though the PATH does not hold it", () => {
    const path = install(native);
    expect(installedClaudeCode({ PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
    expect(installedClaudeCode({ HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program in neither place is not found", () => {
    expect(installedClaudeCode({ PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a program on the PATH comes before one in ~/.local/bin", () => {
    install(native);
    const path = install(onPath);
    expect(installedClaudeCode({ PATH: onPath, HOME: home })?.command).toBe(path);
  });
});

describe("the modes and the trust", () => {
  test("the adapter offers full access only, enforced by the agent", () => {
    expect(claudeCodeAdapter({ locate: () => undefined }).permissionModes).toEqual([
      { mode: "full-access", enforcedBy: "agent" },
    ]);
  });

  test("an adapter opened in a project that is not trusted rejects with its text, before it looks for the program", async () => {
    const located: string[] = [];
    const adapter = claudeCodeAdapter({
      locate: () => {
        located.push("located");
        return undefined;
      },
    });
    const options = {
      sessionId: "s1",
      folder: root,
      mode: "full-access",
      trusted: false,
      env: { PATH: onPath },
    } as unknown as AdapterOpenOptions;
    await expect(adapter.open(options)).rejects.toThrow(untrustedText);
    expect(located).toEqual([]);
    await expect(adapter.open({ ...options, trusted: true })).rejects.toThrow(
      "Claude Code is not installed",
    );
    expect(located).toEqual(["located"]);
  });
});

describe("StreamBatch", () => {
  test("lines of characters outside the BMP go in several entries, each of which the raw log keeps whole", () => {
    const entries: string[] = [];
    const batch = new StreamBatch((text) => entries.push(text));
    const line = JSON.stringify({ type: "stream_event", text: "\u{1F600}".repeat(500) });
    for (let index = 0; index < 200; index++) expect(batch.add(line)).toBe(true);
    batch.flush();
    expect(entries.length).toBeGreaterThan(1);
    for (const entry of entries) expect(entryText(entry)).toBe(entry);
    expect(entries.flatMap((entry) => JSON.parse(entry) as unknown[])).toHaveLength(200);
  });

  test("a line too long for an entry of its own is refused, and one that fits is taken", () => {
    const entries: string[] = [];
    const batch = new StreamBatch((text) => entries.push(text));
    expect(batch.add(`"${"x".repeat(maxEntryTextBytes / 3)}"`)).toBe(false);
    expect(batch.add(`"${"x".repeat(maxEntryTextBytes / 4)}"`)).toBe(true);
    batch.flush();
    expect(entries).toHaveLength(1);
    expect(entryText(entries[0]!)).toBe(entries[0]);
  });
});

describe("readSignedIn", () => {
  test("a boolean loggedIn is the answer", () => {
    expect(readSignedIn('{"loggedIn":true}')).toBe(true);
    expect(readSignedIn('{"loggedIn":false}')).toBe(false);
  });

  test.each(["{}", '{"loggedIn":"yes"}', '{"loggedIn":0}', "null", "[]", "not json"])(
    "%s is unknown",
    (output) => {
      expect(readSignedIn(output)).toBeUndefined();
    },
  );
});
