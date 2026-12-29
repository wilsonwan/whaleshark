import { plainText } from "./clean-text.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Answer } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterOpenOptions, AdapterSession } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { AgentProcess } from "./agent-process.ts";
import { serverApp } from "./app.ts";
import {
  checkTimeoutMs,
  codexAdapter,
  initializeTimeoutMs,
  installedCodex,
  notInstalledText,
  notStartedText,
  requestTimeoutMs,
  tooOldText,
  unansweredText,
  unreadableAnswerText,
  unreadableStatusMessage,
  unreadableVersionMessage,
  unreadableVersionText,
  untrustedText,
  type CodexProgram,
} from "./codex.ts";
import { sampleRefusedText, samplePrompt, sampleTimeoutMs } from "./codex-suggestions.ts";
import { TestClock } from "./test-sessions.ts";

let root: string;
let onPath: string;
let home: string;
let native: string;
let project: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-codex-")));
  onPath = join(root, "bin");
  home = join(root, "home");
  native = join(home, ".local", "bin");
  project = join(root, "project");
  for (const folder of [onPath, native, project]) mkdirSync(folder, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(folder: string, body = "#!/bin/sh\n", mode = 0o755): string {
  const path = join(folder, "codex");
  writeFileSync(path, body);
  chmodSync(path, mode);
  return path;
}

describe("installedCodex", () => {
  test("of two candidates the first wins: the PATH in its order, then ~/.local/bin", () => {
    const second = join(root, "second");
    mkdirSync(second);
    const nativePath = install(native);
    const later = install(second);
    expect(installedCodex({ PATH: `${onPath}:${second}`, HOME: home })?.command).toBe(later);
    expect(installedCodex({ PATH: onPath, HOME: home })?.command).toBe(nativePath);
    const first = install(onPath);
    expect(installedCodex({ PATH: `${onPath}:${second}`, HOME: home })?.command).toBe(first);
    expect(installedCodex({ PATH: `${second}:${onPath}`, HOME: home })?.command).toBe(later);
  });
});

const fakeCodex = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const env = process.env;
const note = (kind, value) => {
  if (env.FAKE_LOG) fs.appendFileSync(env.FAKE_LOG, JSON.stringify({ kind, value }) + "\\n");
};
const finish = (code, text) => {
  if (text) process.stdout.write(text + "\\n", () => process.exit(code));
  else process.exit(code);
};
const hang = () => {
  if (env.FAKE_PID_FILE) fs.writeFileSync(env.FAKE_PID_FILE, process.pid + "\\n");
  setTimeout(() => process.exit(0), 60_000);
};

if (args[0] === "--version") {
  note("version", { args });
  if (env.FAKE_HANG === "version") hang();
  else finish(0, env.FAKE_VERSION ?? "codex-cli 0.177.1");
} else if (args[0] === "login") {
  const outputs = [1, 2].map((fd) => fs.readlinkSync("/proc/self/fd/" + fd));
  note("login", { args, cwd: process.cwd(), home: env.HOME, outputs });
  const output = env.FAKE_LOGIN_OUTPUT ?? "";
  if (output) process.stderr.write(output + "\\n");
  if (env.FAKE_HANG === "login") hang();
  else finish(Number(env.FAKE_LOGIN_EXIT ?? 0), output);
} else if (args[0] === "app-server") {
  note("app-server", { args, cwd: process.cwd() });
  const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
  const thread = env.FAKE_THREAD_ID ?? "thread-1";
  let turns = 0;
  let skillReads = 0;
  const prompt = (turnId) => ({method:"item/commandExecution/requestApproval",id:"prompt",params:{threadId:thread,turnId,itemId:"cmd",command:"pwd",startedAtMs:1}});
  const changePermissions = () => send({method:"thread/settings/updated",params:{threadId:thread,threadSettings:{approvalPolicy:"never",approvalsReviewer:"auto_review",sandboxPolicy:{type:"dangerFullAccess"}}}});
  const handle = (message) => {
    note("received", message);
    const { id, method } = message;
    if (method === "initialize") {
      if (env.FAKE_APP !== "deaf") send({ id, result: { userAgent: env.FAKE_USER_AGENT ?? "fake" } });
    }
    else if (method === "thread/sample") {
      const mode = env.FAKE_SAMPLE ?? "text";
      const answer = (text) => send({id,result:{sourceTurnId:message.params.expectedTurnId,responseId:"response",text,inputTokens:null,cachedInputTokens:null,outputTokens:null}});
      if (mode === "unsupported") send({id,error:{code:-32600,message:"Invalid request: unknown variant \`thread/sample\`, expected one of \`initialize\`"}});
      else if (mode === "wait") {
        const released = setInterval(() => {
          if (!fs.existsSync(env.FAKE_SAMPLE_WAIT)) return;
          clearInterval(released);
          answer("Run the tests");
        }, 10);
      } else if (mode === "mark") answer('::note{id="ignore"}');
      else if (mode !== "hang") answer(" Run the tests\\n");
    }
    else if (method === "thread/sample/cancel") send({ id, result: {} });
    else if (method === "model/list") {
      const data = ["model-1","model-2"].map(model=>({model,isDefault:model==="model-1",defaultReasoningEffort:"low",supportedReasoningEfforts:[{reasoningEffort:"low"},{reasoningEffort:"high"}]}));
      send({id,result:{data,nextCursor:null}});
    }
    else if (method === "config/read") send({id,result:{config:JSON.parse(env.FAKE_CONFIG ?? "{}")}});
    else if(method==="thread/unsubscribe") send({id,result:{status:"unsubscribed"}});
    else if (method === "skills/list") {
      if (env.FAKE_REFRESH) {
        const first=++skillReads===1;
        if (first) send({method:"skills/changed",params:{}});
        const reply=()=>send({id,result:{data:[{cwd:process.cwd(),skills:[{name:"example",enabled:true,path:first?"/old":"/fresh"}]}]}});
        if (first) reply();
        else {
          const timer=setInterval(()=>{
            if(!fs.existsSync(env.FAKE_REFRESH)) return;
            clearInterval(timer);
            reply();
          },10);
        }
      } else if (env.FAKE_SKILLS === "fail-refresh" && turns > 0) {
        send({id,result:{data:[]}});
      } else if (env.FAKE_SKILLS === "yes" && ++skillReads === 1) {
        for (let i = 0; i < 10; i++) send({method:"skills/changed",params:{}});
        send({id,result:{data:[{cwd:"/wrong",skills:[]}]}});
      } else {
        const skills = env.FAKE_SKILLS ? [{enabled:true,name:"example",path:"/skill",description:""}] : [];
        send({id,result:{data:[{cwd:process.cwd(),skills}]}});
      }
    }
    else if(method==="thread/settings/update") {
      send({id,result:{}});
      send({method:"thread/settings/updated",params:{threadId:"different",threadSettings:message.params}});
    }
    else if (["thread/start", "thread/resume", "thread/fork"].includes(method)) {
      if (method !== "thread/start" && env.FAKE_RESUME_ERROR) {
        send({ id, error: { code: -32600, message: env.FAKE_RESUME_ERROR } });
        return;
      }
      send({
        id,
        result: {
          thread: { id: message.params.ephemeral ? "temporary" : thread },
          model: message.params.model ?? env.FAKE_DEFAULT ?? "model-1",
          approvalsReviewer:env.FAKE_MISSING===method||env.FAKE_MISSING==="ephemeral"&&message.params.ephemeral?undefined:message.params.approvalsReviewer,
          approvalPolicy: env.FAKE_POLICY ?? message.params.approvalPolicy,
          sandbox: message.params.sandbox==="read-only"?{type:"readOnly",networkAccess:false}:{ type: "dangerFullAccess" },
        },
      });
    } else if (method === "thread/compact/start") {
      const event=(name,t,status)=>send({method:name,params:{threadId:thread,turn:{id:t,status}}});
      const compact=(phase,t)=>send({method:"item/"+phase,params:{threadId:thread,turnId:t,item:{id:"c",type:"contextCompaction"}}});
      if (env.FAKE_STALE) {
        send({id,result:{}});
        event("turn/started","turn-1","inProgress");
        event("turn/completed","turn-1","completed");
      }
      event("turn/started","turn-3","inProgress");
      compact("started","turn-3");
      compact("completed","turn-3");
      event("turn/completed","turn-3","completed");
      if(env.FAKE_COMPACT==="reject") send({id,error:{code:-32600,message:"Cannot compact"}});
    } else if(method==="turn/settings/update"){
      const scope={threadId:thread,turnId:"turn-"+turns};
      const item=(phase,key)=>({method:"item/"+phase,params:{...scope,item:{id:key,type:"agentMessage",text:key}}});
      const end={method:"turn/completed",params:{threadId:thread,turn:{id:scope.turnId,status:"completed"}}};
      const answer=env.FAKE_SWITCH==="missing"?{id,error:{code:-32601,message:"no such method"}}:{id,result:{status:"applied"}};
      process.stdout.write([item("started","old"),answer,item("completed","old"),item("started","new"),item("completed","new"),end].map(m=>JSON.stringify(m)+"\\n").join(""));
    } else if (method==="turn/steer"){
      if (env.FAKE_RUNNING_CHANGE) {
        changePermissions();
        return;
      }
      send({id,error:null,result:{turnId:"turn-1"}});
      send({method:"item/started",params:{threadId:thread,turnId:"turn-1",item:{type:"userMessage",id:"user",clientId:message.params.clientUserMessageId,content:[]}}});
      send({method:"turn/completed",params:{threadId:thread,turn:{id:"turn-1",status:"completed"}}});
    } else if (env.FAKE_COMMAND && method === "turn/interrupt") {
      send({id,result:{}});
      send({method:"turn/completed",params:{threadId:thread,turn:{id:"turn-1",status:"interrupted"}}});
    } else if (env.FAKE_COMMAND && method === "thread/backgroundTerminals/clean") {
      send({id,error:{code:-32601,message:"Method not found"}});
    } else if (method === "turn/start") {
      const turn = "turn-" + ++turns;
      if (env.FAKE_SKILLS === "fail-refresh") send({method:"skills/changed",params:{}});
      const answer = { id, result: { turn: { id: turn, status: "inProgress", items: [], error: null } } };
      const end = {
        method: "turn/completed",
        params: { threadId: thread, turn: { id: turn, status: "completed", items: [], error: null } },
      };
      const reply = () => process.stdout.write([answer, end].map((each) => JSON.stringify(each) + "\\n").join(""));
      const whenReleased = (run) => {
        const released = setInterval(() => {
          if (!fs.existsSync(env.FAKE_TURN_WAIT)) return;
          clearInterval(released);
          run();
        }, 10);
      };
      if(env.FAKE_COMMAND){
        const child = env.FAKE_COMMAND === "child";
        const command = (phase) => send({method:"item/"+phase,params:{threadId:child?"child":thread,turnId:turn,item:{
          type:"commandExecution",id:"cmd",command:"make",cwd:process.cwd(),processId:"p",source:"unifiedExecStartup",
          status:phase==="started"?"inProgress":"completed",commandActions:[],aggregatedOutput:null,exitCode:null,durationMs:null
        }}});
        send(answer);
        if(child) {
          send(end);
          whenReleased(() => {
            command("started");
            command("completed");
          });
        } else command("started");
      } else if(env.FAKE_PROMPT){
        send(answer);
        send(prompt(turn));
        if(env.FAKE_PROMPT==="eof")process.stdout.end();
      } else if(env.FAKE_RUNNING_CHANGE) send(answer);
      else if(env.FAKE_CHANGED){
        changePermissions();
        send(answer);
        send(end);
      } else if (env.FAKE_EXIT_COMPACT) {
        send(answer);
        send({method:"item/started",params:{threadId:thread,turnId:turn,item:{type:"contextCompaction",id:"c"}}});
        process.stdout.end(()=>process.exit(1));
      } else if(env.FAKE_SWITCH) send(answer);
      else if (!env.FAKE_TURN_WAIT) reply();
      else whenReleased(reply);
    }
  };
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
      handle(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  process.stdin.on("end", () => process.exit(0));
} else {
  note("other", { args });
  process.exit(2);
}
`;

interface Harness {
  program: CodexProgram;
  log: string;
  pidFile: string;
  environment(extra?: Record<string, string>): AgentEnvironment;
  noted(kind: string): { args?: string[]; cwd?: string; home?: string; method?: string }[];
  received(): Record<string, unknown>[];
}

function harness(): Harness {
  const command = install(join(root, "bin"), fakeCodex);
  const log = join(root, "fake.log");
  const pidFile = join(root, "fake.pid");
  const records = (): { kind: string; value: Record<string, unknown> }[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as { kind: string; value: Record<string, unknown> })
      : [];
  return {
    program: { command, args: [] },
    log,
    pidFile,
    environment: (extra = {}) => ({
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      FAKE_LOG: log,
      FAKE_PID_FILE: pidFile,
      ...extra,
    }),
    noted: (kind) =>
      records()
        .filter((entry) => entry.kind === kind)
        .map((entry) => entry.value),
    received: () =>
      records()
        .filter((entry) => entry.kind === "received")
        .map((entry) => entry.value),
  };
}

async function pidOf(file: string): Promise<number> {
  await vi.waitFor(() => {
    expect(existsSync(file) && readFileSync(file, "utf8").endsWith("\n")).toBe(true);
  }, wait);
  return Number(readFileSync(file, "utf8"));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const wait = { timeout: 20_000, interval: 5 };

describe("the adapter's description", () => {
  const adapter = codexAdapter({ locate: () => undefined });

  test("is Codex, with all modes enforced by the agent, with conversation capabilities and HTTP tools", async () => {
    expect(adapter.id).toBe("codex");
    expect(adapter.name).toBe("Codex");
    expect(adapter.permissionModes).toEqual(
      ["ask", "accept-edits", "auto", "full-access"].map((mode) => ({ mode, enforcedBy: "agent" })),
    );
    expect(adapter.capabilities).toEqual({
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: false,
      relayedServers: true,
      steer: true,
      images: true,
      files: true,
      audio: false,
      commands: true,
    });
    expect(adapter.tools).toBe("http");
    expect(typeof adapter.title).toBe("function");
    await expect(
      adapter.listModels({ clean: plainText, env: {}, signal: new AbortController().signal }),
    ).rejects.toThrow(notInstalledText);
  });
});

describe("open", () => {
  const sessions: AdapterSession[] = [];

  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.close()));
  });

  interface Opened {
    session: AdapterSession;
    events: AdapterEvent[];
    logs: string[];
    drops: string[];
    raw: string[];
  }

  function options(
    env: AgentEnvironment,
    extra: Partial<AdapterOpenOptions> = {},
  ): AdapterOpenOptions & {
    events: AdapterEvent[];
    logs: string[];
    drops: string[];
    raw: string[];
  } {
    const events: AdapterEvent[] = [];
    const logs: string[] = [];
    const drops: string[] = [];
    const raw: string[] = [];
    return {
      clean: plainText,
      sessionId: "s1",
      folder: project,
      mode: "full-access",
      model: null,
      thinkingLevel: null,
      trusted: true,
      reference: undefined,
      report: (event) => events.push(event),
      drop: (reason) => drops.push(reason),
      rawLog: (text) => raw.push(text),
      log: (line) => logs.push(line),
      env,
      processes: { add: () => {}, remove: () => {} },
      ...extra,
      events,
      logs,
      drops,
      raw,
    };
  }

  async function open(
    h: Harness,
    extra: Record<string, string> = {},
    more: Partial<AdapterOpenOptions> = {},
    clock = new TestClock(),
  ): Promise<Opened> {
    const given = options(h.environment(extra), more);
    const session = await codexAdapter({ locate: () => h.program, clock }).open(given);
    sessions.push(session);
    return { session, events: given.events, logs: given.logs, drops: given.drops, raw: given.raw };
  }

  test("the turn starts only when Codex confirms turn/start", async () => {
    const h = harness();
    const release = join(root, "release");
    const { session, events } = await open(h, { FAKE_TURN_WAIT: release });
    await session.startTurn("Go on", []);
    const started = vi.fn();
    session.whenTurnStarts?.(started);
    await vi.waitFor(() => expect(h.received().map((m) => m.method)).toContain("turn/start"), wait);
    expect(started).not.toHaveBeenCalled();
    writeFileSync(release, "");
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"), wait);
    expect(started).toHaveBeenCalledTimes(1);
  });

  test("a child command between turns protects files until it ends", async () => {
    const release = join(root, "release");
    const { session, events, raw } = await open(harness(), {
      FAKE_COMMAND: "child",
      FAKE_TURN_WAIT: release,
    });
    await session.startTurn("hi", []);
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"), wait);
    writeFileSync(release, "");
    await vi.waitFor(
      () => expect(raw.some((line) => line.includes("item/completed"))).toBe(true),
      wait,
    );
    expect(events.filter((event) => event.type === "background-files")).toEqual([
      { type: "background-files", running: true },
      { type: "background-files", running: false },
    ]);
  });

  test("a steer sent after Codex input closes never becomes pending", async () => {
    const writes = vi.spyOn(AgentProcess.prototype, "write");
    try {
      const { session, events, raw } = await open(harness(), { FAKE_RUNNING_CHANGE: "1" });
      await session.startTurn("hi", []);
      await vi.waitFor(
        () => expect(events.some((e) => e.type === "turn-accepted")).toBe(true),
        wait,
      );
      const process = writes.mock.contexts.at(-1) as AgentProcess;
      process.stdin.end();
      session.steer("key", "correction", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      expect(raw.some((line) => line.includes("turn/steer"))).toBe(true);
      expect(events.some((e) => e.type === "message-pending")).toBe(false);
    } finally {
      writes.mockRestore();
    }
  });

  test("an interrupt protects files and closes Codex after unsupported cleanup", async () => {
    const { session, events, raw } = await open(harness(), { FAKE_COMMAND: "interrupt" });
    await session.startTurn("hi", []);
    await vi.waitFor(
      () => expect(raw.some((line) => line.includes("item/started"))).toBe(true),
      wait,
    );
    session.interrupt();
    await vi.waitFor(
      () => expect(raw.some((line) => line.includes("Method not found"))).toBe(true),
      wait,
    );
    expect(events).toContainEqual({ type: "background-files", running: true });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
  });

  describe("prompt suggestions", () => {
    const samples = (h: Harness) =>
      h.received().filter((message) => String(message.method).startsWith("thread/sample"));
    const suggestions = (events: AdapterEvent[]) =>
      events.filter((event) => event.type === "prompt-suggestion");
    const ended = async (events: AdapterEvent[], count = 1) =>
      vi.waitFor(
        () => expect(events.filter((event) => event.type === "turn-ended")).toHaveLength(count),
        wait,
      );

    test("a completed turn is sampled once with its id, and the trimmed text is reported", async () => {
      const h = harness();
      const { session, events } = await open(h, {}, { promptSuggestions: true });
      await session.startTurn("hello there", []);
      await ended(events);
      await vi.waitFor(() => expect(suggestions(events)).toHaveLength(1), wait);
      expect(suggestions(events)).toEqual([{ type: "prompt-suggestion", text: "Run the tests" }]);
      expect(samples(h)).toEqual([
        {
          id: expect.any(Number),
          method: "thread/sample",
          params: {
            threadId: "thread-1",
            expectedTurnId: "turn-1",
            prompt: samplePrompt,
            effort: "low",
          },
        },
      ]);
    });

    test("a standalone mark is never offered as the next prompt", async () => {
      const { session, events } = await open(
        harness(),
        { FAKE_SAMPLE: "mark" },
        { promptSuggestions: true },
      );
      await session.startTurn("hello", []);
      await vi.waitFor(
        () => expect(suggestions(events)).toEqual([{ type: "prompt-suggestion", text: "" }]),
        wait,
      );
    });

    test("a sample still running after 45 seconds is cancelled and gives nothing", async () => {
      const h = harness();
      const clock = new TestClock();
      const { session, events } = await open(
        h,
        { FAKE_SAMPLE: "hang" },
        { promptSuggestions: true },
        clock,
      );
      await session.startTurn("hello there", []);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(1), wait);
      clock.advance(sampleTimeoutMs - 1);
      expect(samples(h)).toHaveLength(1);
      clock.advance(1);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(2), wait);
      const [sample, cancel] = samples(h);
      expect(cancel).toMatchObject({
        method: "thread/sample/cancel",
        params: { requestId: sample!.id },
      });
      expect(suggestions(events)).toEqual([]);
    });

    test("a new turn cancels the running sample, and its late answer is dropped", async () => {
      const h = harness();
      const release = join(root, "release-sample");
      const { session, events } = await open(
        h,
        { FAKE_SAMPLE: "wait", FAKE_SAMPLE_WAIT: release },
        { promptSuggestions: true },
      );
      await session.startTurn("one", []);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(1), wait);
      await session.startTurn("two", []);
      await vi.waitFor(
        () => expect(samples(h).map((message) => message.method)).toContain("thread/sample/cancel"),
        wait,
      );
      expect(samples(h)[1]).toMatchObject({ params: { requestId: samples(h)[0]!.id } });
      await ended(events, 2);
      writeFileSync(release, "");
      await vi.waitFor(() => expect(samples(h)).toHaveLength(3), wait);
      await vi.waitFor(() => expect(suggestions(events)).toHaveLength(1), wait);
      expect(samples(h)[2]).toMatchObject({ params: { expectedTurnId: "turn-2" } });
    });

    test("a Codex that refuses sampling is logged once and not asked again for its version", async () => {
      const h = harness();
      const env = { FAKE_SAMPLE: "unsupported", FAKE_USER_AGENT: "refusing/0.1.0 (test)" };
      const first = await open(h, env, { promptSuggestions: true });
      await first.session.startTurn("one", []);
      await vi.waitFor(
        () => expect(first.logs).toContain(sampleRefusedText("refusing/0.1.0")),
        wait,
      );
      await first.session.startTurn("two", []);
      await ended(first.events, 2);
      const second = await open(h, env, { promptSuggestions: true });
      await second.session.startTurn("three", []);
      await ended(second.events);
      expect(samples(h)).toHaveLength(1);
      expect(
        [...first.logs, ...second.logs].filter((line) => line.includes("cannot sample")),
      ).toHaveLength(1);
      expect(suggestions([...first.events, ...second.events])).toEqual([]);
    });

    test("with suggestions off no sample is asked for", async () => {
      const h = harness();
      const { session, events } = await open(h);
      await session.startTurn("hello there", []);
      await ended(events);
      await session.startTurn("again", []);
      await ended(events, 2);
      expect(samples(h)).toEqual([]);
    });
  });

  describe("before anything is started", () => {
    test("a project that is not trusted fails with the untrusted text, with the program not even looked for", async () => {
      const h = harness();
      const located: string[] = [];
      const adapter = codexAdapter({
        locate: () => {
          located.push("located");
          return h.program;
        },
      });
      const given = options(h.environment(), { trusted: false });
      await expect(adapter.open(given)).rejects.toThrow(untrustedText);
      expect(located).toEqual([]);
      expect(h.noted("version")).toEqual([]);
      expect(h.noted("app-server")).toEqual([]);
      expect(given.logs).toEqual([]);
    });

    test("a program that is not found fails with the not installed text, and nothing is started", async () => {
      const h = harness();
      const adapter = codexAdapter({ locate: () => undefined });
      await expect(adapter.open(options(h.environment()))).rejects.toThrow(notInstalledText);
      expect(notInstalledText).toBe(
        "Codex is not installed on this connection. Install it, then send the message again.",
      );
      expect(h.noted("version")).toEqual([]);
    });
  });

  describe("the version", () => {
    test("a version equal to the minimum is accepted, and the process is started with its own arguments", async () => {
      const h = harness();
      const { logs } = await open(h, { FAKE_VERSION: "codex-cli 0.177.1" });
      expect(h.noted("version")[0]?.args).toEqual(["--version"]);
      await vi.waitFor(() => expect(h.noted("app-server")).toHaveLength(1), wait);
      expect(h.noted("app-server")[0]).toEqual({
        args: ["app-server", "--listen", "stdio://"],
        cwd: project,
      });
      expect(
        logs.some((line) => line.includes(`Starting Codex`) && line.includes(h.program.command)),
      ).toBe(true);
      expect(logs.every((line) => !line.includes("secret"))).toBe(true);
    });

    test("an older version fails with a text that names both versions, and nothing is started", async () => {
      const h = harness();
      const given = options(h.environment({ FAKE_VERSION: "codex-cli 0.177.0" }));
      const adapter = codexAdapter({ locate: () => h.program });
      await expect(adapter.open(given)).rejects.toThrow(tooOldText("0.177.0", "0.177.1"));
      expect(tooOldText("0.177.0", "0.177.1")).toBe(
        `Codex 0.177.0 is older than 0.177.1, the oldest version Whaleshark supports. Update Codex, then send the message again.`,
      );
      expect(h.noted("app-server")).toEqual([]);
      expect(given.logs).toEqual([]);
    });

    test("a program that does not print its version within 10 seconds fails, and its process is ended", async () => {
      const h = harness();
      const clock = new TestClock();
      const adapter = codexAdapter({ locate: () => h.program, clock });
      const opened = adapter.open(options(h.environment({ FAKE_HANG: "version" })));
      const failed = opened.then(
        () => "opened",
        (error: unknown) => {
          if (!(error instanceof Error)) throw error;
          return error.message;
        },
      );
      const pid = await pidOf(h.pidFile);
      clock.advance(9_999);
      expect(alive(pid)).toBe(true);
      clock.advance(1);
      expect(await failed).toBe(unreadableVersionText);
      await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
      expect(h.noted("app-server")).toEqual([]);
    });
  });

  describe("the process", () => {
    const guidance = expect.stringContaining("opening the ChatGPT app on that computer may help");

    test("is sent nothing until the first turn, which sends the handshake, a thread and the turn, in that order", async () => {
      const h = harness();
      const { session, events } = await open(h);
      await session.startTurn("hello there", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(events).toEqual([
        { type: "reference", reference: "thread-1" },
        { type: "commands", commands: [] },
        { type: "turn-accepted" },
        { type: "point", point: { after: "turn-1" } },
        { type: "turn-ended", outcome: "done" },
      ]);
      expect(h.received()).toEqual([
        {
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "whaleshark", title: "Whaleshark", version: serverApp.version },
            capabilities: {
              experimentalApi: true,
              requestAttestation: false,
              requiredHumanApproval: true,
            },
          },
        },
        { method: "initialized" },
        { id: 2, method: "model/list", params: { limit: 100 } },
        { id: 3, method: "config/read", params: { cwd: project, includeLayers: true } },
        {
          id: 4,
          method: "thread/start",
          params: {
            developerInstructions: guidance,
            approvalPolicy: "never",
            approvalsReviewer: "user",
            config: { "features.default_mode_request_user_input": true },
            sandbox: "danger-full-access",
          },
        },
        {
          id: 5,
          method: "skills/list",
          params: { cwds: [project] },
        },
        {
          id: 6,
          method: "turn/start",
          params: {
            threadId: "thread-1",
            approvalPolicy: "never",
            approvalsReviewer: "user",
            sandboxPolicy: { type: "dangerFullAccess" },
            model: "model-1",
            effort: "low",
            clientUserMessageId: expect.any(String),
            input: [{ type: "text", text: "hello there", text_elements: [] }],
          },
        },
      ]);
    });

    test("the browser advice follows the person's instructions without logging them", async () => {
      const h = harness();
      const configured = "Keep the project glossary private.";
      const { session, events, raw } = await open(h, {
        FAKE_CONFIG: JSON.stringify({ developer_instructions: configured }),
      });
      await session.startTurn("Hello", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"), wait);
      expect(h.received().find((entry) => entry.method === "thread/start")).toMatchObject({
        params: {
          developerInstructions: expect.stringContaining(
            configured + "\n\nYour own browser control",
          ),
          config: { "features.default_mode_request_user_input": true },
        },
      });
      expect(raw.join("")).not.toContain(configured);
      expect(h.received().at(-1)).toMatchObject({
        method: "turn/start",
        params: { input: [{ type: "text", text: "Hello" }] },
      });
    });

    test("a turn with nothing chosen runs at the level the person set in Codex's configuration", async () => {
      const h = harness();
      const { session, events } = await open(h, {
        FAKE_CONFIG: JSON.stringify({ model_reasoning_effort: "high" }),
      });
      await session.startTurn("hello there", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(h.received().at(-1)).toMatchObject({
        method: "turn/start",
        params: { model: "model-1", effort: "high" },
      });
    });

    test("is resumed by the reference, with the same settings and without the earlier turns", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_THREAD_ID: "old-thread" },
        { reference: "old-thread" },
      );
      await session.startTurn("again", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(h.received()[4]).toEqual({
        id: 4,
        method: "thread/start",
        params: {
          approvalPolicy: "never",
          approvalsReviewer: "user",
          config: { "features.default_mode_request_user_input": true },
          sandbox: "danger-full-access",
          ephemeral: true,
        },
      });
      expect(h.received()[5]).toEqual({
        id: 5,
        method: "thread/unsubscribe",
        params: { threadId: "temporary" },
      });
      expect(h.received()[6]).toEqual({
        id: 6,
        method: "thread/resume",
        params: {
          developerInstructions: guidance,
          threadId: "old-thread",
          model: "model-1",
          approvalPolicy: "never",
          sandbox: "danger-full-access",
          approvalsReviewer: "user",
          config: { "features.default_mode_request_user_input": true },
          excludeTurns: true,
        },
      });
      expect(events[0]).toEqual({ type: "reference", reference: "old-thread" });
    });

    test("starts as a copy of another thread, with the same settings and its own reference", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_THREAD_ID: "copied-thread" },
        { copyOf: { reference: "old-thread" } },
      );
      await session.startTurn("aside", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      const received = h.received();
      expect(received.find((message) => message.method === "thread/fork")).toMatchObject({
        params: {
          developerInstructions: guidance,
          threadId: "old-thread",
          model: "model-1",
          approvalPolicy: "never",
          sandbox: "danger-full-access",
          excludeTurns: true,
        },
      });
      expect(received.at(-1)).toMatchObject({
        method: "turn/start",
        params: { threadId: "copied-thread" },
      });
      expect(events[0]).toEqual({ type: "reference", reference: "copied-thread" });
    });

    test("a copy ends with the turn it is given, and each turn says where it is", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_THREAD_ID: "copied-thread" },
        { copyOf: { reference: "old-thread", upTo: { after: "turn-7" } } },
      );
      await session.startTurn("aside", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(h.received().find((message) => message.method === "thread/fork")).toMatchObject({
        params: { threadId: "old-thread", lastTurnId: "turn-7" },
      });
      expect(events.slice(-2)).toMatchObject([
        { type: "point", point: { after: "turn-1" } },
        { type: "turn-ended" },
      ]);
    });

    test("a copy that Codex answers with the thread itself never takes a message", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_THREAD_ID: "old-thread" },
        { copyOf: { reference: "old-thread" } },
      );
      await session.startTurn("aside", []);
      await vi.waitFor(
        () =>
          expect(events).toContainEqual(
            expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
          ),
        wait,
      );
      expect(h.received().map((message) => message.method)).not.toContain("turn/start");
    });

    test("a copy of a thread Codex cannot find is reported gone", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_RESUME_ERROR: "no rollout found for thread id old-thread" },
        { copyOf: { reference: "old-thread" } },
      );
      await session.startTurn("aside", []);
      await vi.waitFor(() => expect(events).toEqual([{ type: "conversation-gone" }]), wait);
    });

    test("a thread Codex cannot find is reported gone, and the turn is left to the server", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_RESUME_ERROR: "no rollout found for thread id old-thread" },
        { reference: "old-thread" },
      );
      await session.startTurn("again", []);
      await vi.waitFor(() => expect(events).toEqual([{ type: "conversation-gone" }]), wait);
      expect(h.received().map((message) => message.method)).toEqual([
        "initialize",
        "initialized",
        "model/list",
        "config/read",
        "thread/start",
        "thread/unsubscribe",
        "thread/resume",
      ]);
    });

    test.each([
      ["initialize", { FAKE_APP: "deaf" }, initializeTimeoutMs, notStartedText],
      ["turn/start", { FAKE_TURN_WAIT: "never-released" }, requestTimeoutMs, unansweredText],
    ] as const)(
      "a Codex that never answers %s fails the turn at its limit with the text for it, and is ended",
      async (method, extra, limitMs, text) => {
        const h = harness();
        const clock = new TestClock();
        const { session, events } = await open(h, extra, {}, clock);
        await session.startTurn("hi", []);
        await vi.waitFor(
          () => expect(h.received().map((message) => message.method)).toContain(method),
          wait,
        );
        clock.advance(limitMs - 1);
        expect(events.map((event) => event.type)).not.toContain("turn-ended");
        clock.advance(1);
        await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
        expect(events.find((event) => event.type === "turn-ended")).toEqual({
          type: "turn-ended",
          outcome: "failed",
          error: text,
        });
      },
    );
  });

  describe("a thread id that is not a plain id", () => {
    test.each([
      ["a leading dash", "-rf"],
      ["129 characters", "a".repeat(129)],
    ])("%s is never reported as a reference, and the turn fails", async (_name, id) => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_THREAD_ID: id });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
      expect(events.map((event) => event.type)).toEqual(["turn-ended", "exited"]);
      expect(events[0]).toEqual({
        type: "turn-ended",
        outcome: "failed",
        error: unreadableAnswerText,
      });
      expect(h.received().map((message) => message.method)).not.toContain("turn/start");
    });

    test("a plain id of 128 characters is reported", async () => {
      const id = "a".repeat(128);
      const h = harness();
      const { session, events } = await open(h, { FAKE_THREAD_ID: id });
      await session.startTurn("hi", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(events[0]).toEqual({ type: "reference", reference: id });
    });
  });

  describe("permission changes", () => {
    test.each(["thread/start", "ephemeral"] as const)(
      "missing settings on %s stop even compaction and steers",
      async (place) => {
        const h = harness();
        const { session, events } = await open(
          h,
          { FAKE_MISSING: place },
          { mode: "ask", reference: place === "ephemeral" ? "thread-1" : undefined },
        );
        if (place === "thread/start") await session.compact();
        else await session.startTurn("message", []);
        session.steer("key", "steer", []);
        await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
        expect(events[0]).toMatchObject({ type: "mode-refused", mode: "ask" });
        expect(events[1]).toMatchObject({ type: "turn-ended", outcome: "failed" });
        expect(
          h
            .received()
            .filter((m) =>
              ["turn/start", "thread/compact/start", "turn/steer"].includes(String(m.method)),
            ),
        ).toEqual([]);
        if (place === "ephemeral")
          expect(h.received().map((m) => m.method)).not.toContain("thread/resume");
      },
    );
    test("an ended response stream cannot leave a usable request", async () => {
      const { session, events, raw } = await open(harness(), { FAKE_PROMPT: "eof" });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      const request = events.find((e) => e.type === "request");
      expect(request).toBeDefined();
      expect(events.at(-2)).toMatchObject({ type: "request-withdrawn", key: request!.key });
      session.answer(request!.key, { kind: "approval", choice: "allow-once" });
      expect(raw.some((line) => line.startsWith('sent: {"id":"prompt"'))).toBe(false);
    });
    test("an open prompt waits for a person and Stop discards the call immediately", async () => {
      const clock = new TestClock();
      const { session, events, raw } = await open(harness(), { FAKE_PROMPT: "open" }, {}, clock);
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.some((e) => e.type === "request")).toBe(true), wait);
      const request = events.find((e) => e.type === "request")!;
      clock.advance(60000);
      expect(events.at(-1)).toBe(request);
      expect(raw.some((line) => line.startsWith('sent: {"id":"prompt"'))).toBe(false);
      session.interrupt();
      session.answer(request.key, { kind: "approval", choice: "allow-once" });
      expect(raw.some((line) => line.startsWith('sent: {"id":"prompt"'))).toBe(false);
    });
    test("a choice before open is verified and applied to the first action", async () => {
      const h = harness();
      const { session, events } = await open(h);
      expect(await session.setMode("ask")).toEqual({ outcome: "switched" });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), wait);
      expect(h.received().find((m) => m.method === "thread/start")?.params).toMatchObject({
        sandbox: "read-only",
      });
      expect(h.received().find((m) => m.method === "turn/start")?.params).toMatchObject({
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      });
    });
    test("a bare acknowledgement and a foreign update never confirm a switch before its limit", async () => {
      const h = harness();
      const clock = new TestClock();
      const { session, events, raw } = await open(h, {}, {}, clock);
      await session.startTurn("ok", []);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), wait);
      const result = session.setMode("ask");
      await vi.waitFor(() => expect(raw).toContain('{"method":"thread/settings/updated"}'), wait);
      expect(raw.join("\n")).not.toContain("different");
      clock.advance(30000);
      expect(await result).toMatchObject({ outcome: "failed" });
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      expect(
        h
          .received()
          .filter((m) =>
            ["turn/start", "thread/compact/start", "turn/steer"].includes(String(m.method)),
          ),
      ).toHaveLength(1);
      expect(events.some((e) => e.type === "mode-refused")).toBe(false);
    });
    test("a settings mismatch on a running turn interrupts it and discards further work", async () => {
      const h = harness();
      const { session, events, raw } = await open(h, { FAKE_RUNNING_CHANGE: "1" });
      await session.startTurn("hi", []);
      session.steer("first", "trigger the change", []);
      await vi.waitFor(
        () => expect(events.some((e) => e.type === "mode-refused")).toBe(true),
        wait,
      );
      session.steer("late", "after the change", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      expect(
        raw.filter((line) => line.startsWith("sent: ") && line.includes("turn/interrupt")),
      ).toHaveLength(1);
      expect(h.received().filter((m) => m.method === "turn/steer")).toHaveLength(1);
      expect(events.find((e) => e.type === "turn-ended")).toMatchObject({ outcome: "failed" });
      expect(events.some((e) => e.type === "message-taken")).toBe(false);
    });
    test("a change of settings at the turn's start fails the turn before accepting a steer", async () => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_CHANGED: "1" });
      await session.startTurn("hi", []);
      session.steer("key", "steer", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      expect(events.find((e) => e.type === "mode-refused")).toMatchObject({
        mode: "full-access",
      });
      expect(events.find((e) => e.type === "turn-ended")).toMatchObject({ outcome: "failed" });
      expect(h.received().map((m) => m.method)).not.toContain("turn/steer");
    });
  });

  describe("full access", () => {
    test("a policy that asks is refused: no turn is sent, the mode is refused, and the text names what Codex would run in", async () => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_POLICY: "on-request" });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
      const refused = events[0] as { type: string; mode: string; text: string };
      expect(refused).toMatchObject({ type: "mode-refused", mode: "full-access" });
      expect(refused.text).toContain('"on-request"');
      expect(refused.text).toContain('"dangerFullAccess"');
      expect(events[1]).toEqual({ type: "turn-ended", outcome: "failed", error: refused.text });
      expect(events.map((event) => event.type)).not.toContain("reference");
      expect(h.received().map((message) => message.method)).not.toContain("turn/start");
    });
  });

  describe("conversation ordering", () => {
    const ended = async (events: AdapterEvent[], count = 1) =>
      vi.waitFor(
        () => expect(events.filter((e) => e.type === "turn-ended")).toHaveLength(count),
        wait,
      );
    test("an older turn that ends cannot claim a manual compaction", async () => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_STALE: "end" });
      for (let i = 1; i <= 2; i++) {
        await session.startTurn("x", []);
        await ended(events, i);
      }
      await session.compact();
      await ended(events, 3);
      expect(events.filter((e) => e.type === "turn-ended").at(-1)?.outcome).toBe("done");
      expect(
        events.filter((e) => e.type === "item-changed" || e.type === "item-added").at(-1)?.content,
      ).toMatchObject({ kind: "compaction", status: "done" });
    });
    test("an early compaction end and a rejected request produce one failed item", async () => {
      const { session, events } = await open(harness(), { FAKE_COMPACT: "reject" });
      await session.compact();
      await ended(events);
      expect(events.find((e) => e.type === "turn-ended")?.outcome).toBe("failed");
      expect(events.filter((e) => e.type === "item-changed").map((e) => e.content)).toEqual([
        expect.objectContaining({ kind: "compaction", status: "failed" }),
      ]);
    });
    test("an automatic compaction fails if Codex exits before completion", async () => {
      const { session, events } = await open(harness(), { FAKE_EXIT_COMPACT: "yes" });
      await session.startTurn("x", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      expect(events.at(-2)).toMatchObject({
        type: "item-changed",
        content: { kind: "compaction", trigger: "auto", status: "failed" },
      });
    });
    test.each(["live", "missing"])(
      "the active pair is applied in wire order (%s)",
      async (mode) => {
        const h = harness();
        const { session, events, raw } = await open(h, { FAKE_SWITCH: mode });
        await session.startTurn("x", []);
        await vi.waitFor(() => expect(raw.at(-1)).toContain("turn-1"), wait);
        const switching = session.setModel("model-2", "high");
        expect(await switching).toEqual({ outcome: "switched" });
        await ended(events);
        expect(h.received().find((m) => m.method === "turn/settings/update")?.params).toEqual({
          model: "model-2",
          effort: "high",
          threadId: "thread-1",
          turnId: "turn-1",
        });
        const after = mode === "missing" ? "model-1" : "model-2";
        expect(
          events
            .filter((e) => e.type === "item-added" || e.type === "item-changed")
            .map((e) => e.content.kind === "agent" && e.content.model),
        ).toEqual(["model-1", "model-1", after, after]);
      },
    );
    test("an unresolved default refuses a reset and preserves the last selection", async () => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_DEFAULT: "unlisted" }, { model: "model-1" });
      await session.startTurn("first", []);
      await ended(events);
      expect(await session.setModel(null, null)).toMatchObject({ outcome: "refused" });
      await session.startTurn("again", []);
      await ended(events, 2);
      expect(h.received().at(-1)?.params).toMatchObject({ model: "model-1" });
    });
    test.each(["fresh", "resume"])(
      "uses the configured model over the catalogue default (%s)",
      async (mode) => {
        const h = harness();
        const { session, events } = await open(
          h,
          { FAKE_DEFAULT: "model-2" },
          { reference: mode === "resume" ? "thread-1" : undefined },
        );
        await session.startTurn("default", []);
        await ended(events);
        expect(
          h
            .received()
            .filter((m) => m.method === "turn/start")
            .at(-1)?.params,
        ).toMatchObject({ model: "model-2" });
        expect(events.filter((e) => e.type === "reference")).toHaveLength(1);
      },
    );
    test("a failed skill refresh retires the picker list and the old paths", async () => {
      const h = harness();
      const { session, events, logs } = await open(h, { FAKE_SKILLS: "fail-refresh" });
      await session.startTurn("first", []);
      await ended(events);
      await vi.waitFor(
        () => expect(logs).toContain("Whaleshark could not read the skills of Codex"),
        wait,
      );
      await session.startTurn("/example", []);
      await ended(events, 2);
      expect(events.filter((event) => event.type === "commands")).toMatchObject([
        { commands: [{ name: "example" }] },
        { commands: [] },
      ]);
      expect(events.filter((event) => event.type === "turn-ended").at(-1)).toMatchObject({
        outcome: "failed",
        error: "The skill /example is unavailable in Codex.",
      });
      expect(h.received().filter((m) => m.method === "turn/start")).toHaveLength(1);
    });

    test("the first invocation on resume waits for an outstanding skills refresh", async () => {
      const h = harness();
      const release = join(root, "release");
      const { session, events } = await open(
        h,
        { FAKE_REFRESH: release },
        { reference: "thread-1" },
      );
      await session.startTurn("/example", []);
      await vi.waitFor(
        () => expect(h.received().filter((m) => m.method === "skills/list")).toHaveLength(2),
        wait,
      );
      writeFileSync(release, "");
      await ended(events);
      expect(h.received().find((m) => m.method === "turn/start")?.params).toMatchObject({
        input: [{ text: "$example" }, { type: "skill", path: "/fresh" }],
      });
    });
  });

  describe("switching and idle calls", () => {
    test("a burst during a failed skill read queues one refresh and never publishes the other folder", async () => {
      const h = harness();
      const { session, events, logs } = await open(h, { FAKE_SKILLS: "yes" });
      await session.startTurn("first", []);
      await vi.waitFor(
        () => expect(events.some((event) => event.type === "commands")).toBe(true),
        wait,
      );
      expect(logs).toContain("Whaleshark could not read the skills of Codex");
      expect(events.filter((event) => event.type === "commands")).toEqual([
        {
          type: "commands",
          commands: [{ name: "example", description: null, hint: null, skill: true }],
        },
      ]);
      expect(h.received().filter((message) => message.method === "skills/list")).toHaveLength(2);
    });

    test("an unavailable stored choice fails the turn until replaced", async () => {
      const h = harness();
      const { session, events } = await open(h, {}, { model: "gone" });
      await session.startTurn("first", []);
      await vi.waitFor(
        () => expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" }),
        wait,
      );
      expect(h.received().map((message) => message.method)).not.toContain("turn/start");
      expect(await session.setModel("model-1", null)).toEqual({ outcome: "switched" });
      await session.startTurn("again", []);
      await vi.waitFor(
        () => expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "done" }),
        wait,
      );
    });

    test("refuses either unavailable value without changing the choice, and fails after close", async () => {
      const h = harness();
      const { session, events } = await open(h);
      await session.startTurn("first", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"), wait);
      expect(await session.setModel("wrong", null)).toMatchObject({
        outcome: "refused",
        unlisted: true,
      });
      const level = await session.setModel("model-1", "wrong");
      expect(level).toMatchObject({ outcome: "refused" });
      expect(level).not.toHaveProperty("unlisted");
      expect(
        await Promise.all([session.setModel(null, null), session.setMode("full-access")]),
      ).toEqual([{ outcome: "switched" }, { outcome: "switched" }]);
      await session.close();
      expect(await session.setModel(null, null)).toMatchObject({ outcome: "failed" });
    });

    test("idle steers, answers and interrupts send nothing, start no second process and never throw, and close can be called twice", async () => {
      const h = harness();
      const { session, events } = await open(h);
      expect(() => session.steer("k", "more", [])).not.toThrow();
      expect(() =>
        session.answer("k", { kind: "approval", choice: "allow" } as unknown as Answer),
      ).not.toThrow();
      expect(() => session.interrupt()).not.toThrow();
      expect(events).toEqual([]);
      await session.startTurn("first", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"), wait);
      expect(h.received().map((message) => message.method)).toEqual([
        "initialize",
        "initialized",
        "model/list",
        "config/read",
        "thread/start",
        "skills/list",
        "turn/start",
      ]);
      expect(h.noted("app-server")).toHaveLength(1);
      await session.close();
      await session.close();
    });
  });

  describe("the logs", () => {
    test("a version line with the path is logged, and no message text, command or environment value", async () => {
      const h = harness();
      const { session, events, logs, drops } = await open(h, {
        FAKE_SECRET: "environment-secret-value",
      });
      await session.startTurn("a private prompt", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      const text = logs.join("\n");
      expect(text).toContain("Starting Codex 0.177.1 at");
      expect(text).not.toContain("a private prompt");
      expect(text).not.toContain("environment-secret-value");
      expect(drops).toEqual([]);
    });
  });
});

describe("check", () => {
  const signal = () => new AbortController().signal;

  function adapterFor(h: Harness, clock = new TestClock()) {
    return codexAdapter({ locate: () => h.program, clock });
  }

  test("a version that does not come within 9 seconds is unknown, and its process is ended", async () => {
    const h = harness();
    const clock = new TestClock();
    const result = adapterFor(h, clock).check({
      clean: plainText,
      env: h.environment({ FAKE_HANG: "version" }),
      signal: signal(),
    });
    const pid = await pidOf(h.pidFile);
    clock.advance(checkTimeoutMs - 1);
    expect(alive(pid)).toBe(true);
    clock.advance(1);
    expect(await result).toStrictEqual({
      state: "unknown",
      version: null,
      message: unreadableVersionMessage,
    });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
    expect(h.noted("login")).toEqual([]);
  });

  test("the sign-in is asked with `login status`, without a shell, in the home folder, with the environment, and no app server is started", async () => {
    const h = harness();
    await adapterFor(h).check({ clean: plainText, env: h.environment(), signal: signal() });
    expect(h.noted("login")).toEqual([
      { args: ["login", "status"], cwd: home, home, outputs: ["/dev/null", "/dev/null"] },
    ]);
    expect(h.noted("app-server")).toEqual([]);
  });

  test("only the exit code counts: what the command prints decides nothing, and appears nowhere", async () => {
    const secret = "someone-private@example.com";
    for (const [code, state] of [
      ["0", "ready"],
      ["1", "signed-out"],
    ] as const) {
      const h = harness();
      const shown: string[] = [];
      const spies = [process.stdout, process.stderr].map((stream) =>
        vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
          shown.push(String(chunk));
          return true;
        }),
      );
      const output = `Not logged in. Logged in as ${secret}`;
      let result;
      try {
        result = await adapterFor(h).check({
          clean: plainText,
          env: h.environment({ FAKE_LOGIN_EXIT: code, FAKE_LOGIN_OUTPUT: output }),
          signal: signal(),
        });
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      expect(result.state).toBe(state);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(shown.join("")).not.toContain(secret);
    }
  });

  test("a login status that does not finish within the limit is unknown, and its process is ended", async () => {
    const h = harness();
    const clock = new TestClock();
    const result = adapterFor(h, clock).check({
      clean: plainText,
      env: h.environment({ FAKE_HANG: "login" }),
      signal: signal(),
    });
    const pid = await pidOf(h.pidFile);
    clock.advance(checkTimeoutMs - 1);
    expect(alive(pid)).toBe(true);
    clock.advance(1);
    expect(await result).toStrictEqual({
      state: "unknown",
      version: "0.177.1",
      message:
        "Whaleshark could not tell whether you are signed in to Codex. Check that `codex login status` runs, then check again.",
    });
    expect(unreadableStatusMessage).toContain("`codex login status`");
    await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
  });

  test("looks for the program again at each check", async () => {
    const h = harness();
    let found: CodexProgram | undefined;
    const adapter = codexAdapter({ locate: () => found });
    expect(
      (await adapter.check({ clean: plainText, env: h.environment(), signal: signal() })).state,
    ).toBe("missing");
    found = h.program;
    expect(
      (await adapter.check({ clean: plainText, env: h.environment(), signal: signal() })).state,
    ).toBe("ready");
  });
});
