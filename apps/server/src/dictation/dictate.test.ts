import { dictationStateSchema } from "@whaleshark/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  begin,
  closeDictations,
  connect,
  join16,
  setup,
  silence,
  speech,
  until,
} from "./dictate-support.ts";
import type { FakeScript } from "./fake-backend.ts";
import { StepServer } from "./engine-test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

function start(scripts: FakeScript[] = [{ name: "echo" }], model?: string) {
  const world = setup({ scripts, device: "cpu", ...(model === undefined ? {} : { model }) });
  const client = world.connect();
  return { ...world, client, dictation: begin(client) };
}

describe("on one loaded engine", () => {
  let world: ReturnType<typeof setup>;
  beforeAll(() => {
    world = setup({ device: "cpu" });
  });
  afterAll(closeDictations);

  async function dictate(audio: Int16Array) {
    const dictation = begin(world.connect());
    dictation.send(audio);
    dictation.finish();
    const ended = await dictation.untilEnded();
    return { dictation, ended };
  }

  test("two pieces, each with its margins, come in order, then the dictation finishes", async () => {
    const { dictation, ended } = await dictate(join16(speech(4000), silence(700), speech(4000)));
    expect(dictation.texts()).toEqual([
      { dictation: dictation.id, piece: 0, text: "piece 1: 4200 ms" },
      { dictation: dictation.id, piece: 1, text: "piece 2: 4228 ms" },
    ]);
    expect(ended).toEqual({
      dictation: dictation.id,
      reason: "finished",
      message: null,
      cleanUp: null,
    });
  });

  test("a short voice reply is transcribed while the same ordinary dictation is dropped", async () => {
    const audio = join16(speech(200), silence(800));
    expect((await dictate(audio)).dictation.texts()).toEqual([]);
    const client = connect(world.handlers, ["voice-replies"]);
    const reply = begin(client, undefined, undefined, { voiceReply: true });
    reply.send(audio);
    reply.finish();
    await reply.untilEnded();
    expect(reply.texts()).toHaveLength(1);
  });

  test("only silence gives no text, and the dictation finishes", async () => {
    const { dictation, ended } = await dictate(silence(5000));
    expect(dictation.texts()).toEqual([]);
    expect(ended.reason).toBe("finished");
  });

  test("the dictating field turns true for every subscriber while a dictation runs, and false when it ends", async () => {
    const watcher = world.connect();
    const speaker = world.connect();
    watcher.call("dictation.subscribe");
    const states = () =>
      watcher
        .events("dictation.changed")
        .map((state) => dictationStateSchema.parse(state).dictating);
    expect(states()).toEqual([]);
    const dictation = begin(speaker);
    expect(states().at(-1)).toBe(true);
    dictation.send(speech(1000));
    dictation.finish();
    await dictation.untilEnded();
    await until(() => expect(states().at(-1)).toBe(false));
    expect(states().filter((value, index, all) => value !== all[index - 1])).toEqual([true, false]);
    expect(watcher.events("dictation.ended")).toEqual([]);
  });

  test("a client of another connection gets no event of a dictation it did not begin", async () => {
    const other = world.connect();
    await dictate(speech(1000));
    for (const name of ["dictation.text", "dictation.preview", "dictation.ended"] as const) {
      expect(other.events(name)).toEqual([]);
    }
    expect(world.recording()).toBeUndefined();
  });
});

describe("text at each pause", () => {
  afterEach(closeDictations);

  test("a finish with no audio at all finishes at once, before the engine is loaded", async () => {
    const steps = await StepServer.start();
    try {
      const { dictation, client } = start([{ name: "slow", steps: steps.path }]);
      dictation.finish();
      expect(dictation.ended()).toEqual([]);
      await dictation.untilEnded();
      expect(client.events("dictation.ended")).toHaveLength(1);
    } finally {
      await steps.stop();
    }
  });
});

describe("live text", () => {
  afterEach(closeDictations);

  const live = [{ name: "stream" }] satisfies FakeScript[];

  test("a change by another connection affects the next recording, including the live text reply", async () => {
    const world = setup({ scripts: live, model: "live" });
    const speaker = world.connect();
    const settings = world.connect();
    settings.call("dictation.configure", { liveText: false, filterSilence: false });
    const first = begin(speaker);
    expect(first.result.liveText).toBe(false);
    settings.call("dictation.configure", { liveText: true, filterSilence: true });
    first.send(join16(silence(500), speech(500), silence(500)));
    first.finish();
    await first.untilEnded();
    expect(first.pieces()).toEqual(["piece 1: 1500 ms"]);
    expect(first.previews()).toEqual([]);
    const second = begin(speaker);
    expect(second.result.liveText).toBe(true);
    second.send(speech(600));
    await until(() => expect(second.previews().length).toBeGreaterThan(0));
    second.finish();
    await second.untilEnded();
  });

  test("a model that streams sends a preview after each chunk, and the piece's text after them", async () => {
    const { dictation, client } = start(live, "live");
    expect(dictation.result).toMatchObject({ model: "live", liveText: true });
    for (let chunk = 1; chunk <= 3; chunk++) {
      dictation.send(speech(200));
      await until(() => expect(dictation.previews()).toHaveLength(chunk));
    }
    expect(dictation.previews().map((preview) => preview.committed)).toEqual([
      "192 ms",
      "384 ms",
      "576 ms",
    ]);
    expect(dictation.previews()[0]).toEqual({
      dictation: dictation.id,
      piece: 0,
      committed: "192 ms",
      tentative: "…",
    });
    dictation.send(join16(speech(4000), silence(700), speech(400)));
    await until(() => expect(dictation.texts()).toHaveLength(1));
    await until(() =>
      expect(dictation.previews().some((preview) => preview.piece === 1)).toBe(true),
    );
    dictation.send(speech(2000));
    dictation.finish();
    await dictation.untilEnded();
    const names = client.sent.flatMap((message) =>
      message.type === "event" && message.name.startsWith("dictation.") ? [message] : [],
    );
    const order = names.map((message) => {
      if (message.type !== "event" || message.name === "dictation.changed") return "";
      const data = message.data as { piece?: number };
      return `${message.name.slice(10)} ${data.piece ?? ""}`;
    });
    const firstText = order.indexOf("text 0");
    expect(order.lastIndexOf("preview 0")).toBeLessThan(firstText);
    expect(order.indexOf("preview 1")).toBeGreaterThan(firstText);
    expect(order.at(-1)).toBe("ended ");
  });

  test("a preview's texts are cut at 4,000 and 1,000 characters, and the piece's text at 4,000", async () => {
    const { dictation } = start([{ name: "text", length: 7000 }], "live");
    dictation.send(speech(400));
    await until(() => expect(dictation.previews()).toHaveLength(1));
    expect(dictation.previews()[0]).toMatchObject({
      committed: "a".repeat(4000),
      tentative: "b".repeat(1000),
    });
    dictation.finish();
    await dictation.untilEnded();
    expect(dictation.pieces()).toEqual(["a".repeat(4000)]);
  });
});
