import { appUri } from "@whaleshark/protocol";
import { Writable } from "node:stream";
import {
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { serverApp } from "../app.ts";
import { appListing } from "./mcp-requests.ts";
import { parseExactly } from "./exact-json.ts";
import type { HubQuestion } from "./mcp-line.ts";
import type { Outcome } from "./mcp-session.ts";

type Fields = Record<string, unknown>;
type Spoken = { id?: number | string; method?: string; params?: Fields };

const methodNotFound = -32601;
const serverError = -32000;

export interface SpeakerOptions {
  /** The name that agents see. */
  name: string;
  server: string;
  session: number;
  connect: () => Promise<boolean>;
  ask: (question: HubQuestion, signal: AbortSignal) => Promise<Outcome>;
  /** Takes one message, with its line end. */
  output: (bytes: Buffer) => void;
  /** Ends the session of the agent, with why it cannot start. */
  fail: (reason: string) => void;
}

/**
 * Speaks MCP to an agent for one server of the hub, as a program on this computer would on its
 * input and output. Destroying it cancels what runs.
 */
export function hubSpeaker(options: SpeakerOptions): Writable {
  const { name, server, session, connect, ask, output, fail } = options;
  const running = new Map<number | string, AbortController>();
  const say = (id: number | string, answer: Fields) =>
    output(Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id, ...answer })}\n`));

  async function initialize(id: number | string, params: Fields): Promise<void> {
    if (!(await connect())) return fail(`The hub, where ${name} runs, cannot be reached now.`);
    const asked = String(params.protocolVersion);
    say(id, {
      result: {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked)
          ? asked
          : LATEST_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name, version: serverApp.version },
      },
    });
  }

  async function pass(id: number | string, question: HubQuestion): Promise<void> {
    const call = new AbortController();
    running.set(id, call);
    const outcome = await ask(question, call.signal);
    if (call.signal.aborted) return;
    running.delete(id);
    say(
      id,
      "failure" in outcome
        ? { error: { code: serverError, message: outcome.failure } }
        : { result: outcome.result },
    );
  }

  function hear({ id, method, params = {} }: Spoken): Promise<void> | undefined {
    if (method === "notifications/cancelled") {
      const asked = params.requestId as number | string;
      running.get(asked)?.abort();
      running.delete(asked);
    }
    if (id === undefined || method === undefined) return undefined;
    switch (method) {
      case "initialize":
        return initialize(id, params);
      case "resources/read": {
        const uri = appUri.safeParse(params.uri);
        if (uri.success) return pass(id, { do: "app", session, server, uri: uri.data });
        say(id, { error: { code: -32602, message: "Invalid resource." } });
        return;
      }
      case "tools/list":
        return pass(id, { do: "tools", session, server });
      case "tools/call":
        return pass(id, {
          do: "call",
          session,
          server,
          fromApp: appListing.safeParse(params.fromApp).data,
          tool: String(params.name),
          arguments: (params.arguments ?? {}) as Fields,
        });
      case "ping":
        say(id, { result: {} });
        return undefined;
      default:
        say(id, { error: { code: methodNotFound, message: "Not supported through the hub" } });
        return undefined;
    }
  }

  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      void hear(parseExactly(chunk.toString()) as Spoken);
      done();
    },
    destroy(error, done) {
      for (const call of running.values()) call.abort();
      running.clear();
      done(error);
    },
  });
}
