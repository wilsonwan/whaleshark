import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maxProofSentences, maxProofVideoMs, type Device } from "@whaleshark/protocol";
import { expect, onTestFinished, test } from "vite-plus/test";
import { AgentDevices } from "../devices/agent-devices.ts";
import { Devices } from "../devices/devices.ts";
import { FakePlatform, phone, pixel, roomy } from "../devices/test-platform.ts";
import { TestClock } from "../test-sessions.ts";
import { Recordings, spokenMs, type RecordingsOptions } from "./recordings.ts";
import { change, fullPicture, readMp4 } from "./test-mp4.ts";

const settled = () => new Promise((resolve) => setImmediate(resolve));
const hour = 60 * 60_000;
const signal = new AbortController().signal;
const upright = { width: 576, height: 1280 };

function setup(options: Partial<RecordingsOptions> = {}, listed: Device[] = [pixel]) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-recordings-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const platform = new FakePlatform();
  platform.devices = listed;
  const clock = new TestClock();
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const devices = new Devices({ platform, clock, log, isWorking: () => true, ...roomy() });
  const agent = new AgentDevices({
    devices,
    clock,
    folder: async () => dataDir,
    computer: () => "office",
  });
  const make = () =>
    new Recordings({
      dataDir,
      uid: process.getuid?.() ?? 1000,
      devices: () => agent,
      clock,
      log,
      fail: (error) => {
        throw error;
      },
      ...options,
    });
  const recordings = make();
  onTestFinished(() => recordings.close());
  const show = (bytes: Buffer, isFull = false) =>
    platform.running
      .at(-1)!
      .sink.picture({ isFull, isImage: false, time: clock.now() >>> 0, bytes });
  const begin = async (session = "one", device?: string) => {
    const started = recordings.start(session, device, signal);
    await settled();
    platform.running.at(-1)!.sink.size(upright);
    show(fullPicture(), true);
    return started;
  };
  const pass = async (ms: number) => {
    clock.advance(ms);
    await settled();
  };
  const stop = async (session = "one") => {
    const stopped = recordings.stop(session, signal);
    await pass(800);
    return stopped;
  };
  const folder = join(dataDir, "recordings");
  const kept = () =>
    existsSync(folder)
      ? readdirSync(folder)
          .flatMap((name) =>
            readdirSync(join(folder, name)).map((file) => join(folder, name, file)),
          )
          .sort()
      : [];
  return {
    dataDir,
    platform,
    clock,
    logs,
    devices,
    recordings,
    make,
    show,
    begin,
    pass,
    stop,
    kept,
    folder,
  };
}

test("a recording is a private video with its sentences and a picture of its end", async () => {
  const h = setup();
  expect(await h.begin()).toEqual({ device: pixel, before: undefined });
  await h.pass(1_000);
  const said = h.recordings.say("one", "I press the red button.", signal);
  await h.pass(800);
  expect(await said).toEqual({ at: 1_000, takes: 2_000 });
  h.show(change());
  await h.pass(5_000);
  const { id, end, duration, sentences, size } = await h.stop();
  expect({ end, duration }).toEqual({ end: undefined, duration: 7_600 });
  expect(sentences).toEqual([{ at: 1_000, text: "I press the red button." }]);
  const taken = h.recordings.take("one", id)!;
  expect(taken).toMatchObject({ ...upright, size, duration, sentences });
  const video = readMp4(readFileSync(taken.file));
  expect(video.duration).toBe(7_600);
  expect(video.pictures.map(({ at }) => at)).toEqual([0, 1_800]);
  expect(readFileSync(taken.poster!).subarray(0, 3).toString("hex")).toBe("ffd8ff");
  expect(statSync(taken.file).size).toBe(size);
  for (const file of h.kept()) expect(statSync(file).mode & 0o777).toBe(0o600);
  for (const folder of [h.folder, join(h.folder, "one")])
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(h.logs).toEqual([`Recorded ${id} in session one, ${size} bytes, 7600 ms`]);
  expect(h.platform.running).toEqual([]);
  expect(h.platform.watchers).toBe(0);
});

test("only its own session takes it, until it is forgotten", async () => {
  const h = setup();
  await h.begin();
  const { id } = await h.stop();
  expect(h.recordings.take("two", id)).toBeUndefined();
  expect(h.recordings.take("two", `../one/${id}`)).toBeUndefined();
  h.recordings.forget("two", id);
  expect(h.make().take("one", id)).toBeDefined();
  h.recordings.forget("one", id);
  expect(h.recordings.take("one", id)).toBeUndefined();
  expect(h.kept()).toEqual([]);
});

test("sentences follow each other, and the end waits for the last one", async () => {
  const h = setup();
  await h.begin();
  const first = h.recordings.say("one", "one two three four five", signal);
  const second = h.recordings.say("one", "six", signal);
  const stopped = h.recordings.stop("one", signal);
  await h.pass(800);
  expect((await first).at).toBe(0);
  await h.pass(1_900);
  await h.pass(100);
  expect((await second).at).toBe(2_000);
  await h.pass(200);
  expect(await stopped).toMatchObject({ duration: 3_000, sentences: [{ at: 0 }, { at: 2_000 }] });
});

test("a sentence that was called off before it began is left out", async () => {
  const h = setup();
  await h.begin();
  const first = h.recordings.say("one", "one two three four five", signal);
  const call = new AbortController();
  const second = h.recordings.say("one", "six", call.signal);
  call.abort(new Error("Called off"));
  await expect(second).rejects.toThrow("Called off");
  await h.pass(2_000);
  await first;
  expect((await h.stop()).sentences).toHaveLength(1);
});

test("it ends by itself after 3 minutes, stays usable, and the next call says so", async () => {
  const h = setup();
  await h.begin();
  await expect(h.recordings.start("one", undefined, signal)).rejects.toThrow("runs already");
  await h.pass(maxProofVideoMs);
  expect(h.platform.running).toEqual([]);
  await expect(h.recordings.say("one", "Late", signal)).rejects.toThrow("ended by itself");
  const ended = await h.recordings.stop("one", signal);
  expect(ended).toMatchObject({ end: "time", duration: maxProofVideoMs });
  expect(h.recordings.take("one", ended.id)).toBeDefined();
  await expect(h.recordings.stop("one", signal)).rejects.toThrow("No recording runs");
});

test("a failed start leaves the recording that ended by itself available to stop", async () => {
  const h = setup();
  await h.begin();
  await h.pass(maxProofVideoMs);
  h.platform.devices = [];
  h.platform.tell();
  await expect(h.recordings.start("one", undefined, signal)).rejects.toThrow("No device is ready");
  const ended = await h.recordings.stop("one", signal);
  expect(ended).toMatchObject({ end: "time", duration: maxProofVideoMs });
  expect(h.recordings.take("one", ended.id)?.duration).toBe(maxProofVideoMs);
});

test("it ends before its file is too large, and a new one tells of it", async () => {
  const h = setup({ videoBytes: 4_000 });
  await h.begin();
  const large = Buffer.concat([change(), Buffer.alloc(1_000, 7)]);
  for (let index = 0; index < 5; index++) {
    await h.pass(100);
    if (h.platform.running.length) h.show(large);
  }
  const { before } = await h.begin();
  expect(before?.end).toBe("size");
  expect(before!.size).toBeLessThanOrEqual(4_000);
  expect(before!.size).toBeGreaterThan(2_000);
});

test("it ends with the turn, and when the device goes", async () => {
  const h = setup();
  await h.begin();
  await h.pass(500);
  h.recordings.turnEnded("one");
  expect(await h.recordings.stop("one", signal)).toMatchObject({ end: "turn", duration: 500 });
  await h.begin();
  await h.pass(700);
  h.platform.devices = [];
  h.platform.tell();
  expect(await h.recordings.stop("one", signal)).toMatchObject({ end: "device", duration: 700 });
});

test("a screen that turns goes on with its next full picture", async () => {
  const h = setup();
  await h.begin();
  await h.pass(1_000);
  h.platform.running[0]!.sink.size({ width: 1280, height: 576 });
  h.show(change(3));
  await h.pass(100);
  h.show(fullPicture(4), true);
  const { id } = await h.stop();
  const taken = h.recordings.take("one", id)!;
  expect(taken).toMatchObject(upright);
  expect(readMp4(readFileSync(taken.file)).pictures.map(({ at }) => at)).toEqual([0, 1_100]);
});

test("a low picture takes the place of a high one that fails", async () => {
  const h = setup();
  const started = h.recordings.start("one", undefined, signal);
  await settled();
  for (let index = 0; index < 4; index++) {
    expect(h.platform.running[0]!.quality).toBe("high");
    h.platform.running[0]!.stopped = true;
    h.platform.videos.at(-1)!.sink.ended("no encoder");
    await h.pass(500);
  }
  expect(h.platform.running[0]!.quality).toBe("low");
  h.platform.running[0]!.sink.size(upright);
  h.show(fullPicture(), true);
  await started;
});

test("a device without video is refused, and one that sends no picture", async () => {
  const h = setup();
  const waiting = h.recordings.start("one", undefined, signal);
  waiting.catch(() => {});
  await settled();
  await h.pass(20_000);
  await expect(waiting).rejects.toThrow("sent no picture");
  expect(h.platform.running).toEqual([]);
  Object.assign(h.platform, { video: undefined });
  await expect(h.recordings.start("one", undefined, signal)).rejects.toThrow("no video");
  expect(h.kept()).toEqual([]);
  await expect(h.recordings.stop("one", signal)).rejects.toThrow("No recording runs");
});

test("a real phone is recorded only by its id, and is looked after meanwhile", async () => {
  const h = setup({}, [phone]);
  await expect(h.recordings.start("one", undefined, signal)).rejects.toThrow("Only a real phone");
  h.platform.phones.areOn = false;
  await h.begin("one", phone.id);
  await h.pass(2_000);
  expect((await h.devices.list()).devices[0]).toMatchObject({ isAsleep: true });
  expect(h.platform.phones.asked).not.toContain(`keep on ${phone.id}`);
});

test("a recording left at the end of a turn expires with its poster and result", async () => {
  const h = setup();
  h.recordings.open();
  await h.begin();
  await h.pass(500);
  h.recordings.turnEnded("one");
  await settled();
  expect(h.kept()).toHaveLength(3);
  for (let passed = 0; passed < 25; passed++) await h.pass(hour);
  expect(h.kept()).toEqual([]);
  await expect(h.recordings.stop("one", signal)).rejects.toThrow("No recording runs");
});

test("only the newest are kept, for a day, and nothing that was cut off", async () => {
  const h = setup();
  const ids: string[] = [];
  for (let index = 0; index < 6; index++) {
    await h.begin();
    ids.push((await h.stop()).id);
  }
  const there = () => ids.map((id) => h.recordings.take("one", id) !== undefined);
  expect(there()).toEqual([false, true, true, true, true, true]);
  const left = join(h.folder, "one", "cut.part");
  writeFileSync(left, "x");
  h.recordings.open();
  expect(existsSync(left)).toBe(false);
  expect(there()[1]).toBe(true);
  for (let passed = 0; passed <= 24; passed++) await h.pass(hour);
  expect(h.kept()).toEqual([]);
});

test("the oldest go when all are too large together", async () => {
  const h = setup({ storedBytes: 1_000 });
  await h.begin();
  const first = await h.stop();
  await h.begin("two");
  const second = await h.stop("two");
  expect(first.size + second.size).toBeGreaterThan(1_000);
  expect(h.recordings.take("one", first.id)).toBeUndefined();
  expect(h.recordings.take("two", second.id)).toBeDefined();
});

test("those of a session go with it, also one that runs", async () => {
  const h = setup();
  await h.begin();
  await h.stop();
  await h.begin();
  h.recordings.removeSessions(["one"]);
  expect(h.kept()).toEqual([]);
  expect(h.platform.running).toEqual([]);
  await h.begin();
  h.recordings.close();
  expect(h.kept()).toEqual([]);
});

test("a recording has room for so many sentences", async () => {
  const h = setup();
  await h.begin();
  const all = Array.from({ length: maxProofSentences }, () =>
    h.recordings.say("one", "Yes.", signal),
  );
  await expect(h.recordings.say("one", "No.", signal)).rejects.toThrow("at most 60 sentences");
  await h.pass(60_800);
  expect((await Promise.all(all)).at(-1)!.at).toBe(59_000);
});

test("a sentence takes as long as a person needs", () => {
  expect(spokenMs("Yes.")).toBe(1_000);
  expect(spokenMs(Array(150).fill("word").join(" "))).toBe(60_000);
});

test.skipIf(process.getuid?.() === 0)(
  "an unreadable folder does not stop startup or hourly cleanup",
  async () => {
    const h = setup();
    await h.begin();
    await h.pass(1_000);
    const { id } = await h.stop();
    await h.begin("two");
    const other = await h.stop("two");
    const folder = join(h.folder, "one");
    chmodSync(folder, 0o000);
    try {
      h.recordings.open();
      h.clock.advance(24 * hour);
      expect(h.recordings.take("two", other.id)).toBeUndefined();
    } finally {
      chmodSync(folder, 0o700);
    }
    expect(h.recordings.take("one", id)).toBeDefined();
  },
);

test.skipIf(process.getuid?.() === 0)(
  "cleanup keeps a recording it cannot inspect and waits to enforce the size limit",
  async () => {
    const options: Partial<RecordingsOptions> = {};
    const h = setup(options);
    await h.begin();
    const { id } = await h.stop();
    await h.begin("two");
    const other = await h.stop("two");
    const files = h.kept();
    writeFileSync(join(h.folder, "one", "invalid.json"), "{");
    writeFileSync(join(h.folder, "one", "missing.mp4"), "cut");
    const about = join(h.folder, "one", `${id}.json`);
    options.storedBytes = 1;
    const cleanup = h.make();
    onTestFinished(() => cleanup.close());
    chmodSync(about, 0o000);
    try {
      cleanup.open();
      h.clock.advance(hour);
      expect(h.kept()).toEqual(files);
      expect(h.logs).toContainEqual(expect.stringMatching(/recordings.*EACCES/));
    } finally {
      if (existsSync(about)) chmodSync(about, 0o600);
    }
    expect(cleanup.take("one", id)).toBeDefined();
    expect(cleanup.take("two", other.id)).toBeDefined();
    h.clock.advance(hour);
    expect(h.kept()).toEqual([]);
  },
);
