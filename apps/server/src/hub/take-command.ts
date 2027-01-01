import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { ClientConnection, deviceReportSchema } from "@whaleshark/protocol";
import { z } from "zod";
import { serverApp } from "../app.ts";
import { connectWaiting, errorLine, phoneIdPattern, relay } from "../attach.ts";
import { exitCode } from "../exit.ts";
import { maxSocketPathBytes, resolveDataDir, socketPathFor } from "../paths.ts";
import { firstObject } from "../phones/pair-command.ts";
import {
  hubAddressesLine,
  hubDevicesLine,
  hubSockets,
  hubTakeLine,
  linksSocketName,
  maxHubTakeBytes,
  memberGreeting,
  type HubTakeState,
} from "./program.ts";

const inputSchema = z.strictObject({
  devices: deviceReportSchema.optional(),
  notices: z.array(z.unknown()),
});

export function parseInput(line: string | undefined) {
  if (line === undefined) return undefined;
  try {
    return inputSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

/** What the key of a computer that joined runs: it gives the notices on its input to the server. */
async function runTake(member: string, dataDir: string): Promise<void> {
  const done = (state: HubTakeState, code: number = 0): void => {
    process.stdout.write(hubTakeLine(state), () => process.exit(code));
  };
  process.stdout.on("error", () => process.exit(0));
  const input = parseInput(await firstObject(process.stdin, maxHubTakeBytes));
  if (!input) return done("invalid", exitCode.usage);
  const connection = await connectWaiting(dataDir, 0);
  if (connection.kind !== "ok") return done("not-running", exitCode.notRunning);
  const { socket } = connection;
  const client = new ClientConnection({
    app: { ...serverApp, name: "whaleshark-hub-take" },
    write: (bytes) => socket.write(bytes),
    close: () => socket.end(),
    onEvent: () => {},
    onEnd: () => done("not-running", exitCode.notRunning),
  });
  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.once("close", () => client.streamClosed());
  client.open();
  try {
    await client.ready;
    const { state, addresses, devices } = await client.call("hub.take", { member, ...input });
    if (devices) process.stdout.write(hubDevicesLine(devices));
    if (addresses) process.stdout.write(hubAddressesLine(addresses));
    done(state);
  } catch (error) {
    process.stderr.write(
      errorLine(`hub-take: ${error instanceof Error ? error.message : "failed"}`),
    );
    done("invalid", exitCode.failed);
  }
}

/** Passes bytes between the computer that joined and the server, which tells what they may ask. */
async function runSocket(member: string, dataDir: string, name: string): Promise<void> {
  process.stdout.on("error", () => process.exit(0));
  const path = join(dirname(socketPathFor(dataDir)), name);
  const socket =
    Buffer.byteLength(path) > maxSocketPathBytes
      ? undefined
      : await new Promise<Socket | undefined>((resolve) => {
          const line = connect(path);
          line.once("error", () => resolve(undefined));
          line.once("connect", () => resolve(line));
        });
  if (!socket) {
    process.stdout.write(hubTakeLine("not-running"), () => process.exit(exitCode.notRunning));
    return;
  }
  process.stdout.write(hubTakeLine("open"));
  socket.write(memberGreeting(member));
  await relay(socket, process.stdin, process.stdout);
  process.exit(0);
}

function readArguments(name: string, args: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: { "data-dir": { type: "string" } },
      allowPositionals: true,
    });
    const [id = ""] = positionals;
    const dataDir = values["data-dir"];
    if (positionals.length === 1 && phoneIdPattern.test(id) && dataDir !== "")
      return { id, folder: resolveDataDir(dataDir) };
  } catch {
    // Reported below.
  }
  process.stderr.write(errorLine(`${name}: usage: ${name} [--data-dir <path>] <id>`));
  process.exitCode = exitCode.usage;
  return undefined;
}

export async function runHubTakeCommand(args: readonly string[]): Promise<void> {
  const read = readArguments("hub-take", args);
  if (!read) return;
  const socket = hubSockets.get(process.env.SSH_ORIGINAL_COMMAND);
  const { id, folder } = read;
  await (socket === undefined ? runTake(id, folder) : runSocket(id, folder, socket));
}

/** What the key of a linked computer runs here, whatever that computer asked for. */
export async function runLinkTakeCommand(args: readonly string[]): Promise<void> {
  const read = readArguments("link-take", args);
  if (read) await runSocket(read.id, read.folder, linksSocketName);
}
