import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { killGraceMs } from "../agent-process.ts";
import { finishWork } from "../server.ts";
import {
  connect,
  dataDir,
  home,
  isRunning,
  start,
  stop,
  useSessionServers,
  waitUntilGone,
} from "../test-session-server.ts";
import { withTimeout } from "../test-support.ts";
import { base64, speech, until } from "./dictate-support.ts";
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

async function record(answer: string) {
  placeTestModels(dataDir);
  const server = await start("titles-" + answer);
  const client = await connect();
  await client.client.call("dictation.configure", { cleanUp: true });
  await client.client.call("dictation.addTerm", {
    project: null,
    term: "Vite",
    heardAs: ["private-list-marker"],
  });
  const { dictation } = await client.client.call("dictation.begin", { agent: "fake" });
  await client.client.call("dictation.audio", { dictation, seq: 0, pcm: base64(speech(500)) });
  await client.client.call("dictation.finish", { dictation });
  return { server, client };
}

test.each(["SIGTERM", "SIGKILL"] as const)(
  "a clean-up interrupted by %s leaves no child, folder or replay",
  async (signal) => {
    const { server, client } = await record("hang");
    await until(() => expect(calls()).toHaveLength(1));
    const [call] = calls();
    expect(isRunning(call.pid)).toBe(true);
    expect(client.events.some((event) => event.name === "dictation.text")).toBe(true);
    if (signal === "SIGTERM") {
      await withTimeout(stop(server), 5000, "server stop");
      expect(isRunning(call.pid)).toBe(false);
      expect(existsSync(call.folder)).toBe(false);
    } else {
      server.child.kill(signal);
      await server.exited;
    }
    const restarted = await start("titles-hang");
    await waitUntilGone(call.pid);
    expect(existsSync(call.folder)).toBe(false);
    const next = await connect();
    const state = await next.client.call("dictation.subscribe", {});
    expect(state).toMatchObject({ dictating: false, cleanUp: true });
    await stop(restarted);
    expect(calls()).toHaveLength(1);
  },
  30000,
);

test.each(["swap", "reply", "failure"])(
  "a %s leaves no dictated text, answer or instructions in logs or reports",
  async (answer) => {
    const { server, client } = await record(answer);
    await client.waitForEvent((event) => event.name === "dictation.ended", 10000);
    expect(client.events.filter((event) => event.name === "dictation.revised")).toHaveLength(
      answer === "swap" ? 1 : 0,
    );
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
  },
  30000,
);
