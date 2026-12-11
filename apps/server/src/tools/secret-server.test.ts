import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { errorCode, type KnownItem, type SessionState } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  secretCancelledMessage,
  secretCommand,
  secretEchoPrefix,
  secretHashPrefix,
  secretLabel,
  secretOutputPrefix,
  secretRawPrefix,
  secretReason,
  secretRefusedMessage,
  secretTool,
  sinkVariable,
} from "../fake-tool-scripts.ts";
import { rawLogFileName, logsFolderName } from "../raw-log.ts";
import {
  connect,
  dataDir,
  entityData,
  home,
  known,
  refusal,
  root,
  sleep,
  start,
  startSession,
  states,
  stop,
  turn,
  timeline,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  type RequestItem,
} from "../test-session-server.ts";
import { withTimeout, type ProtocolClient, type ServerProcess } from "../test-support.ts";
import { secretOpenText, secretRefusedText } from "./ask-for-secret.ts";
import { agentClosedText, stoppingText, turnStoppedText } from "./calls.ts";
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

/** A value made for one test, holding a quote, a backslash and a non-ASCII letter. */
function madeValue(): { value: string; random: string } {
  const random = randomBytes(12).toString("hex");
  return { value: `${random}"\\é${random.slice(0, 5)}`, random };
}

/** The forms a value takes in a file: its UTF-8 bytes, as inside a JSON string, and its random part. */
function needlesOf({ value, random }: { value: string; random: string }): Buffer[] {
  return [Buffer.from(value), Buffer.from(JSON.stringify(value).slice(1, -1)), Buffer.from(random)];
}

const hashOf = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

async function until<T>(found: () => T | undefined | Promise<T | undefined>, what: string) {
  const begun = Date.now();
  for (;;) {
    const value = await found();
    if (value !== undefined) return value;
    if (Date.now() - begun > 30_000) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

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

/** Plays a script in a new session and waits until its request is open. */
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

/** The paths under the data and home folders that hold any needle, and a count of files read. */
function holding(needles: readonly Buffer[]): { found: string[]; read: number } {
  const paths = [...filesUnder(dataDir), ...filesUnder(home)];
  const found = paths.filter((path) => {
    const bytes = readFileSync(path);
    return needles.some((needle) => bytes.includes(needle));
  });
  return { found, read: paths.length };
}

describe("the secret scripts", () => {
  test("tools-secret: the request opens, a given value reaches the agent exactly, and the item says only that it was answered", async () => {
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
    const log = server.stderr();
    expect(log).toContain(`Opened the secret ${request} in session ${session}`);
    expect(log).toContain(`Closed the secret ${request} in session ${session} as answered`);
    for (const text of [made.value, made.random, secretLabel, secretReason]) {
      expect(log).not.toContain(text);
    }
  });

  test("tools-secret refused: the item is dismissed, the call gets the refusal and the agent says so", async () => {
    const { client, session, request, from } = await ask("tools-secret");
    await give(client, session, request, null);
    await finished(client, session, from);
    expect((await agentTexts(client, session)).at(-1)).toBe(secretRefusedMessage);
    expect(await requestItems(client, session)).toMatchObject([{ outcome: "dismissed" }]);
    expect(await endedOnce()).toBe(`tool error: ${secretRefusedText}`);
  });

  test("tools-secret-twice: one request opens, the second call gets the error, and the first gets the value", async () => {
    const { client, session, request, from } = await ask("tools-secret-twice");
    expect(await requestItems(client, session)).toHaveLength(1);
    const made = madeValue();
    await give(client, session, request, made.value);
    await finished(client, session, from);
    expect(await requestItems(client, session)).toMatchObject([{ outcome: "answered" }]);
    const text = (await agentTexts(client, session)).at(-1) as string;
    expect(
      text
        .split("\n")
        .map((line) => line.replace(/^(first|second): /, ""))
        .sort(),
    ).toEqual(
      [`result (${Buffer.byteLength(made.value)} bytes)`, `tool error: ${secretOpenText}`].sort(),
    );
    expect(ended().sort()).toEqual(
      [`result (${Buffer.byteLength(made.value)} bytes)`, `tool error: ${secretOpenText}`].sort(),
    );
  });

  test("tools-secret-cancel: the agent cancels after a second, the request is cancelled, the session works again, and the turn ends", async () => {
    const { client, session, request, from } = await ask("tools-secret-cancel");
    await until(async () => {
      const [item] = await requestItems(client, session);
      return item?.outcome === "cancelled" ? item : undefined;
    }, "the request to be cancelled");
    await finished(client, session, from);
    expect(distinct(states(client, session, from))).toEqual([
      "working",
      "needs-you",
      "working",
      "done",
    ]);
    expect((await agentTexts(client, session)).at(-1)).toMatch(
      new RegExp(`^${secretTool} gave failed: .*${secretCancelledMessage}$`),
    );
    expect(await endedOnce()).toMatch(new RegExp(`^failed: .*${secretCancelledMessage}$`));
    expect(await refusal(give(client, session, request, "late-value-for-test"))).toMatchObject({
      code: errorCode.requestClosed,
    });
  });
});

describe("how it ends", () => {
  test("the user stops the turn: the request is cancelled, the call gets the stopped error, and a later answer gets request_closed", async () => {
    const { client, session, request } = await ask("tools-secret");
    await client.client.call("sessions.stop", { session });
    expect(await requestItems(client, session)).toMatchObject([{ outcome: "cancelled" }]);
    expect(await endedOnce()).toBe(`tool error: ${turnStoppedText}`);
    expect(states(client, session).at(-1)).toBe("stopped");
    expect(await refusal(give(client, session, request, "late-value-for-test"))).toMatchObject({
      code: errorCode.requestClosed,
    });
  });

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
    await mcp.close();
    await until(async () => {
      const [item] = await requestItems(client, session);
      return item?.outcome === "cancelled" ? item : undefined;
    }, "the request to be cancelled");
    expect(distinct(states(client, session, from)).slice(-2)).toEqual(["needs-you", "working"]);
    expect(server.stderr()).toContain(
      `Closed the secret ${(open as RequestItem).request} in session ${session} as cancelled`,
    );
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
  });

  test("the token is revoked while the call waits: the request is cancelled, the call gets the closed error, and the token is refused", async () => {
    const { client, session, request, url } = await ask("tools-secret-deaf");
    const { token } = sink.toolsMessages()[0] as { token: string };
    await client.client.call("sessions.stop", { session });
    expect(await requestItems(client, session)).toMatchObject([{ outcome: "cancelled" }]);
    expect(await endedOnce()).toBe(`tool error: ${agentClosedText}`);
    const after = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: "{}",
    });
    expect(after.status).toBe(401);
    expect(await refusal(give(client, session, request, "late-value-for-test"))).toMatchObject({
      code: errorCode.requestClosed,
    });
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
    expect(next.server.stderr()).toContain(
      `Closed the secret ${request} in session ${session} as cancelled`,
    );
    expect(await entityData(later, "session", session)).toMatchObject({ state: "stopped" });
    expect(await refusal(give(later, session, request, "late-value-for-test"))).toMatchObject({
      code: errorCode.requestClosed,
    });
  });

  test("the server is killed while the request is open: the next start cancels it, and a value never given is in no file", async () => {
    const { server, session, request } = await ask("tools-secret");
    const never = madeValue();
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
    const next = await startServer();
    const later = await connect();
    expect(await requestItems(later, session)).toMatchObject([{ request, outcome: "cancelled" }]);
    expect(known(await timeline(later, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "interrupted",
    });
    expect(next.server.stderr()).toContain(
      `Closed the secret ${request} in session ${session} as cancelled`,
    );
    const scan = holding(needlesOf(never));
    expect(scan.read).toBeGreaterThan(0);
    expect(scan.found).toEqual([]);
  });
});

describe("the secret stays out of everything", () => {
  test("a value echoed in a message, a tool's output and a raw line is in no file while the server runs, nor after it stopped, nor in its output", async () => {
    const { server, client, session, request, from } = await ask("tools-secret");
    const made = madeValue();
    const needles = needlesOf(made);
    await give(client, session, request, made.value);
    await finished(client, session, from);
    expect((await agentTexts(client, session)).at(-1)).toBe(
      `${secretHashPrefix}${hashOf(made.value)}`,
    );

    const running = holding(needles);
    expect(running.read).toBeGreaterThan(0);
    expect(running.found).toEqual([]);
    const outputs = () => Buffer.from(server.stdout() + server.stderr());
    expect(needles.some((needle) => outputs().includes(needle))).toBe(false);

    const raw = readFileSync(join(dataDir, logsFolderName, rawLogFileName), "utf8");
    expect(raw).toContain(`${secretRawPrefix}${secretMark}`);
    expect(raw).toContain(`${secretEchoPrefix}${secretMark}`);

    await stop(server);
    const stopped = holding(needles);
    expect(stopped.read).toBeGreaterThan(0);
    expect(stopped.found).toEqual([]);
    expect(needles.some((needle) => outputs().includes(needle))).toBe(false);
  });

  test("a value echoed in a message, a tool's output and a raw line is scrubbed in the timeline and the raw log, in both forms", async () => {
    const { client, session, request, from } = await ask("tools-secret");
    const made = madeValue();
    await give(client, session, request, made.value);
    await finished(client, session, from);
    const items = known(await timeline(client, session));
    const whole = JSON.stringify(items);
    expect(whole).not.toContain(made.random);
    const message = items.find(
      (item): item is Extract<KnownItem, { kind: "agent" }> =>
        item.kind === "agent" && item.text.startsWith(secretEchoPrefix),
    );
    expect(message?.text).toBe(`${secretEchoPrefix}${secretMark}`);
    const tool = items.find((item) => item.kind === "tool" && item.tool.kind === "command");
    expect(tool).toMatchObject({
      tool: { command: secretCommand, output: `${secretOutputPrefix}${secretMark}\n` },
    });

    const lines = readFileSync(join(dataDir, logsFolderName, rawLogFileName), "utf8").split("\n");
    for (const line of lines) {
      expect(line).not.toContain(made.random);
    }
    expect(lines.filter((line) => line.endsWith(` ${secretRawPrefix}${secretMark}`))).toHaveLength(
      1,
    );
    const events = lines.filter((line) => line.includes('"type":"item-added"'));
    expect(events.some((line) => line.includes(`${secretEchoPrefix}${secretMark}`))).toBe(true);
    const appended = lines.filter((line) => line.includes('"type":"text-appended"'));
    expect(appended).toHaveLength(1);
    expect(appended[0]).toContain(`${secretOutputPrefix}${secretMark}`);
  });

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
    await until(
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
      "the watcher to see the last message",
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

describe("answers that meet", () => {
  test("two clients answer the same request at once: one wins, the other gets request_closed, and the agent receives one value", async () => {
    const { client, session, request, from } = await ask("tools-secret");
    const other = await connect();
    const first = madeValue();
    const second = madeValue();
    const results = await Promise.allSettled([
      give(client, session, request, first.value),
      give(other, session, request, second.value),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((result) => result.status === "rejected");
    expect(await refusal(Promise.reject((lost as PromiseRejectedResult).reason))).toMatchObject({
      code: errorCode.requestClosed,
    });
    await finished(client, session, from);
    const won = results[0]?.status === "fulfilled" ? first : second;
    expect((await agentTexts(client, session)).at(-1)).toBe(
      `${secretHashPrefix}${hashOf(won.value)}`,
    );
    expect(sink.ended(secretTool)).toHaveLength(1);
  });

  test("a client that answers and closes its connection at once: the agent still receives the value once, and the session goes on", async () => {
    const { client, session, request } = await ask("tools-secret");
    const made = madeValue();
    void give(client, session, request, made.value).catch(() => {});
    client.socket.end();
    const watcher = await connect();
    const last = `${secretHashPrefix}${hashOf(made.value)}`;
    await until(
      async () => ((await agentTexts(watcher, session)).at(-1) === last ? true : undefined),
      "the agent's last message",
    );
    expect(await requestItems(watcher, session)).toMatchObject([{ outcome: "answered" }]);
    expect(sink.ended(secretTool)).toHaveLength(1);
    expect(await turn(watcher, session, "tools-message")).toBe("done");
  });
});
