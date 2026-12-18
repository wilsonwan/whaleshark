import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { errorCode, type SessionState } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  secretEchoPrefix,
  secretHashPrefix,
  secretLabel,
  secretRawPrefix,
  secretReason,
  secretTool,
  sinkVariable,
} from "../fake-tool-scripts.ts";
import { logsFolderName } from "@whaleshark/server-release";
import { rawLogFileName } from "../raw-log.ts";
import {
  connect,
  dataDir,
  entityData,
  home,
  known,
  refusal,
  root,
  waitForTimeline,
  start,
  startSession,
  states,
  stop,
  timeline,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  type RequestItem,
} from "../test-session-server.ts";
import { type ProtocolClient, type ServerProcess } from "../test-support.ts";
import { stoppingText } from "./calls.ts";
import { secretMark } from "../given-secrets.ts";
import { FakeSink } from "./test-sink.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

let sink: FakeSink;
const mcpClients: Client[] = [];

beforeEach(async () => {
  sink = await FakeSink.open(join(root, "sink.sock"));
});

afterEach(async () => {
  for (const client of mcpClients.splice(0)) await client.close().catch(() => {});
  await sink.close();
});

function madeValue(): { value: string; random: string } {
  const random = randomBytes(12).toString("hex");
  return { value: `${random}"\\é${random.slice(0, 5)}`, random };
}

function needlesOf({ value, random }: { value: string; random: string }): Buffer[] {
  return [Buffer.from(value), Buffer.from(JSON.stringify(value).slice(1, -1)), Buffer.from(random)];
}

const hashOf = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

async function startServer(): Promise<{ server: ServerProcess; url: string }> {
  const server = await start("sessions", { [sinkVariable]: sink.path });
  const match = /^Serving tools to agents at (http:\/\/127\.0\.0\.1:\d+\/mcp)$/m.exec(
    server.stderr(),
  );
  if (match?.[1] === undefined) throw new Error("The server did not say where it serves tools");
  return { server, url: match[1] };
}

interface Asked {
  server: ServerProcess;
  client: ProtocolClient;
  session: string;
  request: string;
  from: number;
  url: string;
}

async function expectLog(server: ServerProcess, line: string) {
  await server.waitForLog(new RegExp(line));
  expect(server.stderr()).toContain(line);
}

async function ask(script: string): Promise<Asked> {
  const { server, url } = await startServer();
  const client = await connect();
  const session = await startSession(client);
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: script });
  const [request] = await waitForOpenRequests(client, session);
  return { server, client, session, request: (request as RequestItem).request, from, url };
}

function give(client: ProtocolClient, session: string, request: string, value: string | null) {
  return client.client.call("sessions.answer", {
    session,
    request,
    answer: { kind: "secret", value },
  });
}

async function requestItems(client: ProtocolClient, session: string): Promise<RequestItem[]> {
  return known(await timeline(client, session)).filter(
    (item): item is RequestItem => item.kind === "request",
  );
}

async function agentTexts(client: ProtocolClient, session: string): Promise<string[]> {
  return known(await timeline(client, session)).flatMap((item) =>
    item.kind === "agent" ? [item.text] : [],
  );
}

const finished = (client: ProtocolClient, session: string, from: number) =>
  waitForState(client, session, "done", from);

const distinct = (list: SessionState[]) => list.filter((state, index) => state !== list[index - 1]);

const ended = (name = secretTool) => sink.ended(name).map((each) => each.outcome);

async function endedOnce(name = secretTool): Promise<string> {
  const [outcome] = await sink.waitFor(
    () => (sink.ended(name).length > 0 ? ended(name) : undefined),
    `the call of ${name} to end`,
  );
  return outcome as string;
}

function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true);
}

function holding(needles: readonly Buffer[]): { found: string[]; read: number } {
  const paths = [...filesUnder(dataDir), ...filesUnder(home)];
  const found = paths.filter((path) => {
    const bytes = readFileSync(path);
    return needles.some((needle) => bytes.includes(needle));
  });
  return { found, read: paths.length };
}

describe("the secret scripts", () => {
  test("tools-secret: the request opens, a given value reaches the agent exactly, the item says only that it was answered, and the value is in no file or output", async () => {
    const { server, client, session, request, from } = await ask("tools-secret");
    const made = madeValue();
    expect(
      known(await timeline(client, session)).find((item) => item.kind === "request"),
    ).toMatchObject({
      outcome: "open",
      details: { kind: "secret", label: secretLabel, reason: secretReason },
    });
    expect(states(client, session, from).at(-1)).toBe("needs-you");
    await give(client, session, request, made.value);
    await finished(client, session, from);
    const texts = await agentTexts(client, session);
    expect(texts.at(-1)).toBe(`${secretHashPrefix}${hashOf(made.value)}`);
    const [item] = await requestItems(client, session);
    expect(item).toMatchObject({ outcome: "answered" });
    expect(Object.keys(item as RequestItem).sort()).toEqual(
      ["details", "id", "outcome", "request", "rev", "seq", "time", "kind"].sort(),
    );
    expect(ended()).toEqual([`result (${Buffer.byteLength(made.value)} bytes)`]);
    await expectLog(server, `Closed the secret ${request} in session ${session} as answered`);
    const log = server.stderr();
    expect(log).toContain(`Opened the secret ${request} in session ${session}`);
    for (const text of [made.value, made.random, secretLabel, secretReason]) {
      expect(log).not.toContain(text);
    }
    const needles = needlesOf(made);
    const raw = readFileSync(join(dataDir, logsFolderName, rawLogFileName), "utf8");
    expect(raw).toContain(`${secretRawPrefix}${secretMark}`);
    expect(raw).toContain(`${secretEchoPrefix}${secretMark}`);
    const running = holding(needles);
    await stop(server);
    for (const scan of [running, holding(needles)]) {
      expect(scan.read).toBeGreaterThan(0);
      expect(scan.found).toEqual([]);
    }
    const outputs = Buffer.from(server.stdout() + server.stderr());
    expect(needles.some((needle) => outputs.includes(needle))).toBe(false);
  });
});

describe("how it ends", () => {
  test("the agent closes its connection: the request is cancelled, nothing more is sent, and the session works again", async () => {
    const { server, url } = await startServer();
    const client = await connect();
    const session = await startSession(client);
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "tools-turn-wait" });
    const { token } = await sink.waitFor(() => sink.toolsMessages()[0], "the fake's tools");
    const mcp = new Client({ name: "whaleshark-test", version: "1.0.0" });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    const asking = mcp.callTool({ name: secretTool, arguments: { label: secretLabel } });
    asking.catch(() => {});
    const [open] = await waitForOpenRequests(client, session);
    expect(open).toMatchObject({ details: { kind: "secret", label: secretLabel, reason: null } });
    server.child.stderr!.pause();
    await mcp.close();
    await waitForTimeline(
      session,
      async () => {
        const [item] = await requestItems(client, session);
        return item?.outcome === "cancelled" ? item : undefined;
      },
      30000,
      () => "The request was not cancelled",
    );
    expect(distinct(states(client, session, from)).slice(-2)).toEqual(["needs-you", "working"]);
    const closed = `Closed the secret ${(open as RequestItem).request} in session ${session} as cancelled`;
    expect(server.stderr()).not.toContain(closed);
    server.child.stderr!.resume();
    await expectLog(server, closed);
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
  });

  test("the server stops while the request is open: the call gets the stopping error, and the next start cancels the request and interrupts the turn", async () => {
    const { server, session, request } = await ask("tools-secret");
    await stop(server);
    expect(await endedOnce()).toBe(`tool error: ${stoppingText}`);
    const next = await startServer();
    const later = await connect();
    const [item] = await requestItems(later, session);
    expect(item).toMatchObject({ request, outcome: "cancelled" });
    expect(known(await timeline(later, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "interrupted",
    });
    await expectLog(next.server, `Closed the secret ${request} in session ${session} as cancelled`);
    expect(await entityData(later, "session", session)).toMatchObject({ state: "stopped" });
    expect(await refusal(give(later, session, request, "late-value-for-test"))).toMatchObject({
      code: errorCode.requestClosed,
    });
  });
});

describe("the secret stays out of everything", () => {
  test("a second connection subscribed to the timeline and the directory receives no frame holding the value", async () => {
    const { server } = await startServer();
    const first = await connect();
    const session = await startSession(first);
    const watcher = await connect();
    const received: Buffer[] = [];
    watcher.socket.on("data", (chunk: Buffer) => received.push(chunk));
    await watcher.client.call("timeline.subscribe", { session });
    const from = first.events.length;
    await first.client.call("sessions.send", { session, text: "tools-secret" });
    const [open] = await waitForOpenRequests(first, session);
    const made = madeValue();
    await give(first, session, (open as RequestItem).request, made.value);
    await finished(first, session, from);
    await watcher.waitForChange(
      () =>
        watcher.events.some(
          (event) =>
            event.name === "timeline.changed" &&
            event.data.items.some(
              (item) => item.kind === "agent" && item.text.startsWith(secretHashPrefix),
            ),
        )
          ? true
          : undefined,
      30000,
      () => "The watcher did not see the last message",
    );
    const bytes = Buffer.concat(received);
    expect(bytes.includes(Buffer.from(secretLabel))).toBe(true);
    expect(bytes.includes(Buffer.from(secretMark))).toBe(true);
    for (const needle of needlesOf(made)) expect(bytes.includes(needle)).toBe(false);
    for (const needle of needlesOf(made)) {
      expect(Buffer.from(JSON.stringify(watcher.events)).includes(needle)).toBe(false);
    }
    expect(server.stderr()).not.toContain(made.random);
  });
});
