import {
  cloudProviders,
  dictationBeginResultSchema,
  dictationModelIdSchema,
} from "@whaleshark/protocol";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vite-plus/test";
import { openCloudKeys } from "../cloud-keys.ts";
import {
  begin,
  closeDictations,
  join16,
  setup,
  silence,
  speech,
  until,
} from "./dictate-support.ts";
import { Dictation } from "./dictation.ts";
import { frameSamples, maxPieceFrames, PieceCutter } from "./pieces.ts";
import { startProvider } from "./test-cloud.ts";
import { testDictation } from "./test-dictation.ts";

vi.setConfig({ testTimeout: 60_000 });
const servers: Awaited<ReturnType<typeof startProvider>>[] = [];
let shared: ReturnType<typeof setup> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await closeDictations();
  for (const server of servers.splice(0)) await server.close();
});
afterAll(async () => {
  await shared?.close();
});

const provider = "custom";
const firstPiece = join16(speech(4000), silence(700));
const twoPieces = join16(firstPiece, speech(4000));

function sharedWorld() {
  shared ??= setup({ kept: true });
  return shared;
}

async function world(
  answer: Parameters<typeof startProvider>[0],
  fallback = false,
  options?: Parameters<typeof setup>[0] | "shared",
) {
  const server = await startProvider(answer);
  servers.push(server);
  const made = options === "shared" ? sharedWorld() : setup(options);
  const client = made.connect();
  const address = server.origin + "/v1";
  await made.dictation.configure({
    provider,
    customAddress: address,
    cloudModels: { custom: "my-model" },
    cloudFallback: fallback,
  });
  const allow = () => client.call("dictation.consent", { provider, address });
  const setKey = () => client.call("dictation.setKey", { provider, key: randomUUID() });
  const start = () => {
    allow();
    setKey();
    return begin(client);
  };
  return { ...made, client, server, address, allow, setKey, start };
}

async function pending(fallback = false, audio = firstPiece, options?: "shared") {
  const replies: ServerResponse[] = [];
  const made = await world(
    (request, response) => {
      request.resume();
      replies.push(response);
    },
    fallback,
    options,
  );
  const session = made.start();
  session.send(audio, 16_000);
  await until(() => expect(replies.length).toBeGreaterThanOrEqual(1));
  return { ...made, session, replies, first: replies[0]! };
}

test("older clients accept the begin reply of every provider", async () => {
  const { dictation, connect } = sharedWorld();
  const client = connect();
  const address = "http://127.0.0.1:8080/v1";
  await dictation.configure({ customAddress: address, cloudModels: { custom: "demo" } });
  for (const provider of cloudProviders) {
    dictation.configure({ provider });
    client.call("dictation.consent", provider === "custom" ? { provider, address } : { provider });
    client.call("dictation.setKey", { provider, key: randomUUID() });
    const session = begin(client);
    const model = dictationModelIdSchema.parse(session.result.model);
    expect(model).toBe(`cloud.${provider}`);
    expect(dictationBeginResultSchema.parse(session.result)).toEqual({
      dictation: session.id,
      model,
      liveText: false,
    });
    session.cancel();
    await session.untilEnded();
  }
});

test("no audio is accepted without consent to this provider and address and a valid key", async () => {
  const { client, server, dictation, allow, setKey, pids, address } = await world((_, response) => {
    response.end();
  });
  client.call("dictation.subscribe");
  client.call("dictation.consent", { provider: "groq" });
  setKey();
  expect(client.call("dictation.begin").error?.code).toBe("cloud_consent_needed");
  expect(
    client.call("dictation.consent", { provider, address: address + "/wrong" }).error?.code,
  ).toBe("invalid_params");
  expect(client.call("dictation.consent", { provider }).error?.code).toBe("invalid_params");
  expect(
    client.call("dictation.audio", { dictation: "none", seq: 0, pcm: "AAA=" }).error?.code,
  ).toBe("not_found");
  client.call("dictation.removeKey", { provider });
  allow();
  expect(client.call("dictation.begin").error?.code).toBe("cloud_key_missing");
  setKey();
  await dictation.configure({ customAddress: address + "/changed" });
  expect(client.call("dictation.begin").error?.code).toBe("cloud_consent_needed");
  expect(
    client
      .events("dictation.changed")
      .at(-1)
      ?.cloud?.providers.find((item) => item.id === provider),
  ).toEqual({ id: provider, keySet: true, consented: false, model: "my-model" });
  expect(pids()).toEqual([]);
  expect(server.requests).toBe(0);
});

test("settings survive restart and keep each provider's model when another changes", async () => {
  const { dictation, dataDir, allow, address, setKey } = await world((_, response) => {
    response.end();
  }, true);
  allow();
  setKey();
  dictation.configure({ provider: "local", cloudModels: { groq: "override" } });
  const restored = new Dictation({
    ...testDictation({ name: "echo" }),
    dataDir,
    keys: openCloudKeys(dataDir, () => {}).dictation,
    log: () => {},
  });
  try {
    const cloud = restored.state().cloud!;
    expect(cloud).toEqual(dictation.state().cloud);
    expect(cloud).toMatchObject({ provider: "local", customAddress: address, cloudFallback: true });
    expect(cloud.providers.map((item) => item.model)).toEqual([
      "gpt-transcribe",
      "grok-voice-transcribe-2.0",
      "override",
      "openai/whisper-large-v3",
      "my-model",
    ]);
    expect(cloud.providers.at(-1)).toMatchObject({ consented: true, keySet: true });
  } finally {
    await restored.close();
  }
});

test("a saved address must be allowed and a custom model and address are required at begin", async () => {
  const { dictation, connect, dataDir } = setup();
  const client = connect();
  expect(dictation.state().cloud).toMatchObject({
    provider: "local",
    cloudFallback: false,
    customAddress: null,
  });
  client.call("dictation.configure", { provider });
  expect(client.call("dictation.begin").error?.code).toBe("invalid_params");
  await expect(
    dictation.configure({ customAddress: "https://192.168.1.20/v1" }),
  ).rejects.toMatchObject({ code: "invalid_params" });
  expect(dictation.state().cloud?.customAddress).toBeNull();
  await dictation.configure({ customAddress: "http://127.0.0.1" });
  expect(client.call("dictation.begin").error?.code).toBe("invalid_params");
  writeFileSync(
    join(dataDir, "dictation", "settings.json"),
    JSON.stringify({
      provider: "bad",
      cloudFallback: "true",
      cloudModels: { xai: "bad model" },
      customAddress: "http://10.1.2.3",
    }),
  );
  const reopened = new Dictation({
    ...testDictation({ name: "echo" }),
    dataDir,
    keys: openCloudKeys(dataDir, () => {}).dictation,
    log: () => {},
  });
  try {
    expect(reopened.state().cloud).toMatchObject({
      provider: "local",
      cloudFallback: false,
      customAddress: null,
    });
    expect(reopened.state().cloud?.providers.find((p) => p.id === "xai")?.model).toBe(
      "grok-voice-transcribe-2.0",
    );
  } finally {
    await reopened.close();
  }
});

test("a dictation needs its own consent to use the key from reading aloud", async () => {
  const { connect, keys } = setup();
  const client = connect();
  keys.readAloud.set("groq", randomUUID());
  client.call("dictation.configure", { provider: "groq" });
  expect(client.call("dictation.begin").error?.code).toBe("cloud_consent_needed");
  client.call("dictation.consent", { provider: "groq" });
  const session = begin(client);
  expect(session.result.model).toBe("cloud.groq");
  session.cancel();
  await session.untilEnded();
  keys.readAloud.remove("groq");
  expect(client.call("dictation.begin").error?.code).toBe("cloud_key_missing");
});

test("the hold sends its word list and chosen model only while consent is stored", async () => {
  const bodies: string[] = [];
  const { dictation, dataDir, allow, setKey, server } = await world(
    async (req, res) => {
      let body = "";
      req.setEncoding("utf8");
      for await (const part of req) body += part;
      bodies.push(body);
      res.end('{"text":"recognized"}');
    },
    false,
    "shared",
  );
  setKey();
  await expect(dictation.open()).rejects.toMatchObject({ code: "cloud_consent_needed" });
  allow();
  const hold = await dictation.open();
  expect(hold.model).toEqual({ id: "cloud.custom", liveText: false, wordList: true });
  const transcribe = () => hold.transcribe(speech(300), { wordList: ["Whaleshark", "Cohere"] });
  expect(await transcribe()).toBe("recognized");
  expect(bodies[0]?.includes("Terms: Whaleshark, Cohere")).toBe(true);
  expect(bodies[0]?.includes("my-model")).toBe(true);
  rmSync(join(dataDir, "dictation", "consent.json"));
  await expect(transcribe()).rejects.toMatchObject({ code: "cloud_consent_needed" });
  expect(server.requests).toBe(1);
  hold.release();
});

test("two pieces cut together upload one at a time before a provider change takes effect", async () => {
  const cuts = vi.spyOn(PieceCutter.prototype, "push");
  const audio = join16(speech(maxPieceFrames * 32), silence(608));
  const quietFrame = maxPieceFrames - 128;
  audio.fill(0, quietFrame * frameSamples, (quietFrame + 1) * frameSamples);
  const { session, client, connect, server, replies, first, clock } = await pending(false, audio);
  expect(cuts.mock.results.at(-1)?.value).toMatchObject([
    { piece: expect.any(Int16Array) },
    { piece: expect.any(Int16Array) },
  ]);
  expect(clock.pending).toBe(1);
  expect(session.result).toMatchObject({ model: "cloud.custom", liveText: false });
  expect(connect().call("dictation.begin").error?.code).toBe("dictation_busy");
  client.call("dictation.configure", { provider: "local" });
  session.finish();
  expect(server.requests).toBe(1);
  first.end('{"text":" first  piece "}');
  await until(() => expect(replies.length).toBe(2));
  expect(session.pieces()).toEqual(["first piece"]);
  replies[1]!.end('{"text":"second"}');
  expect((await session.untilEnded()).reason).toBe("finished");
  expect(session.texts()).toEqual([
    { dictation: session.id, piece: 0, text: "first piece" },
    { dictation: session.id, piece: 1, text: "second" },
  ]);
  expect(session.previews()).toEqual([]);
  expect(server.requests).toBe(2);
  const local = begin(client);
  expect(local.result.model).toBe("small");
  local.send(speech(1000));
  local.finish();
  expect((await local.untilEnded()).reason).toBe("finished");
  expect(local.pieces()).toEqual(["piece 1: 1000 ms"]);
});

test("cleaning an error for the log cannot reassemble a key", async () => {
  const key = randomUUID().replace("-", "?");
  const { client, allow, logs } = await world(
    (request, response) => {
      request.resume();
      response
        .writeHead(500)
        .end(JSON.stringify({ error: { message: `Bad ${key.replace("?", "🐳")}` } }));
    },
    false,
    "shared",
  );
  const earlier = logs.length;
  allow();
  client.call("dictation.setKey", { provider, key });
  const session = begin(client);
  session.send(speech(1000));
  session.finish();
  const end = await session.untilEnded();
  expect(end.message?.includes(key)).toBe(false);
  expect(logs.some((line) => line.includes(key))).toBe(false);
  expect(logs.slice(earlier).some((line) => line.endsWith("Custom failed: HTTP 500"))).toBe(true);
});

test("removing a key lets the current request finish but stops the next piece and next begin", async () => {
  const { session, client, server, first, dataDir } = await pending(false, firstPiece, "shared");
  client.call("dictation.removeKey", { provider });
  expect(existsSync(join(dataDir, "dictation", "keys", provider))).toBe(false);
  session.send(speech(1000));
  session.finish();
  first.end('{"text":"already sent"}');
  expect(await session.untilEnded()).toMatchObject({
    reason: "failed",
    message: expect.stringContaining("No key is set"),
  });
  expect(client.call("dictation.begin").error?.code).toBe("cloud_key_missing");
  expect(session.pieces()).toEqual(["already sent"]);
  expect(server.requests).toBe(1);
});

test.each(["withdraw", "timeout"])(
  "%s closes the open request without a retry or fallback",
  async (reason) => {
    const { session, client, connect, first, clock, server } = await pending(
      reason !== "timeout",
      firstPiece,
      "shared",
    );
    const closed = new Promise<void>((resolve) => first.once("close", resolve));
    session.send(speech(1000));
    if (reason === "withdraw") connect().call("dictation.consent", { provider, given: false });
    if (reason === "timeout") {
      session.finish();
      clock.advance(30_000);
    }
    const end = await session.untilEnded();
    await closed;
    expect(end.reason).toBe(reason === "timeout" ? "failed" : "cancelled");
    expect(client.events("dictation.notice")).toHaveLength(0);
    expect(server.requests).toBe(1);
  },
);

test.each(["off", "on"])(
  "fallback %s applies to the failed piece and all later pieces",
  async (mode) => {
    const { start, client, connect, server } = await world(
      (req, res) => {
        req.resume();
        res.writeHead(429).end();
      },
      mode !== "off",
      mode === "off" ? "shared" : undefined,
    );
    const other = connect();
    other.call("dictation.subscribe");
    const session = start();
    session.send(twoPieces);
    session.finish();
    const end = await session.untilEnded();
    if (mode === "on") {
      expect(end.reason).toBe("finished");
      expect(session.pieces()).toEqual(["piece 1: 4200 ms", "piece 2: 4228 ms"]);
      expect(client.events("dictation.notice")).toEqual([
        { dictation: session.id, text: "Using the local model: Custom failed." },
      ]);
    } else {
      expect(end).toMatchObject({
        reason: "failed",
        message: "Custom is limiting requests. Try again in a while.",
      });
      expect(session.pieces()).toEqual([]);
      expect(client.events("dictation.notice")).toEqual([]);
    }
    expect(other.events("dictation.notice")).toEqual([]);
    expect(server.requests).toBe(1);
  },
);

test("withdrawal while the detector loads drops queued audio even after a new grant", async () => {
  const { client, connect, server, start, allow } = await world((_, res) => {
    res.end('{"text":"late"}');
  });
  const session = start();
  session.send(speech(1000));
  connect().call("dictation.consent", { provider, given: false });
  allow();
  expect(client.call("dictation.finish", { dictation: session.id }).error?.code).toBe("not_found");
  expect((await session.untilEnded()).reason).toBe("cancelled");
  expect(server.requests).toBe(0);
});

test("recordings replace the full heard spelling and keep surrounding punctuation", async () => {
  const { client, start } = await world((req, res) => {
    req.resume();
    res.end('{"text":"Use C++, then (.NET)."}');
  });
  client.call("dictation.addTerm", { project: null, term: "C", heardAs: [] });
  client.call("dictation.addTerm", { project: null, term: "CPP", heardAs: ["C++"] });
  client.call("dictation.addTerm", { project: null, term: "dotnet", heardAs: [".NET"] });
  const session = start();
  session.send(firstPiece);
  session.finish();
  await session.untilEnded();
  expect(session.pieces()).toEqual(["Use CPP, then (dotnet)."]);
});

test("recordings correct provider text locally without sending the stored terms", async () => {
  let body = "";
  const { client, start } = await world(
    async (req, res) => {
      req.setEncoding("utf8");
      for await (const part of req) body += part;
      res.end('{"text":"well shark"}');
    },
    false,
    "shared",
  );
  client.call("dictation.addHeardAs", { project: null, term: "Whaleshark", heardAs: "well shark" });
  const session = start();
  session.send(firstPiece);
  session.finish();
  await session.untilEnded();
  expect(session.pieces()).toEqual(["Whaleshark"]);
  expect(body).toContain("my-model");
  expect(body).not.toMatch(/Whaleshark|well shark/);
});

test.each([false, true])(
  "a local fallback uses its own word list support (%s)",
  async (supported) => {
    const { client, start } = await world(
      (req, res) => {
        req.resume();
        res.writeHead(429).end();
      },
      true,
      { scripts: [{ name: "words", supported }] },
    );
    client.call("dictation.addHeardAs", {
      project: null,
      term: "Whaleshark",
      heardAs: "well shark",
    });
    const session = start();
    session.send(twoPieces);
    session.finish();
    await session.untilEnded();
    const sent = supported ? '["Whaleshark"]' : "[]";
    expect(session.pieces()).toEqual([sent, sent]);
  },
);

test("an engine on begin replaces the setting for that dictation alone, and never falls back", async () => {
  const { client, allow, setKey, dictation, server } = await world((request, response) => {
    request.resume();
    response.writeHead(500).end("{}");
  }, true);
  allow();
  setKey();
  const local = begin(client, undefined, undefined, { engine: "local" });
  expect(local.result.model).toBe("small");
  local.send(speech(1000));
  local.finish();
  await local.untilEnded();
  expect(local.pieces()).toEqual(["piece 1: 1000 ms"]);
  expect(server.requests).toBe(0);

  dictation.configure({ provider: "local" });
  const cloud = begin(client, undefined, undefined, { engine: provider });
  expect(cloud.result.model).toBe("cloud.custom");
  cloud.send(speech(1000));
  cloud.finish();
  expect(await cloud.untilEnded()).toMatchObject({ reason: "failed" });
  expect(cloud.pieces()).toEqual([]);
  expect(server.requests).toBe(1);
  expect(dictation.state().cloud).toMatchObject({ provider: "local", cloudFallback: true });
});

test("an engine on begin still needs consent and a key on this server", async () => {
  const { client, allow, dictation } = await world(() => {});
  dictation.configure({ provider: "local" });
  const call = () => client.call("dictation.begin", { engine: provider }).error?.code;
  expect(call()).toBe("cloud_consent_needed");
  allow();
  expect(call()).toBe("cloud_key_missing");
});
