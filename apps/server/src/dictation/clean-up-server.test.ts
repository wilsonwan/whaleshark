import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { killGraceMs } from "../agent-process.ts";
import { finishWork } from "../server.ts";
import { connect, dataDir, home, start, stop, useSessionServers } from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { base64, speech } from "./dictate-support.ts";
import { placeTestModels } from "./test-dictation.ts";

useSessionServers();

test("the two-second process grace fits inside the 3.5-second stop budget", async () => {
  expect(killGraceMs).toBe(2000);
  vi.useFakeTimers();
  try {
    const stopped = vi.fn();
    const stop = finishWork([() => new Promise<void>(() => {})]).then(stopped);
    await vi.advanceTimersByTimeAsync(3499);
    expect(stopped).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stopped).toHaveBeenCalledOnce();
    await stop;
  } finally {
    vi.useRealTimers();
  }
});

function calls() {
  const path = join(home, "title-calls");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { pid: number; folder: string })
    : [];
}

async function dictate(client: ProtocolClient) {
  const { dictation } = await client.client.call("dictation.begin", { agent: "fake" });
  await client.client.call("dictation.audio", { dictation, seq: 0, pcm: base64(speech(500)) });
  await client.client.call("dictation.finish", { dictation });
}

test("a failed clean-up leaves no dictated text, answer or instructions in logs or reports", async () => {
  placeTestModels(dataDir);
  const server = await start("titles-failure");
  const client = await connect();
  await client.client.call("dictation.configure", { cleanUp: true });
  await client.client.call("dictation.addTerm", {
    project: null,
    term: "Vite",
    heardAs: ["private-list-marker"],
  });
  await dictate(client);
  await client.waitForEvent((event) => event.name === "dictation.ended", 10000);
  expect(client.events.filter((event) => event.name === "dictation.revised")).toEqual([]);
  await stop(server);
  expect(calls()).toHaveLength(1);
  const logs = [server.stdout(), server.stderr(), JSON.stringify(calls())];
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    if (file.isFile() && /log|raw/.test(file.name))
      logs.push(readFileSync(join(file.parentPath, file.name), "utf8"));
  }
  expect(logs.join("\n")).not.toMatch(
    /vight|Vite|private-list-marker|private-failure-marker|Sure,|misheard/,
  );
}, 30000);
