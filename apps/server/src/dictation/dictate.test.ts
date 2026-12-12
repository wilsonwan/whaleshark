import { dictationStateSchema } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  begin,
  closeDictations,
  join16,
  setup,
  silence,
  speech,
  until,
} from "./dictate-support.ts";
import type { FakeScript } from "./fake-backend.ts";
import { StepServer } from "./engine-test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

afterEach(closeDictations);

function start(scripts: FakeScript[] = [{ name: "echo" }], model?: string) {
  const world = setup({ scripts, device: "cpu", ...(model === undefined ? {} : { model }) });
  const client = world.connect();
  return { ...world, client, dictation: begin(client), begin: () => begin(client) };
}

async function dictate(audio: Int16Array, scripts?: FakeScript[]) {
  const { dictation } = start(scripts);
  dictation.send(audio);
  dictation.finish();
  const ended = await dictation.untilEnded();
  return { dictation, ended, pieces: dictation.pieces() };
}

describe("text at each pause", () => {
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

  test("the first text arrives while the user keeps speaking", async () => {
    const { dictation } = start();
    dictation.send(join16(speech(4000), silence(700), speech(500)));
    await until(() => expect(dictation.texts()).toHaveLength(1));
    expect(dictation.texts()[0]).toMatchObject({ piece: 0, text: "piece 1: 4200 ms" });
    expect(dictation.ended()).toEqual([]);
    dictation.send(speech(2000));
    dictation.finish();
    await dictation.untilEnded();
    expect(dictation.texts().map((text) => text.piece)).toEqual([0, 1]);
  });

  test.each([
    ["a 600 ms pause after 2 s", speech(2000), silence(700), 1],
    ["a 600 ms pause after 3.2 s", speech(3200), silence(700), 2],
    ["a 300 ms pause after 14 s", speech(14_000), silence(400), 1],
    ["a 300 ms pause after 16 s", speech(16_000), silence(400), 2],
    ["a pause of 500 ms after 4 s", speech(4000), silence(500), 1],
  ])("%s", async (_name, before, pause, pieces) => {
    const { pieces: texts } = await dictate(join16(before, pause, speech(1000)));
    expect(texts).toHaveLength(pieces);
  });

  test("35 s of speech without a pause give a piece of 30 s and one of 5 s", async () => {
    const { pieces } = await dictate(speech(35_000));
    expect(pieces).toEqual(["piece 1: 29984 ms", "piece 2: 5016 ms"]);
  });

  test("200 ms of speech between silences gives no piece and no number", async () => {
    const { dictation, pieces } = await dictate(
      join16(silence(3000), speech(200), silence(700), speech(2000)),
    );
    expect(pieces).toHaveLength(1);
    expect(dictation.texts()[0]?.piece).toBe(0);
  });

  test("a piece of 250 ms of speech is decoded", async () => {
    const { pieces } = await dictate(join16(silence(1000), speech(260), silence(1000)));
    expect(pieces).toHaveLength(1);
  });

  test("a silence of 5 s inside a piece reaches the engine as 300 ms", async () => {
    const { pieces } = await dictate(join16(speech(1000), silence(5000), speech(1000)));
    expect(pieces).toEqual(["piece 1: 2340 ms"]);
  });

  test("only silence gives no text, and the dictation finishes", async () => {
    const { dictation, ended } = await dictate(silence(5000));
    expect(dictation.texts()).toEqual([]);
    expect(ended.reason).toBe("finished");
  });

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

describe("the text of a piece", () => {
  test("is cut at 4,000 characters", async () => {
    const { pieces } = await dictate(speech(1000), [{ name: "text", length: 7000 }]);
    expect(pieces).toEqual(["a".repeat(4000)]);
  });

  test("a piece whose text is empty sends no event and has no number", async () => {
    const { dictation } = start([{ name: "text", length: 0 }]);
    dictation.send(speech(1000));
    dictation.finish();
    expect((await dictation.untilEnded()).reason).toBe("finished");
    expect(dictation.texts()).toEqual([]);
  });
});

describe("live text", () => {
  const live = [{ name: "stream" }] satisfies FakeScript[];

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

  test("a model that does not stream sends no preview", async () => {
    const { dictation } = start([{ name: "echo" }]);
    expect(dictation.result.liveText).toBe(false);
    dictation.send(join16(speech(4000), silence(700), speech(2000)));
    dictation.finish();
    await dictation.untilEnded();
    expect(dictation.previews()).toEqual([]);
  });

  test("a preview's texts are cut at 4,000 and 1,000 characters", async () => {
    const { dictation } = start([{ name: "text", length: 7000 }], "live");
    dictation.send(speech(400));
    await until(() => expect(dictation.previews()).toHaveLength(1));
    expect(dictation.previews()[0]).toMatchObject({
      committed: "a".repeat(4000),
      tentative: "b".repeat(1000),
    });
  });

  test("a piece with no text clears its preview", async () => {
    const { dictation } = start([{ name: "text", length: 0 }], "live");
    dictation.send(speech(1000));
    await until(() => expect(dictation.previews().length).toBeGreaterThan(0));
    dictation.finish();
    await dictation.untilEnded();
    expect(dictation.texts()).toEqual([]);
    expect(dictation.previews().at(-1)).toMatchObject({ piece: 0, committed: "", tentative: "" });
  });

  describe("when the engine is behind", () => {
    async function behind(samples: number) {
      const steps = await StepServer.start();
      const world = start([{ name: "slow", steps: steps.path, stream: true }], "live");
      const calls: string[] = [];
      let pumping = true;
      const pump = (async () => {
        while (pumping) {
          const socket = await steps.waiting();
          calls.push(steps.callOf(socket));
          steps.release(socket);
        }
      })();
      const audio = join16(speech(Math.ceil(samples / 16)))
        .subarray(0, samples)
        .slice();
      return {
        ...world,
        steps,
        calls,
        audio,
        async stop() {
          pumping = false;
          void pump.catch(() => {});
          await steps.stop();
        },
      };
    }

    test("previews of a piece stop once they are more than 3 s behind the audio, and start again with the next piece", async () => {
      const world = await behind(64_000);
      try {
        world.dictation.send(world.audio, 16_000);
        await until(() =>
          expect(world.calls.filter((call) => call === "detectVoice")).toHaveLength(5),
        );
        expect(world.calls).not.toContain("startPreview");
        expect(world.dictation.previews()).toEqual([]);
        world.dictation.send(silence(700));
        await until(() => expect(world.dictation.texts()).toHaveLength(1));
        world.dictation.send(speech(400));
        await until(() => expect(world.dictation.previews().length).toBeGreaterThan(0));
        expect(world.dictation.previews()[0]).toMatchObject({ piece: 1 });
        expect(world.calls).toContain("startPreview");
      } finally {
        await world.stop();
      }
    });
  });
});

describe("the dictating field", () => {
  test("turns true for every subscriber while a dictation runs, and false when it ends", async () => {
    const world = setup({ device: "cpu" });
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
});

describe("a client of another connection", () => {
  test("gets no event of a dictation it did not begin", async () => {
    const world = setup({ device: "cpu" });
    const owner = world.connect();
    const other = world.connect();
    const dictation = begin(owner);
    dictation.send(speech(1000));
    dictation.finish();
    await dictation.untilEnded();
    for (const name of ["dictation.text", "dictation.preview", "dictation.ended"] as const) {
      expect(other.events(name)).toEqual([]);
    }
    expect(world.recording()).toBeUndefined();
  });
});
