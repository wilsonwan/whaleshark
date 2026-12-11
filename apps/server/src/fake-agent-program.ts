import { createHash } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import type { Answer } from "@whaleshark/protocol";
import {
  deafScripts,
  exitOnSwitchScript,
  fakeModes,
  noTakeScript,
  scriptName,
  scripts,
  takeSteered,
  type Player,
} from "./fake-scripts.ts";
import { FakeTools, toolScripts } from "./fake-tool-scripts.ts";

/*
  The scripted fake agent: a program its adapter starts as a child process, as a real agent's
  adapter starts its agent. It reads one command per line on stdin, as JSON: `turn`, with the
  user's text; `interrupt`; `answer`, with a request's key and a person's answer; `steer`, with a
  key and a text, which it keeps while a script runs and takes at a step of the script or before
  the turn ends normally; and `mode`, with the mode to switch to. It writes one event per line on
  stdout, as JSON, in the shape of the adapter interface's events, and one `mode-reply` line for
  each `mode` command. An agent given Whaleshark's tools first gets `tools`, with the endpoint's
  address and its token, before any turn. It ends when its input closes, so it never outlives the
  server. Given tools, it ends on SIGTERM too, and either way only once its tool calls still
  running were answered, or after `settleToolsMs`.
  Its arguments are the session's id, the mode it opens in, `trusted` or `untrusted`, and, when it
  was opened with one, the reference.
*/

const [sessionId = "", openedMode = "full-access", trust = "trusted", reference] =
  process.argv.slice(2);
const opened = { mode: openedMode, trusted: trust === "trusted" };
let mode = openedMode;

let keys = 0;
let started = false;
let running: { controller: AbortController; deaf: boolean; name: string } | undefined;
const waiting = new Map<string, (answer: Answer) => void>();
const answered = new Map<string, Answer>();
let kept: { key: string; text: string }[] = [];
let tools: Promise<FakeTools> | undefined;
const settleToolsMs = 1500;

process.stdout.on("error", () => process.exit(0));

async function emit(event: Record<string, unknown>): Promise<void> {
  if (!process.stdout.write(`${JSON.stringify(event)}\n`)) await once(process.stdout, "drain");
}

async function play(text: string): Promise<void> {
  const [first = ""] = text.trim().split(/\s+/u);
  const toolScript = Object.hasOwn(toolScripts, first) ? toolScripts[first] : undefined;
  const name = toolScript ? first : scriptName(text);
  const controller = new AbortController();
  const deaf = deafScripts.has(name);
  running = { controller, deaf, name };
  const signal = deaf ? undefined : controller.signal;
  const player: Player = {
    emit: async (event) => {
      if (event.type === "turn-ended" && event.outcome === "done" && name !== noTakeScript) {
        while (kept.length > 0) await player.take();
      }
      return emit(event);
    },
    take: async () => {
      for (let next = kept.shift(); next !== undefined; next = kept.shift()) {
        await takeSteered(player, next.key, next.text);
      }
    },
    hasSteered: () => kept.length > 0,
    sleep: (ms) => sleep(ms, undefined, signal ? { signal } : {}),
    check: () => signal?.throwIfAborted(),
    exit: async (code) => {
      // Pipes are written synchronously on Linux, so every event is out before the exit.
      process.exit(code);
    },
    key: () => `${process.pid}-${++keys}`,
    answer: (key) =>
      new Promise((resolve, reject) => {
        const early = answered.get(key);
        answered.delete(key);
        if (early !== undefined) return resolve(early);
        if (signal?.aborted) return reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        waiting.set(key, resolve);
      }),
    reference,
    opened,
    mode: () => mode,
  };
  try {
    if (!started) {
      started = true;
      if (reference?.startsWith("gone-")) {
        await emit({ type: "conversation-gone" });
        return;
      }
      const digest = createHash("sha256").update(sessionId).digest("hex");
      await emit({ type: "reference", reference: `fake-${digest}` });
    }
    if (toolScript === undefined) await scripts[name]?.(player);
    else if (tools === undefined) throw new Error("it was given no tools");
    else {
      const interrupted = new Promise<void>((resolve) =>
        controller.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      await toolScript(player, await tools, interrupted);
    }
  } catch (error) {
    if (controller.signal.aborted) {
      await emit({ type: "turn-ended", outcome: "interrupted" });
    } else {
      const message = error instanceof Error ? error.message : String(error);
      await emit({
        type: "turn-ended",
        outcome: "failed",
        error: `The fake agent broke: ${message}`,
      });
    }
  } finally {
    running = undefined;
    kept = [];
    waiting.clear();
    answered.clear();
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  let command: {
    type?: unknown;
    text?: unknown;
    key?: unknown;
    answer?: unknown;
    mode?: unknown;
    url?: unknown;
    token?: unknown;
  };
  try {
    command = JSON.parse(line) as typeof command;
  } catch {
    return;
  }
  if (
    command.type === "tools" &&
    typeof command.url === "string" &&
    typeof command.token === "string" &&
    tools === undefined
  ) {
    tools = FakeTools.received({ url: command.url, token: command.token });
    process.once("SIGTERM", exitAfterToolCalls);
  } else if (command.type === "turn" && typeof command.text === "string" && running === undefined) {
    void play(command.text);
  } else if (command.type === "interrupt" && running !== undefined && !running.deaf) {
    kept = [];
    running.controller.abort();
  } else if (
    command.type === "steer" &&
    typeof command.key === "string" &&
    typeof command.text === "string"
  ) {
    if (running !== undefined && !running.controller.signal.aborted) {
      kept.push({ key: command.key, text: command.text });
    }
  } else if (command.type === "mode" && typeof command.mode === "string") {
    if (running?.name === exitOnSwitchScript) process.exit(1);
    const switched = (fakeModes as readonly string[]).includes(command.mode);
    if (switched) mode = command.mode;
    void emit({ type: "mode-reply", mode: command.mode, switched });
  } else if (command.type === "answer" && typeof command.key === "string") {
    const resolve = waiting.get(command.key);
    waiting.delete(command.key);
    if (resolve !== undefined) resolve(command.answer as Answer);
    else if (running !== undefined) answered.set(command.key, command.answer as Answer);
  }
});
function exitAfterToolCalls(): void {
  void (async () => {
    await (await tools)?.settle(settleToolsMs);
    process.exit(0);
  })();
}

input.on("close", exitAfterToolCalls);
