import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { FakePlatform, pixel } from "../devices/test-platform.ts";
import { change, fullPicture } from "../recordings/test-mp4.ts";
import { ToolCalls } from "./calls.ts";
import { recordTools } from "./record-tools.ts";
import { tick } from "./test-secrets.ts";
import { setup as setupSessions } from "./test-session-tools.ts";

async function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-record-tools-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const devices = new FakePlatform();
  const s = setupSessions({ mode: "ask", devices, dataDir });
  const recordings = s.optionsForTools.recordings!();
  onTestFinished(() => recordings.close());
  s.sessions.send({ session: s.caller, text: "Show it" });
  await tick();
  const picture = (bytes: Buffer, isFull: boolean) =>
    devices.running[0]!.sink.picture({ isFull, isImage: false, time: s.clock.now() >>> 0, bytes });
  const begin = async () => {
    const started = s.result("record_start", {});
    await tick();
    devices.running[0]!.sink.size({ width: 576, height: 1280 });
    picture(fullPicture(), true);
    return started;
  };
  const pass = async (ms: number) => {
    await tick();
    s.clock.advance(ms);
    await tick();
  };
  return { ...s, devices, recordings, picture, begin, pass };
}

test("an agent records a device without a question, and says what it does", async () => {
  const s = await setup();
  expect(await s.begin()).toEqual({ device: pixel.id, recording: "runs" });
  await s.pass(500);
  const said = s.result("record_say", { text: "I press Connect a phone." });
  await s.pass(800);
  expect(await said).toEqual({ at: 0.5, takes: 2 });
  s.picture(change(), false);
  const stopping = s.result<{ recording: string }>("record_stop", {});
  await s.pass(1_200);
  const stopped = await stopping;
  expect(stopped).toEqual({
    recording: expect.any(String),
    seconds: 2.5,
    sentences: 1,
    megabytes: 0,
  });
  expect(s.recordings.take(s.caller, stopped.recording)?.sentences).toEqual([
    { at: 500, text: "I press Connect a phone." },
  ]);
  expect(s.logs.join("\n")).toContain("record_say, ok");
  expect(s.logs.join("\n")).not.toContain("Connect");
});

test("a secret is not said", async () => {
  const s = await setup();
  await s.begin();
  const calls = new ToolCalls({ ...s.optionsForTools, log: () => {} });
  const said = calls.call(s.grant(s.caller), {
    name: "record_say",
    args: { text: "The key is hunter2." },
    signal: new AbortController().signal,
    scrubGrant: (text) => text.replaceAll("hunter2", "[secret]"),
    load: () => {},
  });
  await s.pass(800);
  await said;
  const stopping = s.result<{ recording: string }>("record_stop", {});
  await s.pass(2_000);
  const { recording } = await stopping;
  expect(s.recordings.take(s.caller, recording)?.sentences[0]?.text).toBe("The key is [secret].");
});

test("the tools say what is wrong", async () => {
  const s = await setup();
  for (const [name, input] of [
    ["record_say", { text: "Hello." }],
    ["record_stop", {}],
  ] as const)
    expect(await s.call(name, input)).toEqual({
      error: "failed: No recording runs. Begin one with record_start.",
    });
  expect(await s.call("record_say", { text: "Two\nlines" })).toMatchObject({
    error: expect.stringContaining("does not fit"),
  });
  expect(await s.call("record_start", { device: "none" })).toMatchObject({
    error: "failed: No device has that id. See device_list.",
  });
});

test("a recording ends with the turn, and the next call says so", async () => {
  const s = await setup();
  await s.begin();
  await s.pass(1_000);
  s.agent.report({ type: "turn-ended", outcome: "done" });
  await s.pass(100);
  s.sessions.send({ session: s.caller, text: "Go on" });
  await s.pass(100);
  expect(await s.call("record_say", { text: "Hello." })).toMatchObject({
    error: expect.stringContaining("ended by itself"),
  });
  expect(await s.result("record_stop", {})).toMatchObject({
    seconds: 1,
    note: "It ended with your turn.",
  });
});

test("none of them is listed from the start or asks the person", () => {
  expect(recordTools.map(({ area, core, askFirst }) => [area, core, askFirst])).toEqual(
    recordTools.map(() => ["proof", false, false]),
  );
});
