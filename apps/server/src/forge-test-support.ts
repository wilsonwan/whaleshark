import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "vite-plus/test";
import type { ForgeRequest } from "./forge.ts";
import { GitHub } from "./forge-github.ts";
import { itemsSource } from "./forge-items-test-support.ts";
import { TestClock } from "./test-sessions.ts";

export const repository = { host: "github.com", owner: "acme", name: "widget" };
export const token = "ghp_ExampleOnlyFakeCredentialForTesting";
export const fixed = {
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
  GH_SPINNER_DISABLED: "1",
  NO_COLOR: "1",
  CLICOLOR: "0",
  PAGER: "cat",
  LC_MESSAGES: "C",
};
export const removed = [
  "GH_HOST",
  "GH_REPO",
  "GH_DEBUG",
  "GH_PAGER",
  "GH_FORCE_TTY",
  "GH_BROWSER",
  "BROWSER",
  "GH_EDITOR",
  "GIT_EDITOR",
  "CLICOLOR_FORCE",
];

interface Answer {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  stdout?: string;
  base64?: string;
  stderr?: string;
  code?: number;
  wait?: "file" | "probe" | "forever";
  bytes?: number;
  chunks?: string[];
  repeat?: { chunk: string; count: number; progress?: boolean };
  child?: boolean;
}

interface Call {
  pid: number;
  args: string[];
  input: string;
  names: string[];
  fixed: Record<string, string>;
}

const program = `#!${process.execPath}
const fs = require("node:fs");
const root = process.env.GH_CONFIG_DIR;
const args = process.argv.slice(2);
const version = args[0] === "--version";
const input = version ? "" : fs.readFileSync(0, "utf8");
const fixed = Object.fromEntries(${JSON.stringify(Object.keys(fixed))}.map(key => [key, process.env[key]]));
const call = {pid: process.pid, args, input, names: Object.keys(process.env), fixed};
fs.appendFileSync(root + "/calls",JSON.stringify(call)+"\\n");
const script = JSON.parse(fs.readFileSync(root + "/answers","utf8"));
const operation = args[1] === "graphql" ? /\\b(?:query|mutation)\\s+(\\w+)/.exec(JSON.parse(input).query)?.[1] : undefined;
const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : input ? "POST" : "GET";
const key = operation ?? (script.answers[method + " " + args[1]] ? method + " " + args[1] : args[1]);
function pick(key) {
  const answer = script.answers[key];
  if (!Array.isArray(answer)) return answer;
  const prefix = root + "/page-" + script.generation + "-" + encodeURIComponent(key) + "-";
  return answer.find((_, index) => {
    try {
      fs.writeFileSync(prefix + index, "", { flag: "wx" });
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return false;
    }
  });
}
${itemsSource}
const answer = version ? script.version
  : operation === "Items" && !script.answers.Items ? itemsAnswer(JSON.parse(input).variables, pick, script.fallback)
  : key in script.answers ? pick(key)
  : args[1] in script.answers ? pick(args[1]) : script.fallback;
if (!answer) throw Error("Unexpected call");
async function reply() {
  if (answer.child) {
    const child = require("node:child_process").spawn(process.execPath, ["-e","setTimeout(() => {}, 60000)"], {stdio:"ignore"});
    fs.writeFileSync(root + "/child", String(child.pid));
    child.unref();
  }
  let output = answer.stdout ?? JSON.stringify(answer.json);
  if (answer.bytes) output = output.padEnd(answer.bytes);
  if (answer.status || answer.headers) {
    const lines = ["HTTP/2.0 " + (answer.status ?? 200)];
    for (const [name, value] of Object.entries(answer.headers ?? {})) lines.push(name + ": " + value);
    process.stdout.write(lines.join("\\r\\n") + "\\r\\n\\r\\n");
  }
  if (answer.base64) output = Buffer.from(answer.base64, "base64");
  if (output) process.stdout.write(output);
  async function write(chunk) {
    if (!process.stdout.write(chunk)) await require("node:events").once(process.stdout,"drain");
  }
  for (const chunk of answer.chunks ?? []) await write(chunk);
  if (answer.repeat) {
    const chunk = Buffer.from(answer.repeat.chunk);
    for (let i = 1; i <= answer.repeat.count; i++) {
      await write(chunk);
      if (answer.repeat.progress && i <= 64) fs.writeFileSync(root + "/written-" + i, "");
    }
  }
  if (answer.stderr) process.stderr.write(answer.stderr.replaceAll("<token>",process.env.GH_TOKEN));
  process.exitCode = answer.code ?? 0;
  if (answer.wait === "forever") setInterval(() => {}, 60000);
}
if (answer.wait === "file" || answer.wait === "probe") {
  const watcher = fs.watch(root, check);
  function check() {
    if (fs.existsSync(root + (answer.wait === "probe" ? "/probe" : "/release"))) {
      watcher.close();
      reply();
    }
  }
  check();
} else reply();
`;

export function holdLog() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export function standIn(root: string, installed = true) {
  const bin = join(root, "bin");
  const config = join(root, "gh");
  mkdirSync(bin);
  mkdirSync(config);
  const env = {
    HOME: join(root, "home"),
    PATH: bin,
    GH_CONFIG_DIR: config,
    XDG_CONFIG_HOME: join(root, "config"),
    GH_TOKEN: token,
    GITHUB_TOKEN: token,
    DBUS_SESSION_BUS_ADDRESS: "fake",
    ...Object.fromEntries([...removed, ...Object.keys(fixed)].map((name) => [name, "replace"])),
  };
  const install = () => writeFileSync(join(bin, "gh"), program, { mode: 0o755 });
  if (installed) install();
  const clock = new TestClock();
  const logs: string[] = [];
  const credit = { drop: false };
  const forge = new GitHub({
    clock,
    environment: async () => env,
    log: (line) => logs.push(line),
    dropAgentCredit: () => credit.drop,
  });
  const controller = new AbortController();
  const request = (signal = controller.signal): ForgeRequest => ({
    signal,
    startedAt: clock.now(),
  });
  let generation = 0;
  const answer = (
    fallback: Answer,
    answers: Record<string, Answer | Answer[]> = {},
    version: Answer = { stdout: "gh version 2.45.0" },
  ) =>
    writeFileSync(
      join(config, "answers"),
      JSON.stringify({ fallback, answers, version, generation: ++generation }),
    );
  const file = join(config, "calls");
  const calls = (): Call[] =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Call)
      : [];
  const items = () => calls().filter((call) => call.input.includes("query Items("));
  const api = () => calls().filter((call) => call.args[0] === "api");
  const waitFor = async (count: number) =>
    vi.waitFor(() => expect(api()).toHaveLength(count), { timeout: 10_000 });
  const release = () => writeFileSync(join(config, "release"), "");
  return {
    env,
    forge,
    credit,
    clock,
    request,
    logs,
    install,
    answer,
    calls,
    api,
    items,
    waitFor,
    release,
    releaseProbe: () => writeFileSync(join(config, "probe"), ""),
    controller,
  };
}
