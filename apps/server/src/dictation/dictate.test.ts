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

  test("a piece with no text sends no text event and clears its preview", async () => {
    const { dictation } = start([{ name: "text", length: 0 }], "live");
    dictation.send(speech(1000));
    await until(() => expect(dictation.previews().length).toBeGreaterThan(0));
    dictation.finish();
    expect((await dictation.untilEnded()).reason).toBe("finished");
    expect(dictation.texts()).toEqual([]);
    expect(dictation.previews().at(-1)).toMatchObject({ piece: 0, committed: "", tentative: "" });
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
