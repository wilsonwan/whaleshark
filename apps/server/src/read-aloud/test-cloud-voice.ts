import type { IncomingMessage, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";
import { startProvider } from "../dictation/test-cloud.ts";

export function testWave(pcm: Int16Array, rate: number, channels = 1): Buffer {
  const file = Buffer.alloc(44 + pcm.length * 2);
  file.write("RIFF");
  file.writeUInt32LE(36 + pcm.length * 2, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(channels, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * channels * 2, 28);
  file.writeUInt16LE(channels * 2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(pcm.length * 2, 40);
  for (const [index, sample] of pcm.entries()) file.writeInt16LE(sample, 44 + index * 2);
  return file;
}

export interface Asked {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown> | undefined;
}

/** A stand-in for the services. It keeps what it was asked. */
export async function startVoices(
  answer: (asked: Asked, response: ServerResponse) => void | Promise<void>,
) {
  const asked: Asked[] = [];
  const provider = await startProvider(async (request, response) => {
    const body = (await buffer(request)).toString("utf8");
    const entry = {
      method: request.method ?? "",
      path: request.url ?? "",
      headers: request.headers,
      body: body ? (JSON.parse(body) as Record<string, unknown>) : undefined,
    };
    asked.push(entry);
    await answer(entry, response);
  });
  return { origin: provider.origin, asked, close: provider.close };
}

/** Answers with ten samples for each character said, as each service sends them. */
export function speak({ path, body }: Asked, response: ServerResponse) {
  const text = body?.input ?? body?.text;
  const pcm = new Int16Array(10 * (typeof text === "string" ? text.length : 0)).fill(1000);
  if (body?.response_format === "wav")
    response.writeHead(200, { "Content-Type": "audio/wav" }).end(testWave(pcm, 24_000));
  else if (path.includes("pcm_24000") || body?.response_format === "pcm" || body?.output_format)
    response.writeHead(200, { "Content-Type": "audio/pcm" }).end(Buffer.from(pcm.buffer));
  else response.writeHead(400).end();
}
