import type { CloudProvider } from "@whaleshark/protocol";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { buffer } from "node:stream/consumers";
import { afterEach, expect, test } from "vite-plus/test";
import { checkAddress, type Resolve } from "./cloud-address.ts";
import { createCloudTranscriber, providers } from "./cloud-providers.ts";
import { startProvider } from "./test-cloud.ts";
import { TestClock } from "./test-downloads.ts";

const servers: Awaited<ReturnType<typeof startProvider>>[] = [];
const pcm = new Int16Array([-32768, 0, 32767]);
const unreadable = "Custom gave an answer the server cannot read.";
const unreachable = "Could not reach Custom. Check this machine's network.";

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function setup(
  answer: Parameters<typeof startProvider>[0],
  provider: CloudProvider = "custom",
) {
  const server = await startProvider(answer);
  servers.push(server);
  const clock = new TestClock();
  const key = randomUUID();
  const options = {
    provider,
    model: providers[provider].model ?? "local/model:1",
    origin: server.origin,
    customAddress: `${server.origin}/test/v1/`,
    key: () => key,
    clock,
  };
  const controller = new AbortController();
  const transcriber = createCloudTranscriber(options);
  return {
    server,
    options,
    clock,
    controller,
    send: (words: string[] = []) => transcriber.transcribe(pcm, words, controller.signal),
  };
}

test.each([
  ["openai", "https://api.openai.com/v1/audio/transcriptions", "gpt-transcribe"],
  ["groq", "https://api.groq.com/openai/v1/audio/transcriptions", "whisper-large-v3-turbo"],
  ["openrouter", "https://openrouter.ai/api/v1/audio/transcriptions", "openai/whisper-large-v3"],
  ["xai", "https://api.x.ai/v1/stt", "grok-voice-transcribe-2.0"],
  ["custom", null, "local/model:1"],
] as const)(
  "%s sends only the prescribed headers, fields, and PCM in a WAV",
  async (provider, address, model) => {
    let form!: FormData;
    let path: string | undefined;
    let authorized = false;
    let headers: string[] = [];
    const { options, send, server, clock } = await setup(async (request, response) => {
      authorized = request.headers.authorization === `Bearer ${options.key()}`;
      headers = Object.keys(request.headers).sort();
      path = `${request.method} ${request.url}`;
      form = await new Response(await buffer(request), {
        headers: { "Content-Type": request.headers["content-type"]! },
      }).formData();
      response.end(JSON.stringify({ text: "a piece" }));
    }, provider);
    expect(providers[provider].address).toBe(address);
    const term = "🐳".repeat(588);
    const words =
      provider === "xai"
        ? Array.from({ length: 101 }, (_, index) => `${index} ${"🐳".repeat(50)}`)
        : ["Cat", term, "extra"];
    expect(await send(words)).toBe("a piece");
    expect(clock.pending).toBe(0);
    expect(server.requests).toBe(1);
    expect(authorized).toBe(true);
    expect(headers).toEqual([
      "authorization",
      "connection",
      "content-length",
      "content-type",
      "host",
    ]);
    expect(path).toBe(
      `POST ${address ? new URL(address).pathname : "/test/v1/audio/transcriptions"}`,
    );
    expect(form.get("model")).toBe(model);
    if (provider === "xai") {
      expect([...form.keys()]).toEqual(["model", ...Array(100).fill("keyterm"), "file"]);
      expect(form.getAll("keyterm")).toEqual(
        words.slice(0, 100).map((word) => Array.from(word).slice(0, 50).join("")),
      );
    } else {
      expect([...form.keys()]).toEqual(["file", "model", "response_format", "prompt"]);
      expect(form.get("response_format")).toBe("json");
      expect(form.get("prompt")).toBe(`Terms: Cat, ${term}`);
    }
    const file = form.get("file") as File;
    expect(file.type).toBe("audio/wav");
    expect(Buffer.from(await file.arrayBuffer()).toString("hex")).toBe(
      "524946462a00000057415645666d74201000000001000100803e0000007d000002001000646174610600000000800000ff7f",
    );
  },
);

test("a term that would exceed 600 characters ends the prompt even when later terms fit", async () => {
  let prompt: FormDataEntryValue | null = null;
  const { send } = await setup(async (request, response) => {
    const form = await new Response(await buffer(request), {
      headers: { "Content-Type": request.headers["content-type"]! },
    }).formData();
    prompt = form.get("prompt");
    response.end('{"text":""}');
  });
  expect(await send(["a", "b".repeat(591), "c"])).toBe("");
  expect(prompt).toBe("Terms: a");
});

test.each([
  [401, "Custom refused the key. Set a new key in Dictation settings."],
  [403, "Custom refused the key. Set a new key in Dictation settings."],
  [413, "Custom refused the audio as too large."],
  [429, "Custom is limiting requests. Try again in a while."],
  [400, "Custom refused the request: Bad audio"],
  [503, "Custom failed: Bad audio"],
  [201, unreadable],
])("%i gives a single failure without a retry", async (status, message) => {
  const { send, server, clock } = await setup((_, response) => {
    response
      .writeHead(status)
      .end(JSON.stringify({ text: "unexpected", error: { message: "Bad audio" } }));
  });
  await expect(send()).rejects.toThrow(message);
  expect(server.requests).toBe(1);
  expect(clock.pending).toBe(0);
});

test("a redirect to the same server is not followed", async () => {
  const { send, server } = await setup((_, response) => {
    response.writeHead(307, { Location: "/other" }).end();
  });
  await expect(send()).rejects.toThrow("Custom answered with a redirect, which is not followed.");
  expect(server.requests).toBe(1);
});

test.each(["not JSON", "null", "{}", '{"text":false}', '{"text":null}', ""])(
  "refuses %j",
  async (body) => {
    const { send } = await setup((_, response) => {
      response.end(body);
    });
    await expect(send()).rejects.toThrow(unreadable);
  },
);

test("rejects invalid UTF-8 even within a string", async () => {
  const { send } = await setup((_, response) => {
    response.write('{"text":"');
    response.write(Buffer.from([255]));
    response.end('"}');
  });
  await expect(send()).rejects.toThrow(unreadable);
});

test("cuts a 1 MiB reply's text at 20,000 characters and removes any key before cutting", async () => {
  const { send, options } = await setup((_, response) => {
    const raw = JSON.stringify({ text: `word\n${options.key()}\t${"🐳".repeat(20_001)}` });
    response.end(raw + " ".repeat(1024 * 1024 - Buffer.byteLength(raw)));
  });
  const text = await send();
  expect(text.includes(options.key())).toBe(false);
  expect(text).toBe("word   " + "🐳".repeat(19_993));
});

test("a 64 KiB error message loses controls, repeated keys and everything beyond 300 characters", async () => {
  const { send, options } = await setup((_, response) => {
    const key = options.key();
    const raw = JSON.stringify({
      error: {
        message: `${key}\n${key.slice(0, 3)}\u0000${key.slice(3)}\u009f${"🐳".repeat(301)}`,
      },
    });
    response.writeHead(502).end(raw + " ".repeat(64 * 1024 - Buffer.byteLength(raw)));
  });
  const detail = await send().catch((error: Error) => error.message);
  expect(detail.includes(options.key())).toBe(false);
  expect(detail).toBe("Custom failed: " + "?".repeat(300));
});

test("cleaning an error for the log cannot reassemble a key", async () => {
  const key = randomUUID().replace("-", "?");
  const { options, controller } = await setup((_, response) => {
    response
      .writeHead(500)
      .end(JSON.stringify({ error: { message: `Bad ${key.replace("?", "🐳")}` } }));
  });
  const provider = createCloudTranscriber({ ...options, key: () => key });
  const detail = await provider
    .transcribe(pcm, [], controller.signal)
    .catch((error: Error) => error.message);
  expect(detail.includes(key)).toBe(false);
  expect(detail).toBe("Custom failed: Bad");
});

test.each([
  [200, 1024 * 1024, unreadable],
  [500, 64 * 1024, "Custom failed: HTTP 500"],
])("stops reading a %i body as soon as it exceeds %i bytes", async (status, limit, message) => {
  let closed!: Promise<unknown>;
  const { send } = await setup((_, response) => {
    closed = once(response, "close");
    response.writeHead(status);
    response.write(Buffer.alloc(limit + 1, 32));
  });
  await expect(send()).rejects.toThrow(message);
  await closed;
});

test("a huge response header is unreadable", async () => {
  const { send } = await setup((_, response) => {
    response.writeHead(200, { "X-Large": "x".repeat(8 * 1024) }).end('{"text":"text"}');
  });
  await expect(send()).rejects.toThrow(unreadable);
});

test("a protocol switch is unreadable", async () => {
  const { send } = await setup((_, response) => {
    response.writeHead(101, { Connection: "Upgrade", Upgrade: "other" }).end();
  });
  await expect(send()).rejects.toThrow(unreadable);
});

test("a dropped connection in the middle of a valid JSON body is a network failure", async () => {
  const { send, server } = await setup((_, response) => {
    response.writeHead(200, { "Content-Length": 100 });
    response.write('{"text":"short"}', () => response.destroy());
  });
  await expect(send()).rejects.toThrow(unreachable);
  expect(server.requests).toBe(1);
});

test.each(["headers", "body"])(
  "the 30-second limit aborts a stalled response before the %s",
  async (stage) => {
    let started!: () => void;
    let closed!: Promise<unknown>;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { send, clock, server } = await setup((_, response) => {
      closed = once(response, "close");
      if (stage === "body") response.write('{"text":"', started);
      else started();
    });
    const result = send();
    await waiting;
    clock.advance(29_999);
    expect(clock.pending).toBe(1);
    clock.advance(1);
    await expect(result).rejects.toThrow("Custom did not answer within 30 seconds.");
    await closed;
    expect(clock.pending).toBe(0);
    expect(server.requests).toBe(1);
  },
);

test("a cancelled request never starts, even if cancelled while the body is prepared", async () => {
  const { send, controller, server } = await setup((_, response) => {
    response.end('{"text":"text"}');
  });
  const result = send();
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(server.requests).toBe(0);
});

test("the socket uses the one checked DNS answer, even when the host changes after saving", async () => {
  const { server, options, controller } = await setup((_, response) => {
    response.end('{"text":"text"}');
  });
  const address = server.origin.replace("127.0.0.1", "localhost");
  const lookups: string[] = [];
  const resolve: Resolve = async (hostname) => {
    lookups.push(hostname);
    return lookups.length < 3 ? [{ address: "127.0.0.1", family: 4 }] : [];
  };
  await checkAddress(address, resolve);
  const client = createCloudTranscriber({ ...options, customAddress: address, resolve });
  expect(await client.transcribe(pcm, [], controller.signal)).toBe("text");
  expect(lookups).toEqual(["localhost", "localhost"]);
  await expect(client.transcribe(pcm, [], controller.signal)).rejects.toMatchObject({
    code: "invalid_params",
  });
  expect(lookups).toHaveLength(3);
  expect(server.requests).toBe(1);
});

test("a custom hostname cannot point back to a local server after it was saved as public", async () => {
  const { server, options, controller } = await setup((_, response) => {
    response.end('{"text":"text"}');
  });
  const address = server.origin.replace("http://127.0.0.1", "https://speech.example");
  let first = true;
  const resolve: Resolve = async () => {
    const ip = first ? "1.1.1.1" : "127.0.0.1";
    first = false;
    return [{ address: ip, family: 4 }];
  };
  await checkAddress(address, resolve);
  const client = createCloudTranscriber({ ...options, customAddress: address, resolve });
  await expect(client.transcribe(pcm, [], controller.signal)).rejects.toMatchObject({
    code: "invalid_params",
  });
  expect(server.requests).toBe(0);
});

test("a DNS error during a request is a network failure", async () => {
  const client = createCloudTranscriber({
    provider: "custom",
    model: "model",
    key: () => randomUUID(),
    clock: new TestClock(),
    customAddress: "https://speech.example",
    resolve: async () => {
      throw new Error("DNS failed");
    },
  });
  await expect(client.transcribe(pcm, [], new AbortController().signal)).rejects.toThrow(
    unreachable,
  );
});
