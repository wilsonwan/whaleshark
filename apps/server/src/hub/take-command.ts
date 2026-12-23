import { parseArgs } from "node:util";
import { ClientConnection } from "@whaleshark/protocol";
import { z } from "zod";
import { serverApp } from "../app.ts";
import { connectSocket, errorLine, phoneIdPattern } from "../attach.ts";
import { exitCode } from "../exit.ts";
import { resolveDataDir, socketPathFor } from "../paths.ts";
import { firstObject } from "../phones/pair-command.ts";
import { hubTakeLine, maxHubTakeBytes, type HubTakeState } from "./program.ts";

const inputSchema = z.strictObject({ notices: z.array(z.unknown()) });

function parseInput(line: string | undefined) {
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
  const connection = await connectSocket(socketPathFor(dataDir));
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
    done((await client.call("hub.take", { member, notices: input.notices })).state);
  } catch (error) {
    process.stderr.write(
      errorLine(`hub-take: ${error instanceof Error ? error.message : "failed"}`),
    );
    done("invalid", exitCode.failed);
  }
}

export async function runHubTakeCommand(args: readonly string[]): Promise<void> {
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
    process.stderr.write(errorLine("hub-take: usage: hub-take [--data-dir <path>] <id>"));
    process.exitCode = exitCode.usage;
    return;
  }
  await runTake(id, resolveDataDir(dataDir));
}
