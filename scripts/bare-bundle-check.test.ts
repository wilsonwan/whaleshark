import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  bareImages,
  bareScript,
  checkBareBundle,
  containerArguments,
  containerProgram,
} from "./bare-bundle-check.ts";

let root: string;
let program: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-bare-"));
  program = join(root, "docker");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function standIn(body: string): void {
  writeFileSync(program, `#!/bin/sh\necho "$*" | head -n 1 >> "${root}/calls"\n${body}\n`);
  chmodSync(program, 0o755);
}

test("the bundle is mounted read-only in every bare system, without a network", async () => {
  standIn("exit 0");
  const lines: string[] = [];
  await checkBareBundle("/bundle", (line) => lines.push(line), program);
  expect(lines).toHaveLength(bareImages.length);
  const calls = readFileSync(join(root, "calls"), "utf8");
  for (const image of bareImages) {
    expect(calls).toContain(`pull --quiet ${image}`);
    expect(containerArguments("/bundle", image)).toEqual(
      expect.arrayContaining(["--network=none", "--volume=/bundle:/server:ro", image, bareScript]),
    );
  }
});

test("a system in which the server does not start is named with what it printed", async () => {
  standIn('[ "$1" = pull ] || { echo "libatomic.so.1: cannot open" >&2; exit 127; }');
  await expect(checkBareBundle("/bundle", () => {}, program)).rejects.toThrow(
    `The server does not start in ${bareImages[0]}: libatomic.so.1: cannot open`,
  );
});

test("Docker is preferred, Podman will do, and neither is an error", () => {
  expect(containerProgram(() => true)).toBe("docker");
  expect(containerProgram((name) => name === "podman")).toBe("podman");
  expect(() => containerProgram(() => false)).toThrow("needs Docker or Podman");
});

test("the script for the container is valid for sh", () => {
  expect(() => execFileSync("sh", ["-n", "-c", bareScript])).not.toThrow();
});
