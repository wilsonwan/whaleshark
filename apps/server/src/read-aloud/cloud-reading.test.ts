import type { ReadAloudService } from "@whaleshark/protocol";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openCloudKeys } from "../cloud-keys.ts";
import { ReadAloud } from "./read-aloud.ts";
import { speak, startVoices, type Asked } from "./test-cloud-voice.ts";
import { testVoiceFiles as files, testVoiceSource as source } from "./test-voice.ts";

const cleanUp: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanUp.splice(0).reverse()) await step();
});

const owner = {};

async function setup(
  answer: (asked: Asked, response: ServerResponse) => void | Promise<void> = speak,
) {
  const dataDir = mkdtempSync(join(tmpdir(), "cloud-reading-"));
  const server = await startVoices(answer);
  const logs: string[] = [];
  const open = () => {
    const keys = openCloudKeys(dataDir, (line) => logs.push(line));
    const made = new ReadAloud({
      dataDir,
      keys: keys.readAloud,
      files,
      program: () => ({ backend: "fake", script: { samplesPerCharacter: 2 } }),
      source,
      log: (line) => logs.push(line),
      cloudOrigin: server.origin,
    });
    cleanUp.push(() => made.close());
    return { readAloud: made, dictation: keys.dictation };
  };
  cleanUp.push(() => rmSync(dataDir, { recursive: true, force: true }), server.close);
  return { ...open(), open, dataDir, logs, asked: server.asked, origin: server.origin };
}

const eve = { service: "xai", model: null, voice: "eve" } as const;
const serviceOf = (readAloud: ReadAloud, id: ReadAloudService) =>
  readAloud.state().cloud!.services.find((entry) => entry.id === id)!;

function allow(readAloud: ReadAloud, service: ReadAloudService = "xai") {
  const key = randomUUID();
  readAloud.setKey(service, key);
  readAloud.consent({ service, given: true });
  return key;
}

test("nothing is sent before there is a key and the person allowed it", async () => {
  const { readAloud, asked } = await setup();
  const start = () => readAloud.start(owner, { text: "Hi.", cloud: eve, speed: 1 }, () => {});
  expect(start).toThrow(expect.objectContaining({ code: "cloud_consent_needed" }));
  readAloud.setKey("xai", randomUUID());
  expect(serviceOf(readAloud, "xai")).toMatchObject({ keySet: true, consented: false });
  expect(start).toThrow(expect.objectContaining({ code: "cloud_consent_needed" }));
  await expect(readAloud.cloudVoices("xai", null)).rejects.toMatchObject({
    code: "cloud_consent_needed",
  });
  readAloud.removeKey("xai");
  readAloud.consent({ service: "xai", given: true });
  expect(start).toThrow(expect.objectContaining({ code: "cloud_key_missing" }));
  expect(asked).toHaveLength(0);
});

test("a long answer starts with its first sentence, and later ones go together", async () => {
  const { readAloud, asked, logs, dataDir } = await setup();
  const key = allow(readAloud);
  const text = "The build passed. Two tests were slow. One was not.\nDone.";
  const onEnd = vi.fn();
  const { reading, pieces } = readAloud.start(owner, { text, cloud: eve, speed: 1 }, onEnd);
  const said = pieces.map(({ start, end }) => text.slice(start, end));
  expect(said).toEqual(["The build passed.", "Two tests were slow. One was not.", "Done."]);
  await expect.poll(() => asked.length).toBe(1);
  const sizes: number[] = [];
  for (const [index] of pieces.entries()) {
    const reply = await readAloud.next(owner, reading, undefined);
    expect(reply).toMatchObject({ piece: index, last: index === 2 });
    sizes.push(Buffer.from(reply.audio, "base64").length / 20);
  }
  expect(sizes).toEqual(said.map(({ length }) => length));
  expect(asked.map(({ body }) => body!.text)).toEqual(said);
  expect(onEnd).toHaveBeenCalledOnce();
  expect(logs).toEqual([]);
  expect(JSON.stringify(readAloud.state()).includes(key)).toBe(false);
  const keys = join(dataDir, "read-aloud", "cloud", "keys");
  expect(readdirSync(keys)).toEqual(["xai"]);
  expect(statSync(join(keys, "xai")).mode & 0o777).toBe(0o600);
});

test("Groq gets no text longer than it takes", async () => {
  const { readAloud, asked } = await setup();
  allow(readAloud, "groq");
  const text = `${"word ".repeat(150)}end.`;
  const cloud = { service: "groq", model: "canopylabs/orpheus-v1-english", voice: "troy" } as const;
  const { reading, pieces } = readAloud.start(owner, { text, cloud, speed: 1 }, () => {});
  for (const _ of pieces) await readAloud.next(owner, reading, undefined);
  expect(Math.max(...asked.map(({ body }) => String(body!.input).length))).toBeLessThanOrEqual(200);
  expect(asked.map(({ body }) => body!.input).join(" ")).toBe(text);
});

test("the speed is kept with every service, also when it changes", async () => {
  const { readAloud, asked } = await setup();
  allow(readAloud);
  const line = "word ".repeat(70).trim();
  const params = { text: `${line}\n${line}\n${line}`, cloud: eve, speed: 2 };
  const { reading } = readAloud.start(owner, params, () => {});
  const samples = async (speed?: number) =>
    Buffer.from((await readAloud.next(owner, reading, speed)).audio, "base64").length / 2;
  expect(await samples()).toBe(line.length * 5);
  expect(await samples(1)).toBe(line.length * 5);
  expect(await samples()).toBe(line.length * 10);
  expect(asked.every(({ body }) => !("speed" in body!))).toBe(true);
});

test.each(["stop", "withdraw", "remove"] as const)(
  "%s ends the request that is open at once",
  async (how) => {
    let closed = false;
    const { readAloud, asked } = await setup((_, response) => {
      response.on("close", () => (closed = true));
    });
    allow(readAloud);
    const onEnd = vi.fn();
    const { reading } = readAloud.start(owner, { text: "One. Two.", cloud: eve, speed: 1 }, onEnd);
    const next = readAloud.next(owner, reading, undefined);
    await expect.poll(() => asked.length).toBe(1);
    if (how === "stop") readAloud.stop(owner, reading);
    else if (how === "withdraw") readAloud.consent({ service: "xai", given: false });
    else readAloud.removeKey("xai");
    await expect(next).rejects.toMatchObject({ code: "not_found" });
    await expect.poll(() => closed).toBe(true);
    expect(onEnd).toHaveBeenCalledOnce();
    expect(asked).toHaveLength(1);
  },
);

test("a failure is told and ends the reading, and nothing else reads instead", async () => {
  const { readAloud, asked, logs } = await setup((_, response) => {
    response.writeHead(503).end(JSON.stringify({ error: "Overloaded" }));
  });
  allow(readAloud);
  await readAloud.download();
  const onEnd = vi.fn();
  const { reading } = readAloud.start(owner, { text: "One. Two.", cloud: eve, speed: 1 }, onEnd);
  await expect(readAloud.next(owner, reading, undefined)).rejects.toMatchObject({
    code: "failed",
    message: "xAI failed: Overloaded",
  });
  expect(onEnd).toHaveBeenCalledOnce();
  expect(asked).toHaveLength(1);
  expect(readAloud.state().engine.state).toBe("stopped");
  expect(logs.join("\n")).not.toContain("One");
});

test("dictation's key reads aloud once that is allowed, and no copy of it is made", async () => {
  const { readAloud, dictation, dataDir, asked } = await setup();
  const key = randomUUID();
  dictation.set("xai", key);
  dictation.access.consent("xai", null, true, "2026-01-01T00:00:00.000Z");
  expect(serviceOf(readAloud, "xai")).toMatchObject({
    keySet: true,
    keySharing: "borrowed",
    consented: false,
  });
  const read = () => readAloud.start(owner, { text: "Hi.", cloud: eve, speed: 1 }, () => {});
  expect(read).toThrow(expect.objectContaining({ code: "cloud_consent_needed" }));
  readAloud.consent({ service: "xai", given: true });
  await readAloud.next(owner, read().reading, undefined);
  const next = randomUUID();
  dictation.set("xai", next);
  await readAloud.next(owner, read().reading, undefined);
  expect(asked.map(({ headers }) => headers.authorization)).toEqual([
    `Bearer ${key}`,
    `Bearer ${next}`,
  ]);
  expect(existsSync(join(dataDir, "read-aloud", "cloud", "keys", "xai"))).toBe(false);
  expect(JSON.stringify(readAloud.state()).includes(next)).toBe(false);
});

test("removing dictation's key ends the readings that use it and tells the apps", async () => {
  const { readAloud, dictation, asked } = await setup(() => {});
  dictation.set("xai", randomUUID());
  readAloud.consent({ service: "xai", given: true });
  const states: boolean[] = [];
  readAloud.subscribe(() => states.push(serviceOf(readAloud, "xai").keySet));
  const { reading } = readAloud.start(owner, { text: "One.", cloud: eve, speed: 1 }, () => {});
  const next = readAloud.next(owner, reading, undefined);
  await expect.poll(() => asked.length).toBe(1);
  dictation.remove("xai");
  await expect(next).rejects.toMatchObject({ code: "not_found" });
  expect(states).toEqual([false]);
});

test("an older app that asks for dictation's key goes on working", async () => {
  const { readAloud, dictation } = await setup();
  const key = randomUUID();
  dictation.set("groq", key);
  readAloud.useDictationKey("groq");
  expect(serviceOf(readAloud, "groq")).toMatchObject({ keySet: true, consented: false });
  readAloud.setKey("groq", randomUUID());
  readAloud.useDictationKey("groq");
  expect(serviceOf(readAloud, "groq").keySharing).toBe("borrowed");
  readAloud.setKey("xai", randomUUID());
  expect(() => readAloud.useDictationKey("xai")).toThrow("Dictation has no key for xAI");
  expect(serviceOf(readAloud, "xai").keySet).toBe(true);
  for (const service of ["elevenlabs", "custom"] as const)
    expect(() => readAloud.useDictationKey(service)).toThrow("Dictation has no key for");
});

test("an own address is kept, and a new one has to be allowed again", async () => {
  const { readAloud, open, origin, asked } = await setup();
  const address = `${origin}/v1`;
  await expect(readAloud.configure({ customAddress: "http://speech.example/v1" })).rejects.toThrow(
    "This address is not allowed",
  );
  await readAloud.configure({ customAddress: address });
  readAloud.setKey("custom", randomUUID());
  expect(() => readAloud.consent({ service: "custom", given: true })).toThrow(
    "Consent must name the current custom address.",
  );
  readAloud.consent({ service: "custom", address, given: true });
  const again = open().readAloud;
  expect(again.state().cloud).toMatchObject({ customAddress: address });
  expect(serviceOf(again, "custom")).toMatchObject({ keySet: true, consented: true });
  const cloud = { service: "custom", model: "own", voice: "one" } as const;
  const { reading } = again.start(owner, { text: "Hi.", cloud, speed: 1 }, () => {});
  await again.next(owner, reading, undefined);
  expect(asked[0]!.path).toBe("/v1/audio/speech");
  expect(() =>
    again.start(owner, { text: "Hi.", cloud: { ...cloud, model: null }, speed: 1 }, () => {}),
  ).toThrow("Choose a model");
  await again.configure({ customAddress: `${origin}/v2` });
  expect(serviceOf(again, "custom").consented).toBe(false);
  await again.configure({ customAddress: address });
  expect(serviceOf(again, "custom").consented).toBe(false);
});

test("deleting the model leaves a reading of a service alone", async () => {
  const { readAloud } = await setup();
  allow(readAloud);
  await readAloud.download();
  await vi.waitFor(() => expect(readAloud.state().model.download.state).toBe("ready"));
  const { reading } = readAloud.start(owner, { text: "Hi.", cloud: eve, speed: 1 }, () => {});
  readAloud.deleteModel();
  expect(await readAloud.next(owner, reading, undefined)).toMatchObject({ last: true });
});
