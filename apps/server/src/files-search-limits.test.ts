import { spawnSync } from "node:child_process";
import { describe, expect, test, vi } from "vite-plus/test";
import { useHarness, type Harness } from "./files-test-support.ts";
import { maxSearchOutputBytes } from "./files-search.ts";

vi.setConfig({ testTimeout: 300_000 });

const harness = useHarness();

const mib = 1024 * 1024;

const sixByteJsonControls = [1, 2, 3, 4, 5, 6, 7, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25];

function controls(length: number): string {
  return Array.from({ length }, (_, index) =>
    String.fromCharCode(sixByteJsonControls[index % sixByteJsonControls.length]!),
  ).join("");
}

function runScriptOnStdin(folder: string, script: string): void {
  const run = spawnSync("sh", ["-e"], { cwd: folder, input: script, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`The script failed: ${run.stderr}`);
}

const partLength = 255;
const folderDepth = 15;
const longestPathLength = folderDepth * (partLength + 1) + partLength;

// Linux refuses a path of 4,096 bytes or more in one call, so the script walks down.
function deep(h: Harness, inside: string): void {
  runScriptOnStdin(
    h.project,
    `part='${controls(partLength)}'
for level in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do mkdir "$part"; cd "$part"; done
${inside}
`,
  );
}

describe("the limit of 16 MiB of Git's output", () => {
  test("a small file with a long path and many short lines is read up to 16 MiB, no further", async () => {
    const h = harness();
    deep(
      h,
      `name='${controls(partLength)}'
i=0
while [ $i -lt 20000 ]; do echo needle; i=$((i + 1)); done > "$name"`,
    );
    const found = await h.search("needle");
    expect(maxSearchOutputBytes).toBe(16 * mib);
    const recordSize = (line: number) =>
      longestPathLength + String(line).length + 5 + "needle".length;
    let read = 0;
    let records = 0;
    while (read + recordSize(records + 1) <= maxSearchOutputBytes) {
      read += recordSize(records + 1);
      records++;
    }
    expect(records).toBeGreaterThan(3000);
    expect(found.files).toHaveLength(1);
    expect(found.files[0]!.lines).toHaveLength(100);
    expect(Math.abs(found.files[0]!.more + 100 - records)).toBeLessThanOrEqual(1);
    expect(found.complete).toBe(false);
  });
});
