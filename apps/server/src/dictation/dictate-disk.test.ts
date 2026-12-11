import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  connect,
  dataDir,
  home,
  root,
  start,
  stop,
  useSessionServers,
} from "../test-session-server.ts";
import { speech } from "./dictate-support.ts";
import { placeTestModels } from "./test-dictation.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

/** The bytes of a signature, and its base64 as it reads at each of the three byte alignments. */
function needles(signature: Buffer): Buffer[] {
  const variants = [0, 1, 2].map((offset) =>
    Buffer.concat([Buffer.alloc(offset), signature])
      .toString("base64")
      .slice(4, -4),
  );
  return [signature, ...variants.map((text) => Buffer.from(text))];
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.isFile() ? [path] : [];
  });
}

/** The files of `folders`, and the texts in `texts`, that hold one of the needles. */
function leaks(folders: string[], texts: string[], signature: Buffer): string[] {
  const found = needles(signature);
  const holds = (content: Buffer) => found.some((needle) => content.includes(needle));
  return [
    ...folders.flatMap(filesUnder).filter((path) => holds(readFileSync(path))),
    ...texts.flatMap((text, index) => (holds(Buffer.from(text)) ? [`output ${index}`] : [])),
  ];
}

describe("the scan for a signature", () => {
  test("finds it raw and in base64 at each alignment, in files and in output", () => {
    const folder = mkdtempSync(join(tmpdir(), "ws-scan-"));
    try {
      const signature = randomBytes(4096);
      expect(leaks([folder], [], signature)).toEqual([]);
      const variants = needles(signature);
      variants.forEach((needle, index) =>
        writeFileSync(join(folder, `file-${index}`), Buffer.concat([Buffer.from("abc"), needle])),
      );
      expect(leaks([folder], [], signature)).toHaveLength(variants.length);
      expect(leaks([], [`before ${signature.toString("latin1")}`], signature)).toEqual([]);
      expect(leaks([], [`before ${variants[2]?.toString()}`], signature)).toEqual(["output 0"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("audio never touches disk", () => {
  test("20 s of audio with a signature leave it in no file of the data folder, the home or the temporary folder, nor in the server's output", async () => {
    const temporary = join(root, "tmp");
    mkdirSync(temporary, { mode: 0o700 });
    placeTestModels(dataDir);
    const server = await start("dictation", { TMPDIR: temporary });
    const client = await connect();
    await client.client.call("dictation.configure", { model: "live", device: "cpu" });
    const { dictation } = await client.client.call("dictation.begin", {});
    const signature = randomBytes(4096);
    const audio = speech(20_000);
    audio.set(
      new Int16Array(signature.buffer.slice(signature.byteOffset, signature.byteOffset + 4096)),
      32_000,
    );
    for (let from = 0, seq = 0; from < audio.length; from += 3200, seq++) {
      const chunk = audio.subarray(from, from + 3200);
      const pcm = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("base64");
      await client.client.call("dictation.audio", { dictation, seq, pcm });
    }
    await client.client.call("dictation.finish", { dictation });
    await client.waitForEvent(
      (event) => event.name === "dictation.ended" && event.data.dictation === dictation,
      30_000,
    );
    const texts = client.events.flatMap((event) =>
      event.name === "dictation.text" ? [event] : [],
    );
    expect(texts.length).toBeGreaterThan(0);
    await stop(server);
    expect(
      leaks([dataDir, home, temporary], [server.stdout(), server.stderr()], signature),
    ).toEqual([]);
  });
});
