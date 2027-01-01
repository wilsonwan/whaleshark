import type { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { ClientConnection, type PhoneAnswer } from "@whaleshark/protocol";
import { z } from "zod";
import { serverApp } from "../app.ts";
import { connectWaiting, errorLine, phoneIdPattern } from "../attach.ts";
import { exitCode } from "../exit.ts";
import { resolveDataDir } from "../paths.ts";

/** The most a phone may send: its key and its name on one line. */
export const maxAskBytes = 2048;
const askMs = 20_000;

const askSchema = z.strictObject({ key: z.string().max(64), name: z.string().max(1024) });

export type PairStatus = PhoneAnswer | "waiting" | "used" | "not-running" | "invalid";

export const pairStatusLine = (status: PairStatus) => `WHALESHARK-PAIR 1 ${status}\n`;

/** The JSON object on the first line of `input`, or undefined when it is not one, too long or too late. */
export function firstObject(input: Readable, maxBytes: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    let held = Buffer.alloc(0);
    const timer = setTimeout(() => finish(), askMs);
    const finish = (line?: string) => {
      clearTimeout(timer);
      input.off("data", take);
      input.off("end", finish);
      input.off("close", finish);
      resolve(line);
    };
    const take = (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      if (held[0] !== 0x7b) return finish();
      const end = held.indexOf(0x0a);
      if (end >= 0 && end <= maxBytes) finish(held.toString("utf8", 0, end));
      else if (held.length > maxBytes) finish();
    };
    input.on("data", take);
    input.once("end", finish);
    input.once("close", finish);
  });
}

function parseAsk(line: string | undefined) {
  if (line === undefined) return undefined;
  try {
    return askSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

/**
 * What a one-time key runs: reads the phone's key and name, asks the server to ask the person, and
 * prints each status. The phone leaves by ending its input.
 */
async function runPair(id: string, dataDir: string): Promise<void> {
  const done = (status: PairStatus, code: number = 0): void => {
    process.stdout.write(pairStatusLine(status), () => process.exit(code));
  };
  process.stdout.on("error", () => process.exit(0));
  const ask = parseAsk(await firstObject(process.stdin, maxAskBytes));
  if (!ask) return done("invalid", exitCode.usage);
  const connection = await connectWaiting(dataDir, 0);
  if (connection.kind !== "ok") return done("not-running", exitCode.notRunning);
  const { socket } = connection;
  const client = new ClientConnection({
    app: { ...serverApp, name: "whaleshark-pair" },
    write: (bytes) => socket.write(bytes),
    close: () => socket.end(),
    onEvent: (event) => {
      if (event.name === "phones.answered") done(event.data.answer);
    },
    onEnd: () => done("closed"),
  });
  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.once("close", () => client.streamClosed());
  process.stdin.once("end", () => process.exit(0));
  process.stdin.resume();
  client.open();
  try {
    await client.ready;
    const { state } = await client.call("phones.ask", { pairing: id, ...ask });
    if (state === "used") return done("used");
    process.stdout.write(pairStatusLine("waiting"));
  } catch (error) {
    process.stderr.write(errorLine(`pair: ${error instanceof Error ? error.message : "failed"}`));
    done("invalid", exitCode.failed);
  }
}

export async function runPairCommand(args: readonly string[]): Promise<void> {
  let id: string | undefined;
  let dataDir: string | undefined;
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: { "data-dir": { type: "string" } },
      allowPositionals: true,
    });
    if (positionals.length === 1) id = positionals[0];
    dataDir = values["data-dir"];
  } catch {
    id = undefined;
  }
  if (id === undefined || !phoneIdPattern.test(id) || dataDir === "") {
    process.stderr.write(errorLine("pair: usage: pair [--data-dir <path>] <id>"));
    process.exitCode = exitCode.usage;
    return;
  }
  await runPair(id, resolveDataDir(dataDir));
}
