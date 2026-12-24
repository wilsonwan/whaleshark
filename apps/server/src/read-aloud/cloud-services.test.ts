import type { ReadAloudService } from "@whaleshark/protocol";
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { afterEach, expect, test } from "vite-plus/test";
import { TestClock } from "../dictation/test-downloads.ts";
import { modelsOf, sayWith, services, voicesOf, type ServiceVoice } from "./cloud-services.ts";
import { speak, startVoices, type Asked } from "./test-cloud-voice.ts";

const opened: Awaited<ReturnType<typeof startVoices>>[] = [];
afterEach(async () => {
  for (const server of opened.splice(0)) await server.close();
});

async function setup(answer: (asked: Asked, response: ServerResponse) => void | Promise<void>) {
  const server = await startVoices(answer);
  opened.push(server);
  const controller = new AbortController();
  const key = randomUUID();
  const access = {
    key: () => key,
    customAddress: `${server.origin}/own/v1/`,
    clock: new TestClock(),
    signal: controller.signal,
    origin: server.origin,
  };
  return { ...server, access, controller, key };
}

const chosen: Record<ReadAloudService, ServiceVoice> = {
  xai: { service: "xai", model: null, voice: "eve" },
  groq: { service: "groq", model: "canopylabs/orpheus-v1-english", voice: "troy" },
  openrouter: { service: "openrouter", model: "x-ai/grok-voice-tts-1.0", voice: "ara" },
  elevenlabs: { service: "elevenlabs", model: "eleven_flash_v2_5", voice: "abc123" },
  custom: { service: "custom", model: "own", voice: "one" },
};

const openAi = (format: string, model: string, voice: string) => ({
  model,
  input: "Hi.",
  voice,
  response_format: format,
});

test.each([
  [
    "xai",
    "https://api.grok.com/v1",
    "/v1/tts",
    {
      text: "Hi.",
      voice_id: "eve",
      language: "auto",
      output_format: { codec: "pcm", sample_rate: 24_000 },
    },
  ],
  [
    "groq",
    "https://api.groq.com/openai/v1",
    "/openai/v1/audio/speech",
    openAi("wav", "canopylabs/orpheus-v1-english", "troy"),
  ],
  [
    "openrouter",
    "https://openrouter.ai/api/v1",
    "/api/v1/audio/speech",
    openAi("pcm", "x-ai/grok-voice-tts-1.0", "ara"),
  ],
  [
    "elevenlabs",
    "https://api.elevenlabs.io",
    "/v1/text-to-speech/abc123?output_format=pcm_24000",
    { text: "Hi.", model_id: "eleven_flash_v2_5" },
  ],
  ["custom", null, "/own/v1/audio/speech", openAi("wav", "own", "one")],
] as const)("%s is asked as its documentation says", async (service, address, path, body) => {
  const { access, asked, key } = await setup(speak);
  expect(services[service].address).toBe(address);
  expect(await sayWith(chosen[service], "Hi.", access)).toEqual(new Int16Array(30).fill(1000));
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ method: "POST", path, body });
  expect(Object.keys(asked[0]!.body!).sort()).toEqual(Object.keys(body).sort());
  const own = service === "elevenlabs" ? "xi-api-key" : "authorization";
  expect(Object.keys(asked[0]!.headers).sort()).toEqual(
    ["connection", "content-length", "content-type", "host", own].sort(),
  );
  expect(asked[0]!.headers[own] === (own === "authorization" ? `Bearer ${key}` : key)).toBe(true);
  expect(access.clock.pending).toBe(0);
});

test("words in brackets are said, and are no directions to the voice", async () => {
  const { access, asked } = await setup(speak);
  await sayWith(chosen.groq, "Add [skip] to <b>it</b>, if 1 < 2.", access);
  expect(asked[0]!.body!.input).toBe("Add (skip) to  b it /b , if 1 < 2.");
});

test("a model that takes no voice is sent none, and a rate that differs is brought to ours", async () => {
  const { access, asked } = await setup((_, response) => {
    response.writeHead(200, { "Content-Type": "audio/pcm" }).end(Buffer.alloc(2 * 44_100));
  });
  const model = "heygen/heygen-voice-1";
  const pcm = await sayWith({ service: "openrouter", model, voice: null }, "Hi.", access);
  expect(pcm).toHaveLength(24_000);
  expect(asked[0]!.body).not.toHaveProperty("voice");
});

test.each([
  [
    401,
    { detail: { status: "x", message: "No credits left" } },
    "elevenlabs",
    "ElevenLabs refused the key. Set a new key in Read aloud settings. It says: No credits left",
  ],
  [401, {}, "groq", "Groq refused the key. Set a new key in Read aloud settings."],
  [
    402,
    { error: { message: "Insufficient credits" } },
    "openrouter",
    "OpenRouter refused the request: Insufficient credits",
  ],
  [400, { error: "Unknown voice" }, "xai", "xAI refused the request: Unknown voice"],
  [429, {}, "groq", "Groq is limiting requests. Try again in a while."],
  [500, "broken", "custom", "Custom failed: HTTP 500"],
  [302, {}, "custom", "Custom answered with a redirect, which is not followed."],
] as const)("%i is told in plain words, once", async (status, body, service, message) => {
  const { access, asked } = await setup((_, response) => {
    response.writeHead(status, { Location: "/elsewhere" }).end(JSON.stringify(body));
  });
  await expect(sayWith(chosen[service], "Hi.", access)).rejects.toThrow(
    expect.objectContaining({ message }),
  );
  expect(asked).toHaveLength(1);
});

test("a failure never repeats the key", async () => {
  const setupParts = await setup((asked, response) => {
    response
      .writeHead(400)
      .end(JSON.stringify({ error: { message: `Bad key ${asked.headers.authorization}` } }));
  });
  const failure = await sayWith(chosen.groq, "Hi.", setupParts.access).catch(String);
  expect(failure).toContain("Bad key");
  expect(String(failure).includes(setupParts.key)).toBe(false);
});

test.each([
  ["groq", "audio/wav", "not a wave"],
  ["custom", "application/octet-stream", "ID3 this is an MP3"],
  ["openrouter", "application/json", '{"url":"elsewhere"}'],
  ["xai", "audio/mpeg", "ID3 this is an MP3"],
] as const)(
  "%s sending %s that is no sound we asked for is not played",
  async (service, type, body) => {
    const { access } = await setup((_, response) => {
      response.writeHead(200, { "Content-Type": type }).end(body);
    });
    await expect(sayWith(chosen[service], "Hi.", access)).rejects.toThrow(
      `${services[service].name} gave an answer the server cannot read.`,
    );
  },
);

test("no sound at all, and a stop, are failures", async () => {
  const { access, controller, asked } = await setup((entry, response) => {
    if (entry.body?.text === "Hi.") response.writeHead(200).end();
  });
  await expect(sayWith(chosen.xai, "Hi.", access)).rejects.toThrow("xAI sent no sound.");
  const waiting = sayWith(chosen.xai, "Wait.", access);
  await expect.poll(() => asked.length).toBe(2);
  controller.abort();
  await expect(waiting).rejects.toThrow();
  expect(access.clock.pending).toBe(0);
});

test("the lists of ElevenLabs come from its account, page by page", async () => {
  const { access, asked } = await setup(({ path }, response) => {
    if (path === "/v1/models")
      return void response.end(
        JSON.stringify([
          { model_id: "eleven_flash_v2_5", name: "Flash", can_do_text_to_speech: true },
          { model_id: "scribe", name: "Scribe", can_do_text_to_speech: false },
        ]),
      );
    const second = path.includes("next_page_token=two");
    response.end(
      JSON.stringify({
        voices: second
          ? [{ voice_id: "v2" }]
          : [{ voice_id: "v1", name: "George", labels: { accent: "british", gender: "male" } }],
        has_more: !second,
        next_page_token: second ? null : "two",
      }),
    );
  });
  expect(await modelsOf("elevenlabs", access)).toEqual([
    { id: "eleven_flash_v2_5", name: "Flash" },
  ]);
  expect(await voicesOf("elevenlabs", "eleven_flash_v2_5", access)).toEqual([
    { id: "v1", name: "George", note: "british, male" },
    { id: "v2", name: "v2" },
  ]);
  expect(asked.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "GET /v1/models",
    "GET /v2/voices?page_size=100&include_total_count=false",
    "GET /v2/voices?page_size=100&include_total_count=false&next_page_token=two",
  ]);
});

test("the lists of the other services, and OpenRouter without models of closed weights", async () => {
  const { access, asked } = await setup(({ path }, response) => {
    if (path === "/v1/tts/voices")
      return void response.end(
        JSON.stringify({ voices: [{ voice_id: "eve", name: "Eve", language: "en" }] }),
      );
    response.end(
      JSON.stringify({
        data: [
          {
            id: "hexgrad/kokoro-82m",
            name: "hexgrad: Kokoro 82M",
            output_modalities: [
              { type: "speech", supported_parameters: { voice: { type: "enum", values: ["x"] } } },
            ],
          },
          { id: "c/d", hugging_face_id: "c/d", output_modalities: [{ type: "speech" }] },
          { id: "closed/voice", name: "Closed", hugging_face_id: null },
          { id: "closed/other", name: "Closed too", hugging_face_id: "" },
        ],
      }),
    );
  });
  expect(await modelsOf("xai", access)).toEqual([]);
  expect(await voicesOf("xai", null, access)).toEqual([{ id: "eve", name: "Eve", note: "en" }]);
  expect(await modelsOf("openrouter", access)).toEqual([
    { id: "hexgrad/kokoro-82m", name: "hexgrad: Kokoro 82M" },
    { id: "c/d", name: "c/d" },
  ]);
  expect(await voicesOf("openrouter", "hexgrad/kokoro-82m", access)).toEqual([
    { id: "x", name: "x" },
  ]);
  expect(await voicesOf("openrouter", "c/d", access)).toEqual([]);
  const before = asked.length;
  const [groq] = await modelsOf("groq", access);
  expect(groq!.id).toBe(services.groq.model);
  expect((await voicesOf("groq", groq!.id, access)).map(({ id }) => id)).toContain(
    services.groq.voice,
  );
  expect(await modelsOf("custom", access)).toEqual([]);
  expect(await voicesOf("custom", "own", access)).toEqual([]);
  expect(asked).toHaveLength(before);
});
